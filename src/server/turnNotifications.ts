import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import webPush from 'web-push'

type RecordValue = Record<string, any>
export type NotificationResult = { id: string; kind: 'completed' | 'failed' | 'test'; threadId: string; turnId: string; title: string; body: string; path: string; createdAt: number; expiresAt: number; language?: 'en' | 'zh-CN' }
type ActiveRound = { threadId: string; turnId: string }
type BrowserTarget = { id: string; language?: 'en' | 'zh-CN'; enabled: boolean; mode: 'page' | 'push'; preferences: { completed: boolean; failed: boolean }; epoch: string; eligible: Record<string, ActiveRound>; subscription?: RecordValue; lastError: string }
type Delivery = { clientId: string; eventId: string; epoch: string; attempts: number; nextAt: number; done: boolean }
type Recent = ActiveRound & { status: 'active' | 'completed'; finishedAt: number }
type StoredState = { version: 1; instanceId: string; keys: { publicKey: string; privateKey: string }; clients: Record<string, BrowserTarget>; recent: Record<string, Recent>; events: Record<string, NotificationResult>; deliveries: Record<string, Delivery>; settled: Record<string, number>; recoveries: Record<string, ActiveRound & { until: number }> }
export type NotificationSource = { rpc(method: string, params: unknown): Promise<unknown>; onNotification(listener: (frame: { method: string; params: unknown }) => void): () => void }
type Options = { statePath: string; source: NotificationSource; queued: (threadId: string) => Promise<boolean> }
const RECENT_MS = 5 * 60_000
const SUCCESS_TTL = 10 * 60_000
const FAILURE_TTL = 60 * 60_000

// record 仅接受协议对象，不将异常文本解析成控制指令。
function record(value: unknown): RecordValue { return value && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : {} }
// text 限制标识长度，不在通知中传播任意诊断原文。
function text(value: unknown): string { return typeof value === 'string' ? value.trim().slice(0, 500) : '' }
// roundKey 使用轮次身份隔离同线程历史错误与新活动。
function roundKey(threadId: string, turnId: string): string { return threadId + ':' + turnId }
// terminalError 只将错误归类，原始错误可能包含凭据，不能进入锁屏通知。
function terminalError(value: unknown): string {
  const message = text(record(value).message).toLowerCase()
  if (message.includes('capacity') || message.includes('overloaded')) return 'The selected model is at capacity.'
  if (message.includes('stream') || message.includes('connection') || message.includes('response protection')) return 'The model connection was interrupted.'
  return 'This turn stopped with an error. Open the conversation for details.'
}
// validSubscription 在发送前校验 HTTPS 与浏览器密钥，不接受内网 HTTP 地址。
function validSubscription(value: unknown): RecordValue {
  const input = record(value); const keys = record(input.keys)
  const endpoint = typeof input.endpoint === 'string' ? input.endpoint.trim() : ''
  if (!endpoint || endpoint.length > 4096 || /\s/u.test(endpoint)) throw new Error('Invalid Push subscription endpoint')
  let url: URL
  try { url = new URL(endpoint) } catch { throw new Error('Invalid Push subscription endpoint') }
  if (url.protocol !== 'https:' || url.username || url.password || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('Invalid Push subscription endpoint')
  const auth = text(keys.auth); const p256dh = text(keys.p256dh)
  if (!/^[A-Za-z0-9_-]+$/u.test(auth) || !/^[A-Za-z0-9_-]+$/u.test(p256dh) || Buffer.from(auth, 'base64url').length !== 16 || Buffer.from(p256dh, 'base64url').length !== 65) throw new Error('Invalid Push subscription keys')
  return { endpoint: url.href, keys: { auth, p256dh } }
}

// TurnNotificationService 单实例归纳最近轮次与每浏览器投递，不扫描历史失败创建提醒。
export class TurnNotificationService {
  private static readonly instances = new Map<string, TurnNotificationService>()
  private recoveryTimer: ReturnType<typeof setTimeout> | undefined
  private state!: StoredState
  private readonly ready: Promise<void>
  private tail: Promise<unknown> = Promise.resolve()
  private readonly unsubscribe: () => void
  private readonly timer: ReturnType<typeof setInterval>
  private readonly listeners = new Set<() => void>()
  private flushTask: Promise<void> | null = null
  private disposed = false
  private lastReconcileAt = Date.now()
  private readonly pendingAttempts = new Map<string, ActiveRound>()
  private readonly activeRevisions = new Map<string, number>()

  constructor(private readonly options: Options) {
    const previous = TurnNotificationService.instances.get(options.statePath)
    this.ready = (async () => { if (previous) { previous.dispose(); await previous.idle() } await this.load() })()
    TurnNotificationService.instances.set(options.statePath, this)
    this.unsubscribe = options.source.onNotification((frame) => { void this.observe(frame).catch(() => {}) })
    this.timer = setInterval(() => {
      if (Date.now() - this.lastReconcileAt >= 60000) { this.lastReconcileAt = Date.now(); void this.sync(false).catch(() => {}) }
      else void this.flush().catch(() => {})
    }, 15000)
    this.timer.unref?.()
    void this.ready.then(() => this.sync()).catch(() => {})
  }
  // load 仅在文件不存在时建新状态，损坏的去重状态不静默清空。
  private async load(): Promise<void> {
    try {
      const parsed = JSON.parse(await readFile(this.options.statePath, 'utf8')) as StoredState
      if (parsed.version !== 1 || !parsed.keys?.privateKey || !parsed.clients || !parsed.settled) throw new Error('Invalid notification state')
      this.state = parsed
      this.state.recoveries ??= {}
      // 无原生轮次身份的启动尝试不能跨进程猜测历史终态，避免恢复时补发旧错。
      for (const client of Object.values(this.state.clients)) for (const [key, round] of Object.entries(client.eligible)) if (round.turnId.startsWith('request-')) { delete client.eligible[key]; delete this.state.recoveries[key] }
      this.scheduleRecovery()
    } catch (error) {
      if (record(error).code !== 'ENOENT') throw error
      this.state = { version: 1, instanceId: randomUUID(), keys: webPush.generateVAPIDKeys(), clients: {}, recent: {}, events: {}, deliveries: {}, settled: {}, recoveries: {} }
      await this.save()
    }
  }
  // save 原子替换受保护文件；订阅和私钥不写日志。
  private async save(): Promise<void> {
    await mkdir(dirname(this.options.statePath), { recursive: true, mode: 0o700 })
    const temporary = this.options.statePath + '.tmp'
    await writeFile(temporary, JSON.stringify(this.state), { mode: 0o600 })
    await rename(temporary, this.options.statePath)
  }
  // transaction 串行状态修改，外部推送网络请求不占用此队列。
  private transaction<T>(work: () => Promise<T> | T, persist = true): Promise<T> {
    const result = this.tail.then(async () => { await this.ready; this.prune(); const value = await work(); this.prune(); if (persist) await this.save(); return value })
    this.tail = result.catch(() => {})
    return result
  }
  // prune 清理保留期和过期投递，不把记录清理当成新的通知事件。
  private prune(): void {
    const now = Date.now()
    const eligibleKeys = new Set(Object.values(this.state.clients).filter((client) => client.enabled).flatMap((client) => Object.keys(client.eligible)))
    for (const [key, entry] of Object.entries(this.state.recent)) if (entry.status === 'active' && !eligibleKeys.has(roundKey(entry.threadId, entry.turnId))) delete this.state.recent[key]
    for (const [key, entry] of Object.entries(this.state.recent)) if (entry.status === 'completed' && now - entry.finishedAt >= RECENT_MS) delete this.state.recent[key]
    for (const [key, event] of Object.entries(this.state.events)) if (event.expiresAt <= now) delete this.state.events[key]
    for (const [key, item] of Object.entries(this.state.deliveries)) if (!this.state.events[item.eventId] || !this.state.clients[item.clientId]) delete this.state.deliveries[key]
    for (const [key, at] of Object.entries(this.state.settled)) if (now - at > 86400000) delete this.state.settled[key]
  }
  // activeSnapshot 只从当前活跃快照建立资格；已知线程仅在修订变化时补读，不回放旧终态。
  private async activeSnapshot(skip = new Set<string>()): Promise<{ rounds: ActiveRound[]; threadIds: Set<string> }> {
    const rounds: ActiveRound[] = []; const threadIds = new Set<string>(); let cursor: string | null = null
    do {
      const page = record(await this.options.source.rpc('thread/list', { archived: false, limit: 100, sortKey: 'updated_at', modelProviders: [], cursor }))
      for (const value of Array.isArray(page.data) ? page.data : []) {
        const listed = record(value); const status = text(record(listed.status).type)
        if (listed.ephemeral || !['active', 'inProgress', 'running'].includes(status)) continue
        const threadId = text(listed.id); if (!threadId) continue
        threadIds.add(threadId)
        const updatedAt = typeof listed.updatedAt === 'number' ? listed.updatedAt : undefined
        if (skip.has(threadId) && (updatedAt === undefined || this.activeRevisions.get(threadId) === updatedAt)) continue
        let thread: RecordValue
        try { thread = record(record(await this.options.source.rpc('thread/read', { threadId, includeTurns: true })).thread) } catch { continue }
        if (thread.id !== threadId || thread.ephemeral) continue
        if (updatedAt !== undefined) this.activeRevisions.set(threadId, updatedAt)
        for (const value of Array.isArray(thread.turns) ? thread.turns : []) {
          const turn = record(value); if (turn.status === 'inProgress' && text(turn.id)) rounds.push({ threadId, turnId: text(turn.id) })
        }
      }
      cursor = text(page.nextCursor) || null
    } while (cursor)
    for (const id of this.activeRevisions.keys()) if (!threadIds.has(id)) this.activeRevisions.delete(id)
    return { rounds, threadIds }
  }
  // setSubscription 为新启用周期建立快照，重复设置不能回放旧结果。
  async setSubscription(value: unknown): Promise<unknown> {
    const input = record(value); const id = text(input.clientId)
    if (!/^[A-Za-z0-9_-]{8,128}$/u.test(id) || ['__proto__', 'prototype', 'constructor'].includes(id)) throw new Error('Invalid notification client identity')
    const enabled = input.enabled === true
    const mode = input.mode === 'push' ? 'push' : 'page'
    const subscription = enabled && mode === 'push' ? validSubscription(input.subscription) : undefined
    return this.transaction(async () => {
      const previous = this.state.clients[id]
      const target: BrowserTarget = { id, language: input.language === 'zh-CN' ? 'zh-CN' : input.language === 'en' ? 'en' : previous?.language ?? 'en', enabled, mode, preferences: { completed: typeof record(input.preferences).completed === 'boolean' ? record(input.preferences).completed : previous?.preferences.completed ?? true, failed: typeof record(input.preferences).failed === 'boolean' ? record(input.preferences).failed : previous?.preferences.failed ?? true }, epoch: previous?.enabled && enabled ? previous.epoch : randomUUID(), eligible: previous?.enabled && enabled ? previous.eligible : {}, lastError: '', ...(subscription ? { subscription } : {}) }
      if (enabled && subscription) for (const other of Object.values(this.state.clients)) {
        if (other.id !== id && other.subscription?.endpoint === subscription.endpoint) {
          other.enabled = false; other.eligible = {}; other.lastError = 'Push subscription was replaced'
          for (const delivery of Object.values(this.state.deliveries)) if (delivery.clientId === other.id) delivery.done = true
        }
      }
      this.state.clients[id] = target
      if (enabled && !previous?.enabled) for (const round of (await this.activeSnapshot()).rounds) {
        target.eligible[roundKey(round.threadId, round.turnId)] = round
        this.state.recent[round.threadId] = { ...round, status: 'active', finishedAt: 0 }
      }
      if (!enabled) for (const delivery of Object.values(this.state.deliveries)) if (delivery.clientId === id) delivery.done = true
      return this.publicStatus(id)
    })
  }
  // publicStatus 只返回当前端必要状态，不返回订阅地址、浏览器密钥或服务端私钥。
  private publicStatus(id: string): unknown {
    const client = Object.prototype.hasOwnProperty.call(this.state.clients, id) ? this.state.clients[id] : undefined
    return { client: client ? { id, enabled: client.enabled, mode: client.mode, preferences: client.preferences, lastError: client.lastError } : { id, enabled: false, mode: 'page', preferences: { completed: true, failed: true }, lastError: '' }, publicKey: this.state.keys.publicKey, recent: client?.enabled ? Object.values(this.state.recent) : [] }
  }
  // status 在相同状态队列内读取，五分钟边界使用时间戳而不是前端计时器。
  async status(id: string): Promise<unknown> { return this.transaction(() => this.publicStatus(id), false) }
  // events 只提供当前订阅未确认的页面模式事件，Push 模式不能产生第二条系统通知路径。
  async events(id: string): Promise<NotificationResult[]> {
    return this.transaction(() => {
      const client = this.state.clients[id]
      if (!client?.enabled || client.mode !== 'page') return []
      return Object.values(this.state.deliveries).filter((item) => item.clientId === id && item.epoch === client.epoch && !item.done).flatMap((item) => this.state.events[item.eventId] ? [{ ...this.state.events[item.eventId], language: client.language ?? 'en' }] : [])
    }, false)
  }
  // ack 只确认当前订阅的投递，一个端收到不能抑制另一端。
  async ack(id: string, ids: unknown): Promise<void> {
    const accepted = new Set(Array.isArray(ids) ? ids.filter((value) => typeof value === 'string') : [])
    await this.transaction(() => { for (const item of Object.values(this.state.deliveries)) if (item.clientId === id && accepted.has(item.eventId)) item.done = true })
  }
  // beginAttempt 留存新启动证据，覆盖“尚未显示活跃就立即失败”。
  async beginAttempt(threadId: string, attemptId: string): Promise<void> {
    await this.transaction(() => {
      const round = { threadId, turnId: 'request-' + attemptId }; this.pendingAttempts.set(attemptId, round)
      for (const client of Object.values(this.state.clients)) if (client.enabled) client.eligible[roundKey(threadId, round.turnId)] = round
    })
  }
  // endAttempt 清理已成功启动的请求资格，真正轮次由原生事件接管。
  async endAttempt(attemptId: string): Promise<void> {
    await this.transaction(() => { const round = this.pendingAttempts.get(attemptId); if (round) for (const client of Object.values(this.state.clients)) delete client.eligible[roundKey(round.threadId, round.turnId)]; this.pendingAttempts.delete(attemptId) })
  }
  // failAttempt 仅消费本次请求资格，不把线程过去的失败补发。
  async failAttempt(attemptId: string, error: unknown): Promise<void> {
    await this.transaction(async () => { const round = this.pendingAttempts.get(attemptId); if (round) await this.finish(round.threadId, round.turnId, 'failed', { message: error instanceof Error ? error.message : '' }); this.pendingAttempts.delete(attemptId) })
    void this.flush().catch(() => {})
  }
  // observe 只接受实时开始、终态和明确非重试错误；被动读到旧 failed 不建立资格。
  async observe(frame: { method: string; params: unknown }): Promise<void> {
    if (!['turn/started', 'turn/completed', 'error'].includes(frame.method)) return
    await this.transaction(async () => {
      const params = record(frame.params); const turn = record(params.turn)
      const threadId = text(params.threadId || params.thread_id || turn.threadId)
      const turnId = text(turn.id || params.turnId || params.turn_id)
      if (!threadId || !turnId || record(params.thread).ephemeral || turn.ephemeral) return
      const key = roundKey(threadId, turnId)
      if (frame.method === 'turn/started') {
        if (this.state.settled[key]) return
        for (const client of Object.values(this.state.clients)) if (client.enabled) {
          for (const [oldKey, old] of Object.entries(client.eligible)) if (old.threadId === threadId) { delete client.eligible[oldKey]; delete this.state.recoveries[oldKey] }
          client.eligible[key] = { threadId, turnId }
        }
        this.scheduleRecovery()
        this.state.recent[threadId] = { threadId, turnId, status: 'active', finishedAt: 0 }
      } else if (frame.method === 'turn/completed') {
        if (turn.status === 'completed' || turn.status === 'failed') await this.finish(threadId, turnId, turn.status, turn.error)
        else if (turn.status === 'interrupted') {
          for (const client of Object.values(this.state.clients)) delete client.eligible[key]
          this.state.settled[key] = Date.now(); if (this.state.recent[threadId]?.turnId === turnId) delete this.state.recent[threadId]
        }
      } else if (frame.method === 'error' && params.willRetry !== true) await this.finish(threadId, turnId, 'failed', params.error || { message: params.message })
    })
    void this.flush().catch(() => {})
  }
  // finish 只为仍有本轮资格的接收端创建事件，完成与失败都不能从历史重新入队。
  private async finish(threadId: string, turnId: string, kind: 'completed' | 'failed', error: unknown, recoveryConfirmed = false): Promise<void> {
    const key = roundKey(threadId, turnId)
    const eligible = Object.values(this.state.clients).filter((client) => client.enabled && client.eligible[key])
    if (!eligible.length || this.state.settled[key]) { delete this.state.recoveries[key]; return }
    // 与现有前端模型回退条件一致：短暂确认恢复，不对容量/流断开等一般失败延迟告警。
    const message = text(record(error).message).toLowerCase()
    const canRecover = ['not supported when using codex with a chatgpt account', 'model is not supported', 'requires a newer version of codex'].some((part) => message.includes(part))
    if (kind === 'failed' && canRecover && !recoveryConfirmed) {
      this.state.recoveries[key] ??= { threadId, turnId, until: Date.now() + 2000 }
      this.scheduleRecovery(); return
    }
    let thread: RecordValue = {}
    try { thread = record(record(await this.options.source.rpc('thread/read', { threadId, includeTurns: true })).thread) } catch { /* 终态已有身份，标题读取失败不应丢失该事件。 */ }
    if (thread.ephemeral) { for (const client of eligible) delete client.eligible[key]; delete this.state.recent[threadId]; return }
    if (kind === 'completed' && (await this.options.queued(threadId) || (Array.isArray(thread.turns) && thread.turns.some((value: unknown) => { const item = record(value); return item.status === 'inProgress' && item.id !== turnId })))) return
    delete this.state.recoveries[key]; this.scheduleRecovery()
    const now = Date.now()
    this.state.settled[key] = now
    if (kind === 'completed') this.state.recent[threadId] = { threadId, turnId, status: 'completed', finishedAt: now }
    else if (this.state.recent[threadId]?.turnId === turnId) delete this.state.recent[threadId]
    const targets = eligible.filter((client) => client.preferences[kind])
    for (const client of eligible) delete client.eligible[key]
    if (!targets.length) return
    const id = createHash('sha256').update(this.state.instanceId + ':' + key + ':' + kind).digest('hex')
    const name = text(thread.name || 'Codex conversation').replace(/[\u0000-\u001f\u007f]/gu, ' ').slice(0, 140)
    const event: NotificationResult = { id, kind, threadId, turnId, title: name, body: kind === 'completed' ? 'This turn has completed.' : terminalError(error), path: '/#/thread/' + encodeURIComponent(threadId), createdAt: now, expiresAt: now + (kind === 'completed' ? SUCCESS_TTL : FAILURE_TTL) }
    this.enqueue(event, targets)
  }
  // enqueue 将逻辑事件和每订阅投递分离；设备类别不参与选择或相互抑制。
  private enqueue(event: NotificationResult, targets: BrowserTarget[]): void {
    this.state.events[event.id] = event
    for (const client of targets) this.state.deliveries[client.id + ':' + event.id] ??= { clientId: client.id, eventId: event.id, epoch: client.epoch, attempts: 0, nextAt: Date.now(), done: false }
    for (const listener of this.listeners) queueMicrotask(listener)
  }
  // sync 发现当前活跃轮次并补查已接管结果；历史终态本身始终不能建立新资格。
  async sync(force = true): Promise<void> {
    if (this.disposed) return
    await this.transaction(async () => {
      const clients = Object.values(this.state.clients).filter((client) => client.enabled)
      const knownThreads = new Set(clients.flatMap((client) => Object.values(client.eligible).filter((round) => !round.turnId.startsWith('request-')).map((round) => round.threadId)))
      const skip = force ? new Set<string>() : new Set([...knownThreads].filter((id) => clients.every((client) => Object.values(client.eligible).some((round) => round.threadId === id))))
      const active = clients.length ? await this.activeSnapshot(skip) : { rounds: [], threadIds: new Set<string>() }
      const discovered = new Set<string>()
      for (const round of active.rounds) {
        const key = roundKey(round.threadId, round.turnId)
        if (this.state.settled[key]) continue
        discovered.add(key)
        for (const client of clients) {
          for (const [oldKey, old] of Object.entries(client.eligible)) if (old.threadId === round.threadId && oldKey !== key) { delete client.eligible[oldKey]; delete this.state.recoveries[oldKey] }
          client.eligible[key] = round
        }
        this.state.recent[round.threadId] = { ...round, status: 'active', finishedAt: 0 }
      }
      this.scheduleRecovery()
      for (const pending of Object.values(this.state.recoveries)) if (pending.until <= Date.now()) await this.finish(pending.threadId, pending.turnId, 'failed', { message: 'The requested model could not be used.' }, true)
      const rounds = new Map<string, ActiveRound>()
      for (const client of clients) for (const [key, value] of Object.entries(client.eligible)) if (!value.turnId.startsWith('request-')) rounds.set(key, value)
      const snapshots = new Map<string, RecordValue>()
      for (const [key, round] of rounds) {
        if (discovered.has(key) || (!force && active.threadIds.has(round.threadId))) continue
        let thread = snapshots.get(round.threadId)
        if (!thread) {
          try { thread = record(record(await this.options.source.rpc('thread/read', { threadId: round.threadId, includeTurns: true })).thread); snapshots.set(round.threadId, thread) } catch { continue }
        }
        if (thread.id !== round.threadId) continue
        const turn = (Array.isArray(thread.turns) ? thread.turns : []).map(record).find((item) => item.id === round.turnId)
        if (turn && (turn.status === 'completed' || turn.status === 'failed')) await this.finish(round.threadId, round.turnId, turn.status, turn.error)
      }
    })
    await this.flush()
  }
  // flush 在状态事务之外发送 Push；失败有界退避，失效订阅不会污染其他接收端。
  async flush(): Promise<void> {
    if (this.disposed) return
    if (this.flushTask) return this.flushTask
    const task = (async () => {
      await this.ready; await this.tail
      if (!Object.values(this.state.deliveries).some((delivery) => { const client = this.state.clients[delivery.clientId]; return !delivery.done && client?.enabled && client.mode === 'push' && delivery.nextAt <= Date.now() && delivery.attempts < 3 && this.state.events[delivery.eventId]?.expiresAt > Date.now() })) return
      const due = await this.transaction(() => Object.entries(this.state.deliveries).flatMap(([key, delivery]) => {
        const client = this.state.clients[delivery.clientId]; const event = this.state.events[delivery.eventId]
        if (delivery.done || !client?.enabled || client.mode !== 'push' || !client.subscription || client.epoch !== delivery.epoch || !event || event.expiresAt <= Date.now() || delivery.nextAt > Date.now() || delivery.attempts >= 3) return []
        delivery.attempts += 1; delivery.nextAt = Date.now() + 30000 * delivery.attempts
        return [{ key, delivery: { ...delivery }, client: structuredClone(client), event: { ...event } }]
      }))
      for (const item of due) {
        if (this.disposed) break
        await this.tail
        const liveClient = this.state.clients[item.delivery.clientId]
        if (!liveClient?.enabled || liveClient.mode !== 'push' || liveClient.epoch !== item.delivery.epoch) continue
        let error: unknown = null
        try {
          await webPush.sendNotification(item.client.subscription as any, JSON.stringify({ ...item.event, language: item.client.language ?? 'en' }), { TTL: Math.max(1, Math.ceil((item.event.expiresAt - Date.now()) / 1000)), urgency: item.event.kind === 'failed' ? 'high' : 'normal', timeout: 10000, vapidDetails: { subject: process.env.CODEXUI_PUSH_SUBJECT || 'https://github.com/friuns2/codex-mobile', publicKey: this.state.keys.publicKey, privateKey: this.state.keys.privateKey } })
        } catch (caught) { error = caught }
        await this.transaction(() => {
          const current = this.state.deliveries[item.key]; const client = this.state.clients[item.delivery.clientId]
          if (!current || !client || client.epoch !== item.delivery.epoch) return
          if (!error) { current.done = true; client.lastError = '' }
          else if ([404, 410].includes(record(error).statusCode)) {
            this.usePageFallback(client, 'Push subscription expired; using page notifications')
          } else {
            client.lastError = current.attempts >= 3 ? 'Push retries exhausted' : 'Push delivery failed'
            if (current.attempts >= 3) this.usePageFallback(client, 'Background Push failed; using page notifications')
          }
        })
      }
    })()
    this.flushTask = task
    try { await task } finally { if (this.flushTask === task) this.flushTask = null }
  }
  // usePageFallback 保留原事件与启用周期，只停用失效的后台通道，不重建历史结果。
  private usePageFallback(client: BrowserTarget, reason: string): void {
    client.mode = 'page'; delete client.subscription; client.lastError = reason
    for (const listener of this.listeners) queueMicrotask(listener)
  }
  // test 走当前订阅的真实投递模式，不把服务器接受消息冒充设备确认。
  async test(id: string): Promise<{ accepted: boolean; confirmed: false }> {
    let eventId = ''
    await this.transaction(() => {
      const client = this.state.clients[id]
      if (!client?.enabled) throw new Error('Notifications are not enabled')
      eventId = randomUUID(); const now = Date.now()
      this.enqueue({ id: eventId, kind: 'test', threadId: '', turnId: '', title: 'Codex notifications', body: 'This is a test notification. Device delivery needs confirmation.', path: '/#/', createdAt: now, expiresAt: now + SUCCESS_TTL }, [client])
    })
    await this.flush()
    return this.transaction(() => ({ accepted: this.state.clients[id]?.mode === 'page' || this.state.deliveries[id + ':' + eventId]?.done === true, confirmed: false as const }))
  }
  // scheduleRecovery 只为明确可能自动恢复的错误保留一个短时确认定时器。
  private scheduleRecovery(): void {
    clearTimeout(this.recoveryTimer)
    if (this.disposed || !this.state?.recoveries) return
    const pending = Object.values(this.state.recoveries)
    if (!pending.length) return
    this.recoveryTimer = setTimeout(() => { void this.sync().catch(() => {}) }, Math.max(0, Math.min(...pending.map((value) => value.until)) - Date.now()))
    this.recoveryTimer.unref?.()
  }
  // idle 等待同进程旧实例的写入和投递状态收尾，防止重建时覆盖去重文件。
  private async idle(): Promise<void> {
    await this.ready.catch(() => {})
    let previous: Promise<unknown>
    do { previous = this.tail; await previous.catch(() => {}); await this.flushTask?.catch(() => {}) } while (previous !== this.tail)
  }
  // subscribe 只广播“有状态更新”，不向页面泄露其他订阅内容。
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener) }
  // isDisposed 允许桥接实例重建时重新挂接监听，而不复用已关闭的通知服务。
  get isDisposed(): boolean { return this.disposed }
  // dispose 只释放本服务的定时器和监听，不修改或中断任何真实对话。
  dispose(): void {
    this.disposed = true; clearInterval(this.timer); clearTimeout(this.recoveryTimer); this.unsubscribe(); this.listeners.clear()
    void this.idle().then(() => { if (TurnNotificationService.instances.get(this.options.statePath) === this) TurnNotificationService.instances.delete(this.options.statePath) }).catch(() => {})
  }
}

import { createServer, type Server } from 'node:http'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCodexBridgeMiddleware } from './codexAppServerBridge'

type Frame = { method: string; params: Record<string, unknown> }
type Turn = { id: string; status: string; error: unknown; items: unknown[] }
type Thread = { id: string; name: string; ephemeral?: boolean; status: { type: string }; turns: Turn[] }
const originalHome = process.env.CODEX_HOME
const scope = globalThis as unknown as Record<string, unknown>
const push = vi.hoisted(() => ({ send: vi.fn().mockResolvedValue({ statusCode: 201 }), keys: { publicKey: 'test-public-key', privateKey: 'test-private-key' } }))
vi.mock('web-push', () => ({ default: { generateVAPIDKeys: () => push.keys, sendNotification: push.send } }))
let server: Server
let bridge: ReturnType<typeof createCodexBridgeMiddleware>
let base = ''
let home = ''
let now = 1800000000000
let listeners: Set<(frame: Frame) => void>
let threads: Map<string, Thread>
let nextFailure = ''

// sampleThread 使用原生 thread/read 的层级，不把旧错误当作当前轮次。
function sampleThread(id: string, status = 'inProgress', turnId = 'turn-1'): Thread {
  return { id, name: 'MR !410 · Client credential renewal', status: { type: status === 'inProgress' ? 'active' : 'idle' }, turns: [{ id: turnId, status, error: status === 'failed' ? { message: 'Selected model is at capacity. Please try a different model.', codexErrorInfo: 'serverOverloaded' } : null, items: [{ type: 'userMessage', content: [{ type: 'text', text: 'Continue validation' }] }] }] }
}
// request 只访问隔离 HTTP 处理器，不启动真实 app-server 或模型。
async function request(path: string, method = 'GET', body?: unknown) {
  const response = await fetch(base + '/codex-api/notifications/' + path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
  const text = await response.text()
  let data: any = null
  try { data = JSON.parse(text) } catch { /* 旧实现的 404 不是契约自身的解析错误。 */ }
  return { status: response.status, data }
}
// enable 明确订阅身份与偏好，授权不等于回放历史结果。
async function enable(clientId = 'browser-one', extra: Record<string, unknown> = {}) {
  const result = await request('subscription', 'PUT', { clientId, enabled: true, mode: 'page', preferences: { completed: true, failed: true }, ...extra })
  expect(result.status).toBe(200)
  return result.data
}
async function events(clientId = 'browser-one') {
  const result = await request('events?clientId=' + clientId)
  expect(result.status).toBe(200)
  return result.data.events as Array<Record<string, any>>
}
// emit 同步更新原生快照再广播，允许补查与实时通知重复到达。
function emit(threadId: string, turnId: string, status: string, extra: Record<string, unknown> = {}) {
  const current = threads.get(threadId) ?? sampleThread(threadId, status, turnId)
  const turn = { ...sampleThread(threadId, status, turnId).turns[0], ...extra }
  const existing = current.turns.findIndex((value) => value.id === turnId)
  if (existing < 0) current.turns.push(turn)
  else current.turns[existing] = turn
  current.status = { type: status === 'inProgress' ? 'active' : 'idle' }
  threads.set(threadId, current)
  const frame = { method: status === 'inProgress' ? 'turn/started' : 'turn/completed', params: { threadId, turn } }
  for (const listener of listeners) listener(frame)
}
// openBridge 为共享桥接状态注入真实协议替身，不触及生产服务。
async function openBridge() {
  listeners = new Set()
  const appServer = {
    onNotification: (listener: (frame: Frame) => void) => { listeners.add(listener); return () => listeners.delete(listener) },
    rpc: vi.fn(async (method: string, params: any) => {
      if (method === 'thread/list') return { data: [...threads.values()].map(({ turns, ...thread }) => thread), nextCursor: null }
      if (method === 'thread/read') return { thread: structuredClone(threads.get(params.threadId)) }
      if (method === 'turn/start') {
        if (nextFailure) { const error = nextFailure; nextFailure = ''; throw new Error(error) }
        const turn = sampleThread(params.threadId).turns[0]; emit(params.threadId, turn.id, 'inProgress'); return { turn }
      }
      return {}
    }),
    dispose: vi.fn(), storeThreadReadSnapshot: vi.fn(), getStreamEvents: () => [], getLastThreadReadSnapshot: () => null,
  }
  scope.__codexRemoteSharedBridge__ = { version: 'experimental-api-v2', appServer, terminalManager: { dispose() {}, subscribe: () => () => {} }, methodCatalog: {}, telegramBridge: { stop() {} }, backendQueueProcessor: { dispose() {}, scheduleThreadQueueDrain() {} } }
  bridge = createCodexBridgeMiddleware()
  server = createServer((req, res) => { void bridge(req, res, () => { res.statusCode = 404; res.end('Not found') }) })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = 'http://127.0.0.1:' + (server.address() as { port: number }).port
}
async function closeBridge() {
  bridge?.dispose()
  if (server) { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())) }
  delete scope.__codexRemoteSharedBridge__
}
beforeEach(async () => {
  await mkdir('output/thread-notifications/contracts', { recursive: true })
  home = await mkdtemp(join(process.cwd(), 'output/thread-notifications/contracts/home-'))
  process.env.CODEX_HOME = home
  now = 1800000000000; threads = new Map(); nextFailure = ''; push.send.mockReset().mockResolvedValue({ statusCode: 201 })
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  await openBridge()
})
afterEach(async () => { await closeBridge(); if (originalHome === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = originalHome; vi.restoreAllMocks() })

describe('turn notification HTTP contracts', () => {
  it('TN-A01 ignores all historical failed and completed turns on enable and sync', async () => {
    threads.set('old-error', sampleThread('old-error', 'failed'))
    threads.set('old-success', sampleThread('old-success', 'completed'))
    await enable()
    await request('sync', 'POST', { clientId: 'browser-one' })
    expect(await events()).toEqual([])
    expect(push.send).not.toHaveBeenCalled()
  })
  it('TN-A02 adopts only the running turn in a thread containing older failures', async () => {
    const thread = sampleThread('current'); thread.turns.unshift(sampleThread('current', 'failed', 'old-turn').turns[0]); threads.set('current', thread)
    await enable(); emit('current', 'turn-1', 'completed')
    expect((await events()).map((event) => event.turnId)).toEqual(['turn-1'])
  })
  it('TN-A03 automatically tracks a new thread without opening its page', async () => {
    await enable(); emit('new-thread', 'new-turn', 'inProgress'); emit('new-thread', 'new-turn', 'completed')
    expect(await events()).toMatchObject([{ threadId: 'new-thread', turnId: 'new-turn', kind: 'completed' }])
  })
  it('TN-A05 never replays a notified failure after sync and server reconstruction', async () => {
    threads.set('current', sampleThread('current')); await enable(); emit('current', 'turn-1', 'failed')
    const first = await events(); expect(first).toHaveLength(1)
    expect((await request('ack', 'POST', { clientId: 'browser-one', eventIds: [first[0].id] })).status).toBe(200)
    await closeBridge(); await openBridge(); await request('sync', 'POST', { clientId: 'browser-one' })
    expect(await events()).toEqual([]); expect(push.send).not.toHaveBeenCalled()
  })
  it('TN-A06 removes successful activity at five minutes without a second completion', async () => {
    threads.set('current', sampleThread('current')); await enable(); emit('current', 'turn-1', 'completed')
    const first = await events(); expect(first).toHaveLength(1)
    now += 299999
    expect((await request('status?clientId=browser-one')).data.recent).toHaveLength(1)
    now += 1
    expect((await request('status?clientId=browser-one')).data.recent).toEqual([])
    expect((await events()).map((event) => event.id)).toEqual([first[0].id])
  })
  it('TN-A04 captures a proven fresh startup failure before an active frame', async () => {
    threads.set('current', sampleThread('current', 'completed', 'old-turn')); await enable()
    nextFailure = 'Selected model is at capacity. Please try a different model.'
    const response = await fetch(base + '/codex-api/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ method: 'turn/start', params: { threadId: 'current', input: [{ type: 'text', text: 'Continue' }] } }) })
    expect(response.status).toBe(502)
    const result = await events(); expect(result).toHaveLength(1); expect(result[0].kind).toBe('failed'); expect(result[0].turnId).not.toBe('old-turn')
  })
  it('TN-A07 readopts a later turn after the recent-activity period expires', async () => {
    threads.set('current', sampleThread('current')); await enable(); emit('current', 'turn-1', 'completed'); await events()
    now += 300001; emit('current', 'turn-2', 'inProgress'); emit('current', 'turn-2', 'completed')
    expect((await events()).map((event) => event.turnId)).toEqual(['turn-1', 'turn-2'])
  })
  it('TN-A08 collapses error frames, final frames and repeated reconciliation', async () => {
    threads.set('current', sampleThread('current')); await enable()
    for (const listener of listeners) listener({ method: 'error', params: { threadId: 'current', turnId: 'turn-1', willRetry: false, error: { message: 'stream disconnected before completion: response protection is unavailable' } } })
    emit('current', 'turn-1', 'failed'); emit('current', 'turn-1', 'failed')
    await request('sync', 'POST', { clientId: 'browser-one' })
    expect(await events()).toHaveLength(1)
  })
  it('TN-A09 never gives a newly enabled browser an earlier terminal event', async () => {
    threads.set('current', sampleThread('current')); await enable(); emit('current', 'turn-1', 'failed'); expect(await events()).toHaveLength(1)
    await enable('browser-two'); expect(await events('browser-two')).toEqual([])
  })
  it('TN-A10 does not backfill results from a disabled interval', async () => {
    threads.set('current', sampleThread('current')); await enable()
    expect((await request('subscription', 'PUT', { clientId: 'browser-one', enabled: false })).status).toBe(200)
    emit('current', 'turn-1', 'failed'); await enable()
    expect(await events()).toEqual([])
  })
  it('TN-A11 does not create an error monitor from an untracked historical frame', async () => {
    threads.set('old', sampleThread('old', 'failed')); await enable(); emit('old', 'turn-1', 'failed')
    now += 3600000; await request('sync', 'POST', { clientId: 'browser-one' })
    expect(await events()).toEqual([])
    expect((await request('status?clientId=browser-one')).data.recent).toEqual([])
  })
  it('TN-A13 ignores interrupted rounds, retrying errors and internal ephemeral work', async () => {
    threads.set('current', sampleThread('current')); await enable()
    for (const listener of listeners) listener({ method: 'error', params: { threadId: 'current', turnId: 'turn-1', willRetry: true, error: { message: 'Retrying response' } } })
    expect(await events()).toEqual([]); emit('current', 'turn-1', 'interrupted')
    const internal = sampleThread('ephemeral'); internal.ephemeral = true; threads.set('ephemeral', internal)
    for (const listener of listeners) listener({ method: 'turn/started', params: { threadId: 'ephemeral', thread: { ephemeral: true }, turn: internal.turns[0] } })
    emit('ephemeral', 'turn-1', 'completed'); expect(await events()).toEqual([])
  })
  it('TN-A14 keeps one delivery per browser subscription without device arbitration', async () => {
    threads.set('current', sampleThread('current')); await enable(); await enable('browser-two'); await enable('browser-one')
    emit('current', 'turn-1', 'completed')
    const one = await events(); const two = await events('browser-two')
    expect(one).toHaveLength(1); expect(two).toHaveLength(1); expect(one[0].id).toBe(two[0].id)
    await request('ack', 'POST', { clientId: 'browser-one', eventIds: [one[0].id] })
    expect(await events()).toEqual([]); expect(await events('browser-two')).toHaveLength(1)
  })
  it('TN-A19 disabling one browser leaves another eligible browser untouched', async () => {
    threads.set('current', sampleThread('current')); await enable(); await enable('browser-two')
    await request('subscription', 'PUT', { clientId: 'browser-one', enabled: false })
    emit('current', 'turn-1', 'failed'); expect(await events()).toEqual([]); expect(await events('browser-two')).toHaveLength(1)
  })
  it('TN-A20 expires notifications without regenerating them from terminal history', async () => {
    threads.set('current', sampleThread('current')); await enable(); emit('current', 'turn-1', 'completed'); expect(await events()).toHaveLength(1)
    now += 600001; await request('sync', 'POST', { clientId: 'browser-one' }); expect(await events()).toEqual([])
    emit('current', 'turn-1', 'completed'); expect(await events()).toEqual([])
  })
  it('honors per-kind preferences while still maintaining recent activity', async () => {
    threads.set('current', sampleThread('current')); await enable('browser-one', { preferences: { completed: false, failed: true } })
    emit('current', 'turn-1', 'completed'); expect(await events()).toEqual([])
    emit('current', 'turn-2', 'inProgress'); emit('current', 'turn-2', 'failed'); expect(await events()).toMatchObject([{ kind: 'failed' }])
  })
  it('does not expose full errors or private subscription keys in the public status', async () => {
    threads.set('current', sampleThread('current')); await enable()
    emit('current', 'turn-1', 'failed', { error: { message: 'stream disconnected: access_token=private-value' } })
    const result = await events(); expect(JSON.stringify(result)).not.toContain('private-value')
    const status = await request('status?clientId=browser-one'); expect(JSON.stringify(status.data)).not.toContain('test-private-key')
  })
  it('rejects malformed browser identities and unsafe push endpoints before registering', async () => {
    const result = await request('subscription', 'PUT', { clientId: '', enabled: true, mode: 'push', subscription: { endpoint: 'http://127.0.0.1/metadata', keys: { auth: 'bad', p256dh: 'bad' } } })
    expect(result.status).toBe(400); expect(push.send).not.toHaveBeenCalled()
  })
  it('TN-A12 waits for the queued continuation rather than reporting a middle turn', async () => {
    threads.set('current', sampleThread('current')); await enable()
    await writeFile(join(home, '.codex-global-state.json'), JSON.stringify({ 'thread-queue-state': { current: [{ id: 'queued-1', text: 'Continue', imageUrls: [], skills: [], fileAttachments: [], collaborationMode: 'default' }] } }))
    emit('current', 'turn-1', 'completed'); expect(await events()).toEqual([])
    await writeFile(join(home, '.codex-global-state.json'), '{}')
    emit('current', 'turn-2', 'inProgress'); emit('current', 'turn-2', 'completed')
    expect((await events()).map((event) => event.turnId)).toEqual(['turn-2'])
  })
  it('TN-A15 sends through Push only for a Push-enabled browser', async () => {
    threads.set('current', sampleThread('current'))
    const subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/test-endpoint', keys: { auth: Buffer.alloc(16, 7).toString('base64url'), p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 9)]).toString('base64url') } }
    await enable('push-browser', { mode: 'push', subscription })
    emit('current', 'turn-1', 'completed')
    await request('sync', 'POST', { clientId: 'push-browser' })
    expect(await events('push-browser')).toEqual([])
    expect(push.send).toHaveBeenCalledTimes(1)
    expect(JSON.parse(push.send.mock.calls[0][1])).toMatchObject({ kind: 'completed', threadId: 'current', turnId: 'turn-1' })
    expect(push.send.mock.calls[0][2].TTL).toBeLessThanOrEqual(600)
    emit('current', 'turn-1', 'completed'); await request('sync', 'POST', { clientId: 'push-browser' })
    expect(push.send).toHaveBeenCalledTimes(1)
  })
  it('uses independent Push delivery keys for two browser subscriptions', async () => {
    threads.set('current', sampleThread('current'))
    for (const clientId of ['push-browser-one', 'push-browser-two']) await enable(clientId, { mode: 'push', subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/' + clientId, keys: { auth: Buffer.alloc(16, 7).toString('base64url'), p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 9)]).toString('base64url') } } })
    emit('current', 'turn-1', 'failed'); await request('sync', 'POST', { clientId: 'push-browser-one' })
    expect(push.send).toHaveBeenCalledTimes(2)
    expect(new Set(push.send.mock.calls.map((call) => call[0].endpoint)).size).toBe(2)
  })
  it('retries a temporary Push failure without creating another result event', async () => {
    threads.set('current', sampleThread('current'))
    await enable('push-browser', { mode: 'push', subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/retry-test', keys: { auth: Buffer.alloc(16, 7).toString('base64url'), p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 9)]).toString('base64url') } } })
    push.send.mockRejectedValueOnce(Object.assign(new Error('Push service unavailable'), { statusCode: 503 }))
    emit('current', 'turn-1', 'failed'); await request('sync', 'POST', { clientId: 'push-browser' })
    expect(push.send).toHaveBeenCalledTimes(1)
    now += 30000; await request('sync', 'POST', { clientId: 'push-browser' })
    expect(push.send).toHaveBeenCalledTimes(2)
    expect(JSON.parse(push.send.mock.calls[0][1]).id).toBe(JSON.parse(push.send.mock.calls[1][1]).id)
    await request('sync', 'POST', { clientId: 'push-browser' }); expect(push.send).toHaveBeenCalledTimes(2)
  })
  it('falls back to page notifications for an expired Push target without poisoning another subscription', async () => {
    threads.set('current', sampleThread('current'))
    await enable('push-browser', { mode: 'push', subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/gone-test', keys: { auth: Buffer.alloc(16, 7).toString('base64url'), p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 9)]).toString('base64url') } } })
    await enable(); push.send.mockRejectedValueOnce(Object.assign(new Error('Subscription expired'), { statusCode: 410 }))
    emit('current', 'turn-1', 'failed'); await request('sync', 'POST', { clientId: 'push-browser' })
    expect((await request('status?clientId=push-browser')).data.client).toMatchObject({ enabled: true, mode: 'page' })
    expect(await events('push-browser')).toMatchObject([{ kind: 'failed', threadId: 'current' }])
    expect(await events()).toHaveLength(1)
  })
  it('TN-A18 tests the server Push chain without inventing a thread result or delivery receipt', async () => {
    await enable('push-browser', { mode: 'push', subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/test-message', keys: { auth: Buffer.alloc(16, 7).toString('base64url'), p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 9)]).toString('base64url') } } })
    const response = await request('test', 'POST', { clientId: 'push-browser' })
    expect(response.status).toBe(200); expect(response.data).toMatchObject({ accepted: true, confirmed: false })
    expect(push.send).toHaveBeenCalledTimes(1)
    expect(JSON.parse(push.send.mock.calls[0][1]).kind).toBe('test')
    expect((await request('status?clientId=push-browser')).data.recent).toEqual([])
  })
  it('preserves the page-notification minimum when background Push retries are exhausted', async () => {
    threads.set('current', sampleThread('current'))
    await enable('push-browser', { mode: 'push', subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/exhaust-test', keys: { auth: Buffer.alloc(16, 7).toString('base64url'), p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 9)]).toString('base64url') } } })
    push.send.mockRejectedValue(Object.assign(new Error('Push service unavailable'), { statusCode: 503 }))
    emit('current', 'turn-1', 'failed'); await request('sync', 'POST', { clientId: 'push-browser' })
    now += 30000; await request('sync', 'POST', { clientId: 'push-browser' })
    now += 60000; await request('sync', 'POST', { clientId: 'push-browser' })
    expect(push.send).toHaveBeenCalledTimes(3)
    expect((await request('status?clientId=push-browser')).data.client).toMatchObject({ enabled: true, mode: 'page' })
    const pending = await events('push-browser'); expect(pending).toHaveLength(1)
    expect(pending[0].id).toBe(JSON.parse(push.send.mock.calls[0][1]).id)
    await request('ack', 'POST', { clientId: 'push-browser', eventIds: [pending[0].id] })
    await request('sync', 'POST', { clientId: 'push-browser' }); expect(await events('push-browser')).toEqual([])
  })
})

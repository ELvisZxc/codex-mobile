import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TurnNotificationService } from './turnNotifications'
const mocks = vi.hoisted(() => ({ send: vi.fn().mockResolvedValue({ statusCode: 201 }) }))
vi.mock('web-push', () => ({ default: { generateVAPIDKeys: () => ({ publicKey: 'public-key', privateKey: 'private-key' }), sendNotification: mocks.send } }))
vi.mock('node:fs/promises', async (original) => { const actual = await original<typeof import('node:fs/promises')>(); return { ...actual, writeFile: vi.fn(actual.writeFile) } })
let now = 1800000000000
let directory = ''
let running: TurnNotificationService[] = []
const target = { endpoint: 'https://fcm.googleapis.com/fcm/send/shared-browser', keys: { auth: Buffer.alloc(16, 7).toString('base64url'), p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 9)]).toString('base64url') } }
// fixture 通过真实状态文件和可控原生快照验证恢复，不用永久内存掩盖重启。
function fixture() {
  const listeners = new Set<(frame: any) => void>()
  const thread: any = { id: 'thread-one', name: 'MR !410', status: { type: 'active' }, turns: [{ id: 'round-one', status: 'inProgress', error: null, items: [{ type: 'userMessage', content: [] }] }] }
  const rpc = vi.fn(async (method: string) => method === 'thread/list' ? { data: [{ id: thread.id, status: thread.status, updatedAt: thread.updatedAt }], nextCursor: null } : { thread: structuredClone(thread) })
  const options = { statePath: join(directory, 'notifications.json'), source: { rpc, onNotification: (listener: (frame: any) => void) => { listeners.add(listener); return () => listeners.delete(listener) } }, queued: async () => false }
  const create = () => { const service = new TurnNotificationService(options); running.push(service); return service }
  const emit = (status: string, id = 'round-one', message = '') => {
    thread.status = { type: status === 'inProgress' ? 'active' : 'idle' }
    const turn = { id, status, error: message ? { message } : null, items: [] }
    const existing = thread.turns.findIndex((item: any) => item.id === id)
    if (existing < 0) thread.turns.push(turn); else thread.turns[existing] = turn
    for (const listener of listeners) listener({ method: status === 'inProgress' ? 'turn/started' : 'turn/completed', params: { threadId: thread.id, turn } })
  }
  return { options, create, thread, rpc, emit, listeners }
}
beforeEach(async () => { await mkdir('output/thread-notifications/recovery', { recursive: true }); directory = await mkdtemp(join(process.cwd(), 'output/thread-notifications/recovery/home-')); now = 1800000000000; vi.spyOn(Date, 'now').mockImplementation(() => now); mocks.send.mockReset().mockResolvedValue({ statusCode: 201 }) })
afterEach(() => { for (const service of running) service.dispose(); running = []; vi.restoreAllMocks() })

describe('notification recovery and performance regressions', () => {
  it('does not persist or query history for one thousand model delta frames', async () => {
    const f = fixture(); const service = f.create(); await service.setSubscription({ clientId: 'browser-one', enabled: true, mode: 'page' }); await service.sync(); await service.status('browser-one')
    const before = vi.mocked(writeFile).mock.calls.length; f.rpc.mockClear()
    for (let index = 0; index < 1000; index += 1) for (const listener of f.listeners) listener({ method: 'item/agentMessage/delta', params: { threadId: 'thread-one', delta: 'x' } })
    await service.status('browser-one')
    expect(vi.mocked(writeFile).mock.calls.length).toBe(before); expect(f.rpc).not.toHaveBeenCalled()
  })
  it('uses lightweight listing rather than full active history for periodic reconciliation', async () => {
    const f = fixture(); f.thread.updatedAt = 1; const service = f.create(); await service.setSubscription({ clientId: 'browser-one', enabled: true, mode: 'page' }); await service.sync(); f.rpc.mockClear()
    await service.sync(false)
    expect(f.rpc.mock.calls.filter((call) => call[0] === 'thread/read')).toHaveLength(0)
    expect(f.rpc.mock.calls.filter((call) => call[0] === 'thread/list')).toHaveLength(1)
  })
  it('discovers a newly active thread on reconciliation when its started frame was missed', async () => {
    const f = fixture(); f.thread.status = { type: 'idle' }; f.thread.turns[0].status = 'completed'
    const service = f.create(); await service.setSubscription({ clientId: 'browser-one', enabled: true, mode: 'page' })
    await service.sync()
    // 模拟开始事件漏收：只有原生列表与快照显示新轮次正在运行。
    f.thread.status = { type: 'active' }; f.thread.turns.push({ id: 'round-two', status: 'inProgress', error: null, items: [] })
    await service.sync(false)
    expect((await service.status('browser-one') as any).recent).toMatchObject([{ turnId: 'round-two', status: 'active' }])
    f.thread.status = { type: 'idle' }; f.thread.turns[1].status = 'failed'; f.thread.turns[1].error = { message: 'Selected model is at capacity.' }
    await service.sync(false)
    expect(await service.events('browser-one')).toMatchObject([{ kind: 'failed', turnId: 'round-two' }])
    await service.sync(false)
    expect(await service.events('browser-one')).toHaveLength(1)
  })
  it('adopts current activity after reconstruction without replaying older terminal rounds', async () => {
    const f = fixture(); f.thread.status = { type: 'idle' }; f.thread.turns[0].status = 'failed'; f.thread.turns[0].error = { message: 'Old failure' }
    const first = f.create(); await first.setSubscription({ clientId: 'browser-one', enabled: true, mode: 'page' }); first.dispose()
    f.thread.status = { type: 'active' }; f.thread.turns.push({ id: 'round-two', status: 'inProgress', error: null, items: [] })
    const second = f.create(); await second.sync()
    expect(await second.events('browser-one')).toEqual([])
    expect((await second.status('browser-one') as any).recent).toMatchObject([{ turnId: 'round-two', status: 'active' }])
    f.emit('completed', 'round-two'); await second.sync()
    expect(await second.events('browser-one')).toMatchObject([{ kind: 'completed', turnId: 'round-two' }])
  })
  it('rediscovers an active thread when its listed revision changes without a started frame', async () => {
    const f = fixture(); f.thread.updatedAt = 1
    const service = f.create(); await service.setSubscription({ clientId: 'browser-one', enabled: true, mode: 'page' }); await service.sync()
    f.thread.turns[0].status = 'completed'; f.thread.updatedAt = 2
    f.thread.turns.push({ id: 'round-two', status: 'inProgress', error: null, items: [] })
    await service.sync(false)
    expect((await service.status('browser-one') as any).recent).toMatchObject([{ turnId: 'round-two', status: 'active' }])
    expect(await service.events('browser-one')).toEqual([])
    f.emit('completed', 'round-two'); await service.sync()
    expect(await service.events('browser-one')).toMatchObject([{ kind: 'completed', turnId: 'round-two' }])
  })
  it('transfers an existing Push endpoint instead of creating duplicate targets for one browser', async () => {
    const f = fixture(); const service = f.create()
    await service.setSubscription({ clientId: 'browser-old', enabled: true, mode: 'push', subscription: target })
    await service.setSubscription({ clientId: 'browser-new', enabled: true, mode: 'push', subscription: target })
    f.emit('completed'); await service.sync()
    expect(mocks.send).toHaveBeenCalledTimes(1)
  })
  it('recovers a previously adopted active round that ended while the service was unavailable', async () => {
    const f = fixture(); const first = f.create(); await first.setSubscription({ clientId: 'browser-one', enabled: true, mode: 'page' }); first.dispose()
    f.thread.status = { type: 'idle' }; f.thread.turns[0].status = 'failed'; f.thread.turns[0].error = { message: 'stream disconnected before completion: response protection is unavailable' }
    const second = f.create(); await second.sync()
    expect(await second.events('browser-one')).toMatchObject([{ kind: 'failed', turnId: 'round-one' }])
  })
  it('waits for an existing model fallback instead of prematurely notifying a recovered failure', async () => {
    const f = fixture(); const service = f.create(); await service.setSubscription({ clientId: 'browser-one', enabled: true, mode: 'page' })
    f.emit('failed', 'round-one', 'The model is not supported when using Codex with a ChatGPT account')
    expect(await service.events('browser-one')).toEqual([])
    f.emit('inProgress', 'round-two'); f.emit('completed', 'round-two'); now += 2500; await service.sync()
    expect(await service.events('browser-one')).toMatchObject([{ kind: 'completed', turnId: 'round-two' }])
  })
  it('eventually reports a recoverable-model error when no fallback actually starts', async () => {
    const f = fixture(); const service = f.create(); await service.setSubscription({ clientId: 'browser-one', enabled: true, mode: 'page' })
    f.emit('failed', 'round-one', 'The model is not supported')
    expect(await service.events('browser-one')).toEqual([])
    now += 2500; await service.sync(); expect(await service.events('browser-one')).toMatchObject([{ kind: 'failed', turnId: 'round-one' }])
  })
  it('fails closed on corrupted deduplication state without overwriting it', async () => {
    const f = fixture(); await writeFile(f.options.statePath, '{invalid-json')
    const service = f.create(); await expect(service.status('browser-one')).rejects.toThrow()
    expect(await readFile(f.options.statePath, 'utf8')).toBe('{invalid-json')
  })
  it('preserves category choices while notifications are disabled and enabled again', async () => {
    const f = fixture(); const service = f.create()
    await service.setSubscription({ clientId: 'browser-one', enabled: true, mode: 'page', preferences: { completed: false, failed: true } })
    const disabled: any = await service.setSubscription({ clientId: 'browser-one', enabled: false })
    expect(disabled.client.preferences).toEqual({ completed: false, failed: true })
  })
  it('never uses an unsummarized user prompt as a lock-screen notification title', async () => {
    const f = fixture(); f.thread.name = ''; f.thread.preview = 'Use Authorization: Bearer private-test-token to run the command'
    const service = f.create(); await service.setSubscription({ clientId: 'browser-one', enabled: true, mode: 'page' }); f.emit('completed')
    const results = await service.events('browser-one'); expect(results).toHaveLength(1)
    expect(JSON.stringify(results)).not.toContain('private-test-token')
    expect(results[0].title).toBe('Codex conversation')
  })
  it('keeps a valid long Push endpoint intact rather than silently truncating it', async () => {
    const f = fixture(); const service = f.create(); const endpoint = 'https://fcm.googleapis.com/fcm/send/' + 'a'.repeat(600)
    await service.setSubscription({ clientId: 'browser-one', enabled: true, mode: 'push', subscription: { ...target, endpoint } }); f.emit('completed'); await service.sync()
    expect(mocks.send).toHaveBeenCalledTimes(1); expect(mocks.send.mock.calls[0][0].endpoint).toBe(endpoint)
  })
  it('suppresses a recovered startup failure when a real fallback round begins', async () => {
    const f = fixture(); f.thread.status = { type: 'idle' }; f.thread.turns[0].status = 'completed'
    const service = f.create(); await service.setSubscription({ clientId: 'browser-one', enabled: true, mode: 'page' })
    await service.beginAttempt('thread-one', 'attempt-one'); await service.failAttempt('attempt-one', new Error('The model is not supported'))
    expect(await service.events('browser-one')).toEqual([])
    f.emit('inProgress', 'round-two'); f.emit('completed', 'round-two'); now += 2500; await service.sync()
    expect(await service.events('browser-one')).toMatchObject([{ kind: 'completed', turnId: 'round-two' }])
  })
  it('rejects reserved object identities before registering a browser target', async () => {
    const f = fixture(); const service = f.create()
    for (const clientId of ['__proto__', 'constructor', 'prototype']) await expect(service.setSubscription({ clientId, enabled: true, mode: 'page' })).rejects.toThrow('Invalid notification client identity')
    expect((await service.status('__proto__') as any).client.enabled).toBe(false)
  })
})

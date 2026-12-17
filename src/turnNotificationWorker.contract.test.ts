import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { createContext, runInContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

const origin = 'https://notifications.example.test'
const event = { id: 'result-one', kind: 'completed', threadId: 'thread-one', turnId: 'turn-one', title: 'MR !410 · Client renewal', body: 'This turn has completed.', path: '/#/thread/thread-one', createdAt: 1800000000000, expiresAt: 1800000600000 }
// memoryDatabase 仅模拟 IndexedDB 请求与事务协议，保留跨 worker 重建的数据。
function memoryDatabase(records = new Map<string, unknown>()) {
  const database = {
    objectStoreNames: { contains: () => true }, close() {}, createObjectStore() {},
    transaction() {
      const tx: any = { error: null, oncomplete: null, onerror: null }
      const result = (value: unknown) => { const req: any = { result: value, error: null }; queueMicrotask(() => req.onsuccess?.({ target: req })); return req }
      tx.objectStore = () => ({
        get: (key: string) => result(records.get(key)),
        put: (value: any, key?: string) => { records.set(key ?? value.id, value); queueMicrotask(() => tx.oncomplete?.()); return result(key ?? value.id) },
        delete: (key: string) => { records.delete(key); queueMicrotask(() => tx.oncomplete?.()); return result(undefined) },
        getAll: () => result([...records.values()]),
      })
      return tx
    },
  }
  return { open: () => { const req: any = { result: database }; queueMicrotask(() => req.onsuccess?.({ target: req })); return req } }
}
// workerFixture 执行实际 Service Worker 源码；旧版本没有通知行为时断言正常失败。
function workerFixture(records = new Map<string, unknown>()) {
  const listeners = new Map<string, Array<(value: any) => void>>()
  const shown = vi.fn().mockResolvedValue(undefined)
  const opened = vi.fn().mockResolvedValue(undefined)
  const page: any = { url: origin + '/#/thread/other', focus: vi.fn(), navigate: vi.fn() }
  page.focus.mockResolvedValue(page); page.navigate.mockResolvedValue(page)
  const request = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ events: [] }) })
  const self: any = { location: { origin }, skipWaiting() {}, registration: { showNotification: shown, getNotifications: async () => [] }, clients: { claim() {}, matchAll: async () => [page], openWindow: opened }, addEventListener: (name: string, fn: (value: any) => void) => listeners.set(name, [...(listeners.get(name) ?? []), fn]) }
  const context: any = createContext({ self, URL, console, Promise, Map, Set, Date: class extends Date { static now() { return 1800000000000 } }, indexedDB: memoryDatabase(records), fetch: request, queueMicrotask, setTimeout, clearTimeout })
  context.importScripts = (path: string) => { const file = resolve('public', path.replace(/^\//, '')); if (existsSync(file)) runInContext(readFileSync(file, 'utf8'), context) }
  runInContext(readFileSync(resolve('public/sw.js'), 'utf8'), context)
  async function dispatch(name: string, props: Record<string, unknown>) {
    const waiting: Promise<unknown>[] = []
    for (const listener of listeners.get(name) ?? []) listener({ ...props, waitUntil: (value: Promise<unknown>) => waiting.push(value) })
    await Promise.all(waiting)
  }
  return { shown, opened, page, request, dispatch, records }
}

describe('turn notification worker contracts', () => {
  it('TN-A16 displays a browser system notification rather than only a page toast', async () => {
    const f = workerFixture(); await f.dispatch('message', { data: { type: 'codex-notifications:deliver', event } })
    expect(f.shown).toHaveBeenCalledExactlyOnceWith(event.title, expect.objectContaining({ tag: event.id, body: event.body, data: expect.objectContaining({ path: event.path }) }))
  })
  it('TN-A15 uses the same renderer for background Push', async () => {
    const f = workerFixture(); await f.dispatch('push', { data: { json: () => event } })
    expect(f.shown).toHaveBeenCalledTimes(1)
  })
  it('TN-A14 deduplicates simultaneous tabs and repeated Push by stable event identity', async () => {
    const f = workerFixture()
    await Promise.all([f.dispatch('message', { data: { type: 'codex-notifications:deliver', event } }), f.dispatch('push', { data: { json: () => event } })])
    expect(f.shown).toHaveBeenCalledTimes(1)
  })
  it('TN-A05 retains display deduplication across worker reconstruction', async () => {
    const records = new Map<string, unknown>()
    const a = workerFixture(records); await a.dispatch('push', { data: { json: () => event } }); expect(a.shown).toHaveBeenCalledTimes(1)
    const b = workerFixture(records); await b.dispatch('push', { data: { json: () => event } }); expect(b.shown).not.toHaveBeenCalled()
  })
  it('TN-A20 does not display expired messages or cross-origin click targets', async () => {
    const f = workerFixture()
    await f.dispatch('push', { data: { json: () => ({ ...event, expiresAt: 1799999999999 }) } })
    await f.dispatch('push', { data: { json: () => ({ ...event, id: 'unsafe', path: 'https://other.example.test/steal' }) } })
    expect(f.shown).not.toHaveBeenCalled()
  })
  it('clicking a notification focuses or navigates a page to the actual hash route', async () => {
    const f = workerFixture(); const close = vi.fn()
    await f.dispatch('notificationclick', { notification: { close, data: { path: event.path } } })
    expect(close).toHaveBeenCalledTimes(1)
    expect(f.page.navigate).toHaveBeenCalledWith(origin + event.path)
    expect(f.page.focus).toHaveBeenCalledTimes(1)
    expect(f.opened).not.toHaveBeenCalled()
  })
  it('does not permanently consume an event when system notification display fails', async () => {
    const f = workerFixture(); f.shown.mockRejectedValueOnce(new Error('Notifications are blocked'))
    await f.dispatch('push', { data: { json: () => event } }).catch(() => {})
    await f.dispatch('push', { data: { json: () => event } })
    expect(f.shown).toHaveBeenCalledTimes(2)
  })
})

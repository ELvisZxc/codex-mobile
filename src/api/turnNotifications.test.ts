import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

let api: typeof import('./turnNotifications')
let storage: Map<string, string>
let registration: any
let browser: any
let permission: any
let fetchMock: ReturnType<typeof vi.fn>
const publicKey = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 9)]).toString('base64url')
let current: any
beforeEach(async () => {
  vi.resetModules(); storage = new Map()
  current = { client: { id: 'browser-client', enabled: false, mode: 'page', preferences: { completed: true, failed: true }, lastError: '' }, publicKey, recent: [] }
  registration = { active: {}, pushManager: { getSubscription: vi.fn().mockResolvedValue(null), subscribe: vi.fn() } }
  permission = { permission: 'default', requestPermission: vi.fn(async () => { permission.permission = 'granted'; return 'granted' }) }
  browser = { isSecureContext: true, Notification: permission, setTimeout, clearTimeout, dispatchEvent: vi.fn() }
  vi.stubGlobal('window', browser); vi.stubGlobal('Notification', permission)
  vi.stubGlobal('navigator', { serviceWorker: { getRegistration: vi.fn().mockResolvedValue(registration), ready: Promise.resolve(registration), register: vi.fn().mockResolvedValue(registration) }, locks: { request: (_name: string, fn: () => string) => Promise.resolve(fn()) } })
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) })
  fetchMock = vi.fn(async (url: string, options: any = {}) => {
    if (options.method === 'PUT') { const body = JSON.parse(options.body); current.client = { ...current.client, ...body }; return new Response(JSON.stringify(current)) }
    if (url.endsWith('/test')) return new Response(JSON.stringify({ accepted: true, confirmed: false }))
    return new Response(JSON.stringify(current))
  })
  vi.stubGlobal('fetch', fetchMock)
  api = await import('./turnNotifications')
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('browser turn notifications', () => {
  it('TN-A17 rejects insecure contexts before requesting permission or subscribing', async () => {
    browser.isSecureContext = false
    await expect(api.enableBrowserNotifications({ completed: true, failed: true })).rejects.toThrow('HTTPS')
    expect(permission.requestPermission).not.toHaveBeenCalled(); expect(fetchMock).not.toHaveBeenCalled()
  })
  it('opening status does not request system notification permission', async () => {
    await api.notificationStatus(); expect(permission.requestPermission).not.toHaveBeenCalled()
  })
  it('requests permission only in the explicit enable operation and uses page mode without Push', async () => {
    const result = await api.enableBrowserNotifications({ completed: true, failed: true })
    expect(permission.requestPermission).toHaveBeenCalledTimes(1)
    expect(result.client).toMatchObject({ enabled: true, mode: 'page' })
    expect(api.notificationTestConfirmed(result)).toBe(false)
  })
  it('uses browser Push subscription when available without treating setup as device confirmation', async () => {
    browser.PushManager = {}; const subscription = { toJSON: () => ({ endpoint: 'https://push.example.test/device', keys: { auth: 'auth', p256dh: 'key' } }) }
    registration.pushManager.subscribe.mockResolvedValue(subscription)
    const result = await api.enableBrowserNotifications({ completed: true, failed: true })
    expect(registration.pushManager.subscribe).toHaveBeenCalledWith(expect.objectContaining({ userVisibleOnly: true, applicationServerKey: expect.any(ArrayBuffer) }))
    expect(result.client.mode).toBe('push'); expect(api.notificationTestConfirmed(result)).toBe(false)
  })
  it('falls back explicitly to page mode when Push subscription fails', async () => {
    browser.PushManager = {}; registration.pushManager.subscribe.mockRejectedValue(new Error('Push network is unavailable'))
    const result = await api.enableBrowserNotifications({ completed: true, failed: true })
    expect(result.client.mode).toBe('page'); expect(api.notificationTestConfirmed(result)).toBe(false)
  })
  it('does not register anything after a denied permission prompt', async () => {
    permission.permission = 'denied'
    await expect(api.enableBrowserNotifications({ completed: true, failed: true })).rejects.toThrow('blocked')
    expect(fetchMock).not.toHaveBeenCalled(); expect(registration.pushManager.subscribe).not.toHaveBeenCalled()
  })
  it('TN-A18 keeps server acceptance separate from explicit device confirmation', async () => {
    const result = await api.sendTestNotification(); expect(result).toEqual({ accepted: true, confirmed: false })
    expect(api.notificationTestConfirmed(current)).toBe(false)
    api.confirmNotificationTest(current); expect(api.notificationTestConfirmed(current)).toBe(true)
    current.publicKey = 'changed-key'; expect(api.notificationTestConfirmed(current)).toBe(false)
  })
  it('TN-A19 disables the server target and unsubscribes only the current browser', async () => {
    const unsubscribe = vi.fn().mockResolvedValue(true)
    registration.pushManager.getSubscription.mockResolvedValue({ unsubscribe })
    await api.disableBrowserNotifications()
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ enabled: false })
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })
  it('reuses one origin-scoped identity across updates in this browser', async () => {
    const first = await api.notificationClientId(); const second = await api.notificationClientId()
    expect(first).toBe(second); expect([...storage.values()]).toContain(first)
  })
  it('does not claim enablement when the server rejects the subscription update', async () => {
    fetchMock.mockImplementation(async (_url: string, options: any = {}) => options.method === 'PUT' ? new Response(JSON.stringify({ error: 'Notification service is unavailable' }), { status: 503 }) : new Response(JSON.stringify(current)))
    await expect(api.enableBrowserNotifications({ completed: true, failed: true })).rejects.toThrow('unavailable')
  })
  it('waits for an updated worker before enabling instead of using an old cache-only worker', async () => {
    let stateChanged: (() => void) | undefined
    let attached!: () => void
    const listenerAttached = new Promise<void>((resolve) => { attached = resolve })
    const candidate: any = { state: 'installing', addEventListener: (_name: string, handler: () => void) => { stateChanged = handler; attached() }, removeEventListener: vi.fn() }
    registration.installing = candidate
    const enabling = api.enableBrowserNotifications({ completed: true, failed: true })
    await listenerAttached
    expect(fetchMock).not.toHaveBeenCalled()
    candidate.state = 'activated'; stateChanged?.()
    const result = await enabling; expect(result.client.enabled).toBe(true)
    expect(navigator.serviceWorker.register).toHaveBeenCalledWith('/sw.js', { updateViaCache: 'none' })
    expect(candidate.removeEventListener).toHaveBeenCalled()
  })
  it('rejects a malformed successful response instead of treating an HTML fallback as enabled settings', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({})))
    await expect(api.notificationStatus()).rejects.toThrow('invalid response')
    expect(permission.requestPermission).not.toHaveBeenCalled()
  })
})

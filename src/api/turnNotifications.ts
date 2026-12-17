export type NotificationPreferences = { completed: boolean; failed: boolean }
export type BrowserNotificationStatus = { client: { id: string; enabled: boolean; mode: 'page' | 'push'; preferences: NotificationPreferences; lastError: string }; publicKey: string; recent: Array<{ threadId: string; turnId: string; status: string; finishedAt: number }> }
export const NOTIFICATION_UPDATE_EVENT = 'codex-thread-notifications-update'
const CLIENT_KEY = 'codex.thread-notifications.client.v1'
const CHANGE_KEY = 'codex.thread-notifications.change.v1'
const CONFIRMED_KEY = 'codex.thread-notifications.confirmed.v1'
let identityPromise: Promise<string> | null = null

// notificationCapability 只检测能力，不在用户点击前请求系统权限。
export function notificationCapability(): { available: boolean; permission: NotificationPermission | 'unsupported'; reason: string } {
  if (typeof window === 'undefined' || !window.isSecureContext) return { available: false, permission: 'unsupported', reason: 'HTTPS is required for system notifications.' }
  if (!('Notification' in window) || !('serviceWorker' in navigator)) return { available: false, permission: 'unsupported', reason: 'System notifications are not supported in this browser.' }
  return { available: true, permission: Notification.permission, reason: Notification.permission === 'denied' ? 'Notifications are blocked in this browser.' : '' }
}
// notificationClientId 将身份保存在当前浏览器来源内，多窗口通过本地锁共用一个订阅。
export function notificationClientId(): Promise<string> {
  if (!identityPromise) {
    const read = () => { let id = localStorage.getItem(CLIENT_KEY); if (!id) { id = crypto.randomUUID(); localStorage.setItem(CLIENT_KEY, id) } return id }
    identityPromise = navigator.locks ? navigator.locks.request(CLIENT_KEY, read) : Promise.resolve(read())
  }
  return identityPromise
}
// notificationRequest 只访问当前来源的已鉴权控制接口，不外发对话内容。
async function notificationRequest<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch('/codex-api/notifications/' + path, { method, cache: 'no-store', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(response.status === 401 ? 'Sign in again to manage notifications.' : typeof data.error === 'string' ? data.error : 'Notification request failed.')
  return data as T
}
// verifiedStatus 拒绝代理或旧构建返回的非协议内容，避免把错误页面当成已启用配置。
function verifiedStatus(value: BrowserNotificationStatus): BrowserNotificationStatus {
  if (!value || !value.client || typeof value.client.id !== 'string' || typeof value.client.enabled !== 'boolean' || !['page', 'push'].includes(value.client.mode) || typeof value.publicKey !== 'string' || !Array.isArray(value.recent) || typeof value.client.preferences?.completed !== 'boolean' || typeof value.client.preferences?.failed !== 'boolean') throw new Error('Notification service returned an invalid response.')
  return value
}
// notificationStatus 读取当前订阅，不因打开设置面板而重新启用或回放历史。
export async function notificationStatus(): Promise<BrowserNotificationStatus> { return verifiedStatus(await notificationRequest<BrowserNotificationStatus>('status?clientId=' + encodeURIComponent(await notificationClientId()))) }
// notificationWorker 复用已有 worker 注册，开发环境也显式注册同一脚本。
async function notificationWorker(): Promise<ServiceWorkerRegistration> {
  const registration = await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' })
  return new Promise((resolve, reject) => {
    const candidate = registration.installing || registration.waiting
    const cleanup = () => { clearTimeout(timer); candidate?.removeEventListener('statechange', check) }
    const timer = window.setTimeout(() => { cleanup(); reject(new Error('Notification worker did not become ready.')) }, 10000)
    const check = () => {
      if (candidate?.state === 'activated') { cleanup(); resolve(registration) }
      else if (candidate?.state === 'redundant') { cleanup(); reject(new Error('Notification worker did not become ready.')) }
    }
    if (candidate && candidate.state !== 'activated') { candidate.addEventListener('statechange', check); check() }
    else navigator.serviceWorker.ready.then((ready) => { cleanup(); resolve(ready) }, (error) => { cleanup(); reject(error) })
  })
}
// applicationKey 将公开 VAPID 键转为浏览器要求的二进制，不处理私钥。
function applicationKey(value: string): ArrayBuffer {
  const normalized = value.replace(/-/gu, '+').replace(/_/gu, '/')
  const raw = atob(normalized + '='.repeat((4 - normalized.length % 4) % 4))
  const bytes = new Uint8Array(raw.length)
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index)
  return bytes.buffer
}
// changed 提醒同来源的其他窗口刷新设置，不根据设备类别做仲裁。
function changed(): void { localStorage.setItem(CHANGE_KEY, String(Date.now())); window.dispatchEvent(new Event(NOTIFICATION_UPDATE_EVENT)) }
// enableBrowserNotifications 必须从用户手势调用；Push 无法建立时明确降级为页面在线模式。
export async function enableBrowserNotifications(preferences: NotificationPreferences): Promise<BrowserNotificationStatus> {
  const capability = notificationCapability()
  if (!capability.available) throw new Error(capability.reason)
  const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission
  if (permission !== 'granted') throw new Error('Notifications are blocked in this browser.')
  const registration = await notificationWorker()
  const status = await notificationStatus()
  let subscription: PushSubscription | null = null
  if ('PushManager' in window && registration.pushManager) {
    try {
      subscription = await registration.pushManager.getSubscription()
      const key = applicationKey(status.publicKey)
      if (subscription?.options.applicationServerKey && new Uint8Array(subscription.options.applicationServerKey).join(',') !== new Uint8Array(key).join(',')) { await subscription.unsubscribe(); subscription = null }
      subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
    } catch { subscription = null }
  }
  const result = await notificationRequest<BrowserNotificationStatus>('subscription', 'PUT', { clientId: await notificationClientId(), enabled: true, mode: subscription ? 'push' : 'page', language: typeof document !== 'undefined' && document.documentElement.lang === 'zh-CN' ? 'zh-CN' : 'en', preferences, ...(subscription ? { subscription: subscription.toJSON() } : {}) })
  verifiedStatus(result); localStorage.removeItem(CONFIRMED_KEY); changed(); return result
}
// disableBrowserNotifications 服务端停用成功后退订当前浏览器，不影响其他接收端。
export async function disableBrowserNotifications(): Promise<BrowserNotificationStatus> {
  const result = await notificationRequest<BrowserNotificationStatus>('subscription', 'PUT', { clientId: await notificationClientId(), enabled: false })
  const registration = await navigator.serviceWorker.getRegistration('/')
  const subscription = await registration?.pushManager?.getSubscription()
  await subscription?.unsubscribe()
  localStorage.removeItem(CONFIRMED_KEY); changed(); return result
}
// updateNotificationPreferences 只更新当前启用周期，不重新建立历史结果资格。
export async function updateNotificationPreferences(preferences: NotificationPreferences): Promise<BrowserNotificationStatus> {
  const status = await notificationStatus()
  const registration = status.client.mode === 'push' ? await notificationWorker() : null
  const subscription = await registration?.pushManager.getSubscription()
  if (status.client.mode === 'push' && !subscription) throw new Error('Push subscription is unavailable. Enable notifications again.')
  const result = await notificationRequest<BrowserNotificationStatus>('subscription', 'PUT', { clientId: await notificationClientId(), enabled: status.client.enabled, mode: status.client.mode, language: typeof document !== 'undefined' && document.documentElement.lang === 'zh-CN' ? 'zh-CN' : 'en', preferences, ...(subscription ? { subscription: subscription.toJSON() } : {}) })
  verifiedStatus(result); changed(); return result
}
// pullBrowserNotifications 将拉取和系统展示交给同一个 worker，多窗口无需重复创建通知。
export async function pullBrowserNotifications(): Promise<void> {
  const registration = await notificationWorker(); const worker = registration.active
  if (!worker) throw new Error('Notification worker is not active.')
  const clientId = await notificationClientId()
  await new Promise<void>((resolve, reject) => {
    const channel = new MessageChannel()
    const cleanup = () => { clearTimeout(timer); channel.port1.close(); channel.port2.close() }
    const timer = window.setTimeout(() => { cleanup(); reject(new Error('Notification worker response timed out.')) }, 10000)
    channel.port1.onmessage = (event) => { cleanup(); if (event.data?.ok) resolve(); else reject(new Error('System notification display failed.')) }
    worker.postMessage({ type: 'codex-notifications:pull', clientId }, [channel.port2])
  })
}
// sendTestNotification 通过服务端完整链路测试，接受响应不代表用户看见。
export async function sendTestNotification(): Promise<{ accepted: boolean; confirmed: boolean }> { return notificationRequest('test', 'POST', { clientId: await notificationClientId() }) }
// confirmNotificationTest 只记录用户在本浏览器亲自确认，不代表其他设备或未来送达。
export function confirmNotificationTest(status: BrowserNotificationStatus): void { localStorage.setItem(CONFIRMED_KEY, JSON.stringify({ mode: status.client.mode, publicKey: status.publicKey })); changed() }
// notificationTestConfirmed 订阅模式或密钥变化后不沿用旧测试结论。
export function notificationTestConfirmed(status: BrowserNotificationStatus): boolean {
  try { const value = JSON.parse(localStorage.getItem(CONFIRMED_KEY) || 'null'); return value?.mode === status.client.mode && value?.publicKey === status.publicKey } catch { return false }
}

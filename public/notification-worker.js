/* 线程通知 worker：复用现有注册作用域，不维护永久后台计时器。 */
const codexNotificationStore = 'codex-thread-notifications-v1'
let codexNotificationDb
let codexNotificationDisplayChain = Promise.resolve()
const codexNotificationPulls = new Map()

// notificationDatabase 打开跨 worker 重建的去重记录，不能仅依赖内存集合。
function notificationDatabase() {
  if (!codexNotificationDb) codexNotificationDb = new Promise((resolve, reject) => {
    const request = indexedDB.open(codexNotificationStore, 1)
    request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains('events')) request.result.createObjectStore('events', { keyPath: 'id' }) }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(new Error('Notification storage is unavailable'))
  })
  return codexNotificationDb
}
// notificationRecord 读取单个事件身份，不以历史线程的错误状态判断是否提醒。
async function notificationRecord(id) {
  const db = await notificationDatabase()
  return new Promise((resolve, reject) => {
    const request = db.transaction('events', 'readonly').objectStore('events').get(id)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(new Error('Notification storage read failed'))
  })
}
// rememberNotification 仅在系统通知成功显示后写记录，失败时仍允许合法重试。
async function rememberNotification(id) {
  const db = await notificationDatabase()
  await new Promise((resolve, reject) => {
    const tx = db.transaction('events', 'readwrite')
    tx.objectStore('events').put({ id, at: Date.now() })
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(new Error('Notification storage write failed'))
  })
  // 显示记录有界，避免长期使用积累无限本地数据。
  const records = await new Promise((resolve, reject) => {
    const request = db.transaction('events', 'readonly').objectStore('events').getAll()
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(new Error('Notification storage cleanup failed'))
  })
  const old = records.sort((a, b) => b.at - a.at).filter((record, index) => index >= 1000 || Date.now() - record.at > 86400000)
  if (old.length) {
    const tx = db.transaction('events', 'readwrite')
    for (const record of old) tx.objectStore('events').delete(record.id)
  }
}
// notificationTarget 只允许本实例真实 hash 路由，不跟随通知正文中的任意网址。
function notificationTarget(path) {
  if (typeof path !== 'string') return null
  try {
    const url = new URL(path, self.location.origin)
    if (url.origin !== self.location.origin || url.pathname !== '/' || !/^#\/(?:thread\/[^/?#]+)?$/u.test(url.hash)) return null
    return url.href
  } catch { return null }
}
// displayTurnNotification 串行显示页面与 Push 事件，同一逻辑结果不随窗口数重复。
function displayTurnNotification(event) {
  const result = codexNotificationDisplayChain.then(async () => {
    if (!event || typeof event.id !== 'string' || event.id.length > 128 || !['completed', 'failed', 'test'].includes(event.kind) || !Number.isFinite(event.expiresAt) || event.expiresAt <= Date.now() || !notificationTarget(event.path)) return false
    if (await notificationRecord(event.id)) return true
    // 只在用户界面本地化；服务端原因和持久诊断仍保留英文。
    const translatedBodies = { 'This turn has completed.': '本轮已完成。', 'The selected model is at capacity.': '所选模型当前繁忙，请打开对话处理。', 'The model connection was interrupted.': '模型连接已中断，请打开对话处理。', 'This turn stopped with an error. Open the conversation for details.': '本轮异常中断，请打开对话查看详情。', 'This is a test notification. Device delivery needs confirmation.': '这是一条测试通知，请在当前设备确认是否收到。' }
    const body = event.language === 'zh-CN' ? (translatedBodies[event.body] || event.body) : event.body
    const title = event.language === 'zh-CN' && event.title === 'Codex conversation' ? 'Codex 对话' : event.title
    await self.registration.showNotification(String(title || 'Codex notification').slice(0, 140), { body: String(body || '').slice(0, 300), timestamp: Number.isFinite(event.createdAt) ? event.createdAt : Date.now(), tag: event.id, renotify: false, icon: '/icons/pwa-192x192.png', badge: '/icons/pwa-192x192.png', data: { path: event.path, eventId: event.id } })
    await rememberNotification(event.id)
    return true
  })
  codexNotificationDisplayChain = result.catch(() => {})
  return result
}
// pullTurnNotifications 由在线页面唤起，同端多窗口共用单个拉取并在显示后确认。
function pullTurnNotifications(clientId) {
  if (typeof clientId !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/u.test(clientId)) return Promise.reject(new Error('Invalid notification client identity'))
  if (codexNotificationPulls.has(clientId)) return codexNotificationPulls.get(clientId)
  const task = (async () => {
    const response = await fetch('/codex-api/notifications/events?clientId=' + encodeURIComponent(clientId), { cache: 'no-store' })
    if (!response.ok) throw new Error('Notification event request failed')
    const payload = await response.json()
    const acknowledged = []
    for (const event of Array.isArray(payload.events) ? payload.events : []) if (await displayTurnNotification(event)) acknowledged.push(event.id)
    if (acknowledged.length) {
      const result = await fetch('/codex-api/notifications/ack', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId, eventIds: acknowledged }) })
      if (!result.ok) throw new Error('Notification acknowledgment failed')
    }
    return { displayed: acknowledged.length }
  })()
  codexNotificationPulls.set(clientId, task)
  task.finally(() => { if (codexNotificationPulls.get(clientId) === task) codexNotificationPulls.delete(clientId) }).catch(() => {})
  return task
}
self.addEventListener('push', (event) => {
  // Push 直接进入相同展示器，不要求网页保持前台或已经打开。
  event.waitUntil((async () => { if (event.data) await displayTurnNotification(event.data.json()) })())
})
self.addEventListener('message', (event) => {
  const data = event.data || {}
  let task
  if (data.type === 'codex-notifications:deliver') task = displayTurnNotification(data.event)
  else if (data.type === 'codex-notifications:pull') task = pullTurnNotifications(data.clientId)
  else return
  event.waitUntil(task.then((result) => event.ports?.[0]?.postMessage({ ok: true, result })).catch(() => { event.ports?.[0]?.postMessage({ ok: false, error: 'Notification operation failed' }) }))
})
self.addEventListener('notificationclick', (event) => {
  // 只有用户点击时请求聚焦，不主动强行抢占窗口。
  event.notification.close()
  const target = notificationTarget(event.notification.data?.path)
  if (!target) return
  event.waitUntil((async () => {
    const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const page = pages.find((client) => client.url === target) || pages.find((client) => typeof client.navigate === 'function')
    if (page) {
      if (page.url !== target) await page.navigate(target)
      await page.focus()
    } else await self.clients.openWindow(target)
  })())
})

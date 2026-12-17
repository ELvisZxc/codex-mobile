<template>
  <div ref="root" class="thread-notifications">
    <button type="button" class="thread-notifications-trigger" :class="{ 'is-enabled': status?.client.enabled && capability.permission === 'granted' }" :aria-label="t('Notifications')" :aria-expanded="open" :title="t('Notifications')" @click="togglePanel">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M9 18h6m-5 3h4M5 17h14l-2-3V9a5 5 0 0 0-10 0v5z" /></svg>
      <span>{{ t('Notifications') }}</span><i v-if="status?.client.enabled" class="thread-notifications-dot" />
    </button>
    <section v-if="open" class="thread-notifications-panel" role="dialog" :aria-label="t('Notifications')">
      <header><strong>{{ t('Notifications') }}</strong><button type="button" :aria-label="t('Close')" @click="open = false">×</button></header>
      <p class="thread-notifications-state" role="status">{{ stateLabel }}</p>
      <p v-if="failure && t(failure) !== stateLabel" class="thread-notifications-error" role="alert">{{ t(failure) }}</p>
      <p v-if="capability.reason && t(capability.reason) !== stateLabel && capability.reason !== failure" class="thread-notifications-warning">{{ t(capability.reason) }}</p>
      <button type="button" class="thread-notifications-toggle" :aria-pressed="status?.client.enabled || false" :disabled="busy || !status || (!status.client.enabled && !capability.available)" @click="toggleEnabled">{{ status?.client.enabled ? t('Turn notifications off') : t('Enable notifications') }}</button>
      <fieldset :disabled="busy || !status"><legend>{{ t('Notify me about') }}</legend>
        <label><input type="checkbox" :checked="preferences.completed" @change="changePreference('completed', $event)" />{{ t('Turn completed') }}</label>
        <label><input type="checkbox" :checked="preferences.failed" @change="changePreference('failed', $event)" />{{ t('Turn stopped with an error') }}</label>
      </fieldset>
      <p>{{ t('Active conversations are included automatically. Historical results are not replayed.') }}</p>
      <p v-if="status?.client.enabled">{{ t('Recent conversations') }}: {{ status.recent.length }} · {{ t('Successful conversations leave after 5 minutes.') }}</p>
      <p v-if="status?.client.enabled && status.client.mode === 'page'" class="thread-notifications-warning">{{ t('Page notifications only. Keep a page running; background delivery is not configured.') }}</p>
      <div class="thread-notifications-tests"><button type="button" :disabled="busy || !status?.client.enabled || capability.permission !== 'granted'" @click="testNotification">{{ t('Send test notification') }}</button><button v-if="testSent" type="button" :disabled="busy" @click="confirmTest">{{ t('I received the test notification') }}</button></div>
      <p v-if="testSent">{{ t('Server acceptance does not confirm device delivery. Check this device before confirming.') }}</p>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { t } from '../../composables/useUiLanguage'
import { NOTIFICATION_UPDATE_EVENT, notificationCapability, notificationStatus, enableBrowserNotifications, disableBrowserNotifications, updateNotificationPreferences, pullBrowserNotifications, sendTestNotification, confirmNotificationTest, notificationTestConfirmed, type BrowserNotificationStatus } from '../../api/turnNotifications'

const root = ref<HTMLElement | null>(null)
const open = ref(false)
const busy = ref(false)
const failure = ref('')
const status = ref<BrowserNotificationStatus | null>(null)
const capability = ref(notificationCapability())
const preferences = ref({ completed: true, failed: true })
const testSent = ref(false)
const confirmed = ref(false)
let interval: ReturnType<typeof setInterval> | undefined
let refreshTask: Promise<void> | null = null
let revision = 0
let pendingAvailable = false

const stateLabel = computed(() => {
  if (!capability.value.available) return t('System notifications unavailable')
  if (capability.value.permission === 'denied') return t('Notifications are blocked in this browser.')
  if (!status.value) return t('Loading notification settings')
  if (!status.value.client.enabled) return t('Notifications are off')
  if (status.value.client.lastError) return t(status.value.client.lastError)
  if (capability.value.permission !== 'granted') return t('Notification permission is required')
  if (status.value.client.mode === 'page') return t('Page notifications available')
  return confirmed.value ? t('Background test confirmed on this browser') : t('Background Push configured, not yet confirmed')
})
// refresh 读取当前端配置，不重新启用订阅，不从历史失败建立通知资格。
async function refresh(): Promise<void> {
  if (busy.value) { pendingAvailable = true; return }
  if (refreshTask) return refreshTask
  const expected = revision
  const task = (async () => {
    capability.value = notificationCapability()
    try {
      const value = await notificationStatus()
      if (expected !== revision || busy.value) return
      status.value = value; preferences.value = { ...value.client.preferences }
      confirmed.value = notificationTestConfirmed(value); failure.value = ''
    } catch (error) { if (expected === revision) failure.value = error instanceof Error ? error.message : 'Notification request failed.' }
  })()
  refreshTask = task
  try { await task } finally { if (refreshTask === task) refreshTask = null }
}
// operate 将用户动作串行化，并保留英文运行时错误以供界面翻译展示。
async function operate(action: () => Promise<void>): Promise<void> {
  if (busy.value) return
  revision += 1; busy.value = true; failure.value = ''
  try { await action() } catch (error) { failure.value = error instanceof Error ? error.message : 'Notification request failed.' } finally { busy.value = false; if (pendingAvailable) { pendingAvailable = false; onAvailable() } }
}
// togglePanel 在所有路由提供同一个设置入口，打开本身不请求系统权限。
function togglePanel(): void { open.value = !open.value; if (open.value) void refresh() }
// toggleEnabled 只在明确点击时申请权限、注册或停用当前端订阅。
async function toggleEnabled(): Promise<void> {
  await operate(async () => {
    status.value = status.value?.client.enabled ? await disableBrowserNotifications() : await enableBrowserNotifications(preferences.value)
    capability.value = notificationCapability(); confirmed.value = false; testSent.value = false
    await pullIfNeeded()
  })
}
// changePreference 类别开关不改变订阅启用基线，也不能回放历史结果。
async function changePreference(kind: 'completed' | 'failed', event: Event): Promise<void> {
  const next = { ...preferences.value, [kind]: (event.target as HTMLInputElement).checked }
  if (!status.value) { preferences.value = next; return }
  await operate(async () => { status.value = await updateNotificationPreferences(next); preferences.value = { ...status.value.client.preferences } })
}
// pullIfNeeded 仅页面在线模式请求系统展示，Push 模式只更新页面状态。
async function pullIfNeeded(): Promise<void> {
  if (status.value?.client.enabled && status.value.client.mode === 'page' && notificationCapability().permission === 'granted') await pullBrowserNotifications()
}
// onAvailable 响应现有事件流；恢复轮询只是页面模式兜底，不建立第二条 Push 展示路径。
function onAvailable(): void {
  if (busy.value) { pendingAvailable = true; return }
  void refresh().then(pullIfNeeded).catch((error) => { failure.value = error instanceof Error ? error.message : 'System notification display failed.' })
}
// onFocus 页面恢复时重新核对权限和当前订阅，再拉取已合格的未确认事件。
function onFocus(): void { if (document.visibilityState === 'visible') onAvailable() }
// onStorage 让同来源的其他窗口同步当前浏览器开关，不做手机/电脑优先级选择。
function onStorage(event: StorageEvent): void { if (event.key?.startsWith('codex.thread-notifications.')) onAvailable() }
// closeOutside 关闭弹层不影响通知订阅或监控状态。
function closeOutside(event: PointerEvent): void { if (open.value && event.target instanceof Node && !root.value?.contains(event.target)) open.value = false }
// testNotification 通过服务端测试真实投递链，不将 accepted 直接标为已收到。
async function testNotification(): Promise<void> {
  await operate(async () => { const result = await sendTestNotification(); if (!result.accepted) throw new Error('Push delivery failed'); status.value = await notificationStatus(); await pullIfNeeded(); testSent.value = true })
}
// confirmTest 只接受用户在当前浏览器的明确确认，不代表其他设备已验收。
function confirmTest(): void { if (status.value) { confirmNotificationTest(status.value); confirmed.value = true; testSent.value = false } }

onMounted(() => {
  onAvailable()
  window.addEventListener(NOTIFICATION_UPDATE_EVENT, onAvailable)
  window.addEventListener('focus', onFocus)
  window.addEventListener('storage', onStorage)
  document.addEventListener('visibilitychange', onFocus)
  document.addEventListener('pointerdown', closeOutside)
  interval = setInterval(onAvailable, 30000)
})
onUnmounted(() => {
  clearInterval(interval)
  window.removeEventListener(NOTIFICATION_UPDATE_EVENT, onAvailable)
  window.removeEventListener('focus', onFocus)
  window.removeEventListener('storage', onStorage)
  document.removeEventListener('visibilitychange', onFocus)
  document.removeEventListener('pointerdown', closeOutside)
})
</script>

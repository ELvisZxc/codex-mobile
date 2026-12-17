import type { IncomingMessage, ServerResponse } from 'node:http'
import type { TurnNotificationService } from './turnNotifications.js'

// send 返回禁缓存的通知控制响应，避免凭据或跨订阅状态被中间缓存复用。
function send(res: ServerResponse, status: number, data: unknown): void {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(data))
}
// handleTurnNotificationRoutes 沿用现有桥接鉴权和请求体解析，不另建未鉴权通道。
export async function handleTurnNotificationRoutes(req: IncomingMessage, res: ServerResponse, url: URL, service: TurnNotificationService, readBody: (req: IncomingMessage) => Promise<unknown>): Promise<boolean> {
  const prefix = '/codex-api/notifications/'
  if (!url.pathname.startsWith(prefix)) return false
  try {
    const action = url.pathname.slice(prefix.length)
    const clientId = url.searchParams.get('clientId')?.trim() || ''
    if (req.method === 'GET' && action === 'status') { send(res, 200, await service.status(clientId)); return true }
    if (req.method === 'GET' && action === 'events') { send(res, 200, { events: await service.events(clientId) }); return true }
    const body = (await readBody(req) ?? {}) as Record<string, unknown>
    if (req.method === 'PUT' && action === 'subscription') { send(res, 200, await service.setSubscription(body)); return true }
    const id = typeof body.clientId === 'string' ? body.clientId : ''
    if (req.method === 'POST' && action === 'ack') { await service.ack(id, body.eventIds); send(res, 200, { ok: true }); return true }
    if (req.method === 'POST' && action === 'sync') { await service.sync(); send(res, 200, { ok: true }); return true }
    if (req.method === 'POST' && action === 'test') { send(res, 200, await service.test(id)); return true }
    send(res, 405, { error: 'Unsupported notification request' })
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    const invalid = message.startsWith('Invalid ') || message === 'Notifications are not enabled'
    send(res, invalid ? 400 : 503, { error: invalid ? message : 'Notification service is unavailable' })
  }
  return true
}

import { createECDH, createPublicKey, randomBytes, verify } from 'node:crypto'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
const require = createRequire(import.meta.url)
const push = require('web-push')
const dependencyRequire = createRequire(require.resolve('web-push/package.json'))
const ece = dependencyRequire('http_ece')

// encryptedRequest 使用真实库离线生成标准请求，不发送到用户或浏览器厂商服务。
function encryptedRequest() {
  const receiver = createECDH('prime256v1'); receiver.generateKeys()
  const auth = randomBytes(16).toString('base64url')
  const endpoint = 'https://fcm.googleapis.com/fcm/send/offline-protocol-test'
  const keys = push.generateVAPIDKeys()
  const event = { id: 'crypto-test', kind: 'completed', threadId: 'thread-one', turnId: 'turn-one', title: 'Codex conversation', body: 'This turn has completed.', path: '/#/thread/thread-one', createdAt: Date.now(), expiresAt: Date.now() + 600000 }
  const request = push.generateRequestDetails({ endpoint, keys: { auth, p256dh: receiver.getPublicKey().toString('base64url') } }, JSON.stringify(event), { TTL: 600, urgency: 'normal', vapidDetails: { subject: 'https://notifications.example.test', publicKey: keys.publicKey, privateKey: keys.privateKey } })
  return { receiver, auth, endpoint, keys, event, request }
}

describe('real Web Push request protocol', () => {
  it('encrypts the actual event so only the browser subscription key can decrypt it', () => {
    const f = encryptedRequest()
    expect(f.request.body.includes(Buffer.from('This turn has completed.'))).toBe(false)
    const plain = ece.decrypt(f.request.body, { version: 'aes128gcm', privateKey: f.receiver, authSecret: f.auth })
    expect(JSON.parse(plain.toString('utf8'))).toEqual(f.event)
    expect(String(f.request.headers.TTL)).toBe('600')
    expect(f.request.headers['Content-Encoding']).toBe('aes128gcm')
    expect(JSON.stringify(f.request.headers)).not.toContain(f.keys.privateKey)
  })
  it('signs VAPID claims for the subscription service without sending the server private key', () => {
    const f = encryptedRequest()
    const authorization = String(Object.entries(f.request.headers).find(([name]) => name.toLowerCase() === 'authorization')?.[1])
    const token = authorization.match(/t=([^, ]+)/u)?.[1]
    expect(token).toBeTruthy()
    const [header, payload, signature] = token!.split('.')
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    expect(claims.aud).toBe(new URL(f.endpoint).origin)
    expect(claims.sub).toBe('https://notifications.example.test')
    const key = Buffer.from(f.keys.publicKey, 'base64url')
    const publicKey = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: key.subarray(1, 33).toString('base64url'), y: key.subarray(33).toString('base64url') } })
    expect(verify('sha256', Buffer.from(header + '.' + payload), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'))).toBe(true)
  })
  it('rejects modified ciphertext rather than accepting a corrupted result notification', () => {
    const f = encryptedRequest(); const modified = Buffer.from(f.request.body); modified[modified.length - 1] ^= 1
    expect(() => ece.decrypt(modified, { version: 'aes128gcm', privateKey: f.receiver, authSecret: f.auth })).toThrow()
  })
})

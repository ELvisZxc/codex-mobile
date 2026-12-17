declare module 'web-push' {
  const webPush: {
    generateVAPIDKeys(): { publicKey: string; privateKey: string }
    sendNotification(subscription: unknown, payload: string, options: { TTL: number; urgency: string; timeout: number; vapidDetails: { subject: string; publicKey: string; privateKey: string } }): Promise<{ statusCode: number }>
  }
  export default webPush
}

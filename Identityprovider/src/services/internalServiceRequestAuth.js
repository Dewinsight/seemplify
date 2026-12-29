import crypto from 'crypto'
import { resolveInternalMembershipSecret } from './internalMembershipAuthService.js'

const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000

// Signed calls between Seemplify services: HMAC over `timestamp.body`.
export function serviceAuth(req, res, next) {
  const serviceId = String(req.get('x-service-id') || 'unknown-service')
  const secret = resolveInternalMembershipSecret(serviceId)
  if (!secret) {
    if (process.env.NODE_ENV === 'production') return res.status(503).json({ error: 'Internal service authentication is not configured' })
    return next()
  }
  const timestamp = String(req.get('x-service-timestamp') || '')
  const received = String(req.get('x-service-signature') || '').replace(/^sha256=/, '')
  const timestampMs = Date.parse(timestamp)
  if (!Number.isFinite(timestampMs) || Math.abs(Date.now() - timestampMs) > MAX_CLOCK_SKEW_MS) {
    return res.status(401).json({ error: 'Expired or invalid service timestamp' })
  }
  const expected = crypto.createHmac('sha256', secret)
    .update(`${timestamp}.${JSON.stringify(req.body || {})}`)
    .digest('hex')
  if (!/^[a-f0-9]{64}$/i.test(received) || !crypto.timingSafeEqual(Buffer.from(received, 'hex'), Buffer.from(expected, 'hex'))) {
    return res.status(401).json({ error: 'Invalid service signature' })
  }
  req.serviceId = serviceId
  next()
}

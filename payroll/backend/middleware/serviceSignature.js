const crypto = require('crypto');

const FIVE_MINUTES = 5 * 60 * 1000;

/**
 * Calls from another Seemplify service: an HMAC over the timestamp and body.
 * `secret` is read on each request so tests and restarts see the current one.
 */
function requireServiceSignature({ secret, services }) {
  return (req, res, next) => {
    const key = secret();
    if (!key) {
      if (process.env.NODE_ENV === 'production') return res.status(503).json({ error: 'Payroll integration authentication is not configured' });
      return next();
    }
    if (services && !services.includes(String(req.get('x-service-id') || ''))) {
      return res.status(403).json({ error: 'This service cannot use this payroll integration', code: 'SERVICE_NOT_ALLOWED' });
    }
    const timestamp = String(req.get('x-service-timestamp') || '');
    const sentAt = Date.parse(timestamp);
    if (!Number.isFinite(sentAt) || Math.abs(Date.now() - sentAt) > FIVE_MINUTES) return res.status(401).json({ error: 'Expired service request' });
    const received = String(req.get('x-service-signature') || '').replace(/^sha256=/, '');
    const expected = crypto.createHmac('sha256', key).update(`${timestamp}.${JSON.stringify(req.body || {})}`).digest('hex');
    if (!/^[a-f0-9]{64}$/i.test(received) || !crypto.timingSafeEqual(Buffer.from(received, 'hex'), Buffer.from(expected, 'hex'))) {
      return res.status(401).json({ error: 'Invalid service signature' });
    }
    return next();
  };
}

module.exports = { requireServiceSignature };

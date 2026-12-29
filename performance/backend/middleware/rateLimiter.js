const rateLimit = require('express-rate-limit');

// Per signed-in person, never per address, so an office cannot lock itself out.
// Goes after requireAuth. Far above what the pages send; it stops scripts.
const REQUESTS_PER_MINUTE = 300;

const personKey = req => `user:${req.session?.user?.sub || req.session?.user?.id}`;

function createPersonLimiter(options = {}) {
  return rateLimit({
    windowMs: 60 * 1000,
    max: REQUESTS_PER_MINUTE,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: personKey,
    handler: (_req, res, _next, { statusCode }) => res.status(statusCode).json({
      success: false, error: 'Too many requests. Wait a minute, then try again.', code: 'RATE_LIMITED'
    }),
    ...options
  });
}

module.exports = { REQUESTS_PER_MINUTE, createPersonLimiter, personKey };

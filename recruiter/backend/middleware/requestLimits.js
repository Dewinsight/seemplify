const crypto = require('crypto');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');

// Request limits, kept in memory for the single Recruiter process. They are far
// above what the pages send and stop scripts.
const WINDOW_MS = 60 * 1000;
const SESSION_REQUESTS_PER_MINUTE = 300;
const EXPORTS_PER_MINUTE = 20;
const PUBLIC_JOB_REQUESTS_PER_MINUTE = 1200;
const REFUSED_WEBHOOKS_PER_MINUTE = 300;

const tooMany = (_req, res, _next, { statusCode }) => res.status(statusCode).json({
  msg: 'Too many requests. Wait a minute, then try again.', code: 'RATE_LIMITED'
});

// Per sign-in, never per address, so an office cannot lock itself out. Goes
// before authentication, which reads the database: the key is a hash of the
// token. A made-up token gets its own budget but fails its signature check
// before any database work. Without a token there is nothing to count.
// Make one per router: a request may pass through two of them.
const createSessionLimiter = (options = {}) => rateLimit({
  windowMs: WINDOW_MS,
  limit: SESSION_REQUESTS_PER_MINUTE,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => !req.get('Authorization'),
  keyGenerator: (req) => crypto.createHash('sha256').update(req.get('Authorization')).digest('hex'),
  handler: tooMany,
  ...options
});

const createExportLimiter = (options = {}) => createSessionLimiter({ limit: EXPORTS_PER_MINUTE, ...options });

// The open job pages have no sign-in, so these count by address, and by job when
// one is named. Many applicants can share an address (a campus, or our own web
// server fetching a page's title), so the limit is high.
const createPublicJobLimiter = (options = {}) => rateLimit({
  windowMs: WINDOW_MS,
  limit: PUBLIC_JOB_REQUESTS_PER_MINUTE,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `${ipKeyGenerator(req.ip || '')}:${req.params.id || ''}`,
  handler: tooMany,
  ...options
});

// Identity sends many genuine events at once after a large change, so only
// events with a wrong signature use up the budget.
const createWebhookLimiter = (options = {}) => rateLimit({
  windowMs: WINDOW_MS,
  limit: REFUSED_WEBHOOKS_PER_MINUTE,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  requestWasSuccessful: (_req, res) => res.statusCode !== 401,
  keyGenerator: (req) => ipKeyGenerator(req.ip || ''),
  handler: tooMany,
  ...options
});

module.exports = { createExportLimiter, createPublicJobLimiter, createSessionLimiter, createWebhookLimiter };

const rateLimit = require('express-rate-limit');

// Payroll write routes (legacy runs and cycles) read and write the database on
// every call, so each one sits behind a per-user limiter. The limit is far above
// what a person clicking through a payroll run can reach (a run is a handful of
// writes), so it only stops scripted hammering of one account or address.
const PAYROLL_WRITE_WINDOW_MS = 60 * 1000;
const PAYROLL_WRITE_MAX = 120;

// The signed-in user when there is one, else the client address (`trust proxy`
// is 1, so req.ip is the caller, not the load balancer). Only the opaque user id
// is used: no email or name goes into the key, and nothing is logged.
function payrollRateLimitKey(req) {
  const user = req.session?.user;
  const userId = user?.sub || user?.id;
  return userId ? `user:${userId}` : `ip:${req.ip}`;
}

function payrollRateLimitExceeded(_req, res, _next, options) {
  res.status(options.statusCode).json({
    error: 'Too many payroll requests. Please wait a minute and try again.',
    code: 'RATE_LIMITED',
  });
}

function createPayrollWriteLimiter(options = {}) {
  return rateLimit({
    windowMs: PAYROLL_WRITE_WINDOW_MS,
    max: PAYROLL_WRITE_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: payrollRateLimitKey,
    handler: payrollRateLimitExceeded,
    // Jest suites fire many writes from one synthetic user; they are not throttled.
    skip: () => process.env.NODE_ENV === 'test',
    ...options,
  });
}

// One shared budget for both payroll write routers.
const payrollWriteLimiter = createPayrollWriteLimiter();

// Payroll profile saves get their own, larger budget. The employees page loads up
// to 1000 profiles and reconciles each one's payroll flags with its own
// PUT /profiles/:userId, all at once, so a large organisation can send several
// hundred saves on one page load. A separate store keeps that burst from using up
// the run and cycle budget above, and the ceiling still stops scripted hammering.
const PAYROLL_PROFILE_WRITE_MAX = 1200;
const payrollProfileWriteLimiter = createPayrollWriteLimiter({ max: PAYROLL_PROFILE_WRITE_MAX });

// Settings, currencies, tax, salary grades and compensation requests, for reads and
// writes. Those pages load several of these at once, so the budget is its own and
// larger than the one for runs.
const PAYROLL_SETTINGS_MAX = 300;
const payrollSettingsLimiter = createPayrollWriteLimiter({ max: PAYROLL_SETTINGS_MAX });

module.exports = {
  PAYROLL_SETTINGS_MAX,
  PAYROLL_WRITE_WINDOW_MS,
  PAYROLL_WRITE_MAX,
  PAYROLL_PROFILE_WRITE_MAX,
  createPayrollWriteLimiter,
  payrollRateLimitKey,
  payrollProfileWriteLimiter,
  payrollSettingsLimiter,
  payrollWriteLimiter,
};

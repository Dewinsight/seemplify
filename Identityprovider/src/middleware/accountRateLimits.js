import rateLimit from 'express-rate-limit'

// Request limits for signed-in people. Each person has their own budget, never
// a shared one per IP address, so a busy office cannot lock itself out. The
// window is one minute, so anyone who does reach a limit is back quickly.
// Counts are kept in memory by each Identity process.
//
// express-rate-limit is called directly in each function so static analysis
// (CodeQL js/missing-rate-limiting) sees the guard on every route.
const WINDOW_MS = 60 * 1000

// Home page, app launch and the home page's attendance token, together.
export const HUB_REQUESTS_PER_MINUTE = 120
// The members page, which loads every member of the organization.
export const MEMBERS_PAGE_REQUESTS_PER_MINUTE = 120
// One request per member changed, so higher for tools that update many.
export const MEMBER_UPDATES_PER_MINUTE = 300

const accountKey = (account) => `account:${account._id}`

function sendRateLimited(req, res, _next, limiterOptions) {
  res.set('Cache-Control', 'private, no-store')
  res.status(limiterOptions.statusCode)
  const message = 'Too many requests. Wait a minute, then try again.'
  if (req.originalUrl.startsWith('/api/')) return res.json({ error: message })
  return res.render('error', { title: 'Too many requests', message, error: message })
}

// For routes that look the session up themselves. The account found here is left
// on req.hubAccount (null when signed out) so the route does not look it up
// again. Signed-out visitors are not counted: they are only sent to sign in.
export function createHubLimiter(loadAccount, options = {}) {
  return rateLimit({
    windowMs: WINDOW_MS,
    limit: HUB_REQUESTS_PER_MINUTE,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip: async (req) => {
      req.hubAccount = await loadAccount(req)
      return !req.hubAccount
    },
    keyGenerator: (req) => accountKey(req.hubAccount),
    handler: sendRateLimited,
    ...options
  })
}

// These two go after authentication, which sets req.user.
export function createMembersPageLimiter(options = {}) {
  return rateLimit({
    windowMs: WINDOW_MS,
    limit: MEMBERS_PAGE_REQUESTS_PER_MINUTE,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => accountKey(req.user),
    handler: sendRateLimited,
    ...options
  })
}

export function createMemberUpdateLimiter(options = {}) {
  return rateLimit({
    windowMs: WINDOW_MS,
    limit: MEMBER_UPDATES_PER_MINUTE,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => accountKey(req.user),
    handler: sendRateLimited,
    ...options
  })
}

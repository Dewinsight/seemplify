import express from 'express'
import rateLimit, { ipKeyGenerator } from 'express-rate-limit'
import { buildPeopleDirectory, buildPersonProfile } from '../utils/peopleDirectory.js'
import { buildPeopleRecordLinks } from '../utils/peopleRecordLinks.js'

// SS-9 People directory + employee profile.
//
//   GET /people                                     -> current org directory (link target for HR apps)
//   GET /organizations/:orgId/people?q=             -> directory page
//   GET /organizations/:orgId/people/:memberId      -> profile page
//   GET /api/organizations/:orgId/people?q=         -> directory JSON
//   GET /api/organizations/:orgId/people/:memberId  -> profile JSON
//
// Everyone finds every colleague; restricted fields are left out of the answer.
// Visibility is enforced here, server-side, for every route (see
// utils/peopleDirectory.js). Dependencies are injected so the HTTP contract
// is testable without MongoDB; index.js wires the production implementations.

function currentOrganizationId(user) {
  return user?.currentOrganization?._id?.toString?.() || user?.currentOrganization?.toString?.() || ''
}

function sendJsonError(res, error) {
  const status = [403, 404].includes(error.status) ? error.status : 500
  if (status === 500) console.error('People directory error:', error)
  return res.status(status).json({
    error: status === 500 ? 'Could not load people' : error.message,
    code: error.code || (status === 500 ? 'PEOPLE_UNAVAILABLE' : undefined)
  })
}

function sendPageError(res, error) {
  const status = [403, 404].includes(error.status) ? error.status : 500
  if (status === 500) console.error('People page error:', error)
  const message = status === 500 ? 'Could not load people. Please retry.' : error.message
  return res.status(status).render('error', {
    title: status === 403 ? 'Not allowed' : status === 404 ? 'Not found' : 'People unavailable',
    message,
    error: message
  })
}

// One per-account budget shared by the People pages and API. Generous enough
// for an HR user searching all day (one request per search or profile view),
// low enough to stop scripted enumeration of the directory.
export const PEOPLE_RATE_LIMIT = Object.freeze({ windowMs: 15 * 60 * 1000, limit: 300 })

// Per-IP ceiling that runs before authentication, so the session/token lookup
// itself is throttled. Generous, because one office can share a single IP.
export const PEOPLE_PRE_AUTH_RATE_LIMIT = Object.freeze({ windowMs: 15 * 60 * 1000, limit: 1000 })

// Runs after authentication, so the bucket is the signed-in account rather than
// a shared office IP. Falls back to the library's IPv6-safe IP key otherwise.
export function peopleRateLimitKey(req) {
  const accountId = req.user?._id?.toString?.()
  return accountId ? `account:${accountId}` : `ip:${ipKeyGenerator(req.ip || '')}`
}

// 429 body for pages and API alike; Retry-After and the draft-8 RateLimit
// headers are set by express-rate-limit before this runs.
function sendRateLimited(req, res, _next, limiterOptions) {
  const resetTime = req.rateLimit?.resetTime
  const retryAfter = resetTime
    ? Math.max(1, Math.ceil((resetTime.getTime() - Date.now()) / 1000))
    : Math.ceil(limiterOptions.windowMs / 1000)
  res.status(limiterOptions.statusCode).json({ error: 'Too many requests', retryAfter })
}

export function createPeopleRouter({ sessionAuth, apiAuth, loadContext, loadHistory, appUrl, rateLimitOptions = {}, preAuthRateLimitOptions = {} }) {
  const router = express.Router()
  // express-rate-limit's default export, called directly here, so static
  // analysis (CodeQL js/missing-rate-limiting) sees the guards on every route.
  // Order on each route: preAuthLimiter -> auth -> peopleLimiter -> handler.
  // One limiter and memory store per router; tests shrink them via the options.
  //
  // preAuthLimiter: keyed by IP with the library's default IPv6-subnet-safe key,
  // so unauthenticated floods cannot drive session or token lookups.
  const preAuthLimiter = rateLimit({
    windowMs: PEOPLE_PRE_AUTH_RATE_LIMIT.windowMs,
    limit: PEOPLE_PRE_AUTH_RATE_LIMIT.limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: sendRateLimited,
    ...preAuthRateLimitOptions
  })
  // peopleLimiter: the per-account budget, after auth.
  const peopleLimiter = rateLimit({
    windowMs: PEOPLE_RATE_LIMIT.windowMs,
    limit: PEOPLE_RATE_LIMIT.limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: peopleRateLimitKey,
    handler: sendRateLimited,
    ...rateLimitOptions
  })
  const directoryFor = async (req) => {
    const context = await loadContext(req.params.orgId, req.user)
    return {
      context,
      directory: buildPeopleDirectory({
        ...context,
        actorId: req.user._id,
        q: req.query.q,
        department: req.query.department,
        designation: req.query.designation,
        team: req.query.team,
        page: req.query.page
      })
    }
  }
  const profileFor = async (req) => {
    const context = await loadContext(req.params.orgId, req.user)
    const profile = buildPersonProfile({
      ...context,
      actorId: req.user._id,
      memberId: req.params.memberId,
      recordLinks: (person, { scope }) => buildPeopleRecordLinks({ person, scope, appUrl, permissionsByApp: context.permissionsByApp })
    })
    if (profile.access === 'full') {
      const history = loadHistory ? await loadHistory(req.params.orgId, profile.accountId) : []
      // A planned move or departure is HR's to announce.
      profile.employmentHistory = profile.scope === 'organization'
        ? history
        : history.filter(event => event.status !== 'scheduled' && new Date(event.effectiveAt) <= new Date())
    }
    return { context, profile }
  }

  router.get('/people', preAuthLimiter, sessionAuth, peopleLimiter, (req, res) => {
    const orgId = currentOrganizationId(req.user)
    if (!orgId) return res.redirect('/organizations?error=Select an organization to view people')
    const params = new URLSearchParams()
    if (req.query.q) params.set('q', String(req.query.q))
    if (req.query.team === 'mine') params.set('team', 'mine')
    const query = params.toString()
    return res.redirect(`/organizations/${encodeURIComponent(orgId)}/people${query ? `?${query}` : ''}`)
  })

  router.get('/organizations/:orgId/people', preAuthLimiter, sessionAuth, peopleLimiter, async (req, res) => {
    try {
      const { context, directory } = await directoryFor(req)
      return res.render('people', { organization: context.organization, directory, activeSection: 'people' })
    } catch (error) {
      return sendPageError(res, error)
    }
  })

  router.get('/organizations/:orgId/people/:memberId', preAuthLimiter, sessionAuth, peopleLimiter, async (req, res) => {
    try {
      const { context, profile } = await profileFor(req)
      return res.render('person', { organization: context.organization, profile, activeSection: 'people' })
    } catch (error) {
      return sendPageError(res, error)
    }
  })

  router.get('/api/organizations/:orgId/people', preAuthLimiter, apiAuth, peopleLimiter, async (req, res) => {
    try {
      return res.json((await directoryFor(req)).directory)
    } catch (error) {
      return sendJsonError(res, error)
    }
  })

  router.get('/api/organizations/:orgId/people/:memberId', preAuthLimiter, apiAuth, peopleLimiter, async (req, res) => {
    try {
      return res.json((await profileFor(req)).profile)
    } catch (error) {
      return sendJsonError(res, error)
    }
  })

  return router
}

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import express from 'express'
import { createPeopleRouter, PEOPLE_RATE_LIMIT, PEOPLE_PRE_AUTH_RATE_LIMIT, peopleRateLimitKey } from '../src/routes/people.js'
import { peopleFixture } from './fixtures/people-fixture.mjs'

// HTTP-level visibility contract for the SS-9 People routes: the same rules
// must hold on the HTML pages and the JSON API, for list and profile alike.

const here = path.dirname(fileURLToPath(import.meta.url))
const HR_ACTORS = new Set(['hr', 'owner'])
const APP_URLS = {
  'leave-management': 'https://leave.example.test',
  'time-attendance': 'https://time.example.test',
  'payroll-management': 'https://payroll.example.test',
  'performance-management': 'https://performance.example.test'
}

let authCalls = 0
function authenticate(req, res, next) {
  authCalls++
  const actor = req.get('x-test-actor')
  if (!actor) return res.status(401).json({ error: 'auth required' })
  req.user = { _id: actor, email: `${actor}@example.test`, profile: { name: actor }, currentOrganization: 'org' }
  res.locals.user = req.user
  res.locals.brand = { name: 'Seemplify', navLogoHtml: '<span>Seemplify</span>' }
  return next()
}

async function withServer(run, rateLimitOptions = {}, preAuthRateLimitOptions = {}) {
  const app = express()
  app.set('view engine', 'ejs')
  app.set('views', path.join(here, '../src/views'))
  app.use(createPeopleRouter({
    sessionAuth: authenticate,
    apiAuth: authenticate,
    loadContext: async (orgId, user) => {
      if (orgId !== 'org') throw Object.assign(new Error('Organization not found'), { status: 404 })
      return { ...peopleFixture(), isHr: HR_ACTORS.has(String(user._id)) }
    },
    loadHistory: async (orgId, accountId) => [{ id: 'h1', type: 'promotion', status: 'applied', effectiveAt: '2026-05-01T00:00:00Z', before: { designation: 'Engineer' }, after: { designation: 'Senior Engineer', forAccount: accountId } },
      { id: 'h2', type: 'transfer', status: 'scheduled', effectiveAt: '2099-01-01T00:00:00Z' },
      { id: 'h3', type: 'exit', status: 'applied', effectiveAt: '2099-02-01T00:00:00Z' }],
    appUrl: appId => APP_URLS[appId] || '',
    // createPeopleRouter builds fresh limiters (and memory stores) per server,
    // so counts never leak between tests.
    rateLimitOptions,
    preAuthRateLimitOptions
  }))
  const server = app.listen(0)
  await new Promise(resolve => server.once('listening', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    await run((url, actor) => fetch(`${base}${url}`, { headers: actor ? { 'x-test-actor': actor } : {}, redirect: 'manual' }))
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
}

const listIds = async response => (await response.json()).people.map(person => person.accountId).sort()

test('JSON list: everyone is listed; full detail follows HR, reporting line and self', async () => withServer(async get => {
  const full = async actor => {
    const { people } = await (await get('/api/organizations/org/people', actor)).json()
    assert.equal(people.length, 9)
    for (const person of people) assert.equal('employeeId' in person, person.access === 'full', person.accountId)
    return people.filter(person => person.access === 'full').map(person => person.accountId).sort()
  }
  assert.equal((await full('hr')).length, 9)
  assert.deepEqual(await full('lead'), ['emp', 'infra', 'lead'])
  assert.deepEqual(await full('emp'), ['emp'])
  assert.deepEqual(await full('seller'), ['seller'])
  assert.deepEqual(await listIds(await get('/api/organizations/org/people?department=Sales', 'emp')), ['seller', 'smgr'])
}))

test('JSON list: search covers name, email, employee ID, department and team', async () => withServer(async get => {
  const search = async q => listIds(await get(`/api/organizations/org/people?q=${encodeURIComponent(q)}`, 'hr'))
  assert.deepEqual(await search('Lovelace'), ['emp'])
  assert.deepEqual(await search('seller@example.test'), ['seller'])
  assert.deepEqual(await search('EMP-077'), ['infra'])
  assert.deepEqual(await search('Sales'), ['seller', 'smgr'])
  assert.deepEqual(await search('Infrastructure'), ['infra'])
}))

test('JSON profile: colleagues get the basic view, outsiders nothing', async () => withServer(async get => {
  const status = async (actor, memberId) => (await get(`/api/organizations/org/people/${memberId}`, actor)).status
  assert.equal(await status('hr', 'seller'), 200)
  assert.equal(await status('lead', 'emp'), 200)
  assert.equal(await status('emp', 'emp'), 200)
  for (const [actor, memberId] of [['lead', 'seller'], ['emp', 'lead'], ['seller', 'emp']]) {
    const profile = await (await get(`/api/organizations/org/people/${memberId}`, actor)).json()
    assert.equal(profile.access, 'basic')
    for (const field of ['employeeId', 'joinedAt', 'employmentHistory']) assert.ok(!(field in profile), field)
    assert.ok(!('mobilePhone' in profile.contact))
    assert.deepEqual(profile.records, [])
  }
  assert.equal((await (await get('/api/organizations/org/people/emp', 'lead')).json()).employmentHistory.length, 1)
  assert.equal(await status('stranger', 'emp'), 403)
  assert.equal(await status('hr', 'nobody'), 404)
}))

test('JSON profile includes deep links keyed by IdP subject', async () => withServer(async get => {
  const profile = await (await get('/api/organizations/org/people/emp', 'hr')).json()
  const hrefs = Object.fromEntries(profile.records.map(record => [record.appId, record.href]))
  assert.equal(hrefs['time-attendance'], 'https://time.example.test/team/sub-emp')
  assert.equal(hrefs['payroll-management'], 'https://payroll.example.test/admin/employees/sub-emp')
  assert.equal(hrefs['performance-management'], 'https://performance.example.test/team/sub-emp')
  assert.equal(hrefs['leave-management'], 'https://leave.example.test/admin?tab=people')

  const managerView = await (await get('/api/organizations/org/people/emp', 'lead')).json()
  const payroll = managerView.records.find(record => record.appId === 'payroll-management')
  assert.equal(payroll.available, false)
  assert.match(payroll.unavailableReason, /people who run payroll/)
}))

test('planned moves and departures are shown to HR only', async () => withServer(async get => {
  const events = async actor => (await (await get('/api/organizations/org/people/emp', actor)).json()).employmentHistory.map(event => event.id)
  assert.deepEqual(await events('hr'), ['h1', 'h2', 'h3'])
  assert.deepEqual(await events('lead'), ['h1'])
  assert.deepEqual(await events('emp'), ['h1'])
}))

test('HTML directory and profile enforce the same scope', async () => withServer(async get => {
  const employeeDirectory = await (await get('/organizations/org/people', 'emp')).text()
  assert.match(employeeDirectory, /Ada Lovelace/)
  assert.match(employeeDirectory, /Sam Seller/)
  assert.doesNotMatch(employeeDirectory, /EMP-077|Employee ID/)
  assert.match(employeeDirectory, /data-people-scope="self"/)

  const managerDirectory = await (await get('/organizations/org/people?q=sam', 'lead')).text()
  assert.match(managerDirectory, /Sam Seller/)

  const basic = await (await get('/organizations/org/people/emp', 'seller')).text()
  assert.match(basic, /555 0100/)
  assert.doesNotMatch(basic, /555 0199|Employee ID|Employment history|Records/)
  const detailed = await (await get('/organizations/org/people/emp', 'lead')).text()
  assert.match(detailed, /555 0199/)
  assert.match(detailed, /Promotion<\/strong> · 1 May 2026/)
  assert.match(detailed, /From Engineer to Senior Engineer/)
  assert.equal((await get('/organizations/org/people', 'stranger')).status, 403)
}))

test('HTML profile renders details and clear empty states, never "undefined"', async () => withServer(async get => {
  const full = await (await get('/organizations/org/people/emp', 'hr')).text()
  for (const text of ['Software Engineer', 'Engineering', 'Platform', 'Lena Lead', '+1 555 0100', 'emp@example.test',
    'https://time.example.test/team/sub-emp']) assert.ok(full.includes(text), `missing ${text}`)

  const sparse = await (await get('/organizations/org/people/loner', 'hr')).text()
  for (const text of ['No job title recorded', 'No department assigned', 'Not on a team', 'No line manager assigned', 'No phone number on file']) {
    assert.ok(sparse.includes(text), `missing empty state ${text}`)
  }
  assert.doesNotMatch(sparse, /undefined|null/)
}))

test('/people redirects to the current organization directory (HR app link target)', async () => withServer(async get => {
  const response = await get('/people?q=ada', 'emp')
  assert.equal(response.status, 302)
  assert.equal(response.headers.get('location'), '/organizations/org/people?q=ada')
}))

test('index.js mounts the People router with session and API-token auth', () => {
  const source = fs.readFileSync(path.join(here, '../src/index.js'), 'utf8')
  assert.match(source, /app\.use\(createPeopleRouter\(\{\s*sessionAuth: getSessionUser,\s*apiAuth: requireAuthOrAPIToken,\s*loadContext: loadPeopleDirectoryContext,/)
})

test('every People route is rate limited by IP before auth and per account after auth', () => {
  const source = fs.readFileSync(path.join(here, '../src/routes/people.js'), 'utf8')
  // express-rate-limit, which CodeQL js/missing-rate-limiting recognises.
  assert.match(source, /^import rateLimit, \{ ipKeyGenerator \} from 'express-rate-limit'$/m)
  assert.match(source, /const preAuthLimiter = rateLimit\(\{/)
  assert.match(source, /const peopleLimiter = rateLimit\(\{/)
  assert.doesNotMatch(source, /middleware\/permissions\.js/)
  const routes = [...source.matchAll(/router\.get\('([^']+)',\s*(\w+),\s*(\w+),\s*(\w+),/g)]
    .map(([, route, preAuth, auth, limiter]) => ({ route, preAuth, auth, limiter }))
  assert.deepEqual(routes.map(entry => entry.route).sort(), [
    '/api/organizations/:orgId/people', '/api/organizations/:orgId/people/:memberId',
    '/organizations/:orgId/people', '/organizations/:orgId/people/:memberId', '/people'
  ])
  for (const entry of routes) {
    assert.equal(entry.preAuth, 'preAuthLimiter', entry.route)
    assert.match(entry.auth, /^(sessionAuth|apiAuth)$/, entry.route)
    assert.equal(entry.limiter, 'peopleLimiter', entry.route)
  }
  assert.equal((source.match(/router\.get\(/g) || []).length, routes.length, 'a People route is missing the limiter')
  assert.deepEqual({ ...PEOPLE_RATE_LIMIT }, { windowMs: 15 * 60 * 1000, limit: 300 })
  assert.deepEqual({ ...PEOPLE_PRE_AUTH_RATE_LIMIT }, { windowMs: 15 * 60 * 1000, limit: 1000 })
})

test('People limiter keys by signed-in account, falling back to an IP key', () => {
  assert.equal(peopleRateLimitKey({ user: { _id: 'acct-1' }, ip: '203.0.113.9' }), 'account:acct-1')
  assert.equal(peopleRateLimitKey({ ip: '203.0.113.9' }), 'ip:203.0.113.9')
  // IPv6 clients are bucketed by subnet, so rotating addresses do not evade it.
  assert.equal(
    peopleRateLimitKey({ ip: '2001:db8:1:2:3:4:5:6' }),
    peopleRateLimitKey({ ip: '2001:db8:1:2:aaaa:bbbb:cccc:dddd' })
  )
})

test('requests over the People limit get 429 with Retry-After and standard headers, per account', async () => withServer(async get => {
  assert.equal((await get('/api/organizations/org/people', 'hr')).status, 200)
  assert.equal((await get('/organizations/org/people', 'hr')).status, 200)
  const third = await get('/api/organizations/org/people/emp', 'hr')
  assert.equal(third.status, 200)
  assert.match(third.headers.get('ratelimit-policy') || '', /q=3; w=900/)
  assert.match(third.headers.get('ratelimit') || '', /r=0; t=\d+/)
  assert.equal(third.headers.get('x-ratelimit-remaining'), null, 'legacy headers are off')

  const limitedApi = await get('/api/organizations/org/people/emp', 'hr')
  assert.equal(limitedApi.status, 429)
  const retryAfter = Number(limitedApi.headers.get('retry-after'))
  assert.ok(retryAfter > 0 && retryAfter <= 900, `Retry-After ${retryAfter}`)
  assert.match(limitedApi.headers.get('ratelimit') || '', /r=0; t=\d+/)
  const body = await limitedApi.json()
  assert.equal(body.error, 'Too many requests')
  assert.ok(body.retryAfter > 0 && body.retryAfter <= 900, `retryAfter ${body.retryAfter}`)

  const limitedPage = await get('/organizations/org/people/emp', 'hr')
  assert.equal(limitedPage.status, 429)
  assert.ok(Number(limitedPage.headers.get('retry-after')) > 0)
  assert.equal((await get('/people', 'hr')).status, 429)

  // Another account keeps its own budget, and field rules still apply to it.
  assert.equal((await get('/api/organizations/org/people/emp', 'lead')).status, 200)
  assert.equal((await (await get('/api/organizations/org/people/seller', 'lead')).json()).access, 'basic')
}, { limit: 3 }))

test('each People router gets its own limiter, so budgets never leak between servers', async () => {
  await withServer(async get => {
    for (let i = 0; i < 2; i++) assert.equal((await get('/api/organizations/org/people', 'hr')).status, 200)
    assert.equal((await get('/api/organizations/org/people', 'hr')).status, 429)
  }, { limit: 2 })
  await withServer(async get => {
    assert.equal((await get('/api/organizations/org/people', 'hr')).status, 200)
  }, { limit: 2 })
})

test('the pre-auth IP limiter returns 429 before authentication runs', async () => withServer(async get => {
  authCalls = 0
  // Unauthenticated requests reach auth (401) and spend the IP budget...
  assert.equal((await get('/organizations/org/people')).status, 401)
  assert.equal((await get('/api/organizations/org/people')).status, 401)
  assert.equal((await get('/people', 'hr')).status, 302)
  assert.equal(authCalls, 3)

  // ...then every People route is refused by IP, and auth is never called.
  for (const url of ['/people', '/organizations/org/people', '/organizations/org/people/emp',
    '/api/organizations/org/people', '/api/organizations/org/people/emp']) {
    const response = await get(url, 'hr')
    assert.equal(response.status, 429, url)
    assert.ok(Number(response.headers.get('retry-after')) > 0, url)
    assert.match(response.headers.get('ratelimit-policy') || '', /q=3; w=900/, url)
    assert.equal((await response.json()).error, 'Too many requests', url)
  }
  assert.equal(authCalls, 3, 'auth must not run once the IP limit is hit')
}, {}, { limit: 3 }))

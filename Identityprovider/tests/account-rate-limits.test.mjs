import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import express from 'express'
import { createHubLimiter, createMembersPageLimiter, createMemberUpdateLimiter, createPublicPageLimiter } from '../src/middleware/accountRateLimits.js'

// Every request here comes from one address, like an office.
async function withServer(run, options = { limit: 2 }) {
  const lookups = []
  const person = (req) => (req.get('x-person') ? { _id: req.get('x-person'), sub: `sub-${req.get('x-person')}` } : null)
  const signIn = (req, res, next) => { req.user = person(req); next() }
  const hub = createHubLimiter(async (req) => { lookups.push(req.path); return person(req) }, options)
  const home = (req, res) => (req.hubAccount ? res.send(`home ${req.hubAccount._id}`) : res.redirect('/login'))
  const app = express()
  app.use((req, res, next) => { req.session = req.get('x-session') ? { accountId: req.get('x-session') } : {}; next() })
  app.set('views', new URL('../src/views', import.meta.url).pathname.replace(/^\/([A-Z]:)/i, '$1').replaceAll('%20', ' '))
  app.set('view engine', 'ejs')
  app.use((req, res, next) => { res.locals.brand = { name: 'Seemplify', navLogoHtml: '' }; next() })
  app.get('/', hub, home)
  app.get('/api/hub/attendance-token', hub, home)
  app.get('/members', createMembersPageLimiter(async (req) => { lookups.push(req.path); return person(req) }, options), signIn,
    (req, res) => (req.user || req.session.accountId ? res.send('members') : res.redirect('/login')))
  app.put('/api/member', signIn, createMemberUpdateLimiter(options), (req, res) => res.json({ ok: true }))
  const server = app.listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  const request = (path, who, method = 'GET', session) => fetch(`http://127.0.0.1:${server.address().port}${path}`,
    { method, redirect: 'manual', headers: { accept: 'text/html', ...(who ? { 'x-person': who } : {}), ...(session ? { 'x-session': session } : {}) } })
  try { await run(request, lookups) } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) }
}

test('one person reaching the limit does not affect a colleague at the same address', async () => {
  await withServer(async (request) => {
    for (const [path, method] of [['/', 'GET'], ['/members', 'GET'], ['/api/member', 'PUT']]) {
      const statuses = []
      for (let i = 0; i < 3; i += 1) statuses.push((await request(path, 'ada', method)).status)
      assert.deepEqual(statuses, [200, 200, 429], path)
      assert.equal((await request(path, 'ben', method)).status, 200, path)
    }
  })
})

test('signed-out visitors are sent to sign in however often they ask', async () => {
  await withServer(async (request) => {
    for (let i = 0; i < 6; i += 1) {
      for (const path of ['/', '/members']) {
        const response = await request(path)
        assert.equal(response.status, 302)
        assert.equal(response.headers.get('location'), '/login')
      }
    }
  })
})

test('the members page counts the same person across the first and later requests of a session', async () => {
  await withServer(async (request, lookups) => {
    assert.equal((await request('/members', 'ada')).status, 200)
    assert.equal((await request('/members', null, 'GET', 'sub-ada')).status, 200)
    assert.equal((await request('/members', null, 'GET', 'sub-ada')).status, 429)
    assert.equal((await request('/members', null, 'GET', 'sub-ben')).status, 200)
    assert.equal(lookups.length, 1)
  })
})

test('pages get a page and APIs get JSON, both saying when to come back', async () => {
  await withServer(async (request) => {
    const page = await request('/', 'ada')
    assert.equal(page.status, 429)
    assert.match(page.headers.get('content-type'), /html/)
    assert.match(page.headers.get('cache-control'), /no-store/)
    assert.ok(Number(page.headers.get('retry-after')) > 0)
    assert.match(await page.text(), /Wait a minute, then try again/)
    const api = await request('/api/hub/attendance-token', 'ada')
    assert.equal(api.status, 429)
    assert.deepEqual(await api.json(), { error: 'Too many requests. Wait a minute, then try again.' })
  }, { limit: 0 })
})

test('access returns when the window ends, and the session is looked up once per request', async () => {
  await withServer(async (request, lookups) => {
    assert.equal((await request('/', 'ada')).status, 200)
    assert.equal((await request('/', 'ada')).status, 429)
    await new Promise(resolve => setTimeout(resolve, 350))
    assert.equal(await (await request('/', 'ada')).text(), 'home ada')
    assert.equal(lookups.length, 3)
  }, { limit: 1, windowMs: 300 })
})

test('the routes use the limits', async () => {
  const index = await readFile(new URL('../src/index.js', import.meta.url), 'utf8')
  const members = await readFile(new URL('../src/routes/members.js', import.meta.url), 'utf8')
  for (const route of ["app.get('/', hubLimiter,", "app.get('/launch/:appId', hubLimiter,",
    "app.get('/api/hub/attendance-token', hubLimiter,",
    "app.get('/organizations/:orgId/members', membersPageLimiter, getSessionUser,"]) assert.ok(index.includes(route), route)
  assert.match(members, /router\.put\('\/:orgId\/members\/:memberId',\s+requireAuth,\s+memberUpdateLimiter,/)
})

test('the public plan pages stop after their limit, signed in or not', async () => {
  const app = express()
  app.get('/api/plans', createPublicPageLimiter({ limit: 2 }), (_req, res) => res.json({ plans: [] }))
  const server = app.listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  try {
    const statuses = []
    for (let i = 0; i < 3; i += 1) statuses.push((await fetch(`http://127.0.0.1:${server.address().port}/api/plans`)).status)
    assert.deepEqual(statuses, [200, 200, 429])
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) }
})

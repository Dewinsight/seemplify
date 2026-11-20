import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import express from 'express'
import { createPeopleRouter } from '../src/routes/people.js'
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

function authenticate(req, res, next) {
  const actor = req.get('x-test-actor')
  if (!actor) return res.status(401).json({ error: 'auth required' })
  req.user = { _id: actor, email: `${actor}@example.test`, profile: { name: actor }, currentOrganization: 'org' }
  res.locals.user = req.user
  res.locals.brand = { name: 'Seemplify', navLogoHtml: '<span>Seemplify</span>' }
  return next()
}

async function withServer(run) {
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
    appUrl: appId => APP_URLS[appId] || ''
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

test('JSON list: HR all, manager own team, employee self', async () => withServer(async get => {
  assert.equal((await listIds(await get('/api/organizations/org/people', 'hr'))).length, 9)
  assert.deepEqual(await listIds(await get('/api/organizations/org/people', 'lead')), ['emp', 'infra', 'lead'])
  assert.deepEqual(await listIds(await get('/api/organizations/org/people', 'emp')), ['emp'])
  assert.deepEqual(await listIds(await get('/api/organizations/org/people', 'seller')), ['seller'])
}))

test('JSON list: search covers name, email, employee ID, department and team', async () => withServer(async get => {
  const search = async q => listIds(await get(`/api/organizations/org/people?q=${encodeURIComponent(q)}`, 'hr'))
  assert.deepEqual(await search('Lovelace'), ['emp'])
  assert.deepEqual(await search('seller@example.test'), ['seller'])
  assert.deepEqual(await search('EMP-077'), ['infra'])
  assert.deepEqual(await search('Sales'), ['seller', 'smgr'])
  assert.deepEqual(await search('Infrastructure'), ['infra'])
}))

test('JSON profile: out-of-scope people are refused with 403', async () => withServer(async get => {
  const status = async (actor, memberId) => (await get(`/api/organizations/org/people/${memberId}`, actor)).status
  assert.equal(await status('hr', 'seller'), 200)
  assert.equal(await status('lead', 'emp'), 200)
  assert.equal(await status('lead', 'seller'), 403)
  assert.equal(await status('emp', 'emp'), 200)
  assert.equal(await status('emp', 'lead'), 403)
  assert.equal(await status('seller', 'emp'), 403)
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
  assert.match(payroll.unavailableReason, /HR only/)
}))

test('HTML directory and profile enforce the same scope', async () => withServer(async get => {
  const employeeDirectory = await (await get('/organizations/org/people', 'emp')).text()
  assert.match(employeeDirectory, /Ada Lovelace/)
  assert.doesNotMatch(employeeDirectory, /Sam Seller|Lena Lead/)
  assert.match(employeeDirectory, /data-people-scope="self"/)

  const managerDirectory = await (await get('/organizations/org/people?q=sam', 'lead')).text()
  assert.doesNotMatch(managerDirectory, /Sam Seller/)

  assert.equal((await get('/organizations/org/people/seller', 'emp')).status, 403)
  assert.equal((await get('/organizations/org/people/seller', 'lead')).status, 403)
  assert.equal((await get('/organizations/org/people/seller', 'hr')).status, 200)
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

// Turning a new hire into an employee against a real MongoDB. Set
// IDP_TEST_MONGODB_URI to a throwaway database to run it; skipped otherwise.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import mongoose from 'mongoose'

const uri = process.env.IDP_TEST_MONGODB_URI
const options = { skip: uri ? false : 'IDP_TEST_MONGODB_URI is not set' }
const secret = 'local-test-secret'
const PORT = '4998'
const base = `http://127.0.0.1:${PORT}`
let organization, models

before(async () => {
  if (!uri) return
  // No mail service, as in an outage, and no seat limits. The routes and the
  // server import each other, so this starts the server itself.
  const { MAIL_API_TOKEN: _unused, ...environment } = process.env
  process.env = {
    ...environment, MONGO_URI: `${uri}/activate-employee-${process.pid}`, ISSUER_URL: base, PORT, OIDC_COOKIE_SECRET: 'x'.repeat(32), SESSION_SECRET: 'y'.repeat(32),
    INTERNAL_SERVICE_SECRET: secret, IDP_WEBHOOK_OUTBOX_ENABLED: 'true', ENFORCE_SUBSCRIPTION_SEATS: 'false'
  }
  await import('../src/index.js')
  const [{ Account }, { Organization }, { EmploymentRecord }] = await Promise.all([
    import('../src/models/Account.js'), import('../src/models/Organization.js'), import('../src/models/EmploymentRecord.js')
  ])
  models = { Account, Organization, EmploymentRecord }
  for (let tries = 0; tries < 50 && !await fetch(base, { redirect: 'manual' }).catch(() => null); tries += 1) await new Promise(resolve => setTimeout(resolve, 200))
  const owner = await Account.create({ sub: 'sub-owner', email: 'owner@example.test', profile: { name: 'Olu Owner' } })
  organization = await Organization.create({ name: 'Synthetic Ltd', slug: `synthetic-${Date.now()}`, owner: owner._id, members: [{ account: owner._id, role: 'owner', status: 'active', employeeId: 'T-001' }] })
})
after(async () => {
  if (!uri) return
  await mongoose.connection.dropDatabase()
  await mongoose.disconnect()
  // The server keeps listening; leave once the result has been reported.
  setTimeout(() => process.exit(), 1000)
})

async function provision(changes = {}, key = 'activate-1') {
  const body = {
    schemaVersion: '1.0', eventId: key, organizationId: String(organization._id), subjectId: 'tola@example.test', occurredAt: new Date().toISOString(),
    correlationId: 'c-1', idempotencyKey: key, email: 'tola@example.test', name: 'Tola Newhire', designation: 'Analyst', employeeId: 'T-002', ...changes
  }
  const timestamp = new Date().toISOString()
  const signature = crypto.createHmac('sha256', secret).update(`${timestamp}.${JSON.stringify(body)}`).digest('hex')
  const response = await fetch(`${base}/api/internal/v1/memberships/provision`, {
    method: 'POST', body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', 'x-service-id': 'recruiter', 'x-service-timestamp': timestamp, 'x-service-signature': `sha256=${signature}`, 'idempotency-key': key }
  })
  return { status: response.status, body: await response.json() }
}

test('a refused activation can be corrected, and a mail outage does not stop it', options, async () => {
  const taken = await provision({ employeeId: 'T-001' })
  assert.ok(taken.status >= 400, 'an employee ID already in use is refused')

  const fixed = await provision()
  assert.equal(fixed.status, 200, JSON.stringify(fixed.body))
  assert.equal(fixed.body.activationEmailSent, false)

  const account = await models.Account.findOne({ email: 'tola@example.test' })
  const members = (await models.Organization.findById(organization._id)).members.filter(member => String(member.account) === String(account._id))
  assert.deepEqual(members.map(member => [member.status, member.role, member.designation, member.employeeId]), [['active', 'staff', 'Analyst', 'T-002']])
  assert.equal(await models.EmploymentRecord.countDocuments({ type: 'joined' }), 1)

  assert.equal((await provision()).body.idempotentReplay, true)
  assert.equal((await provision({ designation: 'Director' })).status, 409, 'a finished activation is not rewritten')
  assert.equal(await models.Account.countDocuments({ email: 'tola@example.test' }), 1)
})

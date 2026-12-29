// Contract for the signed employee-records API that People Transitions uses.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import express from 'express'
import { serviceAuth } from '../src/services/internalServiceRequestAuth.js'
import { createInternalEmployeesRouter } from '../src/routes/internalEmployees.js'

const SECRET = 'synthetic-secret-for-tests-only'
const previous = process.env.INTERNAL_SERVICE_SECRET
delete process.env.RECRUITER_IDP_SERVICE_SECRET
const calls = []
let server
let base

before(async () => {
  process.env.INTERNAL_SERVICE_SECRET = SECRET
  const app = express()
  app.use(express.json())
  app.use('/employees', createInternalEmployeesRouter({
    auth: serviceAuth,
    notify: async () => {},
    service: {
      listEmployees: async (input) => { calls.push(input); return { employees: [{ userId: 'a' }] } },
      requestEmploymentChange: async (body, options) => {
        if (body.type === 'broken') throw new Error('database password in message')
        if (!body.employeeId) throw Object.assign(new Error('This person is not an active employee'), { statusCode: 409, code: 'EMPLOYEE_NOT_ACTIVE' })
        return { _id: 'r1', status: 'applied', type: body.type, before: {}, after: {}, serviceId: options.serviceId }
      },
      cancelEmploymentChange: async () => ({ _id: 'r1', status: 'cancelled' }),
      employmentHistory: async () => [{ id: 'h1' }]
    }
  }))
  server = app.listen(0)
  await new Promise(resolve => server.once('listening', resolve))
  base = `http://127.0.0.1:${server.address().port}/employees`
})

after(async () => {
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
  if (previous === undefined) delete process.env.INTERNAL_SERVICE_SECRET
  else process.env.INTERNAL_SERVICE_SECRET = previous
})

function send(path, body, { serviceId = 'recruiter', secret = SECRET, at = new Date(), signedBody = body } = {}) {
  const timestamp = at.toISOString()
  const signature = crypto.createHmac('sha256', secret).update(`${timestamp}.${JSON.stringify(signedBody)}`).digest('hex')
  return fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-service-id': serviceId, 'x-service-timestamp': timestamp, 'x-service-signature': `sha256=${signature}` },
    body: JSON.stringify(body)
  })
}

test('a signed Recruiter request reads the directory', async () => {
  const response = await send('/directory', { organizationId: 'org', subjectIds: ['a'], status: 'nonsense' })
  assert.equal(response.status, 200)
  assert.deepEqual(calls.at(-1), { organizationId: 'org', status: 'active', subjectIds: ['a'] })
})

test('unsigned, altered, stale and wrongly signed requests are refused', async () => {
  const unsigned = await fetch(`${base}/directory`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
  assert.equal(unsigned.status, 401)
  assert.equal((await send('/directory', { organizationId: 'org' }, { secret: 'wrong' })).status, 401)
  assert.equal((await send('/directory', { organizationId: 'other' }, { signedBody: { organizationId: 'org' } })).status, 401)
  assert.equal((await send('/directory', { organizationId: 'org' }, { at: new Date(Date.now() - 3600000) })).status, 401)
})

test('another product cannot read or change employee records', async () => {
  for (const path of ['/directory', '/employment-change', '/employment-change/cancel', '/history']) {
    assert.equal((await send(path, {}, { serviceId: 'learning' })).status, 403, path)
  }
})

test('errors keep their code, and unexpected ones do not leak detail', async () => {
  const refused = await send('/employment-change', { type: 'promotion' })
  assert.equal(refused.status, 409)
  assert.equal((await refused.json()).code, 'EMPLOYEE_NOT_ACTIVE')
  const broken = await send('/employment-change', { type: 'broken' })
  assert.equal(broken.status, 500)
  assert.doesNotMatch(await broken.text(), /password/)
})

// Promotions, transfers and history against a real MongoDB. Set
// IDP_TEST_MONGODB_URI to a throwaway database to run it; skipped otherwise.
import test, { after, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { Account } from '../src/models/Account.js'
import { EmploymentRecord } from '../src/models/EmploymentRecord.js'
import { Organization } from '../src/models/Organization.js'
import { Team } from '../src/models/Team.js'
import {
  cancelEmploymentChange, employmentHistory, listEmployees, processDueEmploymentChanges,
  recordEmploymentEvent, requestEmploymentChange
} from '../src/services/employeeRecordService.js'

const uri = process.env.IDP_TEST_MONGODB_URI
const options = { skip: uri ? false : 'IDP_TEST_MONGODB_URI is not set' }
let world

before(async () => { if (uri) await mongoose.connect(uri, { dbName: `employee-records-${process.pid}` }) })
after(async () => { if (uri) { await mongoose.connection.dropDatabase(); await mongoose.disconnect() } })

beforeEach(async () => {
  if (!uri) return
  await mongoose.connection.dropDatabase()
  await EmploymentRecord.init()
  const account = (key, name) => Account.create({ sub: `sub-${key}`, email: `${key}@example.test`, profile: { name } })
  const [owner, ada, lena, sid, stranger] = await Promise.all([
    account('owner', 'Olu Owner'), account('ada', 'Ada Obi'), account('lena', 'Lena Lead'), account('sid', 'Sid Manager'), account('stranger', 'Other Org')
  ])
  const engineering = new mongoose.Types.ObjectId()
  const sales = new mongoose.Types.ObjectId()
  const member = (person, role = 'staff', designation = '') => ({ account: person._id, role, designation, status: 'active' })
  const organization = await Organization.create({
    name: 'Synthetic Ltd', slug: `synthetic-${Date.now()}`, owner: owner._id,
    departments: [{ _id: engineering, name: 'Engineering' }, { _id: sales, name: 'Sales' }],
    members: [member(owner, 'owner'), member(ada, 'staff', 'Engineer'), member(lena, 'staff', 'Lead'), member(sid, 'staff', 'Sales manager')]
  })
  const other = await Organization.create({ name: 'Other Ltd', slug: `other-${Date.now()}`, owner: stranger._id, members: [member(stranger, 'owner')] })
  const team = (name, department, rows, organizationId = organization._id) => Team.create({
    organization: organizationId, name, department, members: rows.map(([person, role]) => ({ account: person._id, role, status: 'active' }))
  })
  world = {
    organizationId: String(organization._id), otherId: String(other._id), ada, lena,
    platform: await team('Platform', engineering, [[lena, 'line_manager'], [ada, 'member']]),
    field: await team('Field Sales', sales, [[sid, 'line_manager']]),
    foreign: await team('Foreign', null, [[stranger, 'line_manager']], other._id)
  }
})

const change = (overrides = {}) => ({
  organizationId: world.organizationId, employeeId: String(world.ada._id), type: 'promotion',
  changes: { designation: 'Senior Engineer' }, idempotencyKey: 'change-1', ...overrides
})
const ada = async () => (await listEmployees({ organizationId: world.organizationId, subjectIds: [String(world.ada._id)] })).employees[0]

test('the directory gives position and line manager for active employees of one organization', options, async () => {
  const { employees, teams } = await listEmployees({ organizationId: world.organizationId })
  assert.equal(employees.length, 4)
  assert.ok(!employees.some(person => person.email.startsWith('stranger')))
  const person = await ada()
  assert.deepEqual([person.designation, person.departmentName, person.managerName], ['Engineer', 'Engineering', 'Lena Lead'])
  assert.equal(teams.find(team => team.name === 'Field Sales').managerName, 'Sid Manager')
  await assert.rejects(listEmployees({ organizationId: 'not-an-id' }), { statusCode: 404 })
})

test('a promotion with a new team moves department and manager, and is recorded once', options, async () => {
  const told = []
  const body = change({ changes: { designation: 'Account Executive', teamId: String(world.field._id) } })
  const record = await requestEmploymentChange(body, { notify: async (event) => told.push(event), serviceId: 'recruiter' })
  assert.equal(record.status, 'applied')
  assert.deepEqual([record.before.designation, record.before.departmentName, record.before.managerName], ['Engineer', 'Engineering', 'Lena Lead'])
  assert.deepEqual([record.after.designation, record.after.departmentName, record.after.managerName], ['Account Executive', 'Sales', 'Sid Manager'])
  assert.equal((await ada()).teams.length, 1)
  const replay = await requestEmploymentChange(body)
  assert.equal(String(replay._id), String(record._id))
  assert.equal(told.length, 1)
  assert.equal((await employmentHistory(world.organizationId, String(world.ada._id))).length, 1)
  await assert.rejects(requestEmploymentChange({ ...body, changes: { designation: 'Something else' } }), { code: 'IDEMPOTENCY_CONFLICT' })
})

test('a future change waits for its date, can be cancelled, and is applied by the worker', options, async () => {
  const later = new Date(Date.now() + 86400000)
  await requestEmploymentChange(change({ effectiveAt: later }))
  await processDueEmploymentChanges()
  assert.equal((await ada()).designation, 'Engineer')
  await EmploymentRecord.updateOne({ idempotencyKey: 'change-1' }, { $set: { effectiveAt: new Date(Date.now() - 1000) } })
  assert.deepEqual(await processDueEmploymentChanges(), { processed: 1 })
  assert.equal((await ada()).designation, 'Senior Engineer')

  await requestEmploymentChange(change({ effectiveAt: later, idempotencyKey: 'change-2', changes: { designation: 'Director' } }))
  await assert.rejects(cancelEmploymentChange({ organizationId: world.otherId, idempotencyKey: 'change-2' }), { code: 'NOTHING_SCHEDULED' })
  assert.equal((await cancelEmploymentChange({ organizationId: world.organizationId, idempotencyKey: 'change-2' })).status, 'cancelled')
})

test('changes stay inside the organization and need an active employee', options, async () => {
  await assert.rejects(requestEmploymentChange(change({ changes: { teamId: String(world.foreign._id) } })), { code: 'TEAM_NOT_FOUND' })
  await assert.rejects(requestEmploymentChange(change({ organizationId: world.otherId })), { code: 'EMPLOYEE_NOT_ACTIVE' })
  const organization = await Organization.findById(world.organizationId)
  await organization.removeMember(world.ada._id)
  await assert.rejects(requestEmploymentChange(change()), { code: 'EMPLOYEE_NOT_ACTIVE' })
  assert.equal(await EmploymentRecord.countDocuments(), 0)
})

test('someone who manages a team elsewhere is not moved to another department', options, async () => {
  await assert.rejects(requestEmploymentChange(change({ employeeId: String(world.lena._id), changes: { teamId: String(world.field._id) } })), { code: 'TEAM_IN_OTHER_DEPARTMENT' })
})

test('leaving is added to the history once', options, async () => {
  const event = { organizationId: world.organizationId, accountId: world.ada._id, type: 'exit', reason: 'exit_scheduled', idempotencyKey: 'leave-1' }
  await recordEmploymentEvent(event)
  await recordEmploymentEvent(event)
  const history = await employmentHistory(world.organizationId, String(world.ada._id))
  assert.deepEqual(history.map(row => [row.type, row.before.designation]), [['exit', 'Engineer']])
})

test('two identical requests at the same moment make one change', options, async () => {
  const results = await Promise.all([requestEmploymentChange(change()), requestEmploymentChange(change())])
  assert.equal(String(results[0]._id), String(results[1]._id))
  assert.equal(await EmploymentRecord.countDocuments(), 1)
})

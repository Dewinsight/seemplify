import assert from 'node:assert/strict'
import test, { mock } from 'node:test'
import { AccessControlAuditEvent } from '../src/models/AccessControlAuditEvent.js'
import { AccessControlPolicy } from '../src/models/AccessControlPolicy.js'
import { Account } from '../src/models/Account.js'
import { Organization } from '../src/models/Organization.js'
import {
  ACCESS_CONTROL_SCHEMA_VERSION, DEFAULT_ACCESS_ROLES, PAYROLL_ADMINISTRATOR_ROLE_KEY, getPermissionDefinition
} from '../src/config/accessControlCatalog.js'
import {
  resolveOrganizationAuthorization, saveMemberAccessControl, saveMemberProductAccessControl
} from '../src/services/accessControlService.js'

// Payroll access limited to some countries. Synthetic data only; no database.
mock.method(AccessControlAuditEvent, 'create', async (doc) => doc)
mock.method(Organization, 'find', () => ({ select: () => ({ lean: async () => [] }) }))
mock.method(Account, 'updateMany', async () => ({ modifiedCount: 1 }))
mock.method(Account, 'findById', () => ({ select: () => ({ lean: async () => null }) }))
const policy = { schemaVersion: ACCESS_CONTROL_SCHEMA_VERSION, revision: 3, roles: DEFAULT_ACCESS_ROLES }
mock.method(AccessControlPolicy, 'findOne', async () => policy)

// Product notices stay in the test.
const notices = []
mock.method(globalThis, 'fetch', async (_url, options) => {
  const payload = JSON.parse(options.body)
  notices.push(payload.data)
  return { ok: true, status: 200, json: async () => ({ success: true, eventId: payload.eventId }), text: async () => JSON.stringify({ success: true, eventId: payload.eventId }) }
})

const PAYROLL = 'payroll-management'
const memberOf = (id, role, accessControl = {}) => ({
  account: id, status: 'active', role, appAccess: { mode: 'all', appIds: [] },
  accessControl: { roleKeys: [], grants: [], denies: [], payrollCountries: [], ...accessControl }
})
const organizationWith = (...members) => ({
  _id: 'org-1', name: 'Synthetic', departments: [], members,
  accessControl: { revision: 1, roleOverrides: [] }, async save() { return this }
})
const actor = (id) => ({ _id: id, teams: [], hasAdminAccess: () => false })
const resolve = (organization, id) => resolveOrganizationAuthorization({ account: actor(id), organization, policy })
const save = (organization, by, accountId, input) => saveMemberAccessControl({
  organization, accountId, actor: actor(by), input: { roleKeys: [], grants: [], denies: [], ...input }
})

test('a country limit takes organization-wide payroll out of the matrix and sends it beside it', async () => {
  const organization = organizationWith(
    memberOf('group', 'hr_manager'),
    memberOf('rwanda', 'hr_manager', { payrollCountries: ['RW'] })
  )
  const group = await resolve(organization, 'group')
  const rwanda = await resolve(organization, 'rwanda')
  assert.equal(group.payrollByCountry, undefined)
  assert.deepEqual(rwanda.payrollByCountry.countries, ['RW'])
  for (const id of ['payslip:view:all', 'compensation:manage:all', 'payrollrun:manage', 'payrollrun:approve', 'salary:approve:team', 'report:export', 'admin:settings']) {
    assert.ok(group.permissionsByApp[PAYROLL].includes(id), id)
    assert.ok(!rwanda.permissionsByApp[PAYROLL].includes(id), id)
    assert.ok(rwanda.payrollByCountry.permissions.includes(id), id)
  }
  // Nothing organization-wide is left for an app that does not know about countries.
  for (const id of rwanda.permissionsByApp[PAYROLL]) assert.notEqual(getPermissionDefinition(PAYROLL, id).scope, 'organization', id)
  assert.ok(rwanda.permissionsByApp[PAYROLL].includes('app.open'))
  assert.ok(rwanda.permissionsByApp[PAYROLL].includes('payslip:view:own'))
  assert.deepEqual(rwanda.permissionsByApp['leave-management'], group.permissionsByApp['leave-management'])
})

test('a limit gives nobody payroll access, and never limits the owner', async () => {
  const organization = organizationWith(
    memberOf('owner', 'owner', { payrollCountries: ['RW'] }),
    memberOf('staff', 'staff', { payrollCountries: ['RW'] })
  )
  const owner = await resolve(organization, 'owner')
  assert.equal(owner.payrollByCountry, undefined)
  assert.ok(owner.permissionsByApp[PAYROLL].includes('compensation:manage:all'))
  assert.deepEqual((await resolve(organization, 'staff')).payrollByCountry.permissions, [])
  await assert.rejects(save(organization, 'owner', 'owner', { payrollCountries: ['RW'] }), { code: 'OWNER_PAYROLL_COUNTRIES' })
})

test('the owner sets a limit, and a screen that does not send countries keeps it', async () => {
  const organization = organizationWith(memberOf('owner', 'owner'), memberOf('clerk', 'staff'))
  await save(organization, 'owner', 'clerk', { roleKeys: [PAYROLL_ADMINISTRATOR_ROLE_KEY], payrollCountries: ['rw', 'KE', 'KE'] })
  assert.deepEqual(organization.members[1].accessControl.payrollCountries, ['KE', 'RW'])
  notices.length = 0
  await save(organization, 'owner', 'clerk', { roleKeys: [PAYROLL_ADMINISTRATOR_ROLE_KEY], payrollCountries: ['RW'] })
  assert.deepEqual(notices[0].appIds, [PAYROLL])
  await save(organization, 'owner', 'clerk', { roleKeys: [PAYROLL_ADMINISTRATOR_ROLE_KEY], payrollCountries: ['KE', 'RW'] })
  await saveMemberProductAccessControl({
    organization, accountId: 'clerk', appId: 'leave-management', actor: actor('owner'), input: { grants: [], denies: [] }
  })
  assert.deepEqual(organization.members[1].accessControl.payrollCountries, ['KE', 'RW'])
  await assert.rejects(save(organization, 'owner', 'clerk', { payrollCountries: ['ZZ'] }), { code: 'UNKNOWN_COUNTRY' })
  await assert.rejects(save(organization, 'owner', 'clerk', { payrollCountries: 'RW' }), { code: 'UNKNOWN_COUNTRY' })
})

test('only someone with payroll for every country can widen a limit', async () => {
  const fresh = () => organizationWith(
    memberOf('owner', 'owner'), memberOf('admin', 'admin'),
    memberOf('rwanda', 'hr_manager', { payrollCountries: ['RW'] })
  )
  for (const payrollCountries of [[], ['KE', 'RW'], ['KE']]) {
    // An admin without payroll access, and the limited person themselves.
    for (const by of ['admin', 'rwanda']) {
      await assert.rejects(save(fresh(), by, 'rwanda', { payrollCountries }), { code: 'PAYROLL_ACCESS_NOT_HELD' }, `${by} ${payrollCountries}`)
    }
    const organization = fresh()
    await save(organization, 'owner', 'rwanda', { payrollCountries })
    assert.deepEqual(organization.members[2].accessControl.payrollCountries, payrollCountries)
  }
  // Nor can a limited person give payroll access to someone else.
  const organization = fresh()
  organization.members.push(memberOf('friend', 'staff'))
  await assert.rejects(save(organization, 'rwanda', 'friend', { roleKeys: [PAYROLL_ADMINISTRATOR_ROLE_KEY] }), { code: 'PAYROLL_ACCESS_NOT_HELD' })
})

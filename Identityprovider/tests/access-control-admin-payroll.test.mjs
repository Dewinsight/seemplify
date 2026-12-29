import assert from 'node:assert/strict'
import test, { mock } from 'node:test'
import { AccessControlAuditEvent } from '../src/models/AccessControlAuditEvent.js'
import { AccessControlPolicy } from '../src/models/AccessControlPolicy.js'
import { AccessControlPolicyBackup } from '../src/models/AccessControlPolicyBackup.js'
import { Account } from '../src/models/Account.js'
import { Organization } from '../src/models/Organization.js'
import {
  ACCESS_CONTROL_SCHEMA_VERSION, ADMIN_PAYROLL_PERMISSIONS, DEFAULT_ACCESS_ROLES,
  PAYROLL_ADMINISTRATOR_ROLE_KEY, PAYROLL_CONFIDENTIAL_PERMISSIONS, V9_ADDED_PERMISSIONS,
  getDefaultRolePermissions, getKnownPermissionIds
} from '../src/config/accessControlCatalog.js'
import {
  addV9Permissions, getOrCreateGlobalAccessPolicy, resolveOrganizationAuthorization,
  saveMemberAccessControl, saveOrganizationRoleOverride, upgradeAdminPayrollRestriction,
  waitForSchemaMigrationFanout
} from '../src/services/accessControlService.js'

// The copy taken before an upgrade is covered in access-control-policy-backup.test.mjs.
mock.method(AccessControlPolicyBackup, 'capture', async () => 'test-backup')

// Schema v9: administering the system does not include reading or running
// payroll. Synthetic data only; no database.
const audits = []
mock.method(AccessControlAuditEvent, 'create', async (doc) => { audits.push(doc); return doc })
mock.method(Organization, 'find', () => ({ select: () => ({ lean: async () => [] }) }))
mock.method(Account, 'updateMany', async () => ({ modifiedCount: 1 }))
mock.method(Account, 'findById', () => ({ select: () => ({ lean: async () => null }) }))

const PAYROLL = 'payroll-management'
const added = new Set(Object.entries(V9_ADDED_PERMISSIONS).flatMap(([app, ids]) => ids.map(id => `${app}:${id}`)))
const v8Roles = () => structuredClone(DEFAULT_ACCESS_ROLES)
  .filter(role => role.key !== PAYROLL_ADMINISTRATOR_ROLE_KEY)
  .map(role => ({
    ...role,
    grants: role.grants.map(row => role.key === 'organization_admin' && row.appId === PAYROLL
      ? { appId: PAYROLL, permissions: getKnownPermissionIds(PAYROLL) }
      : { ...row, permissions: row.permissions.filter(id => !added.has(`${row.appId}:${id}`)) })
  }))
const payrollOf = (role) => role.grants.filter(row => row.appId === PAYROLL).flatMap(row => row.permissions)
const policy = { schemaVersion: ACCESS_CONTROL_SCHEMA_VERSION, revision: 3, roles: DEFAULT_ACCESS_ROLES }

function organizationWith(members, roleOverrides = []) {
  return {
    _id: 'org-1', name: 'Synthetic', departments: [], members,
    accessControl: { revision: 1, roleOverrides },
    async save() { return this }
  }
}
const memberOf = (id, role, accessControl = {}) => ({
  account: id, status: 'active', role, appAccess: { mode: 'all', appIds: [] },
  accessControl: { roleKeys: [], grants: [], denies: [], ...accessControl }
})
const actor = (id) => ({ _id: id, teams: [], hasAdminAccess: () => false })
const payrollFor = async (organization, id) => (await resolveOrganizationAuthorization({
  account: actor(id), organization, policy
})).permissionsByApp[PAYROLL]

test('admins keep their own payslip and payroll settings, and nothing confidential', () => {
  assert.deepEqual(getDefaultRolePermissions('admin', PAYROLL), [...ADMIN_PAYROLL_PERMISSIONS].sort())
  for (const id of ['payslip:view:all', 'compensation:manage:all', 'salary:view:all', 'payrollrun:view', 'payrollrun:manage',
    'payrollrun:approve', 'report:view:all', 'report:export', 'salarygrade:view']) {
    assert.ok(PAYROLL_CONFIDENTIAL_PERMISSIONS.includes(id), id)
  }
  const all = [...getKnownPermissionIds(PAYROLL)].sort()
  for (const role of ['owner', 'hr_manager']) assert.deepEqual(getDefaultRolePermissions(role, PAYROLL), all, role)
})

test('the payroll administrator role gives an admin payroll access without the approval', async () => {
  const organization = organizationWith([
    memberOf('admin', 'admin'),
    memberOf('payroll-admin', 'admin', { roleKeys: [PAYROLL_ADMINISTRATOR_ROLE_KEY] })
  ])
  assert.ok(!(await payrollFor(organization, 'admin')).includes('compensation:manage:all'))
  const ids = await payrollFor(organization, 'payroll-admin')
  assert.ok(ids.includes('compensation:manage:all') && ids.includes('payrollrun:execute'))
  assert.ok(!ids.includes('payrollrun:approve'))
})

test('the upgrade changes only the built-in admin payroll row and can run twice', () => {
  const custom = { key: 'pay_clerk', name: 'Pay clerk', locked: false, sourceOrganizationRoles: [], sourceTeamRoles: [],
    grants: [{ appId: PAYROLL, permissions: ['salary:view:all'] }], denies: [] }
  const before = v8Roles().concat(custom)
  const after = upgradeAdminPayrollRestriction(before)
  for (const role of after) {
    const previous = before.find(entry => entry.key === role.key)
    if (role.key !== 'organization_admin') { assert.deepEqual(role.grants, previous.grants, role.key); continue }
    assert.deepEqual(payrollOf(role).sort(), [...ADMIN_PAYROLL_PERMISSIONS].sort())
    assert.deepEqual(role.grants.filter(row => row.appId !== PAYROLL), previous.grants.filter(row => row.appId !== PAYROLL))
  }
  assert.deepEqual(upgradeAdminPayrollRestriction(after).map(role => role.grants), after.map(role => role.grants))
})

test('new permissions reach only the built-in roles that should have them', () => {
  const byKey = Object.fromEntries(addV9Permissions(v8Roles()).map(role => [role.key, role]))
  const has = (key, app, id) => byKey[key].grants.some(row => row.appId === app && row.permissions.includes(id))
  assert.ok(has('line_manager', 'smarthr', 'request_hire'))
  assert.ok(!has('line_manager', 'smarthr', 'review_hiring_requests'))
  assert.ok(has('recruiter', 'smarthr', 'view_hiring_requests'))
  for (const id of V9_ADDED_PERMISSIONS.smarthr) {
    assert.ok(!has('employee', 'smarthr', id), id)
    for (const key of ['organization_owner', 'organization_admin', 'hr_manager']) assert.ok(has(key, 'smarthr', id), `${key} ${id}`)
  }
  assert.ok(has('employee', 'performance-management', 'scorecard:view:own'))
  assert.ok(!has('employee', 'performance-management', 'scorecard:view:team'))
  assert.ok(has('team_lead', 'performance-management', 'scorecard:manage:team'))
})

test('a stored v8 policy migrates once and records what the admin role lost', async (t) => {
  const stored = { schemaVersion: 8, revision: 20, roles: v8Roles(), async save() { return this } }
  t.mock.method(AccessControlPolicy, 'findOne', async () => stored)
  audits.length = 0
  const migrated = await getOrCreateGlobalAccessPolicy()
  await waitForSchemaMigrationFanout()
  assert.equal(migrated.schemaVersion, ACCESS_CONTROL_SCHEMA_VERSION)
  assert.equal(migrated.revision, 21)
  assert.ok(migrated.roles.some(role => role.key === PAYROLL_ADMINISTRATOR_ROLE_KEY))
  const event = audits.find(doc => doc.action === 'schema.migrated')
  assert.deepEqual(Object.keys(event.metadata.adminPayrollRestriction), ['organization_admin'])
  assert.deepEqual(event.metadata.adminPayrollRestriction.organization_admin.removed, [...PAYROLL_CONFIDENTIAL_PERMISSIONS].sort())
  await getOrCreateGlobalAccessPolicy()
  assert.equal(migrated.revision, 21)
  // An older build marks the policy 8 again: nothing is left to change.
  stored.schemaVersion = 8
  audits.length = 0
  await getOrCreateGlobalAccessPolicy()
  assert.equal(stored.revision, 21)
  assert.equal(audits.length, 0)
})

test('an admin cannot hand out payroll access they do not hold', async (t) => {
  t.mock.method(AccessControlPolicy, 'findOne', async () => ({ ...policy, async save() { return this } }))
  const refused = { code: 'PAYROLL_ACCESS_NOT_HELD', statusCode: 403 }
  const fresh = () => organizationWith([memberOf('owner', 'owner'), memberOf('admin', 'admin'), memberOf('staff', 'staff')])
  const grantSalary = [{ appId: PAYROLL, permissions: ['salary:view:all'] }]

  for (const accountId of ['admin', 'staff']) {
    for (const input of [{ grants: grantSalary }, { roleKeys: [PAYROLL_ADMINISTRATOR_ROLE_KEY] }, { roleKeys: ['payroll_finance'] }, { roleKeys: ['hr_manager'] }]) {
      await assert.rejects(saveMemberAccessControl({ organization: fresh(), accountId, input, actor: actor('admin') }),
        error => error.code === refused.code || error.code === 'PROTECTED_ROLE_ASSIGNMENT', JSON.stringify(input))
    }
  }
  await assert.rejects(saveOrganizationRoleOverride({ organization: fresh(), input: { roleKey: 'organization_admin', grants: grantSalary }, actor: actor('admin') }), refused)

  // The rest of the admin's access work is unaffected.
  await saveMemberAccessControl({ organization: fresh(), accountId: 'staff', actor: actor('admin'),
    input: { grants: [{ appId: 'leave-management', permissions: ['view_analytics'] }] } })
  // Keeping access the owner already gave is not a new grant.
  const kept = fresh()
  kept.members[2].accessControl.grants = grantSalary
  await saveMemberAccessControl({ organization: kept, accountId: 'staff', input: { grants: grantSalary }, actor: actor('admin') })

  const owned = fresh()
  await saveMemberAccessControl({ organization: owned, accountId: 'admin', input: { roleKeys: [PAYROLL_ADMINISTRATOR_ROLE_KEY] }, actor: actor('owner') })
  assert.ok((await payrollFor(owned, 'admin')).includes('payrollrun:manage'))
})

test('an admin cannot lift a payroll block', async (t) => {
  t.mock.method(AccessControlPolicy, 'findOne', async () => ({ ...policy, async save() { return this } }))
  const organization = organizationWith([
    memberOf('admin', 'admin'),
    memberOf('hr', 'hr_manager', { denies: [{ appId: PAYROLL, permissions: ['salary:view:all'] }] })
  ])
  await assert.rejects(saveMemberAccessControl({ organization, accountId: 'hr', input: { denies: [] }, actor: actor('admin') }),
    { code: 'PAYROLL_ACCESS_NOT_HELD' })
})

test('the pre-deploy report lists only admins who lose payroll access', async () => {
  const { findAdminsLosingPayroll } = await import('../scripts/report-admin-payroll-access.mjs')
  const other = memberOf('no-app', 'admin')
  other.appAccess = { mode: 'selected', appIds: ['smarthr'] }
  const report = findAdminsLosingPayroll({
    organizations: [
      organizationWith([memberOf('loses', 'admin'), memberOf('officer', 'admin', { roleKeys: [PAYROLL_ADMINISTRATOR_ROLE_KEY] }), other, memberOf('hr', 'hr_manager')]),
      { ...organizationWith([memberOf('kept', 'admin')], [{ roleKey: 'organization_admin', grants: [{ appId: PAYROLL, permissions: ['salary:view:all'] }] }]), _id: 'org-2' }
    ],
    accounts: [{ _id: 'loses', email: 'admin@example.test' }]
  })
  assert.deepEqual(report, [{ organizationId: 'org-1', organizationName: 'Synthetic', hasHrManager: true, admins: [{ accountId: 'loses', email: 'admin@example.test' }] }])
})

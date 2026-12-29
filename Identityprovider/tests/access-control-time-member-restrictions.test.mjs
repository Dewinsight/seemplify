import assert from 'node:assert/strict'
import test, { mock } from 'node:test'
import { AccessControlAuditEvent } from '../src/models/AccessControlAuditEvent.js'
import { AccessControlPolicy } from '../src/models/AccessControlPolicy.js'
import { AccessControlPolicyBackup } from '../src/models/AccessControlPolicyBackup.js'
import { Account } from '../src/models/Account.js'
import { Organization } from '../src/models/Organization.js'
import {
  ACCESS_CONTROL_SCHEMA_VERSION, DEFAULT_ACCESS_ROLES, TIME_MANAGER_PERMISSIONS,
  TIME_MEMBER_RESTRICTED_PERMISSIONS, getDefaultRolePermissions, getKnownPermissionIds
} from '../src/config/accessControlCatalog.js'
import {
  getOrCreateGlobalAccessPolicy, resolveOrganizationAuthorization,
  upgradeTimeMemberRestrictions, waitForSchemaMigrationFanout
} from '../src/services/accessControlService.js'

// The copy taken before an upgrade is covered in access-control-policy-backup.test.mjs.
mock.method(AccessControlPolicyBackup, 'capture', async () => 'test-backup')

// Schema v8: Time & Attendance management is not an ordinary member default.
// Synthetic data only; no database.
const audits = []
mock.method(AccessControlAuditEvent, 'create', async (doc) => { audits.push(doc); return doc })
mock.method(Organization, 'find', () => ({ select: () => ({ lean: async () => [] }) }))

const TIME = 'time-attendance'
const MEMBER_ROLES = ['employee', 'recruiter', 'interviewer', 'line_manager', 'team_lead', 'department_head']
const timeOf = (role) => role.grants.filter(row => row.appId === TIME).flatMap(row => row.permissions)
const v7Time = () => getKnownPermissionIds(TIME).filter(id => !['policy.manage', 'access.manage'].includes(id))
const v7Roles = () => structuredClone(DEFAULT_ACCESS_ROLES).map(role => MEMBER_ROLES.includes(role.key)
  ? { ...role, grants: [...role.grants.filter(row => row.appId !== TIME), { appId: TIME, permissions: v7Time() }] }
  : role)

test('staff, recruiters and interviewers only hold their own attendance permissions', () => {
  for (const role of ['staff', 'recruiter', 'interviewer']) {
    assert.deepEqual(getDefaultRolePermissions(role, TIME), ['app.open', 'corrections.request', 'employee.view'], role)
  }
})

test('managers review their people but do not get reports, rules or access settings', () => {
  for (const role of ['line_manager', 'team_lead', 'department_head']) {
    assert.deepEqual(getDefaultRolePermissions(role, TIME), ['app.open', 'corrections.request', 'employee.view', ...TIME_MANAGER_PERMISSIONS].sort(), role)
  }
})

test('HR keeps everything except access settings; admins and owners keep everything', () => {
  const all = [...getKnownPermissionIds(TIME)].sort()
  assert.deepEqual(getDefaultRolePermissions('hr_manager', TIME), all.filter(id => id !== 'access.manage'))
  for (const role of ['admin', 'owner']) assert.deepEqual(getDefaultRolePermissions(role, TIME), all, role)
})

test('a deliberate grant to one member still adds a management permission', async () => {
  const member = { account: 'acct-1', status: 'active', role: 'staff', appAccess: { mode: 'selected', appIds: [TIME] },
    accessControl: { roleKeys: [], grants: [{ appId: TIME, permissions: ['reports.view'] }], denies: [] } }
  const organization = { _id: 'org-1', members: [member], departments: [], accessControl: { revision: 1 } }
  const result = await resolveOrganizationAuthorization({ account: { _id: 'acct-1', teams: [] }, organization, member, policy: { revision: 1, roles: DEFAULT_ACCESS_ROLES } })
  assert.deepEqual([...result.permissionsByApp[TIME]].sort(), ['app.open', 'corrections.request', 'employee.view', 'reports.view'])
})

test('the upgrade touches only Time rows of member-based locked roles and is repeatable', () => {
  const custom = { key: 'timekeeper', name: 'Timekeeper', locked: false, sourceOrganizationRoles: [], sourceTeamRoles: [], grants: [{ appId: TIME, permissions: ['reports.view'] }], denies: [] }
  const before = v7Roles().concat(custom)
  // Someone removed approval from team leads on purpose; it must not come back.
  const lead = before.find(role => role.key === 'team_lead')
  lead.grants.find(row => row.appId === TIME).permissions = ['employee.view', 'management.view', 'team.view', 'reports.view']
  const after = upgradeTimeMemberRestrictions(before)
  const byKey = Object.fromEntries(after.map(role => [role.key, role]))
  assert.deepEqual(timeOf(byKey.employee).sort(), ['app.open', 'corrections.request', 'employee.view'])
  assert.deepEqual(timeOf(byKey.line_manager).sort(), ['app.open', 'corrections.request', 'employee.view', ...TIME_MANAGER_PERMISSIONS].sort())
  assert.deepEqual(timeOf(byKey.team_lead).sort(), ['employee.view', 'management.view', 'team.view'])
  for (const key of ['hr_manager', 'organization_admin', 'organization_owner', 'timekeeper']) {
    assert.deepEqual(byKey[key].grants, before.find(role => role.key === key).grants, key)
  }
  const others = (role) => role.grants.filter(row => row.appId !== TIME)
  for (const role of before) assert.deepEqual(others(byKey[role.key]), others(role), role.key)
  assert.deepEqual(upgradeTimeMemberRestrictions(after).map(role => role.grants), after.map(role => role.grants))
})

test('a stored v7 policy migrates once, signs cached claims out once and records what changed', async (t) => {
  let invalidations = 0
  const stored = { schemaVersion: 7, revision: 12, roles: v7Roles(), async save() { return this } }
  t.mock.method(AccessControlPolicy, 'findOne', async () => stored)
  t.mock.method(Account, 'updateMany', async () => { invalidations += 1; return { modifiedCount: 1 } })
  audits.length = 0
  const migrated = await getOrCreateGlobalAccessPolicy()
  await waitForSchemaMigrationFanout()
  assert.equal(migrated.schemaVersion, ACCESS_CONTROL_SCHEMA_VERSION)
  assert.equal(migrated.revision, 13)
  for (const id of TIME_MEMBER_RESTRICTED_PERMISSIONS) assert.ok(!timeOf(migrated.roles.find(role => role.key === 'employee')).includes(id), id)
  const event = audits.find(doc => doc.action === 'schema.migrated')
  assert.equal(event.metadata.leaveMemberRestrictions, undefined)
  assert.ok(event.metadata.timeMemberRestrictions.employee.removed.includes('timesheets.approve'))
  assert.deepEqual(event.metadata.timeMemberRestrictions.line_manager.removed, ['policy.view', 'reports.view'])
  await getOrCreateGlobalAccessPolicy()
  assert.equal(migrated.revision, 13)
  assert.equal(invalidations, 1)
})

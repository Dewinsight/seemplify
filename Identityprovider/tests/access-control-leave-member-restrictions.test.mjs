import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { AccessControlPolicy } from '../src/models/AccessControlPolicy.js'
import { Account } from '../src/models/Account.js'
import {
  ACCESS_CONTROL_SCHEMA_VERSION,
  DEFAULT_ACCESS_ROLES,
  LEAVE_MEMBER_RESTRICTED_PERMISSIONS,
  MEMBER_RESTRICTED_PERMISSION_EXCLUSIONS,
  getDefaultRolePermissions,
  getKnownPermissionIds
} from '../src/config/accessControlCatalog.js'
import {
  getOrCreateGlobalAccessPolicy,
  resolveOrganizationAuthorization,
  upgradeLeaveMemberRestrictions
} from '../src/services/accessControlService.js'

// Schema v7: Leave administration, organization-wide visibility and approval
// are no longer ordinary member defaults. Synthetic data only; no database.
const LEAVE = 'leave-management'
const ADMIN_ONLY = ['view_all_leaves', 'manage_leaves', 'manage_policies', 'view_analytics', 'approve_all_leaves']
const MEMBER_KEEPS = ['view_own_leaves', 'request_leaves']
const MANAGER_KEEPS = ['view_team_leaves', 'view_direct_reports_leaves', 'approve_leaves']

const leaveOf = (role) => role.grants.filter(row => row.appId === LEAVE).flatMap(row => row.permissions)
const v6Leave = () => getKnownPermissionIds(LEAVE)
// A persisted v6 policy: every member-based locked role held every Leave id.
const v6Roles = () => structuredClone(DEFAULT_ACCESS_ROLES).map((role) => {
  if (!['employee', 'recruiter', 'interviewer', 'line_manager', 'team_lead', 'department_head'].includes(role.key)) return role
  return { ...role, grants: [...role.grants.filter(row => row.appId !== LEAVE), { appId: LEAVE, permissions: v6Leave() }] }
})

test('schema is v7 and the Leave member exclusion is the six restricted ids', () => {
  assert.equal(ACCESS_CONTROL_SCHEMA_VERSION, 7)
  assert.deepEqual([...MEMBER_RESTRICTED_PERMISSION_EXCLUSIONS[LEAVE]].sort(), [...LEAVE_MEMBER_RESTRICTED_PERMISSIONS].sort())
  for (const id of LEAVE_MEMBER_RESTRICTED_PERMISSIONS) assert.ok(v6Leave().includes(id), `${id} is a known Leave permission`)
})

test('ordinary members (staff, recruiter, interviewer) get no Leave administration, visibility or approval by default', () => {
  for (const sourceRole of ['staff', 'recruiter', 'interviewer']) {
    const permissions = getDefaultRolePermissions(sourceRole, LEAVE)
    for (const id of LEAVE_MEMBER_RESTRICTED_PERMISSIONS) assert.ok(!permissions.includes(id), `${sourceRole} must not hold ${id}`)
    for (const id of MEMBER_KEEPS) assert.ok(permissions.includes(id), `${sourceRole} keeps ${id}`)
  }
})

test('line managers, team leads and department heads keep approve_leaves but never approve_all_leaves or Leave admin', () => {
  for (const sourceRole of ['line_manager', 'team_lead', 'department_head']) {
    const permissions = getDefaultRolePermissions(sourceRole, LEAVE)
    for (const id of MANAGER_KEEPS) assert.ok(permissions.includes(id), `${sourceRole} keeps ${id}`)
    for (const id of ADMIN_ONLY) assert.ok(!permissions.includes(id), `${sourceRole} must not hold ${id}`)
  }
})

test('HR managers, organization admins and owners keep every Leave permission, including approve_all_leaves', () => {
  for (const sourceRole of ['hr_manager', 'admin', 'owner']) {
    assert.deepEqual(getDefaultRolePermissions(sourceRole, LEAVE), [...v6Leave()].sort(), sourceRole)
  }
})

test('a staff member resolves to a signed Leave matrix without the restricted ids; HR resolves with them', async () => {
  const policy = { revision: 3, roles: DEFAULT_ACCESS_ROLES }
  const resolve = async (role, teams = []) => {
    const member = { account: `acct-${role}`, status: 'active', role, appAccess: { mode: 'selected', appIds: [LEAVE] } }
    const organization = { _id: 'org-synthetic', members: [member], departments: [], accessControl: { revision: 1 } }
    return (await resolveOrganizationAuthorization({ account: { _id: member.account, teams }, organization, member, policy })).permissionsByApp[LEAVE]
  }
  const staff = await resolve('staff')
  for (const id of LEAVE_MEMBER_RESTRICTED_PERMISSIONS) assert.ok(!staff.includes(id), `staff token must not carry ${id}`)
  const manager = await resolve('staff', [{ organization: 'org-synthetic', role: 'line_manager', isActive: true }])
  assert.ok(manager.includes('approve_leaves'))
  assert.ok(!manager.includes('approve_all_leaves'))
  for (const role of ['hr_manager', 'admin', 'owner']) {
    const permissions = await resolve(role)
    for (const id of ['approve_all_leaves', 'manage_policies', 'manage_leaves', 'view_all_leaves']) assert.ok(permissions.includes(id), `${role} keeps ${id}`)
  }
})

test('organization overrides and member grants stay deliberate authority after v7', async () => {
  const member = {
    account: 'acct-deliberate', status: 'active', role: 'staff', appAccess: { mode: 'selected', appIds: [LEAVE] },
    accessControl: { roleKeys: [], grants: [{ appId: LEAVE, permissions: ['view_all_leaves'] }], denies: [] }
  }
  const organization = {
    _id: 'org-synthetic', members: [member], departments: [],
    accessControl: { revision: 2, roleOverrides: [{ roleKey: 'employee', grants: [{ appId: LEAVE, permissions: ['manage_policies'] }], denies: [] }] }
  }
  const authorization = await resolveOrganizationAuthorization({ account: { _id: member.account, teams: [] }, organization, member, policy: { revision: 1, roles: DEFAULT_ACCESS_ROLES } })
  assert.ok(authorization.permissionsByApp[LEAVE].includes('view_all_leaves'))
  assert.ok(authorization.permissionsByApp[LEAVE].includes('manage_policies'))
  assert.ok(!authorization.permissionsByApp[LEAVE].includes('manage_leaves'))
})

test('v7 upgrade removes only the restricted Leave ids from member-based locked roles', () => {
  const custom = { key: 'leave_coordinator', name: 'Leave coordinator', locked: false, sourceOrganizationRoles: [], sourceTeamRoles: [],
    grants: [{ appId: LEAVE, permissions: ['manage_policies', 'view_all_leaves'] }], denies: [] }
  const roles = v6Roles().concat(custom)
  const employee = roles.find(role => role.key === 'employee')
  employee.grants.push({ appId: 'messaging', permissions: ['deliberate.custom'] })
  employee.denies = [{ appId: LEAVE, permissions: ['request_leaves'] }]
  const upgraded = upgradeLeaveMemberRestrictions(roles)
  const byKey = Object.fromEntries(upgraded.map(role => [role.key, role]))

  for (const key of ['employee', 'recruiter', 'interviewer']) {
    for (const id of LEAVE_MEMBER_RESTRICTED_PERMISSIONS) assert.ok(!leaveOf(byKey[key]).includes(id), `${key} lost ${id}`)
    for (const id of [...MEMBER_KEEPS, 'view_team_leaves', 'view_direct_reports_leaves']) assert.ok(leaveOf(byKey[key]).includes(id), `${key} kept ${id}`)
  }
  for (const key of ['line_manager', 'team_lead', 'department_head']) {
    assert.ok(leaveOf(byKey[key]).includes('approve_leaves'), `${key} keeps approve_leaves`)
    for (const id of ADMIN_ONLY) assert.ok(!leaveOf(byKey[key]).includes(id), `${key} lost ${id}`)
  }
  for (const key of ['hr_manager', 'organization_admin', 'organization_owner']) {
    assert.deepEqual(byKey[key].grants, roles.find(role => role.key === key).grants, `${key} untouched`)
  }
  assert.deepEqual(byKey.leave_coordinator.grants, custom.grants)
  assert.deepEqual(byKey.employee.denies, employee.denies)
  assert.ok(byKey.employee.grants.some(row => row.appId === 'messaging' && row.permissions.includes('deliberate.custom')))
  // Idempotent: a second pass changes nothing.
  assert.deepEqual(upgradeLeaveMemberRestrictions(upgraded).map(role => role.grants), upgraded.map(role => role.grants))
})

test('v7 upgrade does not give approve_leaves back to a manager role that had it removed deliberately', () => {
  const roles = v6Roles()
  const manager = roles.find(role => role.key === 'team_lead')
  manager.grants = [...manager.grants.filter(row => row.appId !== LEAVE), { appId: LEAVE, permissions: ['view_own_leaves', 'manage_policies'] }]
  const upgraded = upgradeLeaveMemberRestrictions(roles).find(role => role.key === 'team_lead')
  assert.deepEqual(leaveOf(upgraded), ['view_own_leaves'])
})

test('v7 upgrade leaves an unlocked role with a built-in key alone', () => {
  const roles = v6Roles()
  const employee = roles.find(role => role.key === 'employee')
  employee.locked = false
  assert.deepEqual(upgradeLeaveMemberRestrictions(roles).find(role => role.key === 'employee').grants, employee.grants)
})

test('a persisted v6 global policy migrates to v7 once and invalidates cached claims once', async (t) => {
  let invalidations = 0
  const stale = { schemaVersion: 6, revision: 40, roles: v6Roles(), async save() { return this } }
  t.mock.method(AccessControlPolicy, 'findOne', async () => stale)
  t.mock.method(Account, 'updateMany', async () => { invalidations += 1; return { modifiedCount: 2 } })
  const migrated = await getOrCreateGlobalAccessPolicy()
  assert.equal(migrated.schemaVersion, 7)
  assert.equal(migrated.revision, 41)
  const employee = migrated.roles.find(role => role.key === 'employee')
  for (const id of LEAVE_MEMBER_RESTRICTED_PERMISSIONS) assert.ok(!leaveOf(employee).includes(id))
  const lineManager = migrated.roles.find(role => role.key === 'line_manager')
  assert.ok(leaveOf(lineManager).includes('approve_leaves'))
  assert.ok(!leaveOf(lineManager).includes('approve_all_leaves'))
  assert.ok(leaveOf(migrated.roles.find(role => role.key === 'hr_manager')).includes('approve_all_leaves'))
  // Already current: no second write, no second invalidation.
  assert.equal(await getOrCreateGlobalAccessPolicy(), migrated)
  assert.equal(migrated.revision, 41)
  assert.equal(invalidations, 1)
})

test('an older v5 global policy also lands at v7 without the Leave over-grant', async (t) => {
  const stale = { schemaVersion: 5, revision: 9, roles: v6Roles(), async save() { return this } }
  t.mock.method(AccessControlPolicy, 'findOne', async () => stale)
  t.mock.method(Account, 'updateMany', async () => ({ modifiedCount: 0 }))
  const migrated = await getOrCreateGlobalAccessPolicy()
  assert.equal(migrated.schemaVersion, 7)
  const employee = migrated.roles.find(role => role.key === 'employee')
  for (const id of LEAVE_MEMBER_RESTRICTED_PERMISSIONS) assert.ok(!leaveOf(employee).includes(id))
  assert.ok(migrated.roles.find(role => role.key === 'department_head').grants
    .some(row => row.appId === 'performance-management' && row.permissions.includes('competency.cycle.manage')))
})

test('production smoke keeps Leave OIDC start and refuses anonymous Leave admin reads', async () => {
  const smoke = await readFile(new URL('../../deploy/hostinger/smoke-hostinger.sh', import.meta.url), 'utf8')
  assert.match(smoke, /^Leave api-leave\.seemplifyai\.com https%3A%2F%2Fleave\.seemplifyai\.com$/m)
  const block = smoke.match(/<<'LEAVE_ADMIN_ANONYMOUS'\n([\s\S]*?)\nLEAVE_ADMIN_ANONYMOUS/)
  assert.ok(block, 'Leave anonymous admin probe block is present')
  assert.match(smoke, /check_status_path "\$\{label\}" "\$\{url\}" 401\ndone <<'LEAVE_ADMIN_ANONYMOUS'/)
  const urls = block[1].trim().split('\n').map(line => line.trim().split(/\s+/)[1])
  assert.deepEqual(urls, [
    'https://api-leave.seemplifyai.com/api/leave-requests/all',
    'https://api-leave.seemplifyai.com/api/leave-balances',
    'https://api-leave.seemplifyai.com/api/audit-logs',
    'https://api-leave.seemplifyai.com/api/leave-requests/holiday-overcharges'
  ])
})

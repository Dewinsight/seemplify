import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test, { mock } from 'node:test'
import { AccessControlAuditEvent } from '../src/models/AccessControlAuditEvent.js'
import { Organization } from '../src/models/Organization.js'
import { AccessControlPolicy } from '../src/models/AccessControlPolicy.js'
import { AccessControlPolicyBackup } from '../src/models/AccessControlPolicyBackup.js'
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
  changedPermissionAppIds,
  deleteGlobalRole,
  deleteOrganizationRoleOverride,
  getOrCreateGlobalAccessPolicy,
  saveGlobalRole,
  saveMemberAccessControl,
  saveOrganizationRoleOverride,
  resolveOrganizationAuthorization,
  upgradeLeaveMemberRestrictions,
  waitForSchemaMigrationFanout
} from '../src/services/accessControlService.js'

// The copy taken before an upgrade is covered in access-control-policy-backup.test.mjs.
mock.method(AccessControlPolicyBackup, 'capture', async () => 'test-backup')

// File-wide model-boundary defaults; individual tests override them.
mock.method(AccessControlAuditEvent, 'create', async (doc) => doc)
mock.method(Organization, 'find', () => ({ select: () => ({ lean: async () => [] }) }))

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
  assert.ok(ACCESS_CONTROL_SCHEMA_VERSION >= 7)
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
  assert.equal(migrated.schemaVersion, ACCESS_CONTROL_SCHEMA_VERSION)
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
  assert.equal(migrated.schemaVersion, ACCESS_CONTROL_SCHEMA_VERSION)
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

test('the winning v7 migration writes one system audit event listing what it removed, per role', async (t) => {
  const audits = []
  t.mock.method(AccessControlAuditEvent, 'create', async (doc) => { audits.push(doc); return doc })
  t.mock.method(AccessControlPolicy, 'findOne', async () => ({ schemaVersion: 6, revision: 5, roles: v6Roles(), async save() { return this } }))
  t.mock.method(Account, 'updateMany', async () => ({ modifiedCount: 1 }))
  const migrated = await getOrCreateGlobalAccessPolicy()
  assert.equal(audits.length, 1)
  const [event] = audits
  assert.equal(event.scope, 'global')
  assert.equal(event.actorType, 'system')
  assert.equal(event.action, 'schema.migrated')
  assert.equal(event.revision, migrated.revision)
  assert.equal(event.metadata.fromVersion, 6)
  assert.equal(event.metadata.toVersion, ACCESS_CONTROL_SCHEMA_VERSION)
  assert.equal(event.metadata.claimsInvalidated, true)
  const removals = event.metadata.leaveMemberRestrictions
  assert.deepEqual(Object.keys(removals).sort(), ['department_head', 'employee', 'interviewer', 'line_manager', 'recruiter', 'team_lead'])
  assert.deepEqual(removals.employee.removed, [...LEAVE_MEMBER_RESTRICTED_PERMISSIONS].sort())
  assert.deepEqual(removals.line_manager.removed, ADMIN_ONLY.slice().sort())
  assert.ok(removals.employee.previousLeaveGrants.some(row => row.permissions.includes('manage_policies')))
  // The audit document is valid for the real schema (system actor, no account).
  await new AccessControlAuditEvent(event).validate()
})

test('the v7 migration notifies every active organization so products drop cached claims', async (t) => {
  const priorSecret = process.env.IDP_WEBHOOK_SECRET
  const priorFetch = global.fetch
  process.env.IDP_WEBHOOK_SECRET = 'idp-leave-v7-migration-test-secret-32chars'
  const bodies = []
  global.fetch = async (url, init) => {
    const payload = JSON.parse(init.body)
    bodies.push({ url: String(url), payload })
    return new Response(JSON.stringify({ received: true, event: payload.event, eventId: payload.eventId }), { status: 202, headers: { 'content-type': 'application/json' } })
  }
  try {
    t.mock.method(Organization, 'find', (filter) => {
      assert.deepEqual(filter, { 'members.status': 'active' })
      return { select: () => ({ lean: async () => [{ _id: 'org-synthetic-a', accessControl: { revision: 3 } }] }) }
    })
    t.mock.method(AccessControlPolicy, 'findOne', async () => ({ schemaVersion: 6, revision: 2, roles: v6Roles(), async save() { return this } }))
    t.mock.method(Account, 'updateMany', async () => ({ modifiedCount: 1 }))
    let fanoutQueued = false
    const policy = await getOrCreateGlobalAccessPolicy()
    // The fan-out runs after the triggering request returns (review N2).
    assert.equal(policy.schemaVersion, ACCESS_CONTROL_SCHEMA_VERSION)
    await waitForSchemaMigrationFanout().then(() => { fanoutQueued = true })
    assert.ok(fanoutQueued)
    const leave = bodies.filter(body => body.payload.event === 'organization.access_control.updated' && /:5002\//.test(body.url))
    assert.equal(leave.length, 1, 'Leave receives the access-control event')
    assert.equal(leave[0].payload.data.organizationId, 'org-synthetic-a')
    assert.equal(leave[0].payload.data.source, 'global')
    assert.equal(leave[0].payload.data.action, 'schema.migrated')
    assert.ok(!('appIds' in leave[0].payload.data), 'schema.migrated stays organization-wide')
  } finally {
    global.fetch = priorFetch
    if (priorSecret === undefined) delete process.env.IDP_WEBHOOK_SECRET
    else process.env.IDP_WEBHOOK_SECRET = priorSecret
  }
})

test('this build never downgrades a newer policy written by a later schema', async (t) => {
  let saves = 0, invalidations = 0
  const newer = { schemaVersion: ACCESS_CONTROL_SCHEMA_VERSION + 1, revision: 77, roles: structuredClone(DEFAULT_ACCESS_ROLES), async save() { saves += 1; return this } }
  t.mock.method(AccessControlPolicy, 'findOne', async () => newer)
  t.mock.method(Account, 'updateMany', async () => { invalidations += 1; return { modifiedCount: 1 } })
  const result = await getOrCreateGlobalAccessPolicy()
  assert.equal(result.schemaVersion, ACCESS_CONTROL_SCHEMA_VERSION + 1)
  assert.equal(result.revision, 77)
  assert.equal(saves, 0)
  assert.equal(invalidations, 0)
})

test('claims invalidation after the v7 save is retried, and a final failure is logged, not thrown', async (t) => {
  t.mock.method(console, 'error', () => {})
  let calls = 0
  t.mock.method(AccessControlPolicy, 'findOne', async () => ({ schemaVersion: 6, revision: 1, roles: v6Roles(), async save() { return this } }))
  t.mock.method(Account, 'updateMany', async () => { calls += 1; if (calls < 3) throw new Error('transient'); return { modifiedCount: 1 } })
  assert.equal((await getOrCreateGlobalAccessPolicy()).schemaVersion, ACCESS_CONTROL_SCHEMA_VERSION)
  assert.equal(calls, 3)

  const audits = []
  t.mock.method(AccessControlAuditEvent, 'create', async (doc) => { audits.push(doc); return doc })
  t.mock.method(AccessControlPolicy, 'findOne', async () => ({ schemaVersion: 6, revision: 1, roles: v6Roles(), async save() { return this } }))
  let failing = 0
  t.mock.method(Account, 'updateMany', async () => { failing += 1; throw new Error('down') })
  assert.equal((await getOrCreateGlobalAccessPolicy()).schemaVersion, ACCESS_CONTROL_SCHEMA_VERSION)
  assert.equal(failing, 3)
  assert.equal(audits[0].metadata.claimsInvalidated, false)
  assert.ok(console.error.mock.calls.some(call => /NOT invalidated/.test(String(call.arguments[0]))))
})

test('a staff member whose remaining Leave ids are all denied still receives an empty Leave key', async () => {
  const member = {
    account: 'acct-denied', status: 'active', role: 'staff', appAccess: { mode: 'selected', appIds: [LEAVE] },
    accessControl: { roleKeys: [], grants: [], denies: [{ appId: LEAVE, permissions: v6Leave() }] }
  }
  const organization = { _id: 'org-synthetic', members: [member], departments: [], accessControl: { revision: 1 } }
  const authorization = await resolveOrganizationAuthorization({ account: { _id: member.account, teams: [] }, organization, member, policy: { revision: 1, roles: DEFAULT_ACCESS_ROLES } })
  assert.ok(Object.hasOwn(authorization.permissionsByApp, LEAVE))
  assert.deepEqual(authorization.permissionsByApp[LEAVE], [])
})

test('the Leave restriction leaves the same permission in other products alone', () => {
  for (const sourceRole of ['staff', 'recruiter', 'interviewer']) {
    assert.ok(!getDefaultRolePermissions(sourceRole, LEAVE).includes('view_analytics'))
  }
  const upgraded = upgradeLeaveMemberRestrictions(v6Roles()).find(role => role.key === 'employee')
  const before = DEFAULT_ACCESS_ROLES.find(role => role.key === 'employee')
  for (const appId of ['smarthr', 'lms']) {
    assert.deepEqual(upgraded.grants.filter(row => row.appId === appId), before.grants.filter(row => row.appId === appId))
  }
})

test('a manager role whose Leave rows all disappear keeps approve_leaves when it held it, and none otherwise', async () => {
  const roles = v6Roles()
  const lineManager = roles.find(role => role.key === 'line_manager')
  lineManager.grants = [...lineManager.grants.filter(row => row.appId !== LEAVE), { appId: LEAVE, permissions: ['approve_leaves', 'manage_policies'] }]
  const teamLead = roles.find(role => role.key === 'team_lead')
  teamLead.grants = [...teamLead.grants.filter(row => row.appId !== LEAVE), { appId: LEAVE, permissions: ['manage_leaves'] }]
  const upgraded = upgradeLeaveMemberRestrictions(roles)
  assert.deepEqual(leaveOf(upgraded.find(role => role.key === 'line_manager')), ['approve_leaves'])
  const lead = upgraded.find(role => role.key === 'team_lead')
  assert.equal(lead.grants.filter(row => row.appId === LEAVE).length, 0)

  // The signed matrix still carries the Leave key (empty) for that team lead.
  const member = { account: 'acct-lead', status: 'active', role: 'staff', appAccess: { mode: 'selected', appIds: [LEAVE] } }
  const organization = { _id: 'org-synthetic', members: [member], departments: [], accessControl: { revision: 1 } }
  const onlyLead = upgraded.filter(role => role.key === 'team_lead').map(role => ({ ...role, sourceOrganizationRoles: [] }))
  const authorization = await resolveOrganizationAuthorization({
    account: { _id: member.account, teams: [{ organization: 'org-synthetic', role: 'team_lead', isActive: true }] },
    organization, member, policy: { revision: 1, roles: onlyLead }
  })
  assert.deepEqual(authorization.permissionsByApp[LEAVE], [])
})

test('pre-deploy report lists only members who did Leave admin and lose it in v7', async () => {
  const { findStaffLeaveAdministrators } = await import('../scripts/report-leave-staff-administrators.mjs')
  const accounts = [
    { _id: 'acc-staff', sub: 'sub-staff', email: 'staff@example.test' },
    { _id: 'acc-hr', sub: 'sub-hr', email: 'hr@example.test' },
    { _id: 'acc-granted', sub: 'sub-granted', email: 'granted@example.test' },
    { _id: 'acc-lead', sub: 'sub-lead', email: 'lead@example.test' }
  ]
  const organizations = [
    { _id: 'org-a', name: 'Synthetic A', members: [
      { account: 'acc-staff', role: 'staff', status: 'active' },
      { account: 'acc-hr', role: 'hr_manager', status: 'active' },
      { account: 'acc-granted', role: 'staff', status: 'active', accessControl: { grants: [{ appId: LEAVE, permissions: ['manage_policies'] }] } }
    ] },
    { _id: 'org-b', name: 'Synthetic B', members: [
      { account: 'acc-lead', role: 'staff', status: 'active' },
      { account: 'acc-hr', role: 'owner', status: 'active' }
    ] }
  ]
  const auditEntries = [
    { action: 'leave_policy_updated', organizationId: 'org-a', performedBy: 'sub-staff', performedAt: '2026-11-01T00:00:00Z' },
    { action: 'leave_balance_updated', organizationId: 'org-a', performedBy: 'sub-staff', performedAt: '2026-11-03T00:00:00Z' },
    { action: 'leave_policy_updated', organizationId: 'org-a', performedBy: 'sub-hr' },
    { action: 'leave_policy_updated', organizationId: 'org-a', performedBy: 'sub-granted' },
    { action: 'leave_request_created', organizationId: 'org-b', performedBy: 'sub-lead' },
    { action: 'public_holiday_created', organizationId: 'org-b', performedBy: 'sub-lead' },
    { action: 'leave_policy_updated', organizationId: 'org-unknown', performedBy: 'sub-staff' }
  ]
  const report = findStaffLeaveAdministrators({ auditEntries, organizations, accounts })
  assert.deepEqual(report.map(row => row.organizationId), ['org-b', 'org-a'], 'orgs without an HR manager or admin come first')
  const orgA = report.find(row => row.organizationId === 'org-a')
  assert.equal(orgA.hasHrManagerOrAdmin, true)
  assert.deepEqual(orgA.affectedActors.map(actor => [actor.email, actor.actions]), [['staff@example.test', 2]])
  assert.equal(orgA.affectedActors[0].lastActionAt.toISOString(), '2026-11-03T00:00:00.000Z')
  assert.deepEqual(orgA.actorsKeepingAccess.map(actor => actor.email), ['granted@example.test'])
  const orgB = report.find(row => row.organizationId === 'org-b')
  assert.equal(orgB.hasHrManagerOrAdmin, false)
  assert.deepEqual(orgB.affectedActors.map(actor => [actor.email, actor.actions]), [['lead@example.test', 1]])
})

// Review N1: access-control webhooks say who and which products changed, so
// Leave signs out only what the change can affect.
async function captureAccessControlEvents(t, run) {
  const priorSecret = process.env.IDP_WEBHOOK_SECRET
  const priorFetch = global.fetch
  process.env.IDP_WEBHOOK_SECRET = 'idp-leave-v7-scope-test-secret-32-chars'
  const events = []
  global.fetch = async (url, init) => {
    const payload = JSON.parse(init.body)
    if (/:5002\//.test(String(url)) && payload.event === 'organization.access_control.updated') events.push(payload.data)
    return new Response(JSON.stringify({ received: true, event: payload.event, eventId: payload.eventId }), { status: 202, headers: { 'content-type': 'application/json' } })
  }
  t.mock.method(AccessControlPolicy, 'findOne', async () => ({ schemaVersion: ACCESS_CONTROL_SCHEMA_VERSION, revision: 50, roles: structuredClone(DEFAULT_ACCESS_ROLES), async save() { return this } }))
  t.mock.method(Account, 'updateMany', async () => ({ modifiedCount: 1 }))
  t.mock.method(Account, 'findById', () => ({ select: () => ({ lean: async () => ({ sub: 'sub-synthetic-member' }) }) }))
  t.mock.method(Organization, 'find', () => ({ select: () => ({ lean: async () => [{ _id: 'org-synthetic-a' }] }) }))
  t.mock.method(Organization, 'updateMany', async () => ({ modifiedCount: 0 }))
  try {
    await run()
  } finally {
    global.fetch = priorFetch
    if (priorSecret === undefined) delete process.env.IDP_WEBHOOK_SECRET
    else process.env.IDP_WEBHOOK_SECRET = priorSecret
  }
  return events
}

const actor = { _id: '64b0000000000000000000ac', email: 'admin@example.test', sub: 'sub-admin' }
const syntheticOrganization = (overrides = []) => ({
  _id: 'org-synthetic-a', name: 'Synthetic A',
  members: [{ account: '64b0000000000000000000a1', status: 'active', role: 'staff', accessControl: { roleKeys: [], grants: [], denies: [] } }],
  accessControl: { revision: 4, roleOverrides: overrides },
  async save() { return this }
})

test('changedPermissionAppIds reports only products whose grants or denies differ', () => {
  assert.deepEqual(changedPermissionAppIds(
    { grants: [{ appId: 'payroll-management', permissions: ['a'] }, { appId: LEAVE, permissions: ['view_own_leaves'] }], denies: [] },
    { grants: [{ appId: 'payroll-management', permissions: ['a', 'b'] }, { appId: LEAVE, permissions: ['view_own_leaves'] }], denies: [{ appId: 'identity', permissions: ['x'] }] }
  ), ['identity', 'payroll-management'])
  assert.deepEqual(changedPermissionAppIds({ grants: [{ appId: LEAVE, permissions: ['a', 'b'] }] }, { grants: [{ appId: LEAVE, permissions: ['b', 'a'] }] }), [])
})

test('a member permission change is member-scoped with the subject and the changed products', async (t) => {
  const organization = syntheticOrganization()
  const events = await captureAccessControlEvents(t, () => saveMemberAccessControl({
    organization, accountId: '64b0000000000000000000a1', actor,
    input: { roleKeys: [], grants: [{ appId: 'payroll-management', permissions: ['payslip:view:own'] }], denies: [] }
  }))
  assert.equal(events.length, 1)
  assert.equal(events[0].scope, 'member')
  assert.equal(events[0].subject, 'sub-synthetic-member')
  assert.deepEqual(events[0].appIds, ['payroll-management'])
})

test('a member role-key change is member-scoped but names no products (any may change)', async (t) => {
  const organization = syntheticOrganization([{ roleKey: 'leave_coordinator', grants: [], denies: [], isActive: true }])
  const events = await captureAccessControlEvents(t, () => saveMemberAccessControl({
    organization, accountId: '64b0000000000000000000a1', actor, input: { roleKeys: ['leave_coordinator'], grants: [], denies: [] }
  }))
  assert.equal(events[0].scope, 'member')
  assert.ok(!('appIds' in events[0]))
})

test('an organization override change names only the products it changed', async (t) => {
  const organization = syntheticOrganization([{ roleKey: 'employee', grants: [{ appId: 'performance-management', permissions: ['okr:view:team'] }], denies: [], isActive: true }])
  const events = await captureAccessControlEvents(t, () => saveOrganizationRoleOverride({
    organization, actor,
    input: { key: 'employee', grants: [{ appId: 'performance-management', permissions: ['okr:view:team'] }, { appId: LEAVE, permissions: ['manage_policies'] }], denies: [] }
  }))
  assert.equal(events[0].scope, 'organization')
  assert.deepEqual(events[0].appIds, [LEAVE])
})

test('removing an override that members were assigned is organization-wide for every product', async (t) => {
  const organization = syntheticOrganization([{ roleKey: 'leave_coordinator', grants: [{ appId: 'payroll-management', permissions: ['a'] }], denies: [], isActive: true }])
  organization.members[0].accessControl.roleKeys = ['leave_coordinator']
  const events = await captureAccessControlEvents(t, () => deleteOrganizationRoleOverride({ organization, key: 'leave_coordinator', actor }))
  assert.equal(events[0].scope, 'organization')
  assert.ok(!('appIds' in events[0]))
})

test('a global role edit names its changed products, and a source-role change names none', async (t) => {
  const performanceOnly = await captureAccessControlEvents(t, async () => {
    const employee = DEFAULT_ACCESS_ROLES.find(role => role.key === 'employee')
    await saveGlobalRole({ ...structuredClone(employee), grants: [...employee.grants.filter(row => row.appId !== 'performance-management'), { appId: 'performance-management', permissions: ['okr:view:own'] }] }, actor)
  })
  assert.equal(performanceOnly[0].source, 'global')
  assert.deepEqual(performanceOnly[0].appIds, ['performance-management'])

  const custom = { key: 'synthetic_custom', name: 'Synthetic', sourceOrganizationRoles: [], sourceTeamRoles: [], grants: [{ appId: 'payroll-management', permissions: ['payslip:view:own'] }], denies: [] }
  const created = await captureAccessControlEvents(t, () => saveGlobalRole(custom, actor))
  assert.deepEqual(created[0].appIds, ['payroll-management'])
})

// Review H1 of b1661799: changes with side effects beyond the role's own rows
// must not be narrowed to those rows, or Leave keeps stale elevated sessions.
const LEAVE_RELEVANT = ['leave-management', 'identity']
const leaveWouldSignOut = (event) => !Array.isArray(event.appIds) || event.appIds.some(appId => LEAVE_RELEVANT.includes(appId))

test('deleting a global role is never narrowed: an org override of it may have granted Leave authority', async (t) => {
  const custom = { key: 'synthetic_custom', name: 'Synthetic', sourceOrganizationRoles: ['staff'], sourceTeamRoles: [],
    grants: [{ appId: 'payroll-management', permissions: ['payslip:view:own'] }], denies: [], isActive: true, locked: false }
  const policy = { schemaVersion: ACCESS_CONTROL_SCHEMA_VERSION, revision: 50, roles: [...structuredClone(DEFAULT_ACCESS_ROLES), custom], async save() { return this } }
  const organization = { _id: 'org-synthetic-a', departments: [],
    members: [{ account: 'acc-synthetic-1', status: 'active', role: 'staff', accessControl: { roleKeys: [], grants: [], denies: [] } }],
    accessControl: { revision: 3, roleOverrides: [{ roleKey: 'synthetic_custom', grants: [{ appId: LEAVE, permissions: ['approve_all_leaves'] }], denies: [], isActive: true }] } }
  const account = { _id: 'acc-synthetic-1', teams: [] }
  const before = await resolveOrganizationAuthorization({ account, organization, policy })
  const events = await captureAccessControlEvents(t, async () => {
    t.mock.method(AccessControlPolicy, 'findOne', async () => policy)
    await deleteGlobalRole('synthetic_custom', actor)
  })
  const after = await resolveOrganizationAuthorization({ account, organization, policy })
  assert.ok(before.permissionsByApp[LEAVE].includes('approve_all_leaves'))
  assert.ok(!after.permissionsByApp[LEAVE].includes('approve_all_leaves'), 'the override grant is revoked by the deletion')
  assert.equal(events.length, 1)
  assert.equal(events[0].action, 'role.deleted')
  assert.ok(!('appIds' in events[0]), 'role deletion names no products')
  assert.ok(leaveWouldSignOut(events[0]))
})

test('creating a sourced global role is never narrowed: it activates org overrides of the same key', async (t) => {
  const sourced = { key: 'synthetic_sourced', name: 'Synthetic sourced', sourceOrganizationRoles: ['staff'], sourceTeamRoles: [],
    grants: [{ appId: 'payroll-management', permissions: ['payslip:view:own'] }], denies: [] }
  const events = await captureAccessControlEvents(t, () => saveGlobalRole(sourced, actor))
  assert.equal(events[0].action, 'role.created')
  assert.ok(!('appIds' in events[0]))
})

test('deleting an override with Leave rows that no member holds names Leave, so the org is signed out', async (t) => {
  const organization = syntheticOrganization([{ roleKey: 'employee', grants: [{ appId: LEAVE, permissions: ['manage_policies'] }], denies: [], isActive: true }])
  const events = await captureAccessControlEvents(t, () => deleteOrganizationRoleOverride({ organization, key: 'employee', actor }))
  assert.equal(events[0].scope, 'organization')
  assert.deepEqual(events[0].appIds, [LEAVE])
  assert.ok(leaveWouldSignOut(events[0]))
})

test('deleting an inactive override brings the global role back, so no products are named', async (t) => {
  const organization = syntheticOrganization([{ roleKey: 'employee', grants: [{ appId: 'payroll-management', permissions: ['a'] }], denies: [], isActive: false }])
  const events = await captureAccessControlEvents(t, () => deleteOrganizationRoleOverride({ organization, key: 'employee', actor }))
  assert.ok(!('appIds' in events[0]))
  assert.ok(leaveWouldSignOut(events[0]))
})

// QA m1: a pre-v7 build sharing the database rewrites the version to 6 while
// the roles stay restricted. Re-marking it v7 must have no side effects.
test('re-marking a downgraded policy as v7 sends no webhook, no claims bump and no audit', async (t) => {
  t.mock.method(console, 'warn', () => {})
  const first = { schemaVersion: 6, revision: 30, roles: v6Roles(), async save() { return this } }
  t.mock.method(AccessControlPolicy, 'findOne', async () => first)
  let invalidations = 0
  t.mock.method(Account, 'updateMany', async () => { invalidations += 1; return { modifiedCount: 1 } })
  const audits = []
  t.mock.method(AccessControlAuditEvent, 'create', async (doc) => { audits.push(doc); return doc })
  let organizationLookups = 0
  t.mock.method(Organization, 'find', () => { organizationLookups += 1; return { select: () => ({ lean: async () => [{ _id: 'org-synthetic-a' }] }) } })
  const migrated = await getOrCreateGlobalAccessPolicy()
  await waitForSchemaMigrationFanout()
  assert.equal(migrated.schemaVersion, ACCESS_CONTROL_SCHEMA_VERSION)
  assert.deepEqual([invalidations, audits.length, organizationLookups], [1, 1, 1], 'the real migration has its side effects once')

  // What a v6 build does to a v7 policy: version 7 -> 6, revision +1, roles kept.
  migrated.schemaVersion = 6
  migrated.revision += 1
  const restrictedRoles = structuredClone(migrated.roles)
  const remarked = await getOrCreateGlobalAccessPolicy()
  await waitForSchemaMigrationFanout()
  assert.equal(remarked.schemaVersion, ACCESS_CONTROL_SCHEMA_VERSION)
  assert.equal(remarked.revision, 32, 'revision is not bumped again')
  assert.deepEqual(remarked.roles, restrictedRoles)
  assert.deepEqual([invalidations, audits.length, organizationLookups], [1, 1, 1], 'no second claims bump, audit or sign-out wave')
  assert.ok(console.warn.mock.calls.some(call => /nothing to migrate/.test(String(call.arguments[0]))))
})

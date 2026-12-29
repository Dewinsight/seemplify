import assert from 'node:assert/strict'
import test from 'node:test'
import { DEFAULT_ACCESS_ROLES, ACCESS_CONTROL_SCHEMA_VERSION, PRODUCT_PERMISSION_CATALOG } from '../src/config/accessControlCatalog.js'
import {
  addOpenPermissions, authorizationOpensApp, describeV10Removals, effectiveAppAccess,
  resolveOrganizationAuthorization, upgradeV10MemberRestrictions
} from '../src/services/accessControlService.js'
import { firstPartyAppAccessDecision } from '../src/utils/externalProductAccess.js'
import { getHubApps } from '../src/config/hubApps.js'
import { markAppNotOpen, signInPolicy } from '../src/services/signInPolicy.js'

const policy = { schemaVersion: ACCESS_CONTROL_SCHEMA_VERSION, revision: 1, roles: DEFAULT_ACCESS_ROLES }
const RECRUITING = ['view_jobs', 'manage_jobs', 'view_candidates', 'manage_candidates', 'manage_interviews', 'view_analytics']

async function authorize({ role = 'staff', teamRole, appAccess, roleKeys = [], grants = [], denies = [], overrides = [], roles } = {}) {
  const member = { account: 'a1', status: 'active', role, appAccess, accessControl: { roleKeys, grants, denies } }
  return resolveOrganizationAuthorization({
    account: { _id: 'a1', teams: teamRole ? [{ organization: 'o1', role: teamRole, isActive: true }] : [] },
    organization: { _id: 'o1', members: [member], departments: [], accessControl: { revision: 1, roleOverrides: overrides } },
    member,
    policy: roles ? { ...policy, roles } : policy
  })
}
const row = (appId, ...permissions) => [{ appId, permissions }]
const held = (authorization, appId = 'smarthr') => authorization.permissionsByApp[appId]
const lacksRecruiting = (authorization) => assert.deepEqual(RECRUITING.filter((id) => held(authorization).includes(id)), [])

test('staff do not open Recruiter or Experience, but keep People Transitions and their own apps', async () => {
  const staff = await authorize()
  lacksRecruiting(staff)
  assert.deepEqual(held(staff), ['people_transitions.open'])
  assert.equal(authorizationOpensApp(staff, 'experience-management'), false)
  assert.equal(authorizationOpensApp(staff, 'people-transitions'), true)
  for (const appId of ['leave-management', 'time-attendance', 'performance-management', 'payroll-management', 'seemplify-learning', 'approver', 'messaging', 'outline', 'openwebui']) {
    assert.equal(authorizationOpensApp(staff, appId), true, appId)
  }
})

test('staff hold nothing over other people in Payroll, Approver or Learning', async () => {
  const staff = await authorize()
  assert.deepEqual(held(staff, 'payroll-management'), ['app.open', 'compensation:view:own', 'payslip:download:own', 'payslip:view:own'])
  assert.deepEqual(held(staff, 'approver'), ['app.open', 'projects.submit'])
  assert.deepEqual(held(staff, 'seemplify-learning'), ['app.open', 'courses.learn', 'workspace.access'])
})

test('a manager can request a hire and see their team\'s pay, not candidates or pay changes', async () => {
  for (const teamRole of ['line_manager', 'team_lead']) {
    const manager = await authorize({ teamRole })
    lacksRecruiting(manager)
    assert.ok(held(manager).includes('request_hire'))
    assert.ok(held(manager, 'payroll-management').includes('salary:propose:team'))
    for (const id of ['compensation:manage:team', 'bonus:approve:team', 'compensation:manage:own']) assert.ok(!held(manager, 'payroll-management').includes(id), id)
  }
})

test('an interviewer who leads a team still only gives interview feedback', async () => {
  const interviewer = await authorize({ role: 'interviewer', teamRole: 'line_manager' })
  assert.ok(held(interviewer).includes('app.open') && held(interviewer).includes('submit_interview_feedback'))
  lacksRecruiting(interviewer)
})

test('staff who are also interviewers get their interviews, not every candidate', async () => {
  const both = await authorize({ roleKeys: ['interviewer'] })
  assert.deepEqual(held(both), ['app.open', 'people_transitions.open', 'submit_interview_feedback'])
  const recruiterToo = await authorize({ roleKeys: ['recruiter'] })
  assert.ok(RECRUITING.every((id) => held(recruiterToo).includes(id)))
  // A custom role that gives one recruiting permission gives only that one.
  const jobsOnly = { ...DEFAULT_ACCESS_ROLES[0], key: 'jobs_only', sourceOrganizationRoles: [], grants: row('smarthr', 'view_jobs'), locked: false }
  const helper = await authorize({ roleKeys: ['jobs_only'], roles: [...DEFAULT_ACCESS_ROLES, jobsOnly] })
  assert.deepEqual(held(helper), ['app.open', 'people_transitions.open', 'view_jobs'])
})

test('opening Recruiter for managers works, although their role holds no recruiting work', async () => {
  const overrides = [{ roleKey: 'line_manager', grants: row('smarthr', 'app.open'), denies: [], isActive: true }]
  const byRole = await authorize({ teamRole: 'line_manager', overrides })
  assert.ok(RECRUITING.every((id) => held(byRole).includes(id)))
  lacksRecruiting(await authorize({ overrides }))
})

test('any app can be opened or closed for a role, and for one person over the role', async () => {
  for (const { appId } of PRODUCT_PERMISSION_CATALOG.filter((product) => product.appId !== 'identity')) {
    const off = [{ roleKey: 'employee', grants: [], denies: row(appId, 'app.open'), isActive: true }]
    const on = [{ roleKey: 'employee', grants: row(appId, 'app.open'), denies: [], isActive: true }]
    const opens = async (input) => held(await authorize(input), appId).includes('app.open')
    assert.equal(await opens({ overrides: off }), false, `${appId} closed for the role`)
    assert.equal(await opens({ overrides: on }), true, `${appId} opened for the role`)
    assert.equal(await opens({ overrides: off, grants: row(appId, 'app.open') }), true, `${appId} opened for one person`)
    assert.equal(await opens({ overrides: on, denies: row(appId, 'app.open') }), false, `${appId} closed for one person`)
    if (appId !== 'smarthr') assert.deepEqual(held(await authorize({ overrides: off }), appId), [], `${appId} leaves nothing usable`)
  }
})

test('opening Recruiter for one staff member gives them something to work with', async () => {
  const opened = await authorize({ grants: row('smarthr', 'app.open') })
  assert.ok(RECRUITING.every((id) => held(opened).includes(id)))
})

test('apps picked by hand for someone are kept, and nothing else opens', async () => {
  const picked = await authorize({ appAccess: { mode: 'selected', appIds: ['smarthr', 'leave-management'] } })
  assert.ok(held(picked).includes('view_candidates'))
  assert.deepEqual(effectiveAppAccess(picked), { mode: 'selected', appIds: ['smarthr', 'leave-management', 'community'] })
  const without = await authorize({ teamRole: 'line_manager', appAccess: { mode: 'selected', appIds: ['leave-management'] } })
  assert.deepEqual(held(without), [])
})

test('a custom role that already gives work inside an app keeps opening it', async () => {
  const hiring = { ...DEFAULT_ACCESS_ROLES[0], key: 'hiring_helper', sourceOrganizationRoles: [], grants: row('smarthr', 'view_jobs'), locked: false }
  assert.ok(held(await authorize({ roleKeys: ['hiring_helper'], roles: [...DEFAULT_ACCESS_ROLES, hiring] })).includes('app.open'))
  // Asking for a hire does not reveal candidates.
  lacksRecruiting(await authorize({ grants: row('smarthr', 'request_hire') }))
})

test('owners, admins and HR open every app', async () => {
  for (const role of ['owner', 'admin', 'hr_manager']) assert.deepEqual(effectiveAppAccess(await authorize({ role })), { mode: 'all', appIds: [] }, role)
})

test('sign-in is refused to an app none of the person\'s organizations opens', async () => {
  const apps = getHubApps()
  const staff = { id: 'o1', authorization: await authorize() }
  const hr = { id: 'o2', authorization: await authorize({ role: 'hr_manager' }) }
  const clientFor = (appId) => apps.find((app) => app.appId === appId).clientId
  const allowed = (appId, organizations) => firstPartyAppAccessDecision({ clientId: clientFor(appId), claims: { organizations }, apps }).allowed
  assert.equal(allowed('experience-management', [staff]), false)
  assert.equal(allowed('experience-management', [staff, hr]), true)
  assert.equal(allowed('leave-management', [staff]), true)
  assert.equal(allowed('smarthr', [staff]), true, 'staff still sign in for People Transitions')
  assert.equal(allowed('experience-management', []), true, 'someone still joining an organization is not blocked')
})

test('only a refused request is sent to the page that says who to ask', async () => {
  const check = [...signInPolicy.get('login').checks].find((entry) => entry.reason === 'app_not_open')
  const refused = {}
  markAppNotOpen(refused)
  markAppNotOpen(undefined)
  assert.equal(await check.check(refused), true)
  assert.equal(await check.check({}), false)
})

test('the upgrade trims stored built-in roles once, records it, and respects earlier edits', () => {
  const withoutOpen = (rows) => rows.map((entry) => ({ ...entry, permissions: entry.permissions.filter((id) => !id.endsWith('.open')) }))
  const old = DEFAULT_ACCESS_ROLES.map((role) => ({ ...role, grants: withoutOpen(role.grants), denies: [] }))
  const employee = old.find((role) => role.key === 'employee')
  employee.grants = employee.grants.filter((entry) => entry.appId !== 'outline')
  employee.grants.find((entry) => entry.appId === 'approver').permissions.push('projects.review.executive')
  const interviewer = old.find((role) => role.key === 'interviewer')
  interviewer.grants.find((entry) => entry.appId === 'smarthr').permissions.push('view_candidates')
  const custom = { ...employee, key: 'custom', locked: false, grants: row('approver', 'projects.review.executive') }
  const upgraded = addOpenPermissions(upgradeV10MemberRestrictions([...old, custom]))
  const find = (key) => upgraded.find((role) => role.key === key)
  const permissions = (key, appId) => find(key).grants.filter((entry) => entry.appId === appId).flatMap((entry) => entry.permissions)
  assert.deepEqual(permissions('employee', 'approver').sort(), ['app.open', 'projects.submit'])
  assert.deepEqual(permissions('employee', 'outline'), [], 'an app taken away earlier stays away')
  assert.ok(!permissions('interviewer', 'smarthr').includes('view_candidates'))
  assert.deepEqual(permissions('custom', 'approver'), ['projects.review.executive'])
  assert.deepEqual(describeV10Removals([...old, custom], upgraded).approver.employee.removed, ['projects.review.executive'])
  assert.deepEqual(addOpenPermissions(upgradeV10MemberRestrictions(upgraded)).map((role) => role.grants), upgraded.map((role) => role.grants))
})

test('the go-live report names people who used an app they would lose, and nobody else', async () => {
  const { findMembersLosingApps } = await import('../scripts/report-app-access-changes.mjs')
  const member = (account, role) => ({ account, role, status: 'active' })
  const launch = (account, appId) => ({ organization: 'o1', account, appId, count: 2, lastLaunchAt: new Date('2026-12-01') })
  const rows = await findMembersLosingApps({
    policy: { ...policy, schemaVersion: 9 },
    organizations: [{ _id: 'o1', name: 'Test', members: [member('a1', 'staff'), member('a2', 'recruiter')] }],
    accounts: [{ _id: 'a1', email: 'staff@example.test' }, { _id: 'a2', email: 'recruiter@example.test' }],
    launches: [launch('a1', 'smarthr'), launch('a1', 'leave-management'), launch('a2', 'smarthr')]
  })
  assert.deepEqual(rows.map((entry) => [entry.email, entry.appId]), [['staff@example.test', 'smarthr']])
})

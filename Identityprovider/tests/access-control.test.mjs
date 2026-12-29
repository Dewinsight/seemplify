import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

import {
  ACCESS_CONTROL_SCHEMA_VERSION,
  DEFAULT_ACCESS_ROLES,
  HR_MANAGER_TOP_LEVEL_EXCLUSIONS,
  INTERVIEWER_RESTRICTED_PERMISSIONS,
  MEMBER_RESTRICTED_PERMISSION_EXCLUSIONS,
  PAYROLL_FINANCE_PERMISSIONS,
  PAYROLL_FINANCE_ROLE_KEY,
  PRODUCT_PERMISSION_CATALOG,
  getDefaultRolePermissions,
  getPermissionDefinition
} from '../src/config/accessControlCatalog.js'
import {
  mergeDefaultRoles,
  replaceProductPermissionRows,
  resolveOrganizationAuthorization,
  sanitizePermissionRows
} from '../src/services/accessControlService.js'
import { canServiceManageProduct } from '../src/routes/productAccessControl.js'
import { LMS_ROLE_PERMISSIONS } from '../src/models/LmsRole.js'
import { requireSameOriginMutation } from '../src/middleware/sameOriginMutation.js'
import { getAllOrganizationManagedHubApps } from '../src/config/hubApps.js'
import { getPermissionsForRole, getRegisteredApps } from '../src/utils/permissions.js'

const policy = {
  revision: 7,
  roles: DEFAULT_ACCESS_ROLES
}

test('permission catalogue and built-in roles contain only unique known tokens', () => {
  const appIds = PRODUCT_PERMISSION_CATALOG.map((entry) => entry.appId)
  assert.equal(new Set(appIds).size, appIds.length)

  for (const product of PRODUCT_PERMISSION_CATALOG) {
    const permissionIds = product.permissions.map((permission) => permission.id)
    assert.equal(new Set(permissionIds).size, permissionIds.length, `${product.appId} contains duplicate permissions`)
  }

  for (const role of DEFAULT_ACCESS_ROLES) {
    for (const row of [...role.grants, ...role.denies]) {
      assert.ok(appIds.includes(row.appId), `${role.key} references unknown product ${row.appId}`)
      for (const permissionId of row.permissions) {
        assert.ok(
          permissionId === '*' || getPermissionDefinition(row.appId, permissionId),
          `${role.key} references unknown permission ${row.appId}:${permissionId}`
        )
      }
    }
  }

  for (const exclusions of [MEMBER_RESTRICTED_PERMISSION_EXCLUSIONS, HR_MANAGER_TOP_LEVEL_EXCLUSIONS]) {
    for (const [appId, permissionIds] of Object.entries(exclusions)) {
      for (const permissionId of permissionIds) {
        const definition = getPermissionDefinition(appId, permissionId)
        assert.ok(definition, `exclusion references unknown permission ${appId}:${permissionId}`)
        assert.notEqual(definition.delegable, false, `non-delegable permission does not need an exclusion ${appId}:${permissionId}`)
      }
    }
  }
})

test('every ordinary organization role receives every non-administrative permission across all products', () => {
  for (const sourceRole of ['staff', 'recruiter', 'interviewer']) {
    for (const product of PRODUCT_PERMISSION_CATALOG) {
      const expected = product.permissions
        .filter((permission) => permission.delegable !== false)
        .map((permission) => permission.id)
        .filter((permissionId) => !(MEMBER_RESTRICTED_PERMISSION_EXCLUSIONS[product.appId] || []).includes(permissionId) ||
          // Recruiters and interviewers open Recruiter; recruiters also read
          // hiring requests, because they fill them.
          (product.appId === 'smarthr' && sourceRole !== 'staff' && permissionId === 'app.open') ||
          (sourceRole === 'recruiter' && permissionId === 'view_hiring_requests'))
        .filter((permissionId) => sourceRole !== 'interviewer' || product.appId !== 'smarthr' ||
          !INTERVIEWER_RESTRICTED_PERMISSIONS.includes(permissionId))
        .sort()
      assert.deepEqual(
        getDefaultRolePermissions(sourceRole, product.appId),
        expected,
        `${sourceRole} does not have the complete non-admin ${product.appId} baseline`
      )
    }
  }

  assert.ok(getDefaultRolePermissions('staff', 'messaging').includes('members.view'))
  assert.ok(getDefaultRolePermissions('staff', 'messaging').includes('calls.start'))
  assert.ok(getDefaultRolePermissions('staff', 'messaging').includes('notifications.read'))
  assert.ok(!getDefaultRolePermissions('staff', 'messaging').includes('members.manage'))
  assert.ok(!getDefaultRolePermissions('staff', 'identity').includes('access.manage'))
})

test('legacy permission helpers use the same all-product role policy', () => {
  assert.deepEqual(getRegisteredApps().sort(), PRODUCT_PERMISSION_CATALOG.map((product) => product.appId).sort())
  for (const sourceRole of ['staff', 'recruiter', 'interviewer', 'hr_manager', 'admin']) {
    for (const product of PRODUCT_PERMISSION_CATALOG) {
      assert.deepEqual(
        getPermissionsForRole(sourceRole, product.appId),
        getDefaultRolePermissions(sourceRole, product.appId),
        `legacy helper drifted for ${sourceRole}:${product.appId}`
      )
    }
  }
})

test('HR manager matches admin across products except explicit top-level controls', () => {
  for (const product of PRODUCT_PERMISSION_CATALOG) {
    // Payroll is the deliberate exception (schema v9): admins hold settings, HR holds pay.
    const adminPermissions = getDefaultRolePermissions(product.appId === 'payroll-management' ? 'owner' : 'admin', product.appId)
    const expectedHrPermissions = adminPermissions.filter((permissionId) => (
      !(HR_MANAGER_TOP_LEVEL_EXCLUSIONS[product.appId] || []).includes(permissionId)
    ))
    assert.deepEqual(
      getDefaultRolePermissions('hr_manager', product.appId),
      expectedHrPermissions,
      `HR manager differs unexpectedly from admin for ${product.appId}`
    )
  }

  for (const [appId, permissionId] of [
    ['identity', 'members.remove'],
    ['lms', 'manage_lms_settings'],
    ['messaging', 'files.manage'],
    ['messaging', 'settings.manage'],
    ['community', 'articles.publish'],
    ['community', 'settings.manage'],
    ['experience-management', 'journeys.manage_roles'],
    ['approver', 'workflow.manage'],
    ['seemplify-learning', 'courses.manage']
  ]) assert.ok(getDefaultRolePermissions('hr_manager', appId).includes(permissionId), `HR manager lacks ${appId}:${permissionId}`)

  for (const [appId, permissionId] of [
    ['identity', 'access.manage'],
    ['identity', 'roles.assign'],
    ['identity', 'owner.transfer'],
    ['identity', 'organization.delete'],
    ['smarthr', 'manage_billing'],
    ['messaging', 'security.manage'],
    ['messaging', 'webhooks.manage']
  ]) assert.ok(!getDefaultRolePermissions('hr_manager', appId).includes(permissionId), `HR manager received protected ${appId}:${permissionId}`)
})

test('schema version seven preserves locked role baselines without replacing custom roles', () => {
  assert.equal(ACCESS_CONTROL_SCHEMA_VERSION, 10)
  const customRole = {
    key: 'project_coordinator', name: 'Project Coordinator', locked: false,
    sourceOrganizationRoles: [], sourceTeamRoles: [],
    grants: [{ appId: 'messaging', permissions: ['messages.read'] }], denies: []
  }
  const staleEmployee = {
    ...DEFAULT_ACCESS_ROLES.find((role) => role.key === 'employee'),
    grants: [{ appId: 'identity', permissions: ['organization.view'] }]
  }

  const merged = mergeDefaultRoles([staleEmployee, customRole], { refreshLocked: true })
  const refreshedEmployee = merged.find((role) => role.key === 'employee')
  const preservedCustom = merged.find((role) => role.key === 'project_coordinator')

  assert.ok(refreshedEmployee.grants.some((row) => (
    row.appId === 'messaging' && row.permissions.includes('messages.read')
  )))
  assert.deepEqual(preservedCustom.grants, customRole.grants)
})

test('competency defaults separate employee viewing, manager assessment and organisation configuration', () => {
  for (const sourceRole of ['staff', 'recruiter', 'interviewer']) {
    const permissions = getDefaultRolePermissions(sourceRole, 'performance-management')
    for (const action of ['assessment.view', 'evidence.view', 'evidence.create', 'report.view']) assert.ok(permissions.includes(`competency.${action}`))
    for (const action of ['role.manage', 'framework.manage', 'cycle.manage', 'assessment.launch', 'assessment.edit', 'assessment.finalise', 'assessment.reopen', 'assessment.exception', 'report.export', 'report.cohort', 'audit.view', 'ai.use', 'retention.manage']) assert.ok(!permissions.includes(`competency.${action}`), `${sourceRole} unexpectedly has ${action}`)
  }
  for (const sourceRole of ['owner', 'admin', 'hr_manager']) {
    const permissions = getDefaultRolePermissions(sourceRole, 'performance-management')
    for (const action of ['role.manage', 'assessment.finalise', 'assessment.reopen', 'report.export', 'audit.view']) assert.ok(permissions.includes(`competency.${action}`))
  }
})

test('Performance staff defaults match the product employee policy without team or private organization data', () => {
  const source = fs.readFileSync(new URL('../../performance/backend/middleware/rbac.js', import.meta.url), 'utf8')
  const definitions = source.slice(source.indexOf('const PERMISSIONS = {'), source.indexOf('\n};', source.indexOf('const PERMISSIONS = {')))
  const rows = [...definitions.matchAll(/^\s*'([^']+)'\s*:\s*\[([^\]]+)\]/gm)]
  const expected = rows.filter(([, , roles]) => roles.includes("'employee'")).map(([, id]) => id).sort()
  assert.ok(expected.length > 20)
  for (const role of ['staff', 'recruiter', 'interviewer']) {
    // Opening the app is Identity's own permission; Performance does not list it.
    assert.deepEqual(getDefaultRolePermissions(role, 'performance-management').filter((id) => id !== 'app.open'), expected, role)
  }
  for (const id of ['goal:assign:organization', 'goal:assign:all', 'okr:edit:all', 'okr:decide:all',
    'review:view:all', 'feedback:view:all', 'review:calibrate', 'succession:manage',
    'analytics:view:organization', 'talent_review:manage:organization', 'user:view:all', 'team:view:all']) {
    assert.ok(!expected.includes(id), `Staff must not inherit ${id}`)
  }
  for (const id of ['okr:view:organization', 'goal_period:view', 'review_cycle:view', 'recognition:create']) {
    assert.ok(expected.includes(id), `Shared capability must remain available: ${id}`)
  }
})

test('Performance manager defaults add scoped management without HR-only actions or absolute member denies', () => {
  const source = fs.readFileSync(new URL('../../performance/backend/middleware/rbac.js', import.meta.url), 'utf8')
  const definitions = source.slice(source.indexOf('const PERMISSIONS = {'), source.indexOf('\n};', source.indexOf('const PERMISSIONS = {')))
  const rolesByPermission = new Map([...definitions.matchAll(/^\s*'([^']+)'\s*:\s*\[([^\]]+)\]/gm)].map(([, id, roles]) => [id, roles]))
  for (const role of ['line_manager', 'team_lead']) {
    const permissions = getDefaultRolePermissions(role, 'performance-management')
    for (const id of permissions.filter((id) => id !== 'app.open')) {
      assert.match(rolesByPermission.get(id) || '', /'employee'|'line_manager'|'team_lead'/, `${role} received HR-only ${id}`)
    }
    for (const id of ['review:conduct:direct_reports', 'okr:assign:direct_reports', 'team:view:members',
      'talent_review:manage:team', 'competency.assessment.launch', 'competency.report.cohort']) assert.ok(permissions.includes(id))
    for (const id of ['okr:view:department', 'goal:assign:department', 'succession:manage', 'review:view:all']) assert.ok(!permissions.includes(id))
    assert.deepEqual(DEFAULT_ACCESS_ROLES.find(entry => entry.key === role).denies.filter(row => row.appId === 'performance-management'), [])
  }
  const department = getDefaultRolePermissions('department_head', 'performance-management')
  assert.ok(department.includes('okr:view:department'))
  assert.ok(department.includes('goal:assign:department'))
  assert.ok(!department.includes('goal:assign:organization'))
  const allPerformance = PRODUCT_PERMISSION_CATALOG.find(entry => entry.appId === 'performance-management').permissions.map(entry => entry.id).sort()
  for (const role of ['hr_manager', 'admin', 'owner']) assert.deepEqual(getDefaultRolePermissions(role, 'performance-management'), allPerformance)
})

test('effective Performance authority follows actual team and department relationships', async () => {
  const member = { account: 'account-staff', status: 'active', role: 'staff', appAccess: { mode: 'selected', appIds: ['performance-management'] } }
  const organization = { _id: 'org-current', members: [member], departments: [], accessControl: { revision: 1 } }
  const resolve = (teams = [], departments = []) => resolveOrganizationAuthorization({
    account: { _id: member.account, teams }, organization: { ...organization, departments }, member, policy
  })
  for (const teams of [[], [{ organization: 'org-other', role: 'line_manager', isActive: true }], [{ organization: 'org-current', role: 'line_manager', isActive: false }]]) {
    const authorization = await resolve(teams)
    assert.ok(!authorization.permissionsByApp['performance-management'].includes('review:conduct:direct_reports'))
  }
  for (const role of ['line_manager', 'team_lead']) {
    const authorization = await resolve([{ organization: 'org-current', role, isActive: true }])
    assert.ok(authorization.permissionsByApp['performance-management'].includes('review:conduct:direct_reports'))
    assert.ok(!authorization.permissionsByApp['performance-management'].includes('review:view:all'))
  }
  const department = await resolve([], [{ headAccount: member.account }])
  assert.ok(department.permissionsByApp['performance-management'].includes('goal:assign:department'))
  assert.ok(!department.permissionsByApp['performance-management'].includes('goal:assign:organization'))
})

test('explicit Performance custom roles, organization overrides and member exceptions remain deliberate authority', async () => {
  const member = { account: 'account-custom', status: 'active', role: 'staff', appAccess: { mode: 'selected', appIds: ['performance-management'] },
    accessControl: { roleKeys: ['custom_reviewer'], grants: [{ appId: 'performance-management', permissions: ['goal:assign:organization'] }], denies: [] } }
  const custom = { key: 'custom_reviewer', name: 'Custom reviewer', sourceOrganizationRoles: [], sourceTeamRoles: [],
    grants: [{ appId: 'performance-management', permissions: ['feedback:view:all'] }], denies: [], locked: false }
  const organization = { _id: 'org-custom', members: [member], departments: [], accessControl: { roleOverrides: [
    { roleKey: 'employee', grants: [{ appId: 'performance-management', permissions: ['review:view:all'] }], denies: [] }
  ] } }
  const authorization = await resolveOrganizationAuthorization({ account: { _id: member.account, teams: [] }, organization, member, policy: { ...policy, roles: [...DEFAULT_ACCESS_ROLES, custom] } })
  for (const id of ['feedback:view:all', 'review:view:all', 'goal:assign:organization']) assert.ok(authorization.permissionsByApp['performance-management'].includes(id))
  assert.ok(!authorization.permissionsByApp['performance-management'].includes('admin:settings'))
  member.accessControl.denies = [{ appId: 'performance-management', permissions: ['goal:assign:organization'] }]
  const denied = await resolveOrganizationAuthorization({ account: { _id: member.account, teams: [] }, organization, member, policy: { ...policy, roles: [...DEFAULT_ACCESS_ROLES, custom] } })
  assert.ok(!denied.permissionsByApp['performance-management'].includes('goal:assign:organization'))
})

test('every organization-managed Hub product has an IdP permission matrix', () => {
  const catalogAppIds = new Set(PRODUCT_PERMISSION_CATALOG.map((entry) => entry.appId))
  const missing = getAllOrganizationManagedHubApps()
    .map((app) => app.appId)
    .filter((appId) => !catalogAppIds.has(appId))
  assert.deepEqual(missing, [])
})

test('canonical LMS catalogue covers every active legacy Frappe role permission', () => {
  for (const [role, permissions] of Object.entries(LMS_ROLE_PERMISSIONS)) {
    if (role === 'administrator') continue
    for (const permissionId of permissions) {
      assert.ok(getPermissionDefinition('lms', permissionId), `${role} uses missing lms:${permissionId}`)
    }
  }
})

test('central catalogue covers permission constants enforced by product adapters', () => {
  const source = (relativePath) => fs.readFileSync(new URL(relativePath, import.meta.url), 'utf8')
  const objectPermissionKeys = (relativePath) => {
    const text = source(relativePath)
    const start = text.indexOf('const PERMISSIONS = {')
    const end = text.indexOf('\n};', start)
    assert.ok(start >= 0 && end > start, `Could not find PERMISSIONS in ${relativePath}`)
    return [...text.slice(start, end).matchAll(/^\s*'([^']+)'\s*:/gm)].map((match) => match[1])
  }

  for (const [appId, relativePath] of [
    ['performance-management', '../../performance/backend/middleware/rbac.js'],
    ['payroll-management', '../../payroll/backend/middleware/rbac.js']
  ]) {
    for (const permissionId of objectPermissionKeys(relativePath)) {
      assert.ok(getPermissionDefinition(appId, permissionId), `${appId} enforces missing ${permissionId}`)
    }
  }

  const attendanceSource = source('../../time-attendance/backend/services/attendanceAccessService.js')
  const attendanceBlock = attendanceSource.slice(
    attendanceSource.indexOf('const PERMISSIONS = Object.freeze({'),
    attendanceSource.indexOf('\n});', attendanceSource.indexOf('const PERMISSIONS = Object.freeze({'))
  )
  for (const match of attendanceBlock.matchAll(/:\s*'([^']+)'/g)) {
    assert.ok(getPermissionDefinition('time-attendance', match[1]), `time-attendance enforces missing ${match[1]}`)
  }
})

test('IdP route guards and Simple LMS gates reference catalogued permissions', () => {
  const source = (relativePath) => fs.readFileSync(new URL(relativePath, import.meta.url), 'utf8')
  const identityRouteSources = [
    '../src/routes/invitations.js',
    '../src/routes/members.js',
    '../src/routes/notifications.js',
    '../src/routes/onboarding.js',
    '../src/routes/organizations.js',
    '../src/routes/organizationSubscription.js',
    '../src/routes/teams.js'
  ].map(source).join('\n')

  const identityGuards = [...identityRouteSources.matchAll(
    /(?:requireIdentityPermission\(|requestHasIdentityPermission\(req,\s*)['"]([^'"]+)['"]/g
  )]
  assert.ok(identityGuards.length >= 20, 'Expected the IdP organization routes to use central permission guards')
  for (const match of identityGuards) {
    assert.ok(getPermissionDefinition('identity', match[1]), `identity route enforces missing ${match[1]}`)
  }

  const simpleLmsSource = source('../src/routes/simpleLms.js')
  const lmsGuards = [...simpleLmsSource.matchAll(/requireLmsPermission\([^,]+,[^,]+,\s*['"]([^'"]+)['"]/g)]
  assert.ok(lmsGuards.length >= 8, 'Expected Simple LMS mutations to use central permission guards')
  for (const match of lmsGuards) {
    assert.ok(getPermissionDefinition('lms', match[1]), `Simple LMS enforces missing lms:${match[1]}`)
  }
})

test('invitation creation cannot escalate roles or product access without explicit grants', () => {
  const source = fs.readFileSync(new URL('../src/routes/invitations.js', import.meta.url), 'utf8')
  assert.match(source, /role !== 'staff' && !requestHasIdentityPermission\(req, 'roles\.assign'\)/)
  assert.match(source, /requestHasIdentityPermission\(req, 'apps\.assign'\)/)
  assert.match(source, /appAccess = \{ mode: APP_ACCESS_MODE_SELECTED, appIds: \[\] \}/)
})

test('organization inputs reject unknown and platform-controlled grants', () => {
  assert.throws(
    () => sanitizePermissionRows([{ appId: 'lms', permissions: ['not_real'] }]),
    (error) => error.code === 'UNKNOWN_PERMISSION'
  )
  assert.throws(
    () => sanitizePermissionRows([{ appId: 'identity', permissions: ['owner.transfer'] }], { delegableOnly: true }),
    (error) => error.code === 'NON_DELEGABLE_PERMISSION'
  )
  assert.throws(
    () => sanitizePermissionRows([{ appId: 'experience-management', permissions: ['roles.manage'] }], { delegableOnly: true }),
    (error) => error.code === 'NON_DELEGABLE_PERMISSION'
  )
  assert.deepEqual(
    sanitizePermissionRows([{ appId: 'identity', permissions: ['owner.transfer'] }]),
    [{ appId: 'identity', permissions: ['owner.transfer'] }]
  )
  assert.deepEqual(
    sanitizePermissionRows([{ appId: 'lms', permissions: ['*'] }], { allowWildcard: true }),
    [{ appId: 'lms', permissions: ['*'] }]
  )
})

test('product role edits replace only the calling product permission rows', () => {
  const existing = [
    { appId: 'messaging', permissions: ['messages.read'] },
    { appId: 'community', permissions: ['community.read'] }
  ]
  assert.deepEqual(replaceProductPermissionRows(existing, 'messaging', ['messages.write', 'messages.read']), [
    { appId: 'community', permissions: ['community.read'] },
    { appId: 'messaging', permissions: ['messages.write', 'messages.read'] }
  ])
  assert.deepEqual(replaceProductPermissionRows(existing, 'messaging', []), [
    { appId: 'community', permissions: ['community.read'] }
  ])
})

test('product access service identity is bound to its hosted permission catalogues', () => {
  assert.equal(canServiceManageProduct('workspace', 'messaging'), true)
  assert.equal(canServiceManageProduct('workspace', 'community'), true)
  assert.equal(canServiceManageProduct('workspace', 'automation-hub'), false)
  assert.equal(canServiceManageProduct('workspace', 'payroll-management'), false)
  assert.equal(canServiceManageProduct('payroll', 'payroll-management'), true)
  assert.equal(canServiceManageProduct('identity-provider', 'leave-management'), true)
  assert.equal(canServiceManageProduct('unknown-service', 'messaging'), false)
})

test('built-in organization roles never receive platform-only product permissions', () => {
  for (const role of DEFAULT_ACCESS_ROLES) {
    for (const row of role.grants) {
      for (const permissionId of row.permissions) {
        const definition = getPermissionDefinition(row.appId, permissionId)
        assert.notEqual(definition?.scope, 'platform', `${role.key} received platform-only ${row.appId}:${permissionId}`)
      }
    }
  }
})

test('effective authorization applies roles, direct exceptions, app assignment, and deny precedence', async () => {
  const member = {
    account: 'account-1',
    status: 'active',
    role: 'staff',
    appAccess: { mode: 'selected', appIds: ['smarthr'] },
    accessControl: {
      roleKeys: ['recruiter'],
      grants: [{ appId: 'smarthr', permissions: ['manage_settings'] }],
      denies: [{ appId: 'smarthr', permissions: ['view_jobs', 'manage_settings'] }]
    }
  }
  const authorization = await resolveOrganizationAuthorization({
    account: { _id: 'account-1', teams: [] },
    organization: {
      _id: 'organization-1',
      members: [member],
      departments: [],
      accessControl: { revision: 4, roleOverrides: [] }
    },
    member,
    policy
  })

  assert.deepEqual(Object.keys(authorization.permissionsByApp).filter((appId) => authorization.permissionsByApp[appId].length).sort(), ['community', 'identity', 'smarthr'])
  assert.ok(authorization.roleKeys.includes('employee'))
  assert.ok(authorization.roleKeys.includes('recruiter'))
  assert.ok(!authorization.permissionsByApp.smarthr.includes('view_jobs'))
  assert.ok(!authorization.permissionsByApp.smarthr.includes('manage_settings'))
  assert.deepEqual(authorization.permissionsByApp.lms, [])
})

test('assigned products retain an authoritative permission list after explicit denies', async () => {
  const member = {
    account: 'account-2',
    status: 'active',
    role: 'staff',
    appAccess: { mode: 'selected', appIds: ['smarthr'] },
    accessControl: {
      roleKeys: [],
      grants: [],
      denies: [{ appId: 'smarthr', permissions: ['view_jobs'] }]
    }
  }
  const authorization = await resolveOrganizationAuthorization({
    account: { _id: 'account-2', teams: [] },
    organization: { _id: 'organization-2', members: [member], departments: [], accessControl: { revision: 2 } },
    member,
    policy
  })
  assert.deepEqual(authorization.permissionsByApp.smarthr, [
    'app.open',
    'manage_candidates',
    'manage_interviews',
    'manage_jobs',
    'people_transitions.open',
    'submit_interview_feedback',
    'view_analytics',
    'view_candidates'
  ])
  assert.ok(!authorization.permissionsByApp.smarthr.includes('view_jobs'))
})

test('organization owner recovery permissions survive organization and member denies', async () => {
  const member = {
    account: 'account-owner',
    status: 'active',
    role: 'owner',
    appAccess: { mode: 'all', appIds: [] },
    accessControl: {
      roleKeys: [],
      grants: [],
      denies: [{ appId: 'identity', permissions: ['access.manage', 'owner.transfer', 'organization.delete'] }]
    }
  }
  const authorization = await resolveOrganizationAuthorization({
    account: { _id: 'account-owner', teams: [] },
    organization: {
      _id: 'organization-owner',
      members: [member],
      departments: [],
      accessControl: {
        revision: 3,
        roleOverrides: [{
          roleKey: 'organization_owner',
          name: 'Owner',
          grants: [],
          denies: [{ appId: 'identity', permissions: ['access.manage', 'owner.transfer', 'organization.delete'] }]
        }]
      }
    },
    member,
    policy
  })
  assert.ok(authorization.permissionsByApp.identity.includes('access.manage'))
  assert.ok(authorization.permissionsByApp.identity.includes('owner.transfer'))
  assert.ok(authorization.permissionsByApp.identity.includes('organization.delete'))
})

test('access-control mutation middleware rejects cross-site browser requests', () => {
  const response = {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; return this }
  }
  const request = {
    method: 'PUT',
    get(name) {
      return ({
        'sec-fetch-site': 'cross-site',
        host: 'auth.seemplifyai.com',
        origin: 'https://attacker.example'
      })[name.toLowerCase()] || ''
    }
  }
  let continued = false
  requireSameOriginMutation(request, response, () => { continued = true })
  assert.equal(response.statusCode, 403)
  assert.equal(response.body.code, 'CROSS_SITE_MUTATION')
  assert.equal(continued, false)
})

// SS-16 phase 4: the "Payroll finance approver" preset. Payroll reads the
// `payroll_finance` role key as the finance approval level; the preset must
// let finance review and approve runs and never change pay.
const PAYROLL_FINANCE_FORBIDDEN = [
  'payrollrun:manage', 'payrollrun:execute', 'compensation:manage:all', 'admin:settings', 'admin:reports', 'tax:configure',
  'salarygrade:manage', 'salarygrade:delete'
]

test('the Payroll finance approver preset grants exactly the run review and report permissions', () => {
  const role = DEFAULT_ACCESS_ROLES.find((entry) => entry.key === PAYROLL_FINANCE_ROLE_KEY)
  assert.ok(role, 'payroll_finance is a built-in role')
  assert.equal(PAYROLL_FINANCE_ROLE_KEY, 'payroll_finance')
  assert.equal(role.name, 'Payroll finance approver')
  assert.equal(role.locked, true)
  // Assigned explicitly to a member: no organization or team role implies it.
  assert.deepEqual(role.sourceOrganizationRoles, [])
  assert.deepEqual(role.sourceTeamRoles, [])
  assert.deepEqual(role.denies, [])
  assert.deepEqual(role.grants, [{
    appId: 'payroll-management',
    permissions: ['app.open', 'payrollrun:view', 'payrollrun:approve', 'payslip:view:all', 'report:view:all', 'report:export']
  }])
  assert.deepEqual([...PAYROLL_FINANCE_PERMISSIONS].sort(), [...role.grants[0].permissions].sort())
  for (const permissionId of role.grants[0].permissions) {
    const definition = getPermissionDefinition('payroll-management', permissionId)
    assert.ok(definition, `unknown permission ${permissionId}`)
    assert.notEqual(definition.delegable, false, `${permissionId} must be delegable so an organization can assign the preset`)
  }
  for (const permissionId of role.grants[0].permissions) {
    assert.ok(!PAYROLL_FINANCE_FORBIDDEN.includes(permissionId) && !permissionId.startsWith('salary:'), `preset grants ${permissionId}`)
  }
  // No organization role picks it up by default.
  for (const sourceRole of ['owner', 'admin', 'hr_manager', 'staff', 'recruiter', 'interviewer']) {
    const roles = DEFAULT_ACCESS_ROLES.filter((entry) => (entry.sourceOrganizationRoles || []).includes(sourceRole))
    assert.ok(!roles.some((entry) => entry.key === PAYROLL_FINANCE_ROLE_KEY), `${sourceRole} implies payroll_finance`)
  }
})

test('existing global policies gain the finance preset without touching other roles', () => {
  const custom = {
    key: 'project_coordinator', name: 'Project Coordinator', locked: false,
    sourceOrganizationRoles: [], sourceTeamRoles: [],
    grants: [{ appId: 'messaging', permissions: ['messages.read'] }], denies: []
  }
  const editedEmployee = {
    ...DEFAULT_ACCESS_ROLES.find((role) => role.key === 'employee'),
    grants: [{ appId: 'identity', permissions: ['organization.view'] }]
  }
  const before = [editedEmployee, custom, ...DEFAULT_ACCESS_ROLES.filter((role) => !['employee', PAYROLL_FINANCE_ROLE_KEY].includes(role.key))]
  const merged = mergeDefaultRoles(before)
  // A new role changes the length, which is what persists it (getOrCreateGlobalAccessPolicy).
  assert.equal(merged.length, before.length + 1)
  assert.deepEqual(merged.find((role) => role.key === PAYROLL_FINANCE_ROLE_KEY).grants, DEFAULT_ACCESS_ROLES.find((role) => role.key === PAYROLL_FINANCE_ROLE_KEY).grants)
  assert.deepEqual(merged.find((role) => role.key === 'employee').grants, editedEmployee.grants)
  assert.deepEqual(merged.find((role) => role.key === 'project_coordinator').grants, custom.grants)
})

async function financeAuthorization({ role = 'staff', roleKeys = [PAYROLL_FINANCE_ROLE_KEY], appAccess, denies = [] } = {}) {
  const member = {
    account: 'account-finance',
    status: 'active',
    role,
    ...(appAccess ? { appAccess } : {}),
    accessControl: { roleKeys, grants: [], denies }
  }
  return resolveOrganizationAuthorization({
    account: { _id: 'account-finance', teams: [] },
    organization: { _id: 'organization-finance', members: [member], departments: [], accessControl: { revision: 2, roleOverrides: [] } },
    member,
    policy
  })
}

test('a staff member with the finance preset: role claim payroll_finance, approve and view, never pay changes', async () => {
  const authorization = await financeAuthorization()
  assert.ok(authorization.roleKeys.includes('employee'))
  assert.ok(authorization.roleKeys.includes(PAYROLL_FINANCE_ROLE_KEY))
  const payroll = authorization.permissionsByApp['payroll-management']
  for (const permissionId of PAYROLL_FINANCE_PERMISSIONS) assert.ok(payroll.includes(permissionId), `missing ${permissionId}`)
  for (const permissionId of PAYROLL_FINANCE_FORBIDDEN) assert.ok(!payroll.includes(permissionId), `finance received ${permissionId}`)
  for (const permissionId of ['salary:view:all', 'salary:approve:team']) assert.ok(!payroll.includes(permissionId), `finance received ${permissionId}`)
  assert.equal(authorization.permissionScopesByApp['payroll-management']['payrollrun:approve'], 'organization')
  // Nothing outside payroll changes compared with a plain staff member.
  const plain = await financeAuthorization({ roleKeys: [] })
  assert.ok(!plain.roleKeys.includes(PAYROLL_FINANCE_ROLE_KEY))
  assert.ok(!plain.permissionsByApp['payroll-management'].includes('payrollrun:approve'))
  for (const appId of Object.keys(plain.permissionsByApp)) {
    if (appId === 'payroll-management') continue
    assert.deepEqual(authorization.permissionsByApp[appId], plain.permissionsByApp[appId], `${appId} changed`)
  }
})

test('the finance preset follows payroll product access and member denies', async () => {
  const noPayroll = await financeAuthorization({ appAccess: { mode: 'selected', appIds: ['smarthr'] } })
  assert.deepEqual(noPayroll.permissionsByApp['payroll-management'], [])
  const denied = await financeAuthorization({ denies: [{ appId: 'payroll-management', permissions: ['payrollrun:approve'] }] })
  assert.ok(denied.roleKeys.includes(PAYROLL_FINANCE_ROLE_KEY)) // the key stays; payroll also requires payrollrun:approve
  assert.ok(!denied.permissionsByApp['payroll-management'].includes('payrollrun:approve'))
})

// Review S7 (SS-16 phase 4): the contract between the claim Identity signs and
// the actor payroll derives from it. A real resolveOrganizationAuthorization
// result is put in the userinfo shape src/index.js builds (currentOrganization
// and organizations[] carry `authorization`; `roles` is the top-level alias)
// and handed to payroll's own describeActor. Skipped locally when the payroll
// backend is not installed next to this package; a failure under CI=true.
test('payroll reads the finance preset from the real claim shape: payroll_finance, never HR', async (t) => {
  const { createRequire } = await import('node:module')
  const path = await import('node:path')
  const require = createRequire(import.meta.url)
  const accessPath = path.resolve(import.meta.dirname || path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..', 'payroll', 'backend', 'services', 'payRunAccess.js')
  let payroll
  try { payroll = require(accessPath) } catch (error) {
    // In CI this contract must run (review N-D): fail loudly rather than pass by skipping.
    if (process.env.CI) throw new Error(`payroll backend is required for this contract test in CI: ${error.code || error.message}`)
    t.skip(`payroll backend not available: ${error.code || error.message}`)
    return
  }

  const claimsFor = (authorization, role) => {
    const organization = { id: 'org-contract', name: 'Synthetic Org', role, isCurrent: true, authorization }
    return {
      sub: 'synthetic-finance', name: 'Synthetic Finance',
      organizations: [organization], currentOrganization: organization, current_organization: organization,
      authorization, roles: authorization.roleKeys, product_permissions: authorization.permissionsByApp
    }
  }
  const actorOf = (claims) => payroll.describeActor({ session: { user: claims }, user: claims })

  const finance = actorOf(claimsFor(await financeAuthorization(), 'staff'))
  assert.ok(finance.roles.includes('payroll_finance'), `roles were ${JSON.stringify(finance.roles)}`)
  assert.ok(!finance.roles.includes('hr_manager') && !finance.roles.includes('admin') && !finance.roles.includes('owner'))

  // The preset without the approve permission (denied at the member) is not a finance approver.
  const denied = actorOf(claimsFor(await financeAuthorization({ denies: [{ appId: 'payroll-management', permissions: ['payrollrun:approve'] }] }), 'staff'))
  assert.ok(!denied.roles.includes('payroll_finance'))

  // A plain staff member is neither.
  const staff = actorOf(claimsFor(await financeAuthorization({ roleKeys: [] }), 'staff'))
  assert.deepEqual(staff.roles.filter((role) => ['payroll_finance', 'hr_manager', 'admin', 'owner'].includes(role)), [])
})

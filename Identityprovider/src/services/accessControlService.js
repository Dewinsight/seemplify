import { Account } from '../models/Account.js'
import { Organization } from '../models/Organization.js'
import { AccessControlPolicy } from '../models/AccessControlPolicy.js'
import { AccessControlPolicyBackup } from '../models/AccessControlPolicyBackup.js'
import { AccessControlAuditEvent } from '../models/AccessControlAuditEvent.js'
import {
  ACCESS_CONTROL_SCHEMA_VERSION,
  PAYROLL_CONFIDENTIAL_PERMISSIONS,
  V9_ADDED_PERMISSIONS,
  V10_MANAGER_PERMISSIONS,
  V10_MEMBER_RESTRICTED_PERMISSIONS,
  INTERVIEWER_RESTRICTED_PERMISSIONS,
  OPEN_APP_PERMISSION,
  OPEN_PEOPLE_TRANSITIONS_PERMISSION,
  RECRUITING_PERMISSIONS,
  DEFAULT_ACCESS_ROLES,
  LEAVE_MEMBER_RESTRICTED_PERMISSIONS,
  TIME_MANAGER_PERMISSIONS,
  TIME_MEMBER_RESTRICTED_PERMISSIONS,
  PRODUCT_PERMISSION_CATALOG,
  getAppAreas,
  getKnownAppIds,
  getKnownPermissionIds,
  getPermissionDefinition
} from '../config/accessControlCatalog.js'
import { normalizeAppAccess } from '../utils/appAccess.js'
import { sendWebhook } from './webhookService.js'
import { listCountries } from './geographyService.js'

const ROLE_KEY_PATTERN = /^[a-z][a-z0-9_-]{1,63}$/
const PROTECTED_ASSIGNMENT_ROLE_KEYS = new Set(['organization_owner', 'organization_admin'])
const PROTECTED_OWNER_PERMISSIONS = new Set([
  'identity:access.manage',
  'identity:roles.assign',
  'identity:organization.delete',
  'identity:owner.transfer'
])

function toId(value) {
  return value?._id?.toString?.() || value?.toString?.() || ''
}

function uniqueStrings(values = []) {
  return Array.from(new Set((Array.isArray(values) ? values : [])
    .map((value) => String(value || '').trim())
    .filter(Boolean)))
}

function clonePermissionRows(rows = []) {
  return (rows || []).map((row) => ({
    appId: String(row.appId || ''),
    permissions: [...(row.permissions || [])]
  }))
}

function cloneRole(role) {
  return {
    key: role.key,
    name: role.name,
    description: role.description || '',
    sourceOrganizationRoles: [...(role.sourceOrganizationRoles || [])],
    sourceTeamRoles: [...(role.sourceTeamRoles || [])],
    grants: clonePermissionRows(role.grants),
    denies: clonePermissionRows(role.denies),
    locked: role.locked === true,
    isActive: role.isActive !== false,
    createdAt: role.createdAt || new Date(),
    updatedAt: role.updatedAt || new Date(),
    updatedBy: role.updatedBy || null
  }
}

function roleKey(value) {
  const normalized = String(value || '').trim().toLowerCase()
  if (!ROLE_KEY_PATTERN.test(normalized)) {
    const error = new Error('Role keys must start with a letter and contain only lowercase letters, numbers, hyphens, or underscores.')
    error.code = 'INVALID_ROLE_KEY'
    throw error
  }
  return normalized
}

function sanitizePermissionRows(rows = [], options = {}) {
  const knownApps = new Set(getKnownAppIds())
  const byApp = new Map()

  for (const rawRow of Array.isArray(rows) ? rows : []) {
    const appId = String(rawRow?.appId || '').trim()
    if (!knownApps.has(appId)) {
      const error = new Error(`Unknown product '${appId}'.`)
      error.code = 'UNKNOWN_PRODUCT'
      throw error
    }

    const knownPermissions = new Set(getKnownPermissionIds(appId))
    const values = uniqueStrings(rawRow?.permissions)
    for (const permissionId of values) {
      if (permissionId === '*' && options.allowWildcard) continue
      const definition = getPermissionDefinition(appId, permissionId)
      if (!knownPermissions.has(permissionId)) {
        const error = new Error(`Unknown permission '${permissionId}' for ${appId}.`)
        error.code = 'UNKNOWN_PERMISSION'
        throw error
      }
      if (options.delegableOnly && definition?.delegable === false) {
        const error = new Error(`Permission '${permissionId}' is controlled by the IdP platform policy and cannot be delegated by an organization.`)
        error.code = 'NON_DELEGABLE_PERMISSION'
        throw error
      }
    }

    if (!byApp.has(appId)) byApp.set(appId, new Set())
    values.forEach((permissionId) => byApp.get(appId).add(permissionId))
  }

  return Array.from(byApp.entries())
    .map(([appId, permissions]) => ({ appId, permissions: Array.from(permissions).sort() }))
    .filter((row) => row.permissions.length > 0)
    .sort((left, right) => left.appId.localeCompare(right.appId))
}

function permissionRowsToMap(rows = []) {
  const result = new Map()
  for (const row of rows || []) {
    const appId = String(row?.appId || '').trim()
    if (!appId) continue
    if (!result.has(appId)) result.set(appId, new Set())
    const target = result.get(appId)
    for (const permissionId of row.permissions || []) {
      if (permissionId === '*') {
        getKnownPermissionIds(appId).forEach((knownId) => target.add(knownId))
      } else if (getPermissionDefinition(appId, permissionId)) {
        target.add(permissionId)
      }
    }
  }
  return result
}

function addPermissionRows(target, rows = []) {
  const incoming = permissionRowsToMap(rows)
  for (const [appId, permissions] of incoming.entries()) {
    if (!target.has(appId)) target.set(appId, new Set())
    permissions.forEach((permissionId) => target.get(appId).add(permissionId))
  }
}

function removePermissionRows(target, rows = []) {
  const incoming = permissionRowsToMap(rows)
  for (const [appId, permissions] of incoming.entries()) {
    if (!target.has(appId)) continue
    permissions.forEach((permissionId) => target.get(appId).delete(permissionId))
  }
}

function permissionMapToObject(permissionMap) {
  return Object.fromEntries(Array.from(permissionMap.entries())
    .map(([appId, permissions]) => [appId, Array.from(permissions).sort()]))
}

function productPermissionIds(rows = [], appId = '') {
  return uniqueStrings((rows || [])
    .filter((row) => String(row?.appId || '') === String(appId || ''))
    .flatMap((row) => row.permissions || []))
}

export function replaceProductPermissionRows(rows = [], appId = '', permissions = []) {
  const normalizedAppId = String(appId || '').trim()
  const next = clonePermissionRows(rows).filter((row) => row.appId !== normalizedAppId)
  const normalizedPermissions = uniqueStrings(permissions)
  if (normalizedPermissions.length) next.push({ appId: normalizedAppId, permissions: normalizedPermissions })
  return next.sort((left, right) => left.appId.localeCompare(right.appId))
}

async function notifyOrganizationAccessControlChanged(organization, actor, metadata = {}) {
  try {
    await sendWebhook('organization.access_control.updated', {
      organizationId: toId(organization),
      revision: organization.accessControl?.revision || 1,
      actorSubject: actor?.sub || null,
      ...metadata
    })
  } catch (error) {
    console.error('Failed to queue organization access-control webhook delivery.', error)
  }
}

// Products use these fields to limit what they re-authenticate:
//   scope 'member' + subject: only that person's authorization changed;
//   appIds: the products whose permissions changed. A missing appIds (or an
//   event from an older IdP without scope) means "anything may have changed".
// Never put grants themselves in the payload: products re-read claims.
function permissionRowMap(rows = []) {
  const map = new Map()
  for (const row of rows || []) {
    const appId = String(row?.appId || '')
    if (!appId) continue
    if (!map.has(appId)) map.set(appId, new Set())
    for (const permission of row.permissions || []) map.get(appId).add(String(permission))
  }
  return map
}

export function changedPermissionAppIds(before = {}, after = {}) {
  const changed = new Set()
  for (const field of ['grants', 'denies']) {
    const left = permissionRowMap(before?.[field])
    const right = permissionRowMap(after?.[field])
    for (const appId of new Set([...left.keys(), ...right.keys()])) {
      const a = left.get(appId) || new Set()
      const b = right.get(appId) || new Set()
      if (a.size !== b.size || [...a].some((permission) => !b.has(permission))) changed.add(appId)
    }
  }
  return Array.from(changed).sort()
}

const sameStrings = (left = [], right = []) => {
  const a = uniqueStrings(left).sort()
  const b = uniqueStrings(right).sort()
  return a.length === b.length && a.every((value, index) => value === b[index])
}

// null means "who holds the role, or the whole role, changed": every product.
function roleChangeAppIds(before, after) {
  if (!before || !after) return null
  if (!sameStrings(before.sourceOrganizationRoles, after.sourceOrganizationRoles)) return null
  if (!sameStrings(before.sourceTeamRoles, after.sourceTeamRoles)) return null
  if ((before.isActive !== false) !== (after.isActive !== false)) return null
  return changedPermissionAppIds(before, after)
}

function roleAppIds(role) {
  return uniqueStrings([...(role?.grants || []), ...(role?.denies || [])].map((row) => row.appId)).sort()
}

// A new global role with source roles also activates any organization override
// of the same key for every member it now matches, in whatever products those
// overrides grant. Only a sourceless role is limited to its own rows.
function globalRoleCreationAppIds(role) {
  const hasSources = (role?.sourceOrganizationRoles || []).length > 0 || (role?.sourceTeamRoles || []).length > 0
  return hasSources ? null : roleAppIds(role)
}

const scopedAppIds = (appIds) => (Array.isArray(appIds) ? { appIds } : {})

// A member change is member-scoped only when we can name the person by their
// OIDC subject; otherwise products fall back to organization-wide handling.
async function memberChangeScope(member, previous) {
  const appIds = sameStrings(previous.roleKeys, member.accessControl?.roleKeys)
    ? uniqueStrings([
      ...changedPermissionAppIds(previous, member.accessControl),
      ...(sameStrings(previous.payrollCountries, member.accessControl?.payrollCountries) ? [] : [PAYROLL_APP_ID])
    ]).sort()
    : null
  let subject = null
  try {
    const account = await Account.findById(toId(member.account)).select('sub').lean()
    subject = account?.sub ? String(account.sub) : null
  } catch (error) {
    console.error('Could not resolve the member subject for an access-control webhook; sending it organization-wide.', error)
  }
  return subject
    ? { scope: 'member', subject, ...scopedAppIds(appIds) }
    : { scope: 'organization', ...scopedAppIds(appIds) }
}

async function notifyGlobalAccessControlChanged(policy, actor, action, { appIds = null } = {}) {
  const organizations = await Organization.find({ 'members.status': 'active' }).select('_id accessControl.revision').lean()
  const deliveries = await Promise.allSettled(organizations.map((organization) => sendWebhook(
    'organization.access_control.updated',
    {
      organizationId: toId(organization),
      revision: organization.accessControl?.revision || 1,
      policyRevision: policy.revision,
      actorSubject: actor?.sub || null,
      source: 'global',
      scope: 'organization',
      action,
      ...scopedAppIds(appIds)
    }
  )))
  const failures = deliveries.filter((delivery) => delivery.status === 'rejected')
  if (failures.length) console.error(`Failed to queue ${failures.length} global access-control webhook delivery group(s).`)
}

export function upgradeManagerCyclePermission(roles) {
  return roles.map(role => {
    const result = cloneRole(role)
    if (!result.locked || !['line_manager', 'team_lead', 'department_head'].includes(result.key)) return result
    let row = result.grants.find(grant => grant.appId === 'performance-management')
    if (!row) { row = { appId: 'performance-management', permissions: [] }; result.grants.push(row) }
    row.permissions = uniqueStrings([...row.permissions, 'competency.cycle.manage'])
    return result
  })
}

// Built-in roles whose Leave defaults came from memberGrants, which held every
// Leave permission before schema v7.
const LEAVE_MEMBER_ROLE_KEYS = Object.freeze([
  'employee', 'recruiter', 'interviewer', 'line_manager', 'team_lead', 'department_head'
])
const LEAVE_MANAGER_ROLE_KEYS = new Set(['line_manager', 'team_lead', 'department_head'])

// v7 removes only the Leave over-grant. It is targeted, not a product refresh:
// every other Leave id, every deny, custom roles, organization overrides and
// member grants are left as persisted. A manager role gets approve_leaves back
// only if it held it before, so a deliberate global removal stays removed.
// Removes only `restrictedIds` of one product from the member-based locked
// roles. A manager role keeps the ids in `managerIds` that it already held, so
// an id someone removed deliberately does not come back.
function restrictMemberRoles(roles, { appId, restrictedIds, managerIds }) {
  const restricted = new Set(restrictedIds)
  return roles.map(role => {
    const result = cloneRole(role)
    if (!result.locked || !LEAVE_MEMBER_ROLE_KEYS.includes(result.key)) return result
    const productRows = result.grants.filter(row => row.appId === appId)
    if (!productRows.length) return result
    const keptByManager = LEAVE_MANAGER_ROLE_KEYS.has(result.key)
      ? managerIds.filter(id => productRows.some(row => (row.permissions || []).includes(id)))
      : []
    const grants = []
    for (const row of result.grants) {
      if (row.appId !== appId) { grants.push(row); continue }
      const permissions = (row.permissions || []).filter(id => !restricted.has(id))
      if (permissions.length) grants.push({ ...row, permissions })
    }
    if (keptByManager.length) {
      const row = grants.find(entry => entry.appId === appId)
      if (row) row.permissions = uniqueStrings([...row.permissions, ...keptByManager])
      else grants.push({ appId, permissions: keptByManager })
    }
    result.grants = grants
    return result
  })
}

export function upgradeLeaveMemberRestrictions(roles) {
  return restrictMemberRoles(roles, {
    appId: 'leave-management',
    restrictedIds: LEAVE_MEMBER_RESTRICTED_PERMISSIONS,
    managerIds: ['approve_leaves']
  })
}

export function upgradeTimeMemberRestrictions(roles) {
  return restrictMemberRoles(roles, {
    appId: 'time-attendance',
    restrictedIds: TIME_MEMBER_RESTRICTED_PERMISSIONS,
    managerIds: TIME_MANAGER_PERMISSIONS
  })
}

// What a member restriction removed, per role, with the role's previous rows
// for that product, so the audit trail can explain (and if needed restore)
// the exact prior state.
function describeMemberRestrictionRemovals(before, after, appId, previousKey) {
  const afterByKey = new Map(after.map(role => [role.key, role]))
  const removals = {}
  for (const role of before) {
    const next = afterByKey.get(role.key)
    if (!next) continue
    const productIds = (rows) => new Set((rows || []).filter(row => row.appId === appId).flatMap(row => row.permissions || []))
    const kept = productIds(next.grants)
    const removed = Array.from(productIds(role.grants)).filter(id => !kept.has(id)).sort()
    if (!removed.length) continue
    removals[role.key] = {
      removed,
      [previousKey]: clonePermissionRows((role.grants || []).filter(row => row.appId === appId))
    }
  }
  return removals
}

export function describeLeaveMemberRestrictionRemovals(before = [], after = []) {
  return describeMemberRestrictionRemovals(before, after, 'leave-management', 'previousLeaveGrants')
}

export function describeTimeMemberRestrictionRemovals(before = [], after = []) {
  return describeMemberRestrictionRemovals(before, after, 'time-attendance', 'previousTimeGrants')
}

// v9 takes salaries, payslips and payroll runs out of the built-in admin role.
// Everything else that role holds, every deny, every custom role, organization
// override and member grant is left as stored.
export function upgradeAdminPayrollRestriction(roles) {
  const confidential = new Set(PAYROLL_CONFIDENTIAL_PERMISSIONS)
  return roles.map(role => {
    const result = cloneRole(role)
    if (!result.locked || result.key !== 'organization_admin') return result
    result.grants = result.grants
      .map(row => row.appId === 'payroll-management'
        ? { ...row, permissions: (row.permissions || []).filter(id => !confidential.has(id)) }
        : row)
      .filter(row => row.appId !== 'payroll-management' || row.permissions.length)
    return result
  })
}

export function describeAdminPayrollRemovals(before = [], after = []) {
  return describeMemberRestrictionRemovals(before, after, 'payroll-management', 'previousPayrollGrants')
}

// Gives built-in roles the permissions that did not exist before v9.
export function addV9Permissions(roles) {
  const defaults = new Map(DEFAULT_ACCESS_ROLES.map(role => [role.key, role]))
  return roles.map(role => {
    const result = cloneRole(role)
    const canonical = defaults.get(result.key)
    if (!result.locked || !canonical) return result
    for (const [appId, ids] of Object.entries(V9_ADDED_PERMISSIONS)) {
      const wanted = ids.filter(id => canonical.grants.some(row => row.appId === appId && row.permissions.includes(id)))
      if (!wanted.length) continue
      const row = result.grants.find(entry => entry.appId === appId)
      if (row) row.permissions = uniqueStrings([...row.permissions, ...wanted])
      else result.grants.push({ appId, permissions: wanted })
    }
    return result
  })
}

// v10: opening an app becomes a permission, and ordinary members lose the
// management permissions they held by default in six products.
export function upgradeV10MemberRestrictions(roles) {
  let result = roles
  for (const [appId, restrictedIds] of Object.entries(V10_MEMBER_RESTRICTED_PERMISSIONS)) {
    result = restrictMemberRoles(result, {
      appId, restrictedIds, managerIds: V10_MANAGER_PERMISSIONS[appId] || []
    })
  }
  return result.map(role => {
    const removed = role.key === 'interviewer'
      ? INTERVIEWER_RESTRICTED_PERMISSIONS
      : (LEAVE_MANAGER_ROLE_KEYS.has(role.key) ? RECRUITING_PERMISSIONS : null)
    if (!role.locked || !removed) return role
    const next = cloneRole(role)
    next.grants = next.grants
      .map(row => row.appId === 'smarthr'
        ? { ...row, permissions: row.permissions.filter(id => !removed.includes(id)) }
        : row)
      .filter(row => row.permissions.length)
    return next
  })
}

// A built-in role whose permissions for an app were all removed on purpose
// does not start opening that app.
export function addOpenPermissions(roles) {
  const defaults = new Map(DEFAULT_ACCESS_ROLES.map(role => [role.key, role]))
  return roles.map(role => {
    const result = cloneRole(role)
    const canonical = defaults.get(result.key)
    if (!result.locked || !canonical) return result
    for (const appId of getKnownAppIds()) {
      const wanted = [OPEN_APP_PERMISSION, OPEN_PEOPLE_TRANSITIONS_PERMISSION].filter(id =>
        canonical.grants.some(row => row.appId === appId && row.permissions.includes(id)))
      const row = result.grants.find(entry => entry.appId === appId)
      if (wanted.length && row?.permissions.length) row.permissions = uniqueStrings([...wanted, ...row.permissions])
    }
    return result
  })
}

export function describeV10Removals(before = [], after = []) {
  return Object.fromEntries([...Object.keys(V10_MEMBER_RESTRICTED_PERMISSIONS), 'smarthr']
    .map(appId => [appId, describeMemberRestrictionRemovals(before, after, appId, 'previousGrants')])
    .filter(([, removals]) => Object.keys(removals).length))
}

const permissionCount = (roles = []) => roles.reduce((total, role) =>
  total + (role.grants || []).reduce((sum, row) => sum + (row.permissions || []).length, 0), 0)

const MIGRATION_INVALIDATION_ATTEMPTS = 3

// Follow-up work for the single writer that won a schema migration. The policy
// is already saved, so each step is isolated: a failure is retried or logged
// at error level and never turns the caller's request into an error.
async function completeSchemaMigration(policy, { fromVersion, backupId, leaveRemovals, timeRemovals, payrollRemovals, v10Removals }) {
  let invalidated = false
  for (let attempt = 1; attempt <= MIGRATION_INVALIDATION_ATTEMPTS && !invalidated; attempt += 1) {
    try {
      await bumpAccountAuthorizationRevisions()
      invalidated = true
    } catch (error) {
      console.error(`Access-control schema migration: claims invalidation attempt ${attempt}/${MIGRATION_INVALIDATION_ATTEMPTS} failed.`, error)
    }
  }
  if (!invalidated) {
    console.error(`Access-control schema migration to v${policy.schemaVersion} saved, but cached claims were NOT invalidated. They expire with the claims cache TTL; Leave sessions are still invalidated by the access-control webhook.`)
  }

  try {
    await AccessControlAuditEvent.create({
      scope: 'global',
      actorType: 'system',
      actor: null,
      actorEmail: 'system',
      action: 'schema.migrated',
      targetType: 'policy',
      targetKey: 'global',
      summary: `Migrated the global permission policy from schema v${fromVersion} to v${policy.schemaVersion}.`,
      revision: policy.revision,
      metadata: {
        fromVersion,
        toVersion: policy.schemaVersion,
        policyBackupId: backupId,
        claimsInvalidated: invalidated,
        ...(leaveRemovals ? { leaveMemberRestrictions: leaveRemovals } : {}),
        ...(timeRemovals ? { timeMemberRestrictions: timeRemovals } : {}),
        ...(payrollRemovals ? { adminPayrollRestriction: payrollRemovals } : {}),
        ...(v10Removals ? { openAppRestrictions: v10Removals } : {})
      }
    })
  } catch (error) {
    console.error('Access-control schema migration: audit event could not be written.', error)
  }

  // Products cache the permission matrix in their own sessions (Leave keeps a
  // one-day session). Tell every product so they drop stale claims now. The
  // fan-out (one durable outbox record per organization) runs after the
  // request that triggered the migration returns, so it cannot time it out.
  migrationFanout = notifyGlobalAccessControlChanged(policy, null, 'schema.migrated')
    .catch((error) => {
      console.error('Access-control schema migration: product webhook could not be queued.', error)
    })
}

let migrationFanout = Promise.resolve()

// For tests and operational scripts: settles when the last migration fan-out
// has been queued. Never awaited on a request path.
export function waitForSchemaMigrationFanout() {
  return migrationFanout
}

export function mergeDefaultRoles(existingRoles = [], { refreshLocked = false, refreshAppIds = null } = {}) {
  const roles = (existingRoles || []).map((role) => cloneRole(role.toObject ? role.toObject() : role))
  for (const defaultRole of DEFAULT_ACCESS_ROLES) {
    const existingIndex = roles.findIndex((role) => role.key === defaultRole.key)
    if (existingIndex < 0) {
      roles.push(cloneRole(defaultRole))
      continue
    }
    if (!refreshLocked || defaultRole.locked !== true) continue
    const existing = roles[existingIndex]
    if (refreshAppIds) {
      // A product-scoped baseline migration must not reset deliberate edits
      // to another product or the persisted role's identity/metadata.
      const apps = new Set(refreshAppIds)
      const replaceRows = (current, canonical) => [
        ...clonePermissionRows(current).filter((row) => !apps.has(row.appId)),
        ...clonePermissionRows(canonical).filter((row) => apps.has(row.appId))
      ]
      roles[existingIndex] = {
        ...existing,
        grants: replaceRows(existing.grants, defaultRole.grants),
        denies: replaceRows(existing.denies, defaultRole.denies)
      }
      continue
    }
    roles[existingIndex] = {
      ...cloneRole(defaultRole),
      createdAt: existing.createdAt,
      updatedAt: new Date(),
      updatedBy: existing.updatedBy
    }
  }
  return roles
}

export async function getOrCreateGlobalAccessPolicy() {
  // Concurrent userinfo/session refreshes can read the same pre-migration
  // policy. A role-array save uses Mongoose's document version guard; retry by
  // reloading and merging, never by saving the stale roles again. This also
  // preserves a custom role edited by another request during the migration.
  for (let attempt = 0; attempt < 8; attempt += 1) {
    let policy = await AccessControlPolicy.findOne({ key: 'global' })
    if (!policy) {
      try {
        policy = await AccessControlPolicy.create({
          key: 'global',
          schemaVersion: ACCESS_CONTROL_SCHEMA_VERSION,
          revision: 1,
          roles: DEFAULT_ACCESS_ROLES.map(cloneRole)
        })
      } catch (error) {
        if (error?.code !== 11000) throw error
        // Another process won initial creation. Read its persisted policy.
        continue
      }
    }

    // Only upgrade. An older build that overlaps a deploy, or a rollback,
    // must never rewrite a newer policy down to its own version.
    const persistedVersion = Number(policy.schemaVersion) || 0
    const schemaUpgrade = persistedVersion < ACCESS_CONTROL_SCHEMA_VERSION
    let mergedRoles = mergeDefaultRoles(policy.roles, {
      refreshLocked: schemaUpgrade && policy.schemaVersion < 5,
      // Version 5 deliberately normalizes built-in Performance policy only.
      // Preserve all other product rows, custom role definitions and metadata.
      refreshAppIds: schemaUpgrade && policy.schemaVersion < 5
        ? ['performance-management']
        : null
    })
    // v6 adds only the requested manager cycle grant. Preserve all persisted
    // product policies, deliberate denies, custom roles and role metadata.
    if (schemaUpgrade && policy.schemaVersion < 6) mergedRoles = upgradeManagerCyclePermission(mergedRoles)
    // v7 removes the Leave administration over-grant from member-based roles.
    let leaveRemovals = null
    if (schemaUpgrade && policy.schemaVersion < 7) {
      const beforeLeave = mergedRoles
      mergedRoles = upgradeLeaveMemberRestrictions(mergedRoles)
      leaveRemovals = describeLeaveMemberRestrictionRemovals(beforeLeave, mergedRoles)
    }
    // v8 does the same for Time & Attendance management.
    let timeRemovals = null
    if (schemaUpgrade && policy.schemaVersion < 8) {
      const beforeTime = mergedRoles
      mergedRoles = upgradeTimeMemberRestrictions(mergedRoles)
      timeRemovals = describeTimeMemberRestrictionRemovals(beforeTime, mergedRoles)
    }
    // v9 separates system administration from payroll, and adds the hiring
    // request, people transition and balanced scorecard permissions.
    let payrollRemovals = null
    let permissionsAdded = false
    if (schemaUpgrade && policy.schemaVersion < 9) {
      const beforePayroll = mergedRoles
      const restricted = upgradeAdminPayrollRestriction(mergedRoles)
      payrollRemovals = describeAdminPayrollRemovals(beforePayroll, restricted)
      mergedRoles = addV9Permissions(restricted)
      permissionsAdded = permissionCount(mergedRoles) > permissionCount(restricted)
    }
    // v10 makes opening an app assignable and trims the member defaults.
    let v10Removals = null
    if (schemaUpgrade && policy.schemaVersion < 10) {
      const beforeOpen = mergedRoles
      const restricted = upgradeV10MemberRestrictions(mergedRoles)
      v10Removals = describeV10Removals(beforeOpen, restricted)
      mergedRoles = addOpenPermissions(restricted)
      permissionsAdded = permissionsAdded || permissionCount(mergedRoles) > permissionCount(restricted)
    }
    // A pre-v7 build that shares this database rewrites the version to 6
    // while leaving the roles restricted. Re-marking that policy as current removes
    // nothing, so it must not bump claims, write an audit event or send a
    // sign-out wave: otherwise two builds on one database would sign every
    // organization out of Leave on every flip.
    const nothingToMigrate = schemaUpgrade && persistedVersion >= 6 &&
      mergedRoles.length === policy.roles.length &&
      Object.keys(leaveRemovals || {}).length === 0 &&
      Object.keys(timeRemovals || {}).length === 0 &&
      Object.keys(payrollRemovals || {}).length === 0 &&
      Object.keys(v10Removals || {}).length === 0 &&
      !permissionsAdded
    if (nothingToMigrate) {
      policy.schemaVersion = ACCESS_CONTROL_SCHEMA_VERSION
      try {
        await policy.save()
      } catch (error) {
        if (error?.name === 'VersionError') continue
        throw error
      }
      console.warn(`Access-control policy was at schema v${persistedVersion} with nothing to migrate; re-marked v${ACCESS_CONTROL_SCHEMA_VERSION} without side effects. An older IdP build may be using this database.`)
      return policy
    }
    if (mergedRoles.length !== policy.roles.length || schemaUpgrade) {
      const fromVersion = persistedVersion
      // An upgrade removes grants that a code rollback cannot bring back, so
      // keep a full copy first. If it cannot be saved, nothing is changed and
      // the next request tries again.
      let backupId = null
      if (schemaUpgrade) {
        backupId = await AccessControlPolicyBackup.capture(policy, ACCESS_CONTROL_SCHEMA_VERSION)
        if (!backupId) continue
      }
      policy.roles = mergedRoles
      policy.schemaVersion = Math.max(persistedVersion, ACCESS_CONTROL_SCHEMA_VERSION)
      policy.revision += 1
      try {
        await policy.save()
      } catch (error) {
        if (error?.name === 'VersionError') continue
        throw error
      }
      // Only the successful migration writer runs the follow-up steps.
      if (schemaUpgrade) await completeSchemaMigration(policy, { fromVersion, backupId, leaveRemovals, timeRemovals, payrollRemovals, v10Removals })
    }
    return policy
  }
  const error = new Error('The global permission policy changed repeatedly. Please retry after the current update finishes.')
  error.code = 'POLICY_MIGRATION_BUSY'
  error.statusCode = 503
  throw error
}

function findCanonicalMember(organization, accountId) {
  const targetId = toId(accountId)
  return (organization?.members || []).find((member) =>
    toId(member.account) === targetId && member.status === 'active'
  ) || null
}

function roleMatchesContext(role, context) {
  if (context.explicitRoleKeys.has(role.key)) return true
  if ((role.sourceOrganizationRoles || []).includes(context.organizationRole)) return true
  return (role.sourceTeamRoles || []).some((sourceRole) => context.teamRoles.has(sourceRole))
}

function buildRoleCatalog(policy, organization) {
  const roles = new Map()
  for (const globalRole of policy.roles || []) {
    if (globalRole.isActive === false) continue
    const role = cloneRole(globalRole.toObject ? globalRole.toObject() : globalRole)
    // What an administrator added on purpose, as opposed to a built-in default.
    role.assignedGrants = role.locked ? [] : clonePermissionRows(role.grants)
    roles.set(role.key, role)
  }

  for (const override of organization?.accessControl?.roleOverrides || []) {
    if (override.isActive === false) {
      roles.delete(override.roleKey)
      continue
    }
    const current = roles.get(override.roleKey) || {
      key: override.roleKey,
      name: override.name || override.roleKey,
      description: override.description || '',
      sourceOrganizationRoles: [],
      sourceTeamRoles: [],
      grants: [],
      denies: [],
      locked: false,
      isActive: true
    }
    roles.set(override.roleKey, {
      ...current,
      name: override.name || current.name,
      description: override.description || current.description,
      grants: [...clonePermissionRows(current.grants), ...clonePermissionRows(override.grants)],
      denies: [...clonePermissionRows(current.denies), ...clonePermissionRows(override.denies)],
      assignedGrants: [...(current.assignedGrants || []), ...clonePermissionRows(override.grants)]
    })
  }
  return roles
}

// Community belongs to the account rather than to an organization's app list,
// so picking apps for someone never removed it. Roles and exceptions still can.
const pickedAppsApply = (member, appId) =>
  appId !== 'community' && normalizeAppAccess(member?.appAccess).mode === 'selected'

/**
 * Whether one part of an app is open to a member. The most specific decision
 * wins: a personal block, a personal grant, the apps picked for that person,
 * then their roles.
 */
function isAreaOpen({ appId, area, member, grants, denies, assigned }) {
  const personal = (rows) => permissionRowsToMap(rows).get(appId) || new Set()
  if (personal(member?.accessControl?.denies).has(area.open)) return false
  if (personal(member?.accessControl?.grants).has(area.open)) return true
  if (pickedAppsApply(member, appId)) return normalizeAppAccess(member.appAccess).appIds.includes(appId)
  if (denies.get(appId)?.has(area.open)) return false
  if (grants.get(appId)?.has(area.open)) return true
  // Someone given a permission inside the app needs to be able to reach it.
  return area.controls.some((id) => assigned.get(appId)?.has(id) && grants.get(appId)?.has(id))
}

function applyAppAreas({ member, grants, denies, assigned }) {
  for (const appId of getKnownAppIds()) {
    if (appId === 'identity') continue
    const held = grants.get(appId) || new Set()
    let anyOpen = false
    const areas = getAppAreas(appId).map((area) => ({
      ...area,
      // An app with every permission inside it taken away has nothing to open.
      isOpen: isAreaOpen({ appId, area, member, grants, denies, assigned }) &&
        (area.open !== OPEN_APP_PERMISSION || area.controls.some((id) => held.has(id)))
    }))
    for (const area of areas) {
      if (area.isOpen) {
        anyOpen = true
        held.add(area.open)
      } else {
        held.delete(area.open)
        area.controls.forEach((id) => held.delete(id))
      }
    }
    if (!anyOpen && pickedAppsApply(member, appId)) held.clear()
    // Every product stays in the signed matrix. An empty list is a refusal; a
    // missing one makes some products fall back to their old role defaults.
    grants.set(appId, held)
  }
}

// A role can keep permissions in an app it does not open, so that opening the
// app for one person gives them something to work with. They count only when it
// was opened for that person, never because another of their roles opens it:
// staff who are also interviewers must not gain every candidate. An
// administrator opening the app for a role that holds nothing in it counts too.
function activeRoleGrants(role, member, openedForRole) {
  const personal = permissionRowsToMap(member?.accessControl?.grants)
  const opens = permissionRowsToMap(role.grants)
  const assigned = permissionRowsToMap(role.assignedGrants)
  return clonePermissionRows(role.grants).map((row) => {
    const picked = pickedAppsApply(member, row.appId) && normalizeAppAccess(member.appAccess).appIds.includes(row.appId)
    const dormant = new Set(getAppAreas(row.appId)
      .filter((area) => !picked && !opens.get(row.appId)?.has(area.open) && !personal.get(row.appId)?.has(area.open) &&
        !openedForRole.get(row.appId)?.has(area.open))
      .flatMap((area) => area.controls.filter((id) => !assigned.get(row.appId)?.has(id))))
    return { ...row, permissions: row.permissions.filter((id) => !dormant.has(id)) }
  })
}

function appsOpenedForEmptyRoles(roles) {
  const opened = new Map()
  for (const role of roles) {
    const grants = permissionRowsToMap(role.grants)
    for (const [appId, permissions] of permissionRowsToMap(role.assignedGrants)) {
      const areas = getAppAreas(appId).filter((area) =>
        permissions.has(area.open) && !area.controls.some((id) => grants.get(appId)?.has(id)))
      if (areas.length) opened.set(appId, new Set([...(opened.get(appId) || []), ...areas.map((area) => area.open)]))
    }
  }
  return opened
}

/** Whether this person can enter an app at all. */
export function authorizationOpensApp(authorization, appId) {
  const held = authorization?.permissionsByApp?.[appId] || []
  // Recruiter also carries People Transitions and hiring requests.
  if (appId === 'smarthr') return held.length > 0
  if (appId === 'people-transitions') {
    return (authorization?.permissionsByApp?.smarthr || []).includes(OPEN_PEOPLE_TRANSITIONS_PERMISSION)
  }
  return held.includes(OPEN_APP_PERMISSION)
}

/** The app list products read, worked out from the resolved permissions. */
export function effectiveAppAccess(authorization) {
  const appIds = getKnownAppIds().filter((appId) => appId !== 'identity')
  const open = appIds.filter((appId) => authorizationOpensApp(authorization, appId))
  return open.length === appIds.length ? { mode: 'all', appIds: [] } : { mode: 'selected', appIds: open }
}

function contextualRoles(account, organization) {
  const organizationId = toId(organization)
  const roles = new Set()
  for (const team of account?.teams || []) {
    if (team.isActive === false || toId(team.organization) !== organizationId) continue
    if (team.role) roles.add(String(team.role))
  }
  const isDepartmentHead = (organization?.departments || []).some((department) =>
    toId(department.headAccount) === toId(account)
  )
  if (isDepartmentHead) roles.add('department_head')
  return roles
}

export async function resolveOrganizationAuthorization({ account, organization, member = null, policy = null }) {
  const canonicalMember = member || findCanonicalMember(organization, account?._id)
  if (!canonicalMember) return null
  const globalPolicy = policy || await getOrCreateGlobalAccessPolicy()
  const roleCatalog = buildRoleCatalog(globalPolicy, organization)
  const explicitRoleKeys = new Set(uniqueStrings(canonicalMember.accessControl?.roleKeys))
  const context = {
    organizationRole: String(canonicalMember.role || ''),
    teamRoles: contextualRoles(account, organization),
    explicitRoleKeys
  }

  const matchedRoles = Array.from(roleCatalog.values()).filter((role) => roleMatchesContext(role, context))
  const grants = new Map()
  const denies = new Map()
  const assigned = new Map()
  const openedForRole = appsOpenedForEmptyRoles(matchedRoles)
  for (const role of matchedRoles) {
    addPermissionRows(assigned, role.assignedGrants)
    addPermissionRows(grants, activeRoleGrants(role, canonicalMember, openedForRole))
    addPermissionRows(denies, role.denies)
  }
  addPermissionRows(assigned, canonicalMember.accessControl?.grants)
  addPermissionRows(grants, canonicalMember.accessControl?.grants)
  addPermissionRows(denies, canonicalMember.accessControl?.denies)
  removePermissionRows(grants, Array.from(denies.entries()).map(([appId, permissions]) => ({
    appId,
    permissions: Array.from(permissions)
  })))

  // The canonical owner must always retain the controls required to recover
  // the organization from a bad override.
  if (canonicalMember.role === 'owner') {
    if (!grants.has('identity')) grants.set('identity', new Set())
    for (const token of PROTECTED_OWNER_PERMISSIONS) {
      const [, permissionId] = token.split(':')
      grants.get('identity').add(permissionId)
    }
  }

  applyAppAreas({ member: canonicalMember, grants, denies, assigned })
  const payrollByCountry = limitPayrollToCountries(grants, canonicalMember)

  const permissionsByApp = permissionMapToObject(grants)
  const permissionScopesByApp = Object.fromEntries(Object.entries(permissionsByApp).map(([appId, permissions]) => [
    appId,
    Object.fromEntries(permissions.map((permissionId) => [
      permissionId,
      getPermissionDefinition(appId, permissionId)?.scope || 'organization'
    ]))
  ]))

  return {
    schemaVersion: ACCESS_CONTROL_SCHEMA_VERSION,
    policyRevision: globalPolicy.revision,
    organizationRevision: organization?.accessControl?.revision || 1,
    roleKeys: matchedRoles.map((role) => role.key),
    roleNames: matchedRoles.map((role) => role.name),
    permissionsByApp,
    permissionScopesByApp,
    ...(payrollByCountry ? { payrollByCountry } : {})
  }
}

const PAYROLL_APP_ID = 'payroll-management'

// Payroll countries from a request: known ISO codes, sorted, no repeats.
function readPayrollCountries(value, member) {
  const codes = uniqueStrings(value).map((code) => code.toUpperCase()).sort()
  const known = new Set(listCountries().map((country) => country.code))
  const unknown = codes.find((code) => !known.has(code))
  if (!Array.isArray(value) || unknown) {
    const error = new Error(unknown ? `Unknown country '${unknown}'.` : 'Choose the payroll countries from the list.')
    error.code = 'UNKNOWN_COUNTRY'
    throw error
  }
  if (codes.length && member.role === 'owner') {
    const error = new Error('The organization owner sees payroll for every country.')
    error.code = 'OWNER_PAYROLL_COUNTRIES'
    throw error
  }
  return codes
}

/**
 * Limits payroll access to some countries. The organization-wide payroll
 * permissions leave the matrix and travel beside it with their countries, so
 * anything that does not know about countries (an older Payroll, another
 * product) refuses instead of showing every country's pay.
 */
function limitPayrollToCountries(grants, member) {
  const countries = member.role === 'owner' ? [] : uniqueStrings(member.accessControl?.payrollCountries).sort()
  if (!countries.length) return null
  const held = grants.get(PAYROLL_APP_ID) || new Set()
  const permissions = Array.from(held)
    .filter((id) => getPermissionDefinition(PAYROLL_APP_ID, id)?.scope === 'organization').sort()
  permissions.forEach((id) => held.delete(id))
  return { countries, permissions }
}

export function authorizationHasPermission(authorization, appId, permissionId) {
  return (authorization?.permissionsByApp?.[appId] || []).includes(permissionId)
}

async function bumpAccountAuthorizationRevisions(accountIds = null) {
  const filter = accountIds
    ? { _id: { $in: uniqueStrings(accountIds) } }
    : {}
  await Account.updateMany(filter, {
    $inc: { authorizationRevision: 1 },
    $set: { updatedAt: new Date() }
  })
}

async function audit({ scope, organization = null, actor, action, targetType, targetKey, summary, revision, metadata = {} }) {
  return AccessControlAuditEvent.create({
    scope,
    organization: organization?._id || organization || null,
    actor: actor._id,
    actorEmail: actor.email,
    action,
    targetType,
    targetKey,
    summary,
    revision,
    metadata
  })
}

function sanitizeRoleInput(input, options = {}) {
  return {
    key: roleKey(input.key),
    name: String(input.name || '').trim().slice(0, 100),
    description: String(input.description || '').trim().slice(0, 500),
    sourceOrganizationRoles: uniqueStrings(input.sourceOrganizationRoles),
    sourceTeamRoles: uniqueStrings(input.sourceTeamRoles),
    grants: sanitizePermissionRows(input.grants, options),
    denies: sanitizePermissionRows(input.denies, options),
    isActive: input.isActive !== false
  }
}

function ensureRoleSafety(role) {
  const grants = permissionRowsToMap(role.grants)
  removePermissionRows(grants, role.denies)
  if (role.key === 'organization_owner') {
    const identityPermissions = grants.get('identity') || new Set()
    for (const token of PROTECTED_OWNER_PERMISSIONS) {
      const [, permissionId] = token.split(':')
      if (!identityPermissions.has(permissionId)) {
        const error = new Error(`Organization Owner must retain '${permissionId}'.`)
        error.code = 'PROTECTED_OWNER_PERMISSION'
        throw error
      }
    }
  }
  if (role.key === 'organization_admin' && !(grants.get('identity') || new Set()).has('access.manage')) {
    const error = new Error("Organization Admin must retain 'access.manage'.")
    error.code = 'PROTECTED_ADMIN_PERMISSION'
    throw error
  }
}

export async function saveGlobalRole(input, actor) {
  const policy = await getOrCreateGlobalAccessPolicy()
  const expectedRevision = Number(input.expectedRevision)
  if (Number.isFinite(expectedRevision) && expectedRevision !== policy.revision) {
    const error = new Error('The global permission policy changed while you were editing. Refresh and review the latest version.')
    error.code = 'POLICY_VERSION_CONFLICT'
    error.statusCode = 409
    throw error
  }
  const normalized = sanitizeRoleInput(input, { allowWildcard: true })
  const existingIndex = policy.roles.findIndex((role) => role.key === normalized.key)
  const existing = existingIndex >= 0 ? policy.roles[existingIndex] : null
  const role = {
    ...normalized,
    locked: existing?.locked === true,
    createdAt: existing?.createdAt || new Date(),
    updatedAt: new Date(),
    updatedBy: actor._id
  }
  if (existing?.locked) {
    role.sourceOrganizationRoles = [...(existing.sourceOrganizationRoles || [])]
    role.sourceTeamRoles = [...(existing.sourceTeamRoles || [])]
  }
  ensureRoleSafety(role)

  if (existingIndex >= 0) policy.roles.splice(existingIndex, 1, role)
  else policy.roles.push(role)
  policy.revision += 1
  policy.updatedBy = actor._id
  await policy.save()
  await bumpAccountAuthorizationRevisions()
  await audit({
    scope: 'global', actor, action: existing ? 'role.updated' : 'role.created',
    targetType: 'role', targetKey: role.key,
    summary: `${existing ? 'Updated' : 'Created'} global role ${role.name}.`,
    revision: policy.revision
  })
  await notifyGlobalAccessControlChanged(policy, actor, existing ? 'role.updated' : 'role.created', {
    appIds: existing
      ? roleChangeAppIds(existing.toObject ? existing.toObject() : existing, role)
      : globalRoleCreationAppIds(role)
  })
  return policy
}

export async function deleteGlobalRole(key, actor, expectedRevisionInput = undefined) {
  const normalizedKey = roleKey(key)
  const policy = await getOrCreateGlobalAccessPolicy()
  const expectedRevision = Number(expectedRevisionInput)
  if (Number.isFinite(expectedRevision) && expectedRevision !== policy.revision) {
    const error = new Error('The global permission policy changed while you were editing. Refresh and review the latest version.')
    error.code = 'POLICY_VERSION_CONFLICT'
    error.statusCode = 409
    throw error
  }
  const existing = policy.roles.find((role) => role.key === normalizedKey)
  if (!existing) return policy
  if (existing.locked) {
    const error = new Error('Built-in roles cannot be deleted.')
    error.code = 'ROLE_LOCKED'
    throw error
  }
  policy.roles = policy.roles.filter((role) => role.key !== normalizedKey)
  policy.revision += 1
  policy.updatedBy = actor._id
  await policy.save()
  await Organization.updateMany({}, { $pull: { 'members.$[].accessControl.roleKeys': normalizedKey } })
  await bumpAccountAuthorizationRevisions()
  await audit({
    scope: 'global', actor, action: 'role.deleted', targetType: 'role', targetKey: normalizedKey,
    summary: `Deleted global role ${existing.name}.`, revision: policy.revision
  })
  // Deleting a role also removes it from every member's assigned roles and
  // turns any organization override of it into a sourceless role, revoking
  // whatever those overrides granted in any product. Never narrow it.
  await notifyGlobalAccessControlChanged(policy, actor, 'role.deleted')
  return policy
}

function confidentialPayrollIds(rows) {
  const confidential = new Set(PAYROLL_CONFIDENTIAL_PERMISSIONS)
  return new Set((rows || [])
    .filter((row) => row.appId === 'payroll-management')
    .flatMap((row) => (row.permissions || []).includes('*') ? [...confidential] : row.permissions || [])
    .filter((id) => confidential.has(id)))
}

// Someone who may manage access but does not handle payroll must not hand
// payroll access out, to themselves or to anyone else. Lifting a payroll deny
// counts as granting it. Platform administrators are outside this rule.
async function assertMayGrantPayroll({ organization, actor, granted, previouslyGranted = [], denied = [], previouslyDenied = [], policy }) {
  if (actor?.hasAdminAccess?.()) return
  const before = confidentialPayrollIds(previouslyGranted)
  const stillDenied = confidentialPayrollIds(denied)
  const added = new Set([...confidentialPayrollIds(granted)].filter((id) => !before.has(id)))
  for (const id of confidentialPayrollIds(previouslyDenied)) if (!stillDenied.has(id)) added.add(id)
  if (!added.size) return
  const authorization = await resolveOrganizationAuthorization({ account: actor, organization, policy })
  const held = new Set(authorization?.permissionsByApp?.['payroll-management'] || [])
  if ([...added].every((id) => held.has(id))) return
  const error = new Error('Only someone who already has this payroll access, such as the organization owner, can give it to others.')
  error.code = 'PAYROLL_ACCESS_NOT_HELD'
  error.statusCode = 403
  throw error
}

export async function saveOrganizationRoleOverride({ organization, input, actor, auditMetadata = {} }) {
  const policy = await getOrCreateGlobalAccessPolicy()
  const expectedRevision = Number(input.expectedRevision)
  const currentRevision = organization.accessControl?.revision || 1
  if (Number.isFinite(expectedRevision) && expectedRevision !== currentRevision) {
    const error = new Error('The organization permission policy changed while you were editing. Refresh and review the latest version.')
    error.code = 'POLICY_VERSION_CONFLICT'
    error.statusCode = 409
    throw error
  }
  const key = roleKey(input.roleKey || input.key)
  const globalRole = policy.roles.find((role) => role.key === key)
  const sanitized = {
    roleKey: key,
    name: String(input.name || globalRole?.name || key).trim().slice(0, 100),
    description: String(input.description || globalRole?.description || '').trim().slice(0, 500),
    grants: sanitizePermissionRows(input.grants, { delegableOnly: true }),
    denies: sanitizePermissionRows(input.denies),
    isActive: input.isActive !== false,
    updatedAt: new Date(),
    updatedBy: actor._id
  }
  const overrides = organization.accessControl?.roleOverrides || []
  const index = overrides.findIndex((override) => override.roleKey === key)
  const previousOverride = index >= 0
    ? (overrides[index].toObject ? overrides[index].toObject() : { ...overrides[index] })
    : null
  await assertMayGrantPayroll({
    organization, actor, policy,
    granted: sanitized.isActive ? sanitized.grants : [],
    previouslyGranted: previousOverride?.isActive === false ? [] : previousOverride?.grants,
    denied: sanitized.denies,
    previouslyDenied: previousOverride?.denies
  })
  if (index >= 0) overrides.splice(index, 1, sanitized)
  else overrides.push(sanitized)
  organization.accessControl = organization.accessControl || {}
  organization.accessControl.roleOverrides = overrides
  organization.accessControl.revision = (organization.accessControl.revision || 1) + 1
  organization.accessControl.updatedAt = new Date()
  organization.accessControl.updatedBy = actor._id
  await organization.save()
  await bumpAccountAuthorizationRevisions((organization.members || []).map((member) => toId(member.account)))
  await audit({
    scope: 'organization', organization, actor, action: index >= 0 ? 'role_override.updated' : 'role_override.created',
    targetType: 'role', targetKey: key,
    summary: `${index >= 0 ? 'Updated' : 'Created'} ${sanitized.name} for ${organization.name}.`,
    revision: organization.accessControl.revision,
    metadata: auditMetadata
  })
  await notifyOrganizationAccessControlChanged(organization, actor, {
    action: index >= 0 ? 'role_override.updated' : 'role_override.created',
    targetType: 'role',
    targetKey: key,
    ...auditMetadata,
    scope: 'organization',
    ...scopedAppIds(previousOverride
      ? roleChangeAppIds(previousOverride, sanitized)
      : (sanitized.isActive === false ? null : roleAppIds(sanitized)))
  })
  return organization
}

export async function deleteOrganizationRoleOverride({ organization, key, actor, expectedRevision: expectedRevisionInput, auditMetadata = {} }) {
  const normalizedKey = roleKey(key)
  const expectedRevision = Number(expectedRevisionInput)
  const currentRevision = organization.accessControl?.revision || 1
  if (Number.isFinite(expectedRevision) && expectedRevision !== currentRevision) {
    const error = new Error('The organization permission policy changed while you were editing. Refresh and review the latest version.')
    error.code = 'POLICY_VERSION_CONFLICT'
    error.statusCode = 409
    throw error
  }
  organization.accessControl = organization.accessControl || {}
  const removedOverride = (organization.accessControl.roleOverrides || [])
    .find((override) => override.roleKey === normalizedKey) || null
  const memberHeldRole = (organization.members || [])
    .some((member) => (member.accessControl?.roleKeys || []).includes(normalizedKey))
  // Removing an override also lifts its payroll denies.
  await assertMayGrantPayroll({ organization, actor, granted: [], previouslyDenied: removedOverride?.denies })
  organization.accessControl.roleOverrides = (organization.accessControl.roleOverrides || [])
    .filter((override) => override.roleKey !== normalizedKey)
  for (const member of organization.members || []) {
    member.accessControl = member.accessControl || {}
    member.accessControl.roleKeys = (member.accessControl.roleKeys || [])
      .filter((candidate) => candidate !== normalizedKey)
  }
  organization.accessControl.revision = (organization.accessControl.revision || 1) + 1
  organization.accessControl.updatedAt = new Date()
  organization.accessControl.updatedBy = actor._id
  await organization.save()
  await bumpAccountAuthorizationRevisions((organization.members || []).map((member) => toId(member.account)))
  await audit({
    scope: 'organization', organization, actor, action: 'role_override.deleted',
    targetType: 'role', targetKey: normalizedKey,
    summary: `Removed the ${normalizedKey} organization override.`,
    revision: organization.accessControl.revision,
    metadata: auditMetadata
  })
  await notifyOrganizationAccessControlChanged(organization, actor, {
    action: 'role_override.deleted',
    targetType: 'role',
    targetKey: normalizedKey,
    ...auditMetadata,
    scope: 'organization',
    // Members lose a whole assigned role, or a disabled global role returns:
    // either can change any product.
    ...scopedAppIds(memberHeldRole || removedOverride?.isActive === false
      ? null
      : roleAppIds(removedOverride))
  })
  return organization
}

export async function saveMemberAccessControl({ organization, accountId, input, actor, auditMetadata = {} }) {
  const expectedRevision = Number(input.expectedRevision)
  const currentRevision = organization.accessControl?.revision || 1
  if (Number.isFinite(expectedRevision) && expectedRevision !== currentRevision) {
    const error = new Error('The organization permission policy changed while you were editing. Refresh and review the latest version.')
    error.code = 'POLICY_VERSION_CONFLICT'
    error.statusCode = 409
    throw error
  }
  const member = findCanonicalMember(organization, accountId)
  if (!member) {
    const error = new Error('Active organization member not found.')
    error.code = 'MEMBER_NOT_FOUND'
    throw error
  }
  const policy = await getOrCreateGlobalAccessPolicy()
  const validRoleKeys = new Set([
    ...(policy.roles || []).filter((role) => role.isActive !== false).map((role) => role.key),
    ...(organization.accessControl?.roleOverrides || []).filter((role) => role.isActive !== false).map((role) => role.roleKey)
  ])
  const requestedRoleKeys = uniqueStrings(input.roleKeys).map(roleKey)
  for (const key of requestedRoleKeys) {
    if (!validRoleKeys.has(key)) {
      const error = new Error(`Unknown role '${key}'.`)
      error.code = 'UNKNOWN_ROLE'
      throw error
    }
    if (PROTECTED_ASSIGNMENT_ROLE_KEYS.has(key)) {
      const error = new Error(`${key} is assigned through the canonical organization role, not as an additional role.`)
      error.code = 'PROTECTED_ROLE_ASSIGNMENT'
      throw error
    }
  }
  const previousMemberAccess = {
    roleKeys: [...(member.accessControl?.roleKeys || [])],
    grants: clonePermissionRows(member.accessControl?.grants),
    denies: clonePermissionRows(member.accessControl?.denies),
    payrollCountries: [...(member.accessControl?.payrollCountries || [])]
  }
  // A caller that does not send countries (another product's screen) keeps them.
  const nextCountries = input.payrollCountries === undefined
    ? previousMemberAccess.payrollCountries
    : readPayrollCountries(input.payrollCountries, member)
  const nextGrants = sanitizePermissionRows(input.grants, { delegableOnly: true })
  const nextDenies = sanitizePermissionRows(input.denies)
  const roleCatalog = buildRoleCatalog(policy, organization)
  const roleRows = (keys) => keys.flatMap((key) => roleCatalog.get(key)?.grants || [])
  await assertMayGrantPayroll({
    organization, actor, policy,
    granted: [...nextGrants, ...roleRows(requestedRoleKeys)],
    previouslyGranted: [...previousMemberAccess.grants, ...roleRows(previousMemberAccess.roleKeys)],
    denied: nextDenies,
    previouslyDenied: previousMemberAccess.denies
  })
  // Lifting the limit, or adding a country to it, hands out payroll access.
  const wasLimited = previousMemberAccess.payrollCountries.length > 0
  const widened = wasLimited && (!nextCountries.length ||
    nextCountries.some((code) => !previousMemberAccess.payrollCountries.includes(code)))
  if (widened) {
    const memberAccount = await Account.findById(toId(member.account)).select('sub teams').lean()
    const current = await resolveOrganizationAuthorization({
      account: memberAccount || { _id: member.account, teams: [] }, organization, member, policy
    })
    await assertMayGrantPayroll({
      organization, actor, policy,
      granted: [{ appId: PAYROLL_APP_ID, permissions: current?.payrollByCountry?.permissions || [] }]
    })
  }
  member.accessControl = {
    roleKeys: requestedRoleKeys,
    grants: nextGrants,
    denies: nextDenies,
    payrollCountries: nextCountries,
    updatedAt: new Date(),
    updatedBy: actor._id
  }
  organization.accessControl = organization.accessControl || {}
  organization.accessControl.revision = (organization.accessControl.revision || 1) + 1
  organization.accessControl.updatedAt = new Date()
  organization.accessControl.updatedBy = actor._id
  await organization.save()
  await bumpAccountAuthorizationRevisions([toId(member.account)])
  await audit({
    scope: 'organization', organization, actor, action: 'member_access.updated',
    targetType: 'member', targetKey: toId(member.account),
    summary: `Updated role and permission assignments for an organization member.`,
    revision: organization.accessControl.revision,
    metadata: {
      roleKeys: requestedRoleKeys,
      ...(nextCountries.length || wasLimited ? { payrollCountries: nextCountries } : {}),
      ...auditMetadata
    }
  })
  await notifyOrganizationAccessControlChanged(organization, actor, {
    action: 'member_access.updated',
    targetType: 'member',
    targetKey: toId(member.account),
    ...auditMetadata,
    ...(await memberChangeScope(member, previousMemberAccess))
  })
  return member
}

export async function getGlobalAccessControlView() {
  const policy = await getOrCreateGlobalAccessPolicy()
  const auditEvents = await AccessControlAuditEvent.find({ scope: 'global' })
    .sort({ createdAt: -1 })
    .limit(30)
    .lean()
  return {
    schemaVersion: ACCESS_CONTROL_SCHEMA_VERSION,
    revision: policy.revision,
    catalog: PRODUCT_PERMISSION_CATALOG,
    roles: (policy.roles || []).map((role) => cloneRole(role.toObject ? role.toObject() : role)),
    auditEvents
  }
}

export async function getOrganizationAccessControlView({ organization, account = null }) {
  const policy = await getOrCreateGlobalAccessPolicy()
  const viewerAuthorization = account
    ? await resolveOrganizationAuthorization({ account, organization, policy })
    : null
  const hasPlatformAccess = account?.hasAdminAccess?.() || account?.isSystemAdmin || account?.isSuperAdmin
  const canViewMemberAccess = hasPlatformAccess ||
    authorizationHasPermission(viewerAuthorization, 'identity', 'access.manage') ||
    authorizationHasPermission(viewerAuthorization, 'identity', 'members.view')
  const canReadAudit = hasPlatformAccess ||
    authorizationHasPermission(viewerAuthorization, 'identity', 'audit.read')
  const auditEvents = canReadAudit
    ? await AccessControlAuditEvent.find({ organization: organization._id })
      .sort({ createdAt: -1 })
      .limit(30)
      .lean()
    : []
  const members = []
  const visibleMembers = canViewMemberAccess
    ? (organization.members || []).filter((member) => member.status === 'active')
    : []
  const accountIds = visibleMembers.map((member) => member.account)
  const accounts = await Account.find({ _id: { $in: accountIds } }).select('sub email profile teams organizations').lean()
  const accountById = new Map(accounts.map((candidate) => [toId(candidate), candidate]))
  for (const member of visibleMembers) {
    const memberAccount = accountById.get(toId(member.account))
    members.push({
      accountId: toId(member.account),
      subjectId: memberAccount?.sub || '',
      email: memberAccount?.email || '',
      name: memberAccount?.profile?.name || memberAccount?.email || 'Member',
      organizationRole: member.role,
      accessControl: {
        roleKeys: uniqueStrings(member.accessControl?.roleKeys),
        grants: clonePermissionRows(member.accessControl?.grants),
        denies: clonePermissionRows(member.accessControl?.denies),
        payrollCountries: uniqueStrings(member.accessControl?.payrollCountries)
      },
      effective: await resolveOrganizationAuthorization({
        account: memberAccount || { _id: member.account, teams: [] },
        organization,
        member,
        policy
      })
    })
  }
  return {
    schemaVersion: ACCESS_CONTROL_SCHEMA_VERSION,
    policyRevision: policy.revision,
    organizationRevision: organization.accessControl?.revision || 1,
    organization: { id: toId(organization), name: organization.name },
    catalog: PRODUCT_PERMISSION_CATALOG,
    countries: canViewMemberAccess ? listCountries() : [],
    globalRoles: (policy.roles || []).filter((role) => role.isActive !== false).map((role) => cloneRole(role.toObject ? role.toObject() : role)),
    roleOverrides: (organization.accessControl?.roleOverrides || []).map((override) => ({
      roleKey: override.roleKey,
      name: override.name,
      description: override.description,
      grants: clonePermissionRows(override.grants),
      denies: clonePermissionRows(override.denies),
      isActive: override.isActive !== false
    })),
    members,
    canViewMemberAccess,
    auditEvents,
    canReadAudit,
    viewerAccountId: account ? toId(account) : null
  }
}

function productDefinition(appId) {
  const normalized = String(appId || '').trim()
  const definition = PRODUCT_PERMISSION_CATALOG.find((product) => product.appId === normalized)
  if (!definition) {
    const error = new Error(`Unknown product '${normalized}'.`)
    error.code = 'UNKNOWN_PRODUCT'
    throw error
  }
  return definition
}

function productRoleView(globalRole, override, appId) {
  const inheritedGrants = productPermissionIds(globalRole?.grants, appId)
  const inheritedDenies = productPermissionIds(globalRole?.denies, appId)
  const overrideGrants = productPermissionIds(override?.grants, appId)
  const overrideDenies = productPermissionIds(override?.denies, appId)
  const effective = new Set(inheritedGrants)
  inheritedDenies.forEach((permissionId) => effective.delete(permissionId))
  overrideGrants.forEach((permissionId) => effective.add(permissionId))
  overrideDenies.forEach((permissionId) => effective.delete(permissionId))
  return {
    key: globalRole?.key || override?.roleKey,
    name: override?.name || globalRole?.name || override?.roleKey,
    description: override?.description || globalRole?.description || '',
    source: globalRole ? (override ? 'overridden' : 'global') : 'organization',
    locked: globalRole?.locked === true,
    isCustom: !globalRole,
    isActive: override ? override.isActive !== false : globalRole?.isActive !== false,
    inherited: { grants: inheritedGrants, denies: inheritedDenies },
    override: override ? { grants: overrideGrants, denies: overrideDenies } : null,
    effectivePermissions: Array.from(effective).sort()
  }
}

export async function getProductAccessControlView({ organization, account, appId }) {
  const product = productDefinition(appId)
  const view = await getOrganizationAccessControlView({ organization, account })
  const globalByKey = new Map(view.globalRoles.map((role) => [role.key, role]))
  const overrideByKey = new Map(view.roleOverrides.map((role) => [role.roleKey, role]))
  const roleKeys = new Set([...globalByKey.keys(), ...overrideByKey.keys()])
  return {
    schemaVersion: view.schemaVersion,
    policyRevision: view.policyRevision,
    organizationRevision: view.organizationRevision,
    organization: view.organization,
    product,
    roles: Array.from(roleKeys)
      .map((key) => productRoleView(globalByKey.get(key), overrideByKey.get(key), product.appId))
      .filter((role) => role.isActive)
      .sort((left, right) => left.name.localeCompare(right.name)),
    members: view.members.map((member) => ({
      accountId: member.accountId,
      subjectId: member.subjectId,
      email: member.email,
      name: member.name,
      organizationRole: member.organizationRole,
      roleKeys: member.accessControl.roleKeys,
      direct: {
        grants: productPermissionIds(member.accessControl.grants, product.appId),
        denies: productPermissionIds(member.accessControl.denies, product.appId)
      },
      effectivePermissions: member.effective?.permissionsByApp?.[product.appId] || [],
      effectiveRoleKeys: member.effective?.roleKeys || []
    })),
    auditEvents: view.auditEvents.filter((event) => !event.metadata?.appId || event.metadata.appId === product.appId),
    canManage: await canManageOrganizationAccess(account, organization),
    canReadAudit: view.canReadAudit,
    viewerAccountId: view.viewerAccountId
  }
}

export async function saveOrganizationProductRoleOverride({ organization, roleKey: key, appId, input, actor }) {
  productDefinition(appId)
  const existing = (organization.accessControl?.roleOverrides || []).find((override) => override.roleKey === key)
  return saveOrganizationRoleOverride({
    organization,
    actor,
    auditMetadata: { appId },
    input: {
      roleKey: key,
      name: input.name || existing?.name,
      description: input.description ?? existing?.description,
      grants: replaceProductPermissionRows(existing?.grants || [], appId, input.grants),
      denies: replaceProductPermissionRows(existing?.denies || [], appId, input.denies),
      isActive: input.isActive ?? existing?.isActive,
      expectedRevision: input.expectedRevision
    }
  })
}

export async function resetOrganizationProductRoleOverride({ organization, roleKey: key, appId, expectedRevision, actor }) {
  productDefinition(appId)
  const existing = (organization.accessControl?.roleOverrides || []).find((override) => override.roleKey === key)
  if (!existing) return organization
  return saveOrganizationRoleOverride({
    organization,
    actor,
    auditMetadata: { appId, reset: true },
    input: {
      roleKey: key,
      name: existing.name,
      description: existing.description,
      grants: replaceProductPermissionRows(existing.grants || [], appId, []),
      denies: replaceProductPermissionRows(existing.denies || [], appId, []),
      isActive: existing.isActive,
      expectedRevision
    }
  })
}

export async function deleteOrganizationProductRole({ organization, roleKey: key, appId, expectedRevision, actor }) {
  productDefinition(appId)
  const policy = await getOrCreateGlobalAccessPolicy()
  if ((policy.roles || []).some((role) => role.key === key)) {
    return resetOrganizationProductRoleOverride({ organization, roleKey: key, appId, expectedRevision, actor })
  }
  const existing = (organization.accessControl?.roleOverrides || []).find((override) => override.roleKey === key)
  if (!existing) return organization
  const usedByOtherProducts = [...(existing.grants || []), ...(existing.denies || [])]
    .some((row) => row.appId !== appId && (row.permissions || []).length)
  if (usedByOtherProducts) {
    const error = new Error('This organization role is used by another product and must be deleted in Identity.')
    error.code = 'ROLE_USED_BY_OTHER_PRODUCTS'
    error.statusCode = 409
    throw error
  }
  if ((organization.members || []).some((member) => (member.accessControl?.roleKeys || []).includes(key))) {
    const error = new Error('Move assigned members to another role before deleting this organization role.')
    error.code = 'ROLE_ASSIGNED'
    error.statusCode = 409
    throw error
  }
  return deleteOrganizationRoleOverride({
    organization, key, actor, expectedRevision,
    auditMetadata: { appId }
  })
}

export async function saveMemberProductAccessControl({ organization, accountId, appId, input, actor }) {
  productDefinition(appId)
  const member = findCanonicalMember(organization, accountId)
  if (!member) {
    const error = new Error('Active organization member not found.')
    error.code = 'MEMBER_NOT_FOUND'
    throw error
  }
  return saveMemberAccessControl({
    organization,
    accountId,
    actor,
    auditMetadata: { appId },
    input: {
      roleKeys: input.roleKeys ?? member.accessControl?.roleKeys ?? [],
      grants: replaceProductPermissionRows(member.accessControl?.grants || [], appId, input.grants),
      denies: replaceProductPermissionRows(member.accessControl?.denies || [], appId, input.denies),
      expectedRevision: input.expectedRevision
    }
  })
}

export async function canManageOrganizationAccess(account, organization) {
  if (account?.hasAdminAccess?.() || account?.isSystemAdmin || account?.isSuperAdmin) return true
  const authorization = await resolveOrganizationAuthorization({ account, organization })
  return authorizationHasPermission(authorization, 'identity', 'access.manage')
}

export async function canViewOrganizationAccess(account, organization) {
  if (account?.hasAdminAccess?.() || account?.isSystemAdmin || account?.isSuperAdmin) return true
  const authorization = await resolveOrganizationAuthorization({ account, organization })
  return authorizationHasPermission(authorization, 'identity', 'access.read') ||
    authorizationHasPermission(authorization, 'identity', 'access.manage')
}

export { sanitizePermissionRows }

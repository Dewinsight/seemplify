#!/usr/bin/env node
/**
 * READ-ONLY pre-deploy report for access-control schema v7 (Leave member
 * over-grant). Before v7 every staff member held Leave manage_policies,
 * manage_leaves and view_all_leaves. This lists organizations where Leave
 * administration was actually done by people who will lose it, so they can be
 * warned (or given a deliberate member grant) before deploy.
 *
 * It only runs find() queries. It never writes to either database.
 *
 * Usage (connection strings come from the environment, never the command line):
 *   IDP_MONGODB_URI=... LEAVE_MONGODB_URI=... \
 *     node scripts/report-leave-staff-administrators.mjs [--since-days 365] [--json]
 */
import { pathToFileURL } from 'node:url'

// Leave audit actions that need manage_policies or manage_leaves.
export const LEAVE_ADMIN_AUDIT_ACTIONS = Object.freeze([
  'leave_balance_updated', 'leave_balances_initialized', 'leave_entitlement_adjusted',
  'leave_type_created', 'leave_type_updated', 'leave_type_archived',
  'leave_policy_created', 'leave_policy_updated',
  'public_holiday_created', 'public_holiday_updated', 'public_holiday_deleted',
  'public_holidays_preset_applied', 'public_holidays_imported'
])

// Organization roles whose built-in Identity role keeps Leave administration in v7.
const RETAINING_ORGANIZATION_ROLES = new Set(['owner', 'admin', 'hr_manager'])
const LEAVE_ADMIN_PERMISSIONS = new Set(['manage_policies', 'manage_leaves'])

const id = (value) => String(value?._id || value || '')

function grantsLeaveAdmin(rows = []) {
  return (rows || []).some(row => row?.appId === 'leave-management' &&
    (row.permissions || []).some(permission => LEAVE_ADMIN_PERMISSIONS.has(permission)))
}

/**
 * Pure join: Leave audit entries x Identity organizations and accounts.
 * Returns one row per organization that has at least one affected actor.
 */
export function findStaffLeaveAdministrators({ auditEntries = [], organizations = [], accounts = [] }) {
  const accountBySub = new Map(accounts.filter(account => account?.sub).map(account => [String(account.sub), account]))
  const organizationById = new Map(organizations.map(organization => [id(organization), organization]))
  const actorsByOrganization = new Map()

  for (const entry of auditEntries) {
    if (!LEAVE_ADMIN_AUDIT_ACTIONS.includes(entry?.action)) continue
    const organization = organizationById.get(String(entry.organizationId || ''))
    if (!organization) continue
    const account = accountBySub.get(String(entry.performedBy || ''))
    const member = account
      ? (organization.members || []).find(candidate => id(candidate.account) === id(account) && candidate.status === 'active')
      : null
    if (!member || RETAINING_ORGANIZATION_ROLES.has(String(member.role || ''))) continue

    const overrideKeeps = (organization.accessControl?.roleOverrides || [])
      .some(override => override.isActive !== false && grantsLeaveAdmin(override.grants) &&
        (override.roleKey === 'employee' || (member.accessControl?.roleKeys || []).includes(override.roleKey)))
    const keepsThroughGrant = grantsLeaveAdmin(member.accessControl?.grants) || overrideKeeps

    const actors = actorsByOrganization.get(id(organization)) || new Map()
    const key = id(account)
    const current = actors.get(key) || {
      accountId: key,
      email: account.email || entry.performedByEmail || null,
      organizationRole: member.role,
      actions: 0,
      lastActionAt: null,
      keepsThroughGrant
    }
    current.actions += 1
    const at = entry.performedAt ? new Date(entry.performedAt) : null
    if (at && (!current.lastActionAt || at > current.lastActionAt)) current.lastActionAt = at
    actors.set(key, current)
    actorsByOrganization.set(id(organization), actors)
  }

  return Array.from(actorsByOrganization.entries()).map(([organizationId, actors]) => {
    const organization = organizationById.get(organizationId)
    const activeMembers = (organization.members || []).filter(member => member.status === 'active')
    const list = Array.from(actors.values()).sort((left, right) => right.actions - left.actions)
    return {
      organizationId,
      organizationName: organization.name || null,
      hasHrManagerOrAdmin: activeMembers.some(member => ['admin', 'hr_manager'].includes(member.role)),
      affectedActors: list.filter(actor => !actor.keepsThroughGrant),
      actorsKeepingAccess: list.filter(actor => actor.keepsThroughGrant)
    }
  }).filter(row => row.affectedActors.length > 0)
    .sort((left, right) => Number(left.hasHrManagerOrAdmin) - Number(right.hasHrManagerOrAdmin))
}

function parseArgs(argv) {
  const options = { sinceDays: 365, json: false }
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--json') options.json = true
    else if (argv[index] === '--since-days') options.sinceDays = Math.max(1, Number(argv[++index]) || 365)
  }
  return options
}

async function main() {
  const { default: mongoose } = await import('mongoose')
  const { MongoClient, ObjectId } = mongoose.mongo
  const idpUri = process.env.IDP_MONGODB_URI
  const leaveUri = process.env.LEAVE_MONGODB_URI
  if (!idpUri || !leaveUri) {
    console.error('Set IDP_MONGODB_URI and LEAVE_MONGODB_URI in the environment.')
    process.exit(2)
  }
  const options = parseArgs(process.argv.slice(2))
  const since = new Date(Date.now() - options.sinceDays * 24 * 60 * 60 * 1000)
  const readOnly = { readPreference: 'secondaryPreferred' }
  const idp = new MongoClient(idpUri, readOnly)
  const leave = new MongoClient(leaveUri, readOnly)
  try {
    await Promise.all([idp.connect(), leave.connect()])
    const auditEntries = await leave.db().collection('auditlogs')
      .find({ action: { $in: LEAVE_ADMIN_AUDIT_ACTIONS }, performedAt: { $gte: since } },
        { projection: { action: 1, organizationId: 1, performedBy: 1, performedByEmail: 1, performedAt: 1 } })
      .toArray()
    const subjects = [...new Set(auditEntries.map(entry => String(entry.performedBy || '')).filter(Boolean))]
    const accounts = await idp.db().collection('aiinaccounts')
      .find({ sub: { $in: subjects } }, { projection: { sub: 1, email: 1 } }).toArray()
    const organizations = await idp.db().collection('aiinorganizations')
      .find({ _id: { $in: [...new Set(auditEntries.map(entry => String(entry.organizationId || '')))]
        .filter(value => ObjectId.isValid(value)).map(value => new ObjectId(value)) } },
      { projection: { name: 1, members: 1, 'accessControl.roleOverrides': 1 } })
      .toArray()
    const report = findStaffLeaveAdministrators({ auditEntries, organizations, accounts })
    if (options.json) {
      console.log(JSON.stringify({ since, organizations: report }, null, 2))
      return
    }
    console.log(`Leave administration by members who lose it in schema v7, since ${since.toISOString().slice(0, 10)}: ${report.length} organization(s)`)
    for (const row of report) {
      console.log(`- ${row.organizationName || '(unnamed)'} [${row.organizationId}] HR manager or admin present: ${row.hasHrManagerOrAdmin ? 'yes' : 'NO'}`)
      for (const actor of row.affectedActors) {
        console.log(`    ${actor.email || actor.accountId} (${actor.organizationRole}): ${actor.actions} admin action(s), last ${actor.lastActionAt?.toISOString?.().slice(0, 10) || 'unknown'}`)
      }
    }
  } finally {
    await Promise.allSettled([idp.close(), leave.close()])
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch((error) => {
    console.error('Report failed:', error.message)
    process.exit(1)
  })
}

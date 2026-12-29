#!/usr/bin/env node
/**
 * READ-ONLY pre-deploy report for access-control schema v9. From v9 the
 * built-in organization admin role no longer reads salaries or runs payroll.
 * This lists the admins who will lose that access, so the owner can give the
 * ones who handle pay the "Payroll administrator" role.
 *
 * It only runs find() queries and never writes.
 *
 * Usage (the connection string comes from the environment):
 *   IDP_MONGODB_URI=... node scripts/report-admin-payroll-access.mjs [--json]
 */
import { pathToFileURL } from 'node:url'
import { PAYROLL_CONFIDENTIAL_PERMISSIONS } from '../src/config/accessControlCatalog.js'

const PAYROLL = 'payroll-management'
const PAYROLL_ROLE_KEYS = new Set(['payroll_administrator', 'payroll_finance'])
const confidential = new Set(PAYROLL_CONFIDENTIAL_PERMISSIONS)
const id = (value) => String(value?._id || value || '')
const grantsPayroll = (rows = []) => (rows || []).some(row => row?.appId === PAYROLL &&
  (row.permissions || []).some(permission => confidential.has(permission)))
const opensPayroll = (member) => member.appAccess?.mode !== 'selected' || (member.appAccess.appIds || []).includes(PAYROLL)

/** One row per organization with at least one admin who loses payroll access. */
export function findAdminsLosingPayroll({ organizations = [], accounts = [] }) {
  const accountById = new Map(accounts.map(account => [id(account), account]))
  return organizations.map((organization) => {
    const active = (organization.members || []).filter(member => member.status === 'active')
    const overrides = (organization.accessControl?.roleOverrides || []).filter(override => override.isActive !== false)
    const keeps = (member) => {
      const keys = new Set([...(member.accessControl?.roleKeys || []), 'organization_admin'])
      return grantsPayroll(member.accessControl?.grants) || [...keys].some(key => PAYROLL_ROLE_KEYS.has(key)) ||
        overrides.some(override => keys.has(override.roleKey) && grantsPayroll(override.grants))
    }
    return {
      organizationId: id(organization),
      organizationName: organization.name || null,
      hasHrManager: active.some(member => member.role === 'hr_manager' && opensPayroll(member)),
      admins: active.filter(member => member.role === 'admin' && opensPayroll(member) && !keeps(member))
        .map(member => ({ accountId: id(member.account), email: accountById.get(id(member.account))?.email || null }))
    }
  }).filter(row => row.admins.length > 0)
    .sort((left, right) => Number(left.hasHrManager) - Number(right.hasHrManager))
}

async function main() {
  const uri = process.env.IDP_MONGODB_URI
  if (!uri) {
    console.error('Set IDP_MONGODB_URI in the environment.')
    process.exit(2)
  }
  const { default: mongoose } = await import('mongoose')
  const client = new mongoose.mongo.MongoClient(uri, { readPreference: 'secondaryPreferred' })
  try {
    await client.connect()
    const organizations = await client.db().collection('aiinorganizations')
      .find({ 'members.role': 'admin' }, { projection: { name: 1, members: 1, 'accessControl.roleOverrides': 1 } }).toArray()
    const adminIds = organizations.flatMap(organization => organization.members.filter(member => member.role === 'admin').map(member => member.account))
    const accounts = await client.db().collection('aiinaccounts')
      .find({ _id: { $in: adminIds } }, { projection: { email: 1 } }).toArray()
    const report = findAdminsLosingPayroll({ organizations, accounts })
    if (process.argv.includes('--json')) {
      console.log(JSON.stringify(report, null, 2))
      return
    }
    console.log(`Admins who lose payroll access in schema v9: ${report.length} organization(s)`)
    for (const row of report) {
      console.log(`- ${row.organizationName || '(unnamed)'} [${row.organizationId}] HR manager present: ${row.hasHrManager ? 'yes' : 'NO'}`)
      for (const admin of row.admins) console.log(`    ${admin.email || admin.accountId}`)
    }
  } finally {
    await client.close()
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch((error) => {
    console.error('Report failed:', error.message)
    process.exit(1)
  })
}

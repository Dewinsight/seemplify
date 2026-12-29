#!/usr/bin/env node
/**
 * READ-ONLY report to run before access-control schema v10 goes live. From
 * v10 a person's role decides which apps open for them. This lists people who
 * opened an app recently and would no longer be able to, so an owner or admin
 * can give them the right role, or open the app for them, first.
 *
 * It only runs find() queries and never writes.
 *
 * Usage (the connection string comes from the environment, never the command line):
 *   IDP_MONGODB_URI=... node scripts/report-app-access-changes.mjs [--since-days 90] [--json]
 */
import { pathToFileURL } from 'node:url'
import {
  addOpenPermissions, authorizationOpensApp, mergeDefaultRoles,
  resolveOrganizationAuthorization, upgradeV10MemberRestrictions
} from '../src/services/accessControlService.js'

const id = (value) => String(value?._id || value || '')

export async function findMembersLosingApps({ launches = [], organizations = [], accounts = [], policy }) {
  const upgraded = Number(policy.schemaVersion) >= 10
    ? policy
    : { ...policy, roles: addOpenPermissions(upgradeV10MemberRestrictions(mergeDefaultRoles(policy.roles))) }
  const accountById = new Map(accounts.map((account) => [id(account), account]))
  const rows = []
  for (const organization of organizations) {
    for (const member of (organization.members || []).filter((entry) => entry.status === 'active')) {
      const account = accountById.get(id(member.account))
      const opened = launches.filter((launch) =>
        id(launch.organization) === id(organization) && id(launch.account) === id(member.account))
      if (!account || !opened.length) continue
      const authorization = await resolveOrganizationAuthorization({ account, organization, member, policy: upgraded })
      for (const launch of opened) {
        const appId = String(launch.appId)
        // Recruiter counts as open only when jobs and candidates or interviews are.
        const keeps = appId === 'smarthr'
          ? authorization.permissionsByApp.smarthr.includes('app.open')
          : authorizationOpensApp(authorization, appId)
        if (!authorization.permissionsByApp[appId] || keeps) continue
        rows.push({
          organizationId: id(organization), organizationName: organization.name || null, email: account.email || id(account),
          role: member.role, appId, launches: launch.count, lastLaunchAt: launch.lastLaunchAt
        })
      }
    }
  }
  return rows.sort((left, right) => String(left.organizationName).localeCompare(String(right.organizationName)) || right.launches - left.launches)
}

async function main() {
  const { default: mongoose } = await import('mongoose')
  const { MongoClient } = mongoose.mongo
  if (!process.env.IDP_MONGODB_URI) {
    console.error('Set IDP_MONGODB_URI in the environment.')
    process.exit(2)
  }
  const argv = process.argv.slice(2)
  const days = Math.max(1, Number(argv[argv.indexOf('--since-days') + 1]) || 90)
  const since = new Date(Date.now() - (argv.includes('--since-days') ? days : 90) * 24 * 60 * 60 * 1000)
  const client = new MongoClient(process.env.IDP_MONGODB_URI, { readPreference: 'secondaryPreferred' })
  try {
    await client.connect()
    const database = client.db()
    const counted = new Map()
    const cursor = database.collection('aiin_app_launch_activity')
      .find({ createdAt: { $gte: since }, status: /^launched/ }, { projection: { organization: 1, account: 1, appId: 1, createdAt: 1 } })
    for await (const { organization, account, appId, createdAt } of cursor) {
      const key = `${organization}|${account}|${appId}`
      const row = counted.get(key) || { organization, account, appId, count: 0, lastLaunchAt: createdAt }
      row.count += 1
      if (createdAt > row.lastLaunchAt) row.lastLaunchAt = createdAt
      counted.set(key, row)
    }
    // An empty history means the wrong database, not that nobody is affected.
    if (!counted.size) throw new Error('No app launches found for this period, so nobody could be checked.')
    const launches = [...counted.values()].filter((row) => row.organization && row.account)
    const [organizations, accounts, policy] = await Promise.all([
      database.collection('aiinorganizations').find({ _id: { $in: launches.map((row) => row.organization) } },
        { projection: { name: 1, members: 1, departments: 1, accessControl: 1 } }).toArray(),
      database.collection('aiinaccounts').find({ _id: { $in: launches.map((row) => row.account) } },
        { projection: { email: 1, teams: 1 } }).toArray(),
      database.collection('aiinaccesscontrolpolicies').findOne({ key: 'global' })
    ])
    if (!policy) throw new Error('No permission policy found in this database.')
    const report = await findMembersLosingApps({ launches, organizations, accounts, policy })
    if (argv.includes('--json')) {
      console.log(JSON.stringify({ since, members: report }, null, 2))
      return
    }
    console.log(`Checked ${launches.length} person-and-app pairs.`)
    console.log(`People who opened an app since ${since.toISOString().slice(0, 10)} and would lose it: ${report.length}`)
    for (const row of report) {
      console.log(`- ${row.organizationName || row.organizationId}: ${row.email} (${row.role}) ${row.appId}, ${row.launches} launch(es), last ${row.lastLaunchAt.toISOString().slice(0, 10)}`)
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

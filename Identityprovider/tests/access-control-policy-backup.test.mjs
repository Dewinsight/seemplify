// The copy of the access policy taken before a schema upgrade, against a real
// MongoDB. Set IDP_TEST_MONGODB_URI to a throwaway database to run the tests
// that need one; they are skipped otherwise.
import test, { after, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import { AccessControlAuditEvent } from '../src/models/AccessControlAuditEvent.js'
import { AccessControlPolicy } from '../src/models/AccessControlPolicy.js'
import { AccessControlPolicyBackup } from '../src/models/AccessControlPolicyBackup.js'
import { ACCESS_CONTROL_SCHEMA_VERSION, DEFAULT_ACCESS_ROLES } from '../src/config/accessControlCatalog.js'
import { getOrCreateGlobalAccessPolicy, waitForSchemaMigrationFanout } from '../src/services/accessControlService.js'

const uri = process.env.IDP_TEST_MONGODB_URI
const options = { skip: uri ? false : 'IDP_TEST_MONGODB_URI is not set' }
const policies = () => AccessControlPolicy.collection
const backups = () => AccessControlPolicyBackup.collection

// A v7 policy with a grant the upgrade removes, a custom role, and a field this
// build does not know.
async function storeV7Policy() {
  const roles = structuredClone(DEFAULT_ACCESS_ROLES)
  roles.find(role => role.key === 'employee').grants.push({ appId: 'approver', permissions: ['projects.review.executive'] })
  roles.push({ key: 'custom_reader', name: 'Custom reader', grants: [{ appId: 'messaging', permissions: ['messages.read'] }], denies: [], locked: false })
  await policies().insertOne({ key: 'global', schemaVersion: 7, revision: 12, roles, legacyNote: { keep: true }, createdAt: new Date('2026-01-02'), __v: 4 })
  return policies().findOne({ key: 'global' })
}

before(async () => { if (uri) await mongoose.connect(uri, { dbName: `policy-backup-${process.pid}` }) })
after(async () => { if (uri) { await waitForSchemaMigrationFanout(); await mongoose.connection.dropDatabase(); await mongoose.disconnect() } })
beforeEach(async () => {
  if (!uri) return
  await waitForSchemaMigrationFanout()
  await Promise.all([policies().deleteMany({}), backups().deleteMany({}), AccessControlAuditEvent.collection.deleteMany({})])
})

test('an upgrade keeps the whole old policy, and the copy can be put back', options, async () => {
  const old = await storeV7Policy()
  const upgraded = await getOrCreateGlobalAccessPolicy()
  assert.equal(upgraded.schemaVersion, ACCESS_CONTROL_SCHEMA_VERSION)
  assert.notDeepEqual((await policies().findOne({ key: 'global' })).roles, old.roles)

  const [copy, ...others] = await backups().find().toArray()
  assert.equal(others.length, 0)
  assert.deepEqual(copy.policy, old)
  assert.deepEqual([copy.fromVersion, copy.toVersion, copy.revision], [7, ACCESS_CONTROL_SCHEMA_VERSION, 12])
  const event = await AccessControlAuditEvent.findOne({ action: 'schema.migrated' }).lean()
  assert.equal(event.metadata.policyBackupId, copy._id)

  await policies().replaceOne({ key: 'global' }, copy.policy)
  assert.deepEqual(await policies().findOne({ key: 'global' }), old)
})

test('nothing changes when the copy cannot be saved, and the next request upgrades', options, async (t) => {
  const old = await storeV7Policy()
  const failure = new Error('Storage unavailable')
  const insert = t.mock.method(backups(), 'insertOne', async () => { throw failure })
  await assert.rejects(getOrCreateGlobalAccessPolicy(), error => error === failure)
  assert.deepEqual(await policies().findOne({ key: 'global' }), old)
  assert.equal(await AccessControlAuditEvent.countDocuments(), 0)

  insert.mock.restore()
  assert.equal((await getOrCreateGlobalAccessPolicy()).schemaVersion, ACCESS_CONTROL_SCHEMA_VERSION)
  assert.equal(await backups().countDocuments(), 1)
})

test('requests that upgrade at the same time leave one copy and upgrade once', options, async () => {
  const old = await storeV7Policy()
  const results = await Promise.all(Array.from({ length: 6 }, () => getOrCreateGlobalAccessPolicy()))
  assert.ok(results.every(policy => policy.schemaVersion === ACCESS_CONTROL_SCHEMA_VERSION && policy.revision === 13))
  const copies = await backups().find().toArray()
  assert.equal(copies.length, 1)
  assert.deepEqual(copies[0].policy, old)
  assert.equal(await AccessControlAuditEvent.countDocuments({ action: 'schema.migrated' }), 1)
})

test('a copy is refused for a policy that has changed since it was loaded', options, async () => {
  await storeV7Policy()
  const loaded = await AccessControlPolicy.findOne({ key: 'global' })
  await policies().updateOne({ key: 'global' }, { $inc: { revision: 1 } })
  assert.equal(await AccessControlPolicyBackup.capture(loaded, ACCESS_CONTROL_SCHEMA_VERSION), null)
  assert.equal(await backups().countDocuments(), 0)
})

test('a later upgrade with the same revision adds a copy and keeps the first', options, async () => {
  const old = await storeV7Policy()
  await getOrCreateGlobalAccessPolicy()
  const changed = { ...old, roles: old.roles.filter(role => role.key !== 'custom_reader') }
  await policies().replaceOne({ key: 'global' }, changed)
  await getOrCreateGlobalAccessPolicy()
  const copies = (await backups().find().sort({ createdAt: 1 }).toArray()).map(copy => copy.policy)
  assert.deepEqual(copies, [old, changed])
})

test('a current or brand new policy needs no copy', options, async () => {
  await getOrCreateGlobalAccessPolicy()
  await getOrCreateGlobalAccessPolicy()
  assert.equal(await backups().countDocuments(), 0)
})

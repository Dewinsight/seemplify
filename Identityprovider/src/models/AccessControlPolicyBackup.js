import { createHash } from 'node:crypto'
import mongoose from 'mongoose'
import { AccessControlPolicy } from './AccessControlPolicy.js'

// A full copy of the global access policy, taken just before a schema upgrade
// changes it. Copies are only ever added: the id includes a fingerprint of the
// content, so saving the same policy twice keeps the first copy and a different
// policy never replaces one.
const AccessControlPolicyBackupSchema = new mongoose.Schema({
  _id: { type: String },
  fromVersion: { type: Number, required: true },
  toVersion: { type: Number, required: true },
  revision: { type: Number, required: true },
  // The stored document exactly as it was, including fields this build's
  // schema does not know.
  policy: { type: mongoose.Schema.Types.Mixed, required: true },
  createdAt: { type: Date, default: Date.now }
}, { versionKey: false, minimize: false })

// Returns the id of the saved copy, or null when the stored policy is no longer
// the one the caller loaded, in which case the caller must reload it. Throws
// when the copy cannot be saved, so an upgrade never goes ahead without one.
AccessControlPolicyBackupSchema.statics.capture = async function capture(policy, toVersion) {
  const stored = await AccessControlPolicy.collection.findOne({ _id: policy._id })
  if (!stored || stored.revision !== policy.revision ||
    (stored.schemaVersion || 0) !== (policy.schemaVersion || 0) || stored.__v !== policy.__v) return null

  const fromVersion = Number(stored.schemaVersion) || 0
  const fingerprint = createHash('sha256').update(JSON.stringify(stored)).digest('hex').slice(0, 16)
  const id = `v${fromVersion}-r${stored.revision}-${fingerprint}`
  try {
    await this.collection.insertOne(
      { _id: id, fromVersion, toVersion, revision: stored.revision, policy: stored, createdAt: new Date() },
      { writeConcern: { w: 'majority' } }
    )
  } catch (error) {
    // The same policy was already copied, by another process or an earlier try.
    if (error?.code !== 11000) throw error
  }
  return id
}

export const AccessControlPolicyBackup = mongoose.model('AiinAccessControlPolicyBackup', AccessControlPolicyBackupSchema)

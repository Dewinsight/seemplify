import mongoose from 'mongoose'

const AccessControlAuditEventSchema = new mongoose.Schema({
  scope: { type: String, enum: ['global', 'organization'], required: true, index: true },
  organization: { type: mongoose.Schema.Types.ObjectId, ref: 'AiinOrganization', default: null, index: true },
  // 'system' records platform-run changes such as schema migrations, which
  // have no signed-in actor. Every human change still requires an account.
  actorType: { type: String, enum: ['account', 'system'], default: 'account' },
  actor: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'AiinAccount',
    required() { return this.actorType !== 'system' }
  },
  actorEmail: { type: String, required: true, trim: true, lowercase: true },
  action: { type: String, required: true, trim: true },
  targetType: { type: String, required: true, trim: true },
  targetKey: { type: String, required: true, trim: true },
  summary: { type: String, required: true, trim: true, maxLength: 500 },
  revision: { type: Number, required: true },
  metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
  createdAt: { type: Date, default: Date.now, index: true }
})

AccessControlAuditEventSchema.index({ organization: 1, createdAt: -1 })
AccessControlAuditEventSchema.index({ scope: 1, createdAt: -1 })

export const AccessControlAuditEvent = mongoose.model('AiinAccessControlAuditEvent', AccessControlAuditEventSchema)

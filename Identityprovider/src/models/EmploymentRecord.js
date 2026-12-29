import mongoose from 'mongoose'

const PositionSchema = new mongoose.Schema({
  designation: { type: String, default: '' },
  departmentId: { type: String, default: null },
  departmentName: { type: String, default: '' },
  teamId: { type: String, default: null },
  teamName: { type: String, default: '' },
  managerId: { type: String, default: null },
  managerName: { type: String, default: '' }
}, { _id: false })

// What changed in a person's employment, and when. Rows are never edited once
// applied. Pay is not stored here: Payroll owns it.
const EmploymentRecordSchema = new mongoose.Schema({
  organization: { type: mongoose.Schema.Types.ObjectId, ref: 'AiinOrganization', required: true, index: true },
  account: { type: mongoose.Schema.Types.ObjectId, ref: 'AiinAccount', required: true },
  type: { type: String, enum: ['joined', 'promotion', 'transfer', 'exit', 'retirement', 'reactivated'], required: true },
  effectiveAt: { type: Date, required: true },
  // Only position changes are scheduled; the rest are recorded as they happen.
  status: { type: String, enum: ['scheduled', 'applying', 'applied', 'failed', 'cancelled'], default: 'applied' },
  before: { type: PositionSchema, default: undefined },
  after: { type: PositionSchema, default: undefined },
  changes: {
    designation: String,
    teamId: String
  },
  reason: { type: String, trim: true, maxlength: 1000 },
  source: { service: String, transitionId: String },
  idempotencyKey: { type: String, required: true, unique: true },
  requestHash: String,
  startedAt: Date,
  attempts: { type: Number, default: 0 },
  nextAttemptAt: { type: Date, default: Date.now },
  leaseUntil: Date,
  lastError: String,
  appliedAt: Date
}, { timestamps: true })

EmploymentRecordSchema.index({ organization: 1, account: 1, effectiveAt: -1 })
EmploymentRecordSchema.index({ status: 1, effectiveAt: 1, nextAttemptAt: 1 })

export const EmploymentRecord = mongoose.model('AiinEmploymentRecord', EmploymentRecordSchema)

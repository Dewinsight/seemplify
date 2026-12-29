const mongoose = require('mongoose');

const { Schema } = mongoose;
const STATUSES = ['draft', 'in_review', 'changes_requested', 'approved', 'rejected', 'on_hold', 'job_open', 'filled', 'cancelled'];

const person = { id: String, subject: String, name: String, email: String, _id: false };

/** A request to hire: asked for, approved, turned into a job, then filled. */
const HiringRequestSchema = new Schema({
  organization: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  number: { type: Number, min: 1 }, // given when first sent, shown as HR-0001
  status: { type: String, enum: STATUSES, default: 'draft', required: true },
  heldFrom: { type: String, enum: STATUSES },
  revision: { type: Number, default: 1 },

  requestedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  requester: person,
  submittedAt: Date,

  // Always read with the version of the form it was filled in on.
  form: { type: Schema.Types.ObjectId, ref: 'HiringForm', required: true },
  formVersion: { type: Number, required: true },
  answers: { type: Schema.Types.Mixed, default: {} },
  hrAnswers: { type: Schema.Types.Mixed, default: {} },
  files: { type: Schema.Types.Mixed, default: {}, select: false }, // private storage references, by field id

  // Copied from the protected questions, for lists and search.
  title: String,
  departmentName: String,
  openings: Number,
  priority: String,

  approvals: [{
    _id: false,
    stepId: String,
    name: String,
    approver: String,
    people: [person],
    status: { type: String, enum: ['waiting', 'pending', 'approved', 'rejected', 'returned', 'skipped'], default: 'waiting' },
    decidedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    decidedByName: String,
    decidedAt: Date,
    ownRequest: Boolean, // the only person who could decide also asked
    notes: String
  }],

  job: { type: Schema.Types.ObjectId, ref: 'Job' },
  closedAt: Date,
  history: [{
    _id: false,
    action: String,
    detail: String,
    notes: String,
    actor: { type: Schema.Types.ObjectId, ref: 'User' },
    actorName: String,
    at: { type: Date, default: Date.now }
  }]
}, { timestamps: true, minimize: false });

HiringRequestSchema.index({ organization: 1, number: 1 }, { unique: true, partialFilterExpression: { number: { $type: 'number' } } });
HiringRequestSchema.index({ organization: 1, status: 1, createdAt: -1 });
HiringRequestSchema.index({ organization: 1, requestedBy: 1, createdAt: -1 });
HiringRequestSchema.index({ organization: 1, 'approvals.people.subject': 1 });

module.exports = mongoose.models.HiringRequest || mongoose.model('HiringRequest', HiringRequestSchema);
module.exports.STATUSES = STATUSES;

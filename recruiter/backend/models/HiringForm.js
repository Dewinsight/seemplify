const mongoose = require('mongoose');

const { Schema } = mongoose;
const actor = { user: { type: Schema.Types.ObjectId, ref: 'User' }, name: String, _id: false };

/**
 * One version of an organization's hiring request form, with its approval steps.
 * An organization has one published version and at most one draft. A version that
 * was ever published is kept as it was, because old requests are read with it.
 */
const HiringFormSchema = new Schema({
  organization: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  status: { type: String, enum: ['draft', 'published', 'replaced'], required: true },
  version: { type: Number, min: 1 }, // set when published
  revision: { type: Number, default: 1 }, // drafts: guards against two people saving over each other
  sections: { type: [Schema.Types.Mixed], default: [] },
  approvalSteps: { type: [Schema.Types.Mixed], default: [] },
  note: { type: String, maxlength: 500 },
  updatedBy: actor,
  publishedBy: actor,
  publishedAt: Date
}, { timestamps: true, minimize: false });

HiringFormSchema.index({ organization: 1, version: 1 }, { unique: true, partialFilterExpression: { version: { $type: 'number' } } });
HiringFormSchema.index({ organization: 1, status: 1 }, { unique: true, partialFilterExpression: { status: 'draft' }, name: 'one_draft_per_organization' });

/** Who changed the form, and when. Rows are only ever added. */
const HiringFormEventSchema = new Schema({
  organization: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
  action: { type: String, enum: ['draft_saved', 'draft_discarded', 'default_restored', 'published'], required: true },
  version: Number,
  changes: { type: [String], default: [] },
  note: String,
  actor
}, { timestamps: { createdAt: true, updatedAt: false } });

module.exports = {
  HiringForm: mongoose.models.HiringForm || mongoose.model('HiringForm', HiringFormSchema),
  HiringFormEvent: mongoose.models.HiringFormEvent || mongoose.model('HiringFormEvent', HiringFormEventSchema)
};

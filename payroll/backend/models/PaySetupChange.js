const mongoose = require('mongoose');

const Schema = mongoose.Schema;

/**
 * PaySetupChange (SS-16 phase 4, phase 3 deferral N-13)
 *
 * One record per saved change to an employee's pay setup: the template they
 * are on, their template inputs (salary, allowances, IDs) and opening YTD.
 * Payroll runs read these inputs, so HR (and later an auditor) must be able
 * to see who changed what and when.
 *
 * - Written in the same transaction as the profile update it describes
 *   (PaySetupService), so a change and its record commit together or not at
 *   all. On a standalone server (local development) the record is written
 *   right after the profile, with the same write-deadline check.
 * - `revision` is the profile's paySetupRevision after the change.
 * - A sensitive input (InputDef.sensitive, e.g. a tax ID) is recorded as
 *   changed, never with its values.
 * - Records are append-only: Mongoose updates and deletes are refused.
 */
const ChangeSchema = new Schema({
  field: { type: String, required: true },
  label: { type: String, default: '' },
  before: { type: Schema.Types.Mixed, default: null },
  after: { type: Schema.Types.Mixed, default: null },
  sensitive: { type: Boolean, default: false },
}, { _id: false });

const PaySetupChangeSchema = new Schema({
  organizationId: { type: String, required: true },
  userId: { type: String, required: true },
  revision: { type: Number, required: true, min: 1 },
  source: {
    type: String,
    // legacy_migration / legacy_migration_abort: SS-16 phase 6, the move from the legacy salary profile.
    enum: ['employee', 'unassign', 'bulk_assign', 'bulk_unassign', 'import', 'salary_revision', 'legacy_migration', 'legacy_migration_abort'],
    required: true,
  },
  action: { type: String, enum: ['assign', 'update', 'unassign'], required: true },
  templateId: { type: Schema.Types.ObjectId, default: null },
  templateName: { type: String, default: '' },
  templateVersion: { type: Number, default: null },
  changes: { type: [ChangeSchema], default: [] },
  actorId: { type: String, default: null },
  // legacy_migration only (SS-16 phase 6, delta review NB1): hashes of the legacy salary
  // profile and of each input mapped from it at apply. Hashes only, never values.
  legacySource: { type: Schema.Types.Mixed, default: undefined },
}, {
  timestamps: { createdAt: true, updatedAt: false },
  minimize: false,
  collection: 'paysetupchanges',
});

PaySetupChangeSchema.index({ organizationId: 1, userId: 1, createdAt: -1 });

function immutableError() {
  return new Error('PaySetupChange records are append-only');
}

PaySetupChangeSchema.pre('save', function rejectUpdate(next) {
  if (!this.isNew) return next(immutableError());
  return next();
});
for (const hook of ['updateOne', 'updateMany', 'replaceOne', 'findOneAndUpdate', 'findOneAndReplace', 'findOneAndDelete', 'findOneAndRemove', 'deleteOne', 'deleteMany']) {
  PaySetupChangeSchema.pre(hook, { document: false, query: true }, function rejectQuery(next) {
    next(immutableError());
  });
}

module.exports = mongoose.model('PaySetupChange', PaySetupChangeSchema);

'use strict';

const mongoose = require('mongoose');
const { Schema } = mongoose;

/**
 * Which payroll engine an organization runs, and where its move from the
 * legacy salary-profile engine to Pay Templates stands (SS-16 phase 6, build
 * spec section 11).
 *
 * One document per organization. It is both the setting and the guard
 * document of the migration:
 * - `engine` is the switch. 'legacy': salary-profile runs and cycles work as
 *   before, and template runs are allowed for the parallel month. 'templates':
 *   every legacy run write answers 409 PAYROLL_ENGINE_TEMPLATES; history stays
 *   readable. There is no way back to 'legacy' from the app.
 * - every migration step changes `revision` with a conditional update, so two
 *   owners acting at once cannot both win (the loser gets a 409);
 * - `lease` keeps apply, reconcile and abort to one at a time per
 *   organization. It expires by itself, so a crashed step never locks the org.
 *
 * An organization with no document is resolved by services/payrollEngine.js:
 * 'legacy' when it has legacy payroll (a salary-profile run, or a profile with
 * a basic salary and no pay template), otherwise 'templates' (spec 11: new
 * organizations start on templates).
 *
 * Never holds pay amounts of its own beyond the migration report, and never a
 * bank account number (the report has none).
 */

const ENGINES = Object.freeze(['legacy', 'templates']);
const MIGRATION_STATUSES = Object.freeze([
  'not_started', // nothing applied yet (a dry run may have been made)
  'applied', // templates and assignments written; not reconciled since
  'reconciled', // the last reconciliation matched to the kobo
  'mismatch', // the last reconciliation found a difference or could not verify a template
  'aborted', // the applied templates and assignments were undone
  'switched', // the organization runs on templates
]);
// 'dry_run' stays readable in old documents; a dry run writes nothing now.
const HISTORY_ACTIONS = Object.freeze(['dry_run', 'apply', 'reconcile', 'abort', 'switch']);

const HistorySchema = new Schema({
  action: { type: String, enum: HISTORY_ACTIONS, required: true },
  at: { type: Date, required: true },
  by: { type: String, default: null },
  byName: { type: String, default: '' },
  outcome: { type: String, default: '' },
  detail: { type: Schema.Types.Mixed, default: undefined },
}, { _id: false });

const MigratedTemplateSchema = new Schema({
  sourceKey: { type: String, required: true },
  templateId: { type: Schema.Types.ObjectId, ref: 'PayTemplate', required: true },
  name: { type: String, default: '' },
}, { _id: false });

const PayrollEngineSettingSchema = new Schema({
  organizationId: { type: String, required: true },
  engine: { type: String, enum: ENGINES, required: true },
  revision: { type: Number, default: 0, min: 0 },
  // Bumped, in the same transaction, by every new legacy run (services/
  // payrollEngine.js createLegacyRun), so a switch committing at the same
  // moment write-conflicts with it instead of missing the run (review S1).
  legacyWriteSeq: { type: Number, default: 0, min: 0 },
  switchedAt: { type: Date, default: null },
  switchedBy: { type: String, default: null },
  switchedByName: { type: String, default: '' },
  lease: {
    type: new Schema({
      op: { type: String, required: true },
      token: { type: String, required: true },
      until: { type: Date, required: true },
    }, { _id: false }),
    default: null,
  },
  migration: {
    status: { type: String, enum: MIGRATION_STATUSES, default: 'not_started' },
    // Bumped by an abort, so the next apply makes new templates instead of
    // finding the archived ones of the attempt that was undone.
    attempt: { type: Number, default: 1, min: 1 },
    templates: { type: [MigratedTemplateSchema], default: [] },
    // Who the migration put on a template (an abort takes only these off).
    assignedUserIds: { type: [String], default: [] },
    lastApply: { type: Schema.Types.Mixed, default: null },
    reconciliation: { type: Schema.Types.Mixed, default: null },
    lastAbort: { type: Schema.Types.Mixed, default: null },
  },
  history: { type: [HistorySchema], default: [] },
}, { timestamps: true, minimize: false });

PayrollEngineSettingSchema.index({ organizationId: 1 }, { unique: true });

PayrollEngineSettingSchema.statics.ENGINES = ENGINES;
PayrollEngineSettingSchema.statics.MIGRATION_STATUSES = MIGRATION_STATUSES;
PayrollEngineSettingSchema.statics.HISTORY_LIMIT = 200;

module.exports = mongoose.models.PayrollEngineSetting
  || mongoose.model('PayrollEngineSetting', PayrollEngineSettingSchema);

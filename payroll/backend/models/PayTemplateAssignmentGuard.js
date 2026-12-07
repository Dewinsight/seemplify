const mongoose = require('mongoose');

const Schema = mongoose.Schema;

/**
 * PayTemplateAssignmentGuard (SS-16 phase 3, phase 2 review item N2)
 *
 * One small document per pay template (`_id` = the template's id). It holds
 * no business data. It exists so that two transactions which must not both
 * commit write the same document, because MongoDB only detects a conflict
 * between transactions that WRITE the same document; reading it is not enough.
 *
 * Every transaction that assigns employees to a template, and the template's
 * hard delete, first writes the template's guard (touch() below) and only then
 * reads what it depends on (the template, the assigned profiles). So:
 * - delete first: the assignment's guard write conflicts (WriteConflict, a
 *   TransientTransactionError), it retries, reads again and finds the
 *   template gone, and assigns nobody;
 * - assignment first: the delete's guard write conflicts, it retries, counts
 *   the new assignment and refuses the delete (409 PAY_TEMPLATE_ASSIGNED).
 *
 * Writing the template document itself would do the same, but every template
 * write must go through save() (validation, versioning, write guard), which
 * would bump its version on every assignment.
 *
 * The guard document is created by the first touch() (an upsert inside the
 * transaction), so nothing is ever written outside a transaction (phase 3
 * review S1). Two first touches can race: the loser gets a write conflict
 * or a duplicate key error. touch() labels the duplicate key error
 * TransientTransactionError, so assignment transactions and the hard delete
 * retry and their second touch finds the document. The archive runs inside
 * the template's own save, which does not retry transient errors: its hook
 * turns the duplicate key error into a PayTemplateConflictError instead, and
 * the archive loop retries on that (delta review N-a).
 *
 * Writers: single and bulk assignment, CSV import, the hard delete, the
 * archive (phase 3 review N-8), so an archive and an assignment cannot both
 * commit either, and pay runs: `run-lock` (the final approval, for the run's
 * templates) and `run-retract` (retracting a template run, for every template
 * a later month's lock for the same people could use; SS-16 phase 4 R1).
 * So a retraction also conflicts with assignment, import, archive and delete
 * of those templates; all of them retry, so the cost is an extra retry. A
 * retraction touching a hard-deleted template upserts a harmless orphan guard.
 *
 * On a standalone server (local development only) there are no transactions,
 * and touch() is not called.
 */
const PayTemplateAssignmentGuardSchema = new Schema({
  _id: { type: Schema.Types.ObjectId, required: true },
  organizationId: { type: String, required: true },
  writes: { type: Number, default: 0 },
  lastWriteAt: { type: Date },
  lastWriteKind: { type: String },
}, {
  versionKey: false,
  collection: 'paytemplateassignmentguards',
});

/**
 * Write the guard of `templateId` inside `session`'s transaction. Must be the
 * first operation of that transaction that depends on the template, so its
 * snapshot starts here and a concurrent guarded write conflicts with it.
 */
PayTemplateAssignmentGuardSchema.statics.touch = function touch({ organizationId, templateId, kind }, session) {
  if (!session || !session.inTransaction()) {
    throw new Error('PayTemplateAssignmentGuard.touch() needs a session with a running transaction');
  }
  return this.updateOne(
    { _id: templateId },
    { $inc: { writes: 1 }, $set: { organizationId, lastWriteAt: new Date(), lastWriteKind: kind } },
    { upsert: true, session },
  ).exec().catch((error) => {
    // Two first touches raced to insert the guard: retry the transaction.
    if (error?.code === 11000 && typeof error.addErrorLabel === 'function') error.addErrorLabel('TransientTransactionError');
    throw error;
  });
};

module.exports = mongoose.model('PayTemplateAssignmentGuard', PayTemplateAssignmentGuardSchema);

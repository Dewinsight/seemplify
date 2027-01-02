const mongoose = require('mongoose');
const Schema = mongoose.Schema;

/**
 * PayTemplateVersion Model (SS-16, build spec section 4.2)
 *
 * Immutable snapshot of a PayTemplate, written on every saved edit. Payroll
 * runs pin `templateId + version`, so history never changes when a template is
 * later edited, archived or deleted. Documents can be created but never
 * updated or deleted through Mongoose.
 */

const PayTemplateVersionSchema = new Schema({
  organizationId: { type: String, required: true, index: true },
  templateId: { type: Schema.Types.ObjectId, ref: 'PayTemplate', required: true },
  version: { type: Number, required: true, min: 1 },
  // sha256 (hex) of the canonical JSON of { inputs, components }.
  contentHash: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
  // Canonical plain copy of the template content at this version.
  snapshot: { type: Schema.Types.Mixed, required: true },
  createdBy: { type: String, default: null },
  createdByName: { type: String, default: null },
}, {
  timestamps: { createdAt: true, updatedAt: false },
  minimize: false,
});

PayTemplateVersionSchema.index({ templateId: 1, version: 1 }, { unique: true });
PayTemplateVersionSchema.index({ organizationId: 1, templateId: 1, version: -1 });

function immutableError() {
  return new Error('PayTemplateVersion records are immutable; save a new template version instead');
}

PayTemplateVersionSchema.pre('save', function rejectUpdate(next) {
  if (!this.isNew) return next(immutableError());
  return next();
});

const BLOCKED_QUERY_HOOKS = [
  'updateOne', 'updateMany', 'replaceOne',
  'findOneAndUpdate', 'findOneAndReplace', 'findOneAndDelete', 'findOneAndRemove',
  'deleteOne', 'deleteMany',
];
for (const hook of BLOCKED_QUERY_HOOKS) {
  PayTemplateVersionSchema.pre(hook, { document: false, query: true }, function rejectQuery(next) {
    next(immutableError());
  });
}
PayTemplateVersionSchema.pre('deleteOne', { document: true, query: false }, function rejectDelete(next) {
  next(immutableError());
});
PayTemplateVersionSchema.pre('updateOne', { document: true, query: false }, function rejectDocumentUpdate(next) {
  next(immutableError());
});

/**
 * The one sanctioned way to remove version history: purge every version of a
 * template that has just been hard-deleted (PayTemplate#hardDelete, spec
 * section 11). Refuses while the template still exists, so history that a
 * live or archived template depends on can never be purged. Uses the driver
 * collection on purpose, because the query hooks above block all deletes.
 * Pass the same session as the template delete to make both one transaction.
 */
PayTemplateVersionSchema.statics.purgeForHardDeletedTemplate = async function purgeForHardDeletedTemplate(
  { organizationId, templateId },
  { session = null } = {},
) {
  if (!organizationId || !templateId) {
    throw new Error('purgeForHardDeletedTemplate needs organizationId and templateId');
  }
  const templateObjectId = new mongoose.Types.ObjectId(String(templateId));
  const stillExists = await mongoose.model('PayTemplate')
    .findOne({ _id: templateObjectId })
    .select('_id')
    .session(session)
    .lean();
  if (stillExists) {
    throw new Error('PayTemplateVersion history can only be purged after its template is hard-deleted');
  }
  const result = await this.collection.deleteMany(
    { organizationId, templateId: templateObjectId },
    session ? { session } : {},
  );
  return result?.deletedCount ?? 0;
};

module.exports = mongoose.model('PayTemplateVersion', PayTemplateVersionSchema);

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

module.exports = mongoose.model('PayTemplateVersion', PayTemplateVersionSchema);

const crypto = require('crypto');
const mongoose = require('mongoose');
const PayTemplateVersion = require('./PayTemplateVersion');
const {
  validateTemplate,
  COMPONENT_KINDS,
  INPUT_TYPES,
  INPUT_SCOPES,
  TAX_METHODS,
  ROUNDING_UNITS,
} = require('../services/PayTemplateEngine');

const Schema = mongoose.Schema;

/**
 * PayTemplate Model (SS-16, build spec section 4.1)
 *
 * An HR-owned list of pay inputs and components for one country/entity.
 * Formulas are evaluated by services/PayTemplateEngine.js.
 *
 * Every save that changes the template's content:
 * - is validated by the engine's save-time validator (cycles, unknown
 *   identifiers, parse errors, duplicate or invalid codes), and
 * - bumps `version` and writes an immutable PayTemplateVersion snapshot with a
 *   sha256 `contentHash` of { inputs, components }.
 * Pass a session (`doc.$session(session)`) to write both in one transaction.
 *
 * Concurrent edits: the schema uses optimistic concurrency, and a stale or
 * racing save rejects with PayTemplateConflictError (statusCode 409) instead
 * of overwriting another editor's change or leaving a mismatched snapshot.
 */

class PayTemplateConflictError extends Error {
  constructor(message, { cause } = {}) {
    super(message);
    this.name = 'PayTemplateConflictError';
    this.code = 'PAY_TEMPLATE_CONFLICT';
    this.statusCode = 409;
    if (cause) this.cause = cause;
  }
}

const SelectOptionSchema = new Schema({
  value: { type: String, required: true, trim: true },
  label: { type: String, trim: true },
}, { _id: false });

const InputDefSchema = new Schema({
  key: { type: String, required: true, trim: true },
  label: { type: String, trim: true },
  type: { type: String, enum: INPUT_TYPES, required: true },
  scope: { type: String, enum: INPUT_SCOPES, required: true, default: 'employee' },
  required: { type: Boolean, default: false },
  options: { type: [SelectOptionSchema], default: undefined },
  defaultValue: { type: Schema.Types.Mixed, default: undefined },
  sensitive: { type: Boolean, default: false },
}, { _id: false });

const TaxBandSchema = new Schema({
  upTo: { type: Number, default: null }, // ANNUAL upper limit; null = open-ended top band
  rate: { type: Number, required: true, min: 0, max: 100 }, // percent
}, { _id: false });

const TaxConfigSchema = new Schema({
  taxableFormula: { type: String, required: true, trim: true },
  bands: { type: [TaxBandSchema], required: true },
  method: { type: String, enum: TAX_METHODS, required: true },
  exemptWhenFormula: { type: String, trim: true },
  allowRefund: { type: Boolean, default: false },
}, { _id: false });

const RemittanceSchema = new Schema({
  payee: { type: String, enum: ['fixed', 'employee_input'], required: true },
  value: { type: String, required: true, trim: true },
  employeeIdInput: { type: String, trim: true },
}, { _id: false });

const ComponentDefSchema = new Schema({
  code: { type: String, required: true, trim: true },
  name: { type: String, required: true, trim: true },
  kind: { type: String, enum: COMPONENT_KINDS, required: true },
  formula: { type: String, trim: true },
  tax: { type: TaxConfigSchema, default: undefined },
  taxable: { type: Boolean },
  showOnPayslip: { type: Boolean },
  rounding: {
    unit: { type: Number, enum: ROUNDING_UNITS, default: 0.01 },
    mode: { type: String, enum: ['half_up'], default: 'half_up' },
  },
  remittance: { type: RemittanceSchema, default: undefined },
  sortOrder: { type: Number },
  active: { type: Boolean, default: true },
}, { _id: false });

const PayTemplateSchema = new Schema({
  organizationId: { type: String, required: true, index: true },
  employerEntityId: { type: Schema.Types.ObjectId, ref: 'PayrollEmployerEntity', default: null },
  name: { type: String, required: true, trim: true },
  countryCode: { type: String, trim: true, uppercase: true },
  currency: { type: String, required: true, trim: true, uppercase: true, match: /^[A-Z]{3}$/ },
  payFrequency: { type: String, enum: ['monthly'], default: 'monthly' },
  taxYear: {
    startMonth: { type: Number, min: 1, max: 12, default: 1 },
  },
  status: { type: String, enum: ['active', 'archived'], default: 'active' },
  version: { type: Number, default: 0, min: 0 },
  contentHash: { type: String, default: null },
  inputs: { type: [InputDefSchema], default: [] },
  components: { type: [ComponentDefSchema], default: [] },
  createdBy: { type: String },
  updatedBy: { type: String },
}, {
  timestamps: true,
  minimize: false,
  optimisticConcurrency: true,
});

PayTemplateSchema.index({ organizationId: 1, status: 1 });
PayTemplateSchema.index({ organizationId: 1, employerEntityId: 1, status: 1 });

/** Fields whose change makes a new template version. A status-only change (archive) does not. */
const VERSIONED_PATHS = Object.freeze([
  'name', 'countryCode', 'currency', 'payFrequency', 'taxYear', 'employerEntityId', 'inputs', 'components',
]);

function canonicalize(value) {
  if (value === null || value === undefined) return value === null ? null : undefined;
  if (value instanceof mongoose.Types.ObjectId) return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => (item === undefined ? null : canonicalize(item)));
  if (typeof value === 'object') {
    const result = {};
    for (const key of Object.keys(value).sort()) {
      if (key === '_id' || key === '__v') continue;
      const canonical = canonicalize(value[key]);
      if (canonical !== undefined) result[key] = canonical;
    }
    return result;
  }
  return value;
}

/** Canonical plain copy of the versioned content of a template document or object. */
function buildSnapshot(template) {
  const plain = typeof template.toObject === 'function'
    ? template.toObject({ depopulate: true, virtuals: false, versionKey: false })
    : template;
  const snapshot = {};
  for (const path of VERSIONED_PATHS) snapshot[path] = canonicalize(plain[path] ?? null);
  return snapshot;
}

/**
 * sha256 (hex) of the canonical JSON of everything that changes a calculation:
 * inputs and components (spec 4.2) plus currency, payFrequency and taxYear
 * (the tax-year start moves the period index and so cumulative tax).
 * The name, country and entity are labels and are left out.
 */
function computeContentHash(template) {
  const snapshot = buildSnapshot(template);
  const content = JSON.stringify({
    components: snapshot.components || [],
    currency: snapshot.currency ?? null,
    inputs: snapshot.inputs || [],
    payFrequency: snapshot.payFrequency ?? null,
    taxYear: snapshot.taxYear ?? null,
  });
  return crypto.createHash('sha256').update(content).digest('hex');
}

PayTemplateSchema.pre('validate', function validatePayTemplate(next) {
  const { errors } = validateTemplate(this);
  const used = new Set();
  for (const error of errors) {
    let path = error.component ? `components.${error.component}` : (error.input ? `inputs.${error.input}` : (error.field || 'template'));
    if (used.has(path)) path = `${path}.${used.size}`;
    used.add(path);
    this.invalidate(path, error.message, undefined, error.code);
  }
  next();
});

PayTemplateSchema.pre('save', async function writeTemplateVersion() {
  const contentChanged = this.isNew || VERSIONED_PATHS.some((path) => this.isModified(path));
  if (!contentChanged) return;

  const session = this.$session() || null;
  if (!this.isNew) {
    // Refuse a stale copy before writing a snapshot of it. The update itself is
    // also guarded by optimistic concurrency for the remaining race window.
    const current = await this.constructor.findOne({ _id: this._id })
      .select('__v')
      .session(session)
      .lean();
    if (!current) {
      throw new PayTemplateConflictError('This pay template no longer exists');
    }
    if (current.__v !== this.__v) {
      throw new PayTemplateConflictError('This pay template was changed by someone else; reload it and apply your edit again');
    }
  }
  // Number from the latest stored version, so a version left behind by a
  // failed template write leaves a gap instead of blocking later saves. Two
  // concurrent edits pick the same number and the unique index rejects one.
  const latest = await PayTemplateVersion.findOne({ templateId: this._id })
    .sort({ version: -1 })
    .select('version')
    .session(session)
    .lean();
  const nextVersion = Math.max(this.isNew ? 0 : Number(this.version) || 0, latest?.version || 0) + 1;

  const snapshot = buildSnapshot(this);
  const contentHash = computeContentHash(this);
  await PayTemplateVersion.create([{
    organizationId: this.organizationId,
    templateId: this._id,
    version: nextVersion,
    contentHash,
    snapshot,
    createdBy: this.updatedBy || this.createdBy || null,
  }], { session });

  this.version = nextVersion;
  this.contentHash = contentHash;
});

PayTemplateSchema.post('save', function mapSaveConflict(error, doc, next) {
  if (error && (error.code === 11000 || error.name === 'VersionError')) {
    return next(new PayTemplateConflictError(
      'This pay template was changed by someone else; reload it and apply your edit again',
      { cause: error },
    ));
  }
  return next(error);
});

PayTemplateSchema.statics.computeContentHash = computeContentHash;
PayTemplateSchema.statics.PayTemplateConflictError = PayTemplateConflictError;
PayTemplateSchema.statics.buildSnapshot = buildSnapshot;
PayTemplateSchema.statics.VERSIONED_PATHS = VERSIONED_PATHS;

const PayTemplate = mongoose.model('PayTemplate', PayTemplateSchema);

module.exports = PayTemplate;
module.exports.PayTemplateConflictError = PayTemplateConflictError;

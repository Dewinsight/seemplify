'use strict';

/**
 * Pay Template CRUD, delete/archive rules and preview (SS-16 phase 2).
 *
 * Every template write goes through `doc.save()` so the model's validation,
 * content hash and PayTemplateVersion snapshot always apply. The model's write
 * guard makes the query-level bypasses throw.
 *
 * Money over the API: the engine works in integer kobo. Results are returned
 * as `amountMinor` (integer kobo) plus `amount` (exact decimal string, e.g.
 * "142250.00"). Floats are never sent for money. Inputs are accepted as
 * decimal strings or numbers and parsed exactly by the engine.
 */

const mongoose = require('mongoose');
const PayTemplate = require('../models/PayTemplate');
const PayTemplateVersion = require('../models/PayTemplateVersion');
const PayrollProfile = require('../models/PayrollProfile');
const Payslip = require('../models/Payslip');
const PayrollRun = require('../models/PayrollRun');
const PayrollEmployerEntity = require('../models/PayrollEmployerEntity');
const PayTemplateAssignmentGuard = require('../models/PayTemplateAssignmentGuard');
const payPeriods = require('./payPeriods');
const planAllowance = require('./planAllowance');
const { calculate, validateTemplate, _internal } = require('./PayTemplateEngine');
const { STARTER_TEMPLATES, NIGERIA_STARTER_DISCLAIMER } = require('./payTemplateStarters');
const { minorToString } = _internal;
const { PayTemplateConflictError } = PayTemplate;

/** Template fields a client may set. Everything else (status, version, hash, org) is server-owned. */
const EDITABLE_FIELDS = Object.freeze(['name', 'countryCode', 'currency', 'payFrequency', 'taxYear', 'employerEntityId', 'inputs', 'components']);

/**
 * "Locked" for the delete rule (spec section 11). Phase 4 (run) will write
 * `Payslip.templateRef.templateId` and `PayrollRun.payTemplateRefs[].templateId`
 * (spec section 4.4). A payslip past approval, or a run in one of these
 * statuses, pins the template's history, so the template is archived instead
 * of deleted.
 */
const LOCKED_PAYSLIP_STATUSES = Object.freeze(['approved', 'exported', 'processing', 'paid', 'disputed', 'revised']);
const LOCKED_RUN_STATUSES = Object.freeze(['approved', 'finalizing', 'retracting', 'processing_payment', 'paid', 'exported', 'partially_paid']);

/** Phase 3 adds `PayrollProfile.payTemplate.templateId` (spec section 4.3). */
const ASSIGNMENT_PATH = 'payTemplate.templateId';

class PayTemplateServiceError extends Error {
  constructor(statusCode, code, message, details = {}) {
    super(message);
    this.name = 'PayTemplateServiceError';
    this.statusCode = statusCode;
    this.code = code;
    Object.assign(this, details);
  }
}

function notFound() {
  return new PayTemplateServiceError(404, 'PAY_TEMPLATE_NOT_FOUND', 'Pay template not found.');
}

function toObjectId(id) {
  if (id instanceof mongoose.Types.ObjectId) return id;
  if (!mongoose.isValidObjectId(id)) return null;
  return new mongoose.Types.ObjectId(String(id));
}

// ---------------------------------------------------------------------------
// Usage lookups (assignment and locked history)
// ---------------------------------------------------------------------------

function assignmentFieldExists() {
  return Boolean(PayrollProfile.schema?.path?.(ASSIGNMENT_PATH));
}

/**
 * Employees assigned per template id. Zero for all until phase 3 adds the field.
 * `session` reads inside a transaction (the hard delete re-checks there).
 */
async function countAssignments(organizationId, templateIds, session = null) {
  const counts = new Map(templateIds.map((id) => [String(id), 0]));
  if (!assignmentFieldExists() || templateIds.length === 0) return counts;
  const rows = await PayrollProfile.aggregate([
    { $match: { organizationId, [ASSIGNMENT_PATH]: { $in: templateIds.map(toObjectId).filter(Boolean) } } },
    { $group: { _id: `$${ASSIGNMENT_PATH}`, count: { $sum: 1 } } },
  ]).session(session);
  for (const row of rows) counts.set(String(row._id), row.count);
  return counts;
}

async function countAssigned(organizationId, templateId, session = null) {
  return (await countAssignments(organizationId, [templateId], session)).get(String(templateId)) || 0;
}

/** True when a locked payslip or run references the template. */
async function isUsedByLockedPayroll(organizationId, templateId, session = null) {
  const id = toObjectId(templateId);
  // In sequence: a transaction's session runs one operation at a time.
  const payslip = await Payslip.exists({ organizationId, 'templateRef.templateId': id, status: { $in: LOCKED_PAYSLIP_STATUSES } })
    .setOptions({ strictQuery: false })
    .session(session);
  if (payslip) return true;
  const run = await PayrollRun.exists({ organizationId, 'payTemplateRefs.templateId': id, status: { $in: LOCKED_RUN_STATUSES } })
    .setOptions({ strictQuery: false })
    .session(session);
  return Boolean(run);
}

// ---------------------------------------------------------------------------
// Validation and serialisation
// ---------------------------------------------------------------------------

function issuePath(issue) {
  if (issue.component) return `components.${issue.component}`;
  if (issue.input) return `inputs.${issue.input}`;
  return issue.field || 'template';
}

function toFieldError(issue) {
  return {
    path: issuePath(issue),
    message: issue.message,
    code: issue.code,
    ...(issue.component ? { component: issue.component } : {}),
    ...(issue.input ? { input: issue.input } : {}),
    ...(issue.field ? { field: issue.field } : {}),
  };
}

function validationError(fieldErrors, warnings = []) {
  return new PayTemplateServiceError(400, 'PAY_TEMPLATE_INVALID', 'The pay template has errors. Fix the highlighted fields and save again.', {
    fieldErrors,
    warnings: warnings.map(toFieldError),
  });
}

/**
 * Turn a Mongoose ValidationError into field errors. Paths like
 * `components.3.kind` are rewritten to `components.<code>.kind` so the editor
 * can match them to a row even after a reorder.
 */
const FIELD_LABELS = Object.freeze({
  name: 'template name',
  currency: 'currency',
  countryCode: 'country',
  payFrequency: 'pay frequency',
  'taxYear.startMonth': 'tax year start month',
  'taxYear.startDay': 'tax year start day',
  code: 'code',
  kind: 'type',
  formula: 'formula',
  key: 'key',
  type: 'type',
  scope: 'scope',
  value: 'value',
  rate: 'rate',
});

/** Plain-language message for a Mongoose validator error, never "Path `x` is required.". */
function friendlyMessage(item, leafPath) {
  const label = FIELD_LABELS[leafPath] || FIELD_LABELS[leafPath.split('.').pop()] || 'value';
  switch (item.kind) {
    case 'required': return leafPath === 'name' ? 'Enter a name for this template.' : `Enter the ${label}.`;
    case 'enum': return `Choose a valid ${label}.`;
    case 'regexp': return leafPath === 'currency' ? 'Enter a 3-letter currency code, for example NGN.' : `Check the ${label}.`;
    case 'min':
    case 'max': return `The ${label} is out of range.`;
    case 'Number':
    case 'Boolean':
    case 'String': return `Check the ${label}.`;
    default: return item.kind && item.message && !/^Path `/.test(item.message) ? item.message : `Check the ${label}.`;
  }
}

function fieldErrorsFromMongoose(error, template) {
  const plain = template && typeof template.toObject === 'function' ? template.toObject() : (template || {});
  return Object.entries(error.errors || {}).map(([key, item]) => {
    const parts = String(key || item.path || 'template').split('.');
    let component;
    let input;
    if ((parts[0] === 'components' || parts[0] === 'inputs') && /^\d+$/.test(parts[1] || '')) {
      const entry = plain[parts[0]]?.[Number(parts[1])];
      const name = parts[0] === 'components' ? entry?.code : entry?.key;
      if (name) {
        parts[1] = name;
        if (parts[0] === 'components') component = name; else input = name;
      }
    } else if (parts[0] === 'components' && parts[1]) {
      component = parts[1];
    } else if (parts[0] === 'inputs' && parts[1]) {
      input = parts[1];
    }
    const leaf = (component || input) ? parts.slice(2).join('.') : parts.join('.');
    return {
      path: parts.join('.'),
      // Engine messages (set with invalidate) are already written for HR;
      // Mongoose's built-in validator messages are not.
      message: item.kind && ['required', 'enum', 'regexp', 'min', 'max', 'Number', 'Boolean', 'String', 'ObjectId'].includes(item.kind)
        ? friendlyMessage(item, leaf || parts.join('.'))
        : item.message,
      code: item.kind || 'INVALID',
      ...(parts.length === 1 ? { field: parts[0] } : {}),
      ...(component ? { component } : {}),
      ...(input ? { input } : {}),
    };
  });
}

function assertValid(content) {
  const header = headerFieldErrors(content);
  const { errors, warnings } = validateTemplate(content);
  if (header.length > 0 || errors.length > 0) throw validationError([...header, ...errors.map(toFieldError)], warnings);
}

const LIST_FIELDS = Object.freeze({ inputs: 'inputs', components: 'pay lines' });

/**
 * The editable fields present in the body. `inputs` and `components` must be
 * arrays when given: null or any other type would empty the template or be
 * silently dropped, so both are a 400.
 */
function pickEditable(body = {}) {
  const content = {};
  const fieldErrors = [];
  for (const field of EDITABLE_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(body, field)) continue;
    const value = body[field];
    if (LIST_FIELDS[field] && !Array.isArray(value)) {
      fieldErrors.push({ path: field, field, code: 'NOT_A_LIST', message: `Send ${LIST_FIELDS[field]} as a list. To remove them all, send an empty list.` });
      continue;
    }
    content[field] = value;
  }
  // A tax year that starts on the 1st is stored without a day, so templates
  // saved before the day existed keep their content hash.
  if (content.taxYear && typeof content.taxYear === 'object') {
    const { startMonth, startDay } = content.taxYear;
    content.taxYear = { startMonth, ...(startDay === undefined || startDay === null || Number(startDay) === 1 ? {} : { startDay }) };
  }
  if (fieldErrors.length > 0) throw validationError(fieldErrors);
  return content;
}

const EMPLOYER_MESSAGE = 'Choose one of your companies, or leave it empty.';

/**
 * employerEntityId must name a legal employer of the same organisation
 * (code review S2): any other id is a 400, never stored. Empty means none.
 * A linked template takes its country from the company; `current` is the
 * company already stored on the template. Returns the company, or null.
 */
async function checkEmployerEntity(organizationId, content, deadline = null, current = null) {
  const sent = (field) => Object.prototype.hasOwnProperty.call(content, field);
  if (!sent('employerEntityId') && !(current && sent('countryCode'))) return null;
  const value = sent('employerEntityId') ? content.employerEntityId : current;
  if (value === null || value === undefined || value === '') {
    content.employerEntityId = null;
    return null;
  }
  const invalid = () => validationError([{ path: 'employerEntityId', field: 'employerEntityId', code: 'INVALID', message: EMPLOYER_MESSAGE }]);
  const id = typeof value === 'string' || value instanceof mongoose.Types.ObjectId ? toObjectId(value) : null;
  if (!id) throw invalid();
  const found = await readBefore(deadline, PayrollEmployerEntity.findOne({ _id: id, organizationId })
    .select('legalName countryCode defaultCurrency status').lean().exec());
  if (!found) throw invalid();
  if (found.status === 'inactive' && String(current || '') !== String(id)) throw invalid();
  content.employerEntityId = id;
  content.countryCode = found.countryCode;
  return found;
}

/** Template-level fields the engine does not check, with messages HR can act on. */
function headerFieldErrors(content) {
  const errors = [];
  if (Object.prototype.hasOwnProperty.call(content, 'name')) {
    const name = typeof content.name === 'string' ? content.name.trim() : '';
    if (!name) errors.push({ path: 'name', field: 'name', code: 'REQUIRED', message: 'Enter a name for this template.' });
    else if (name.length > 120) errors.push({ path: 'name', field: 'name', code: 'TOO_LONG', message: 'Use 120 characters or fewer for the name.' });
  }
  if (Object.prototype.hasOwnProperty.call(content, 'currency')
    && !(typeof content.currency === 'string' && /^[A-Za-z]{3}$/.test(content.currency.trim()))) {
    errors.push({ path: 'currency', field: 'currency', code: 'INVALID', message: 'Enter a 3-letter currency code, for example NGN.' });
  }
  return errors;
}

/** Display order follows array order; sortOrder is rewritten 10, 20, 30... */
function normaliseComponentOrder(components) {
  if (!Array.isArray(components)) return components;
  return components.map((component, index) => ({ ...component, sortOrder: (index + 1) * 10 }));
}

function plainTemplate(doc) {
  return typeof doc.toObject === 'function' ? doc.toObject({ versionKey: true }) : doc;
}

/**
 * True when a new tax year has started since anyone last saved the rules or
 * confirmed them. Only a reminder: it never stops a run.
 */
function rulesCheckDue(plain, now = new Date()) {
  const last = Math.max(...[plain.rulesCheckedAt, plain.rulesChangedAt || plain.updatedAt, plain.createdAt].map((value) => (value ? new Date(value).getTime() : 0)));
  if (!last) return false;
  return last < payPeriods.taxYearStart(payPeriods.taxYearOfDate(now, plain.taxYear), plain.taxYear).getTime();
}

const serializeCompany = (company) => (company ? { id: String(company._id), name: company.legalName, countryCode: company.countryCode } : null);

async function companiesOf(organizationId, templates) {
  const ids = [...new Set(templates.map((template) => String(template.employerEntityId || '')).filter(Boolean))];
  if (ids.length === 0) return new Map();
  const rows = await PayrollEmployerEntity.find({ _id: { $in: ids }, organizationId }).select('legalName countryCode').lean();
  return new Map(rows.map((row) => [String(row._id), row]));
}

function serializeTemplate(doc, { employeesAssigned = 0, company = null } = {}) {
  const plain = plainTemplate(doc);
  const components = [...(plain.components || [])]
    .sort((left, right) => (left.sortOrder ?? 0) - (right.sortOrder ?? 0));
  return {
    id: String(plain._id),
    organizationId: plain.organizationId,
    employerEntityId: plain.employerEntityId ? String(plain.employerEntityId) : null,
    company: serializeCompany(company),
    name: plain.name,
    countryCode: plain.countryCode || null,
    currency: plain.currency,
    payFrequency: plain.payFrequency,
    taxYear: plain.taxYear || { startMonth: 1 },
    status: plain.status,
    version: plain.version,
    contentHash: plain.contentHash,
    inputs: plain.inputs || [],
    components,
    employeesAssigned,
    createdBy: plain.createdBy || null,
    updatedBy: plain.updatedBy || null,
    rulesCheckedAt: plain.rulesCheckedAt || null,
    rulesCheckDue: plain.status !== 'archived' && rulesCheckDue(plain),
    createdAt: plain.createdAt || null,
    updatedAt: plain.updatedAt || null,
  };
}

function serializeSummary(doc, employeesAssigned, company = null) {
  const plain = plainTemplate(doc);
  return {
    id: String(plain._id),
    name: plain.name,
    countryCode: plain.countryCode || null,
    currency: plain.currency,
    payFrequency: plain.payFrequency || 'monthly',
    employerEntityId: plain.employerEntityId ? String(plain.employerEntityId) : null,
    company: serializeCompany(company),
    rulesCheckDue: plain.status !== 'archived' && rulesCheckDue(plain),
    status: plain.status,
    version: plain.version,
    componentCount: (plain.components || []).length,
    employeesAssigned,
    updatedAt: plain.updatedAt || null,
  };
}

/** Engine numbers that are whole kobo (n / 100) back to an exact decimal string. */
function moneyString(value) {
  if (value === null || value === undefined) return null;
  return minorToString(BigInt(Math.round(Number(value) * 100)));
}

/** Trace values are diagnostic; send numbers as strings so the client never does float math on them. */
function stringifyNumbers(value) {
  if (typeof value === 'number') return String(value);
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) return value.map(stringifyNumbers);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, stringifyNumbers(item)]));
  }
  return value;
}

function serializeLine(line) {
  return {
    code: line.code,
    name: line.name,
    kind: line.kind,
    amountMinor: line.amountMinor,
    amount: minorToString(BigInt(line.amountMinor)),
    baseMinor: line.baseMinor,
    base: line.baseMinor === null || line.baseMinor === undefined ? null : minorToString(BigInt(line.baseMinor)),
    formula: line.formula,
    ...(line.taxable !== undefined ? { taxable: line.taxable } : {}),
    showOnPayslip: line.showOnPayslip,
    ...(line.refundOf ? { refundOf: line.refundOf } : {}),
    remittancePayee: line.remittancePayee ?? null,
    remittanceEmployeeId: line.remittanceEmployeeId ?? null,
    ...(line.ytd ? { ytd: { taxable: moneyString(line.ytd.taxable), tax: moneyString(line.ytd.tax) } } : {}),
    trace: stringifyNumbers(line.trace),
    warnings: line.warnings || [],
  };
}

function serializeCalculation(result) {
  const totals = result.totals ? {
    currency: result.totals.currency,
    period: result.totals.period,
    minor: result.totals.minor,
    ...Object.fromEntries(Object.entries(result.totals.minor).map(([key, value]) => [key, minorToString(BigInt(value))])),
  } : null;
  return {
    valid: result.errors.length === 0,
    lines: result.lines.map(serializeLine),
    totals,
    warnings: result.warnings.map(toFieldError),
    errors: result.errors.map(toFieldError),
  };
}

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

/** A write's time limit, from when the request starts it (see PayTemplate.createWriteDeadline). */
function writeDeadline() {
  return PayTemplate.createWriteDeadline(PayTemplate.db);
}

/**
 * A read made on the way to a write, bounded by the write's deadline: a
 * database that stops answering gives a 503 in time instead of a hang.
 */
async function readBefore(deadline, read) {
  if (!deadline) return read;
  try {
    return await PayTemplate.raceDeadline(read, deadline);
  } catch (error) {
    if (error?.code === 'PAY_TEMPLATE_UNAVAILABLE') throw unavailableError(error, deadline.kind);
    throw error;
  }
}

async function loadTemplate(organizationId, id, deadline = null) {
  const objectId = toObjectId(id);
  if (!objectId) throw notFound();
  const template = await readBefore(deadline, PayTemplate.findOne({ _id: objectId, organizationId }).exec());
  if (!template) throw notFound();
  return template;
}

const CONFLICT_MESSAGE = 'This pay template was changed by someone else. Reload it and apply your edit again.';
const UNAVAILABLE_SAVE_MESSAGE = 'We could not confirm the save. Reload the template to check whether your change was saved, then try again.';
const DELETED_WHILE_EDITING_MESSAGE = 'This pay template was deleted while you were editing it, so your changes were not saved.';
const NOT_SAVED_MESSAGE = 'The payroll database did not answer in time, so your change was not saved. Try again in a moment.';
const UNAVAILABLE_MESSAGES = {
  save: { notSaved: NOT_SAVED_MESSAGE, unknown: UNAVAILABLE_SAVE_MESSAGE },
  delete: {
    notSaved: 'The payroll database did not answer in time, so nothing was deleted. Try again in a moment.',
    unknown: 'We could not confirm the delete. Reload the list to check, then try again.',
  },
  // Phase 3 pay setup (middleware/payTemplateWriteDeadline.js picks the kind from the route).
  import: {
    notSaved: 'The payroll database did not answer in time, so nothing was imported. Try again in a moment.',
    unknown: 'We could not confirm the import. Preview the file again: rows that were saved show as unchanged.',
  },
  unassign: {
    notSaved: 'The payroll database did not answer in time, so the pay template was not removed. Try again in a moment.',
    unknown: 'We could not confirm that the pay template was removed. Reload to check, then try again.',
  },
  // One employee's pay setup (assign or change inputs, QA nit): reload that employee, not a template.
  paySetup: {
    notSaved: NOT_SAVED_MESSAGE,
    unknown: 'We could not confirm the save. Reload the employee’s pay setup to check whether your change was saved, then try again.',
  },
  assign: {
    notSaved: 'The payroll database did not answer in time, so nobody was moved. Try again in a moment.',
    unknown: 'We could not confirm the change. Reload the employee list to check, then try again.',
  },
  // SS-16 phase 4: payroll runs (create, calculate, submit, approve, reject, cancel).
  payRun: {
    notSaved: 'The payroll database did not answer in time, so the payroll run was not changed. Reload it and try again.',
    unknown: 'We could not confirm whether the payroll run changed. Reload it to check before trying again.',
  },
  // SS-16 phase 6: moving from legacy payroll to Pay Templates. A step can
  // save part of its work (a template, a batch of employees) before it stops,
  // and every step is safe to run again, so both outcomes say the same.
  migration: {
    notSaved: 'The payroll database did not answer in time, so this step stopped. Anything it had already saved is kept. Run the step again to continue.',
    unknown: 'The payroll database did not answer in time, so this step stopped. Anything it had already saved is kept. Run the step again to continue.',
  },
  engineSwitch: {
    notSaved: 'The payroll database did not answer in time, so the organisation was not switched. Try again in a moment.',
    unknown: 'We could not confirm whether the organisation was switched. Reload this page to check before trying again.',
  },
  // The pay run approval settings.
  payRunPolicy: {
    notSaved: 'The payroll database did not answer in time, so the approval settings were not saved. Try again in a moment.',
    unknown: 'We could not confirm the approval settings were saved. Reload them to check, then try again.',
  },
};

/**
 * 503 PAY_TEMPLATE_UNAVAILABLE for a save or a delete. When the write's
 * deadline passed before any commit was sent, nothing changed and never will,
 * so say so; otherwise the outcome is unknown and HR should reload to check.
 */
function unavailableError(error, kind = 'save') {
  const messages = UNAVAILABLE_MESSAGES[kind] || UNAVAILABLE_MESSAGES.save;
  const message = error?.outcome === 'not_saved' ? messages.notSaved : messages.unknown;
  return new PayTemplateServiceError(503, 'PAY_TEMPLATE_UNAVAILABLE', message, { cause: error });
}


/*
 * Error shapes the editor relies on:
 * - Every 409 is { error, code, currentVersion } with currentVersion a number:
 *   PAY_TEMPLATE_CONFLICT (someone saved first), PAY_TEMPLATE_ARCHIVED and
 *   PAY_TEMPLATE_ASSIGNED (also { assignedCount }).
 * - A template that no longer exists is always 404 PAY_TEMPLATE_NOT_FOUND,
 *   including a save that lost to a delete. Never a 409 with no version.
 * - 503 PAY_TEMPLATE_UNAVAILABLE: the database could not confirm the write.
 */

/**
 * The stored version right now, so a 409 can say what to reload to.
 * Null when the template is gone. Throws a 503 when it cannot be read.
 */
async function storedVersion(template, deadline) {
  let current;
  try {
    const read = PayTemplate.findOne({ _id: template._id, organizationId: template.organizationId })
      .select('version')
      .lean();
    current = await PayTemplate.raceDeadline(read, deadline);
  } catch (error) {
    // Nothing was saved (the save lost a race), whatever the read says.
    const messages = UNAVAILABLE_MESSAGES[deadline?.kind] || UNAVAILABLE_MESSAGES.save;
    throw new PayTemplateServiceError(503, 'PAY_TEMPLATE_UNAVAILABLE', messages.notSaved, { cause: error });
  }
  return current ? current.version : null;
}

/** Errors where the database could not confirm the write: retryable, never a 409. */
function isUnavailable(error) {
  if (!error) return false;
  if (error.code === 'PAY_TEMPLATE_UNAVAILABLE') return true;
  const labels = Array.isArray(error.errorLabels) ? error.errorLabels
    : (error.errorLabelSet ? [...error.errorLabelSet] : []);
  if (labels.includes('UnknownTransactionCommitResult') || labels.includes('TransientTransactionError')
    || labels.includes('RetryableWriteError')) return true;
  // Mongoose's own limit on queries buffered while the connection is down.
  if (error.name === 'MongooseError' && /buffering timed out/.test(error.message || '')) return true;
  return /MongoNetwork|MongoServerSelection|MongoNotConnected|PoolClosed/.test(error.name || '');
}

async function saveTemplate(template, deadline = writeDeadline()) {
  try {
    await template.saveWithin(deadline);
    return template;
  } catch (error) {
    if ((error instanceof PayTemplateConflictError || error?.code === 'PAY_TEMPLATE_CONFLICT') && !template.isNew) {
      const currentVersion = await storedVersion(template, deadline);
      if (currentVersion === null) {
        throw new PayTemplateServiceError(404, 'PAY_TEMPLATE_NOT_FOUND', DELETED_WHILE_EDITING_MESSAGE);
      }
      throw new PayTemplateServiceError(409, 'PAY_TEMPLATE_CONFLICT', CONFLICT_MESSAGE, { currentVersion });
    }
    if (error?.name === 'ValidationError') {
      throw validationError(fieldErrorsFromMongoose(error, template));
    }
    // A DELETE that archives saves too: its 503 must speak of the delete.
    if (isUnavailable(error)) throw unavailableError(error, deadline.kind || 'save');
    throw error;
  }
}

async function list(organizationId, { includeArchived = false } = {}) {
  const filter = { organizationId };
  if (!includeArchived) filter.status = 'active';
  const templates = await PayTemplate.find(filter).sort({ updatedAt: -1 }).lean();
  const counts = await countAssignments(organizationId, templates.map((template) => template._id));
  const companies = await companiesOf(organizationId, templates);
  return templates.map((template) => serializeSummary(template, counts.get(String(template._id)) || 0, companies.get(String(template.employerEntityId)) || null));
}

async function get(organizationId, id) {
  const template = await loadTemplate(organizationId, id);
  const companies = await companiesOf(organizationId, [template]);
  return serializeTemplate(template, {
    employeesAssigned: await countAssigned(organizationId, template._id),
    company: companies.get(String(template.employerEntityId)) || null,
  });
}

function listStarters() {
  return Object.values(STARTER_TEMPLATES).map((starter) => ({
    key: starter.key,
    name: starter.name,
    countryCode: starter.countryCode,
    disclaimer: starter.disclaimer,
  }));
}

/** RWF, XAF and JPY have no cents: pay in them is rounded to whole units. */
function hasNoMinorUnit(currency) {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits === 0;
  } catch {
    return false;
  }
}

function blankTemplate() {
  return {
    name: 'New pay template',
    countryCode: null,
    currency: 'NGN',
    payFrequency: 'monthly',
    taxYear: { startMonth: 1 },
    inputs: [],
    components: [],
  };
}

/**
 * Create from `{ starter: 'ng-standard', name? }`, from a blank template
 * (`{ starter: 'blank' }` or no starter), or from a full body.
 */
async function create(organizationId, body = {}, actor = {}, { deadline = writeDeadline(), migrationSourceKey = undefined } = {}) {
  let content;
  const picked = pickEditable(body);
  const company = await checkEmployerEntity(organizationId, picked, deadline);
  if (company && !Object.prototype.hasOwnProperty.call(picked, 'currency')) picked.currency = company.defaultCurrency;
  if (body.starter && body.starter !== 'blank') {
    const starter = STARTER_TEMPLATES[body.starter];
    if (!starter) {
      throw validationError([{ path: 'starter', message: `Unknown starter "${body.starter}".`, code: 'UNKNOWN_STARTER', field: 'starter' }]);
    }
    const { organizationId: _ignored, status: _status, ...built } = starter.build();
    // A country's own starter carries that country's tax rules.
    if (starter.countryCode && picked.countryCode && String(picked.countryCode).toUpperCase() !== starter.countryCode) {
      throw validationError([{ path: 'starter', field: 'starter', code: 'STARTER_OTHER_COUNTRY', message: 'This starting point has another country’s tax rules. Start from the general one and enter your own.' }]);
    }
    content = { ...built, ...picked };
    if (hasNoMinorUnit(content.currency) && !picked.components) {
      content.components = content.components.map((component) => ({ ...component, rounding: { ...component.rounding, unit: 1 } }));
    }
  } else {
    content = { ...blankTemplate(), ...picked };
  }
  if (content.components) content.components = normaliseComponentOrder(content.components);
  // A blank template has no components yet, which is valid. Anything else is checked before the write.
  assertValid(content);
  await planAllowance.assertTemplateCountry(actor.plan, organizationId, content.countryCode);
  const template = new PayTemplate({
    ...content,
    organizationId,
    status: 'active',
    createdBy: actor.userId || null,
    updatedBy: actor.userId || null,
    updatedByName: actor.name || undefined,
    rulesChangedAt: new Date(),
    // Only the legacy migration (SS-16 phase 6) passes this; never read from the body.
    ...(migrationSourceKey ? { migrationSourceKey } : {}),
  });
  await saveTemplate(template, deadline);
  return serializeTemplate(template, { company });
}

/**
 * Update with the client's last-seen `expectedVersion`. A mismatch is a 409,
 * so one editor never silently overwrites another's change.
 */
async function update(organizationId, id, body = {}, actor = {}, { deadline = writeDeadline() } = {}) {
  // One time limit for the whole write, load included (QA r3: a frozen database);
  // the route passes the one that started when the request arrived.
  const template = await loadTemplate(organizationId, id, deadline);
  if (template.status === 'archived') {
    throw new PayTemplateServiceError(409, 'PAY_TEMPLATE_ARCHIVED', 'This pay template is archived and can no longer be edited. Clone it to make a new one.', {
      currentVersion: template.version,
    });
  }
  if (body.expectedVersion === undefined || body.expectedVersion === null) {
    throw validationError([{ path: 'expectedVersion', message: 'expectedVersion is required.', code: 'REQUIRED', field: 'expectedVersion' }]);
  }
  const expectedVersion = typeof body.expectedVersion === 'string' && /^\d+$/.test(body.expectedVersion.trim())
    ? Number(body.expectedVersion.trim())
    : body.expectedVersion;
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) {
    throw validationError([{ path: 'expectedVersion', message: 'expectedVersion must be a whole version number.', code: 'INVALID', field: 'expectedVersion' }]);
  }
  if (expectedVersion !== template.version) {
    throw new PayTemplateServiceError(409, 'PAY_TEMPLATE_CONFLICT', CONFLICT_MESSAGE, {
      currentVersion: template.version,
    });
  }

  const changes = pickEditable(body);
  if (changes.components) changes.components = normaliseComponentOrder(changes.components);
  const merged = { ...serializeTemplate(template), ...changes };
  assertValid(merged);
  await checkEmployerEntity(organizationId, changes, deadline, template.employerEntityId);
  if (changes.countryCode && String(changes.countryCode).toUpperCase() !== template.countryCode) {
    await planAllowance.assertTemplateCountry(actor.plan, organizationId, changes.countryCode, { exceptTemplateId: template._id });
  }
  // Read before the write, never after it (code review S1): an edit does not
  // change who is assigned, and a read that stalls after the commit would
  // turn a saved change into a 503.
  const employeesAssigned = await readBefore(deadline, countAssigned(organizationId, template._id));
  const company = (await readBefore(deadline, companiesOf(organizationId, [{ employerEntityId: changes.employerEntityId !== undefined ? changes.employerEntityId : template.employerEntityId }]))).values().next().value || null;

  const before = JSON.stringify(PayTemplate.buildSnapshot(template));
  template.set(changes);
  if (JSON.stringify(PayTemplate.buildSnapshot(template)) === before) {
    return { template: serializeTemplate(template, { employeesAssigned, company }), changed: false };
  }
  template.updatedBy = actor.userId || template.updatedBy;
  template.updatedByName = actor.name || undefined;
  template.rulesChangedAt = new Date();
  await saveTemplate(template, deadline);
  return { template: serializeTemplate(template, { employeesAssigned, company }), changed: true };
}

async function clone(organizationId, id, body = {}, actor = {}, { deadline = writeDeadline() } = {}) {
  const source = await loadTemplate(organizationId, id, deadline);
  const plain = serializeTemplate(source);
  const content = pickEditable(plain);
  // A copy can go straight to another company, pay frequency or tax year.
  for (const field of ['employerEntityId', 'payFrequency', 'taxYear']) {
    if (Object.prototype.hasOwnProperty.call(body, field)) content[field] = body[field];
  }
  // In another company it pays in that company's currency.
  if (content.employerEntityId && String(content.employerEntityId) !== String(plain.employerEntityId || '')) delete content.currency;
  content.name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : `${plain.name} (copy)`;
  return create(organizationId, content, actor, { deadline });
}

/** What DELETE would do, so the UI can say "delete" or "archive" before the user confirms. */
async function deletePlan(organizationId, id, deadline = null) {
  const template = await loadTemplate(organizationId, id, deadline);
  const assignedCount = await readBefore(deadline, countAssigned(organizationId, template._id));
  if (assignedCount > 0) return { action: 'blocked', assignedCount, template };
  const used = await readBefore(deadline, isUsedByLockedPayroll(organizationId, template._id));
  // Spec section 11 decides on locked use alone, so an archived template that
  // no locked payslip or run uses any more (a run retracted since) can still
  // be deleted for good; one still in use stays archived.
  if (used) return { action: 'archive', assignedCount, template, alreadyArchived: template.status === 'archived' };
  return { action: 'delete', assignedCount, template };
}

function assignedError(assignedCount, template) {
  return new PayTemplateServiceError(409, 'PAY_TEMPLATE_ASSIGNED',
    `${assignedCount} ${assignedCount === 1 ? 'employee is' : 'employees are'} still on this pay template. Move them to another template first.`,
    { assignedCount, currentVersion: template.version, stopsDelete: true });
}

/**
 * Spec section 11. Blocked while employees are assigned; archived when a
 * locked payslip or run used it (its versions stay, history depends on them);
 * otherwise the template and all its versions are removed.
 */
async function remove(organizationId, id, actor = {}, { deadline = writeDeadline() } = {}) {
  deadline.kind = 'delete'; // so a timeout says "nothing was deleted"
  const plan = await deletePlan(organizationId, id, deadline);
  const { template } = plan;
  if (plan.action === 'blocked') throw assignedError(plan.assignedCount, template);
  // Archive in its own transaction, which first writes the assignment guard
  // and then re-checks that nobody is assigned (phase 3 review N-8): an
  // assignment racing the archive either commits first (the archive is then
  // refused) or conflicts and retries (and sees the template archived).
  const archive = async () => {
    for (let attempt = 0; ; attempt += 1) {
      // After a lost conflict, give the winner a moment to commit (20, 40 ... 160 ms).
      if (attempt > 0) await new Promise((resolve) => { setTimeout(resolve, Math.min(deadline.remaining(), 10 * 2 ** attempt)); });
      const target = attempt === 0
        ? template
        : await readBefore(deadline, PayTemplate.findOne({ _id: template._id, organizationId }).exec());
      if (!target) throw new PayTemplateServiceError(404, 'PAY_TEMPLATE_NOT_FOUND', 'This pay template was already deleted.');
      if (target.status === 'archived') return { action: 'archived', id: String(target._id) };
      target.status = 'archived';
      target.updatedBy = actor.userId || target.updatedBy;
      target.$locals.payTemplateInTransaction = async (session) => {
        try {
          await PayTemplateAssignmentGuard.touch({ organizationId, templateId: target._id, kind: 'archive' }, session);
        } catch (error) {
          // The first-ever assignment inserted the guard at the same moment
          // (E11000 on its _id): that is a lost race, so retry like any
          // other conflict instead of a 503 (delta review N-a).
          if (error?.code === 11000) throw new PayTemplateConflictError('The assignment guard was created concurrently', { cause: error });
          throw error;
        }
        const assignedCount = await countAssigned(organizationId, target._id, session);
        if (assignedCount > 0) throw assignedError(assignedCount, target);
      };
      try {
        await saveTemplate(target, deadline);
        return { action: 'archived', id: String(target._id) };
      } catch (error) {
        // Lost a write conflict to an assignment: reload and decide again.
        if (error?.code === 'PAY_TEMPLATE_CONFLICT' && attempt < 5 && !deadline.expired()) continue;
        throw error;
      } finally {
        delete target.$locals.payTemplateInTransaction;
      }
    }
  };
  if (plan.action === 'archive') {
    if (plan.alreadyArchived) return { action: 'archived', id: String(template._id) };
    return archive();
  }
  // Template and versions go together (one transaction on a replica set). The
  // rules are checked again inside that transaction (code review S3): an
  // assignment or a locked run made since the plan was read stops the delete.
  // N2 (phase 3): reading alone does not conflict with a concurrent
  // assignment, so the delete first WRITES the template's assignment guard,
  // which every assignment transaction also writes. One of the two then gets
  // a write conflict and retries, and sees the other's result. The guard is
  // written only inside the transaction (phase 3 review S1).
  const assertDeletable = async (session) => {
    if (session) await PayTemplateAssignmentGuard.touch({ organizationId, templateId: template._id, kind: 'delete' }, session);
    const assignedCount = await countAssigned(organizationId, template._id, session);
    if (assignedCount > 0) throw assignedError(assignedCount, template);
    if (await isUsedByLockedPayroll(organizationId, template._id, session)) {
      throw Object.assign(new Error('Used by locked payroll since the delete was planned'), { stopsDelete: true, archiveInstead: true });
    }
  };
  try {
    await template.hardDelete(deadline, { assertDeletable });
  } catch (error) {
    if (error?.archiveInstead) return archive();
    if (error instanceof PayTemplateConflictError || error?.code === 'PAY_TEMPLATE_CONFLICT') {
      throw new PayTemplateServiceError(404, 'PAY_TEMPLATE_NOT_FOUND', 'This pay template was already deleted.');
    }
    if (isUnavailable(error)) throw unavailableError(error, 'delete');
    throw error;
  }
  return { action: 'deleted', id: String(template._id) };
}

const SETTING_NAMES = Object.freeze({
  name: 'Name', countryCode: 'Country', currency: 'Currency', payFrequency: 'How often people are paid', taxYear: 'Tax year start', employerEntityId: 'Company',
});

/** What a saved version changed, one short line each, for the change history. */
function describeChanges(before, after) {
  if (!after) return [];
  if (!before) return ['Created'];
  const same = (left, right) => JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
  const changes = Object.keys(SETTING_NAMES).filter((field) => !same(before[field], after[field])).map((field) => `${SETTING_NAMES[field]} changed`);
  const compare = (from = [], to = [], key, label) => {
    const old = new Map(from.map((item) => [item[key], item]));
    const now = new Set(to.map((item) => item[key]));
    for (const item of to) {
      const previous = old.get(item[key]);
      const title = item[label] || item[key];
      // The position alone is not a change to the line.
      const content = ({ sortOrder: _order, ...rest }) => rest;
      if (!previous) changes.push(`${title} added`);
      else if (!same(previous.tax?.bands, item.tax?.bands)) changes.push(`${title}: tax bands changed`);
      else if (previous.active !== item.active) changes.push(`${title} turned ${item.active === false ? 'off' : 'on'}`);
      else if (!same(content(previous), content(item))) changes.push(`${title} changed`);
    }
    for (const item of from) if (!now.has(item[key])) changes.push(`${item[label] || item[key]} removed`);
  };
  compare(before.components, after.components, 'code', 'name');
  compare(before.inputs, after.inputs, 'key', 'label');
  return changes.length > 0 ? [...new Set(changes)] : ['Order of lines changed'];
}

/** POST /:id/rules-checked: someone confirmed the rules for the new tax year. Makes no new version. */
async function markRulesChecked(organizationId, id, actor = {}, { deadline = writeDeadline() } = {}) {
  const template = await loadTemplate(organizationId, id, deadline);
  if (template.status !== 'archived') {
    template.rulesCheckedAt = new Date();
    template.rulesCheckedBy = actor.userId || null;
    await saveTemplate(template, deadline);
  }
  return { rulesCheckedAt: template.rulesCheckedAt, rulesCheckDue: false };
}

async function listVersions(organizationId, id) {
  const template = await loadTemplate(organizationId, id);
  const versions = await PayTemplateVersion.find({ organizationId, templateId: template._id })
    .sort({ version: -1 })
    .select('version contentHash createdBy createdByName createdAt snapshot')
    .lean();
  const nameless = [...new Set(versions.filter((version) => !version.createdByName && version.createdBy).map((version) => version.createdBy))];
  const people = nameless.length === 0 ? [] : await PayrollProfile.find({ organizationId, userId: { $in: nameless } }).select('userId employeeInfo.name').lean();
  const nameOf = new Map(people.map((person) => [person.userId, person.employeeInfo?.name]));
  return versions.map((version, index) => ({
    version: version.version,
    contentHash: version.contentHash,
    createdBy: version.createdBy || null,
    createdByName: version.createdByName || nameOf.get(version.createdBy) || null,
    createdAt: version.createdAt || null,
    changes: describeChanges(versions[index + 1]?.snapshot, version.snapshot),
    current: version.version === template.version,
  }));
}

/**
 * The period to preview when the screen sends none: the first one of the
 * current tax year. Weekly pay and tax years that start mid-month are placed
 * by payment date. Monthly stays January, as before, for a year starting on a 1st.
 */
function previewPeriod(template, period) {
  const payFrequency = template.payFrequency || 'monthly';
  const dated = period?.paymentDate ? payPeriods.parseDay(period.paymentDate) : null;
  if (period && !dated) return { ...period, paymentDate: undefined };
  const days = payPeriods.FREQUENCIES[payFrequency]?.days;
  if (!dated && !days && payPeriods.startDayOf(template.taxYear) === 1) return { year: new Date().getUTCFullYear(), month: 1 };
  const paymentDate = dated || new Date(payPeriods.taxYearStart(payPeriods.taxYearOfDate(new Date(), template.taxYear), template.taxYear).getTime() + ((days || 28) - 1) * payPeriods.DAY_MS);
  return { year: paymentDate.getUTCFullYear(), month: paymentDate.getUTCMonth() + 1, paymentDate, endDate: paymentDate };
}

/**
 * Run the engine on sample inputs. Never writes. With `body.template` the
 * unsaved editor state is used (org-scoped fields are ignored); otherwise the
 * saved template with `id`.
 */
async function preview(organizationId, id, body = {}) {
  let content;
  let source = 'saved';
  if (body.template && typeof body.template === 'object') {
    content = pickEditable(body.template);
    if (content.components) content.components = normaliseComponentOrder(content.components);
    source = 'unsaved';
    if (id) await loadTemplate(organizationId, id); // org scope still applies
  } else if (id) {
    content = pickEditable(serializeTemplate(await loadTemplate(organizationId, id)));
  } else {
    throw validationError([{ path: 'template', message: 'Send a template to preview.', code: 'REQUIRED', field: 'template' }]);
  }
  const result = calculate({
    template: content,
    employeeInputs: body.inputs || body.employeeInputs || {},
    runInputs: body.runInputs || {},
    ytd: body.ytd,
    openingYtd: body.openingYtd,
    employment: body.employment,
    period: previewPeriod(content, body.period),
  });
  return { source, ...serializeCalculation(result) };
}

module.exports = {
  list,
  get,
  listStarters,
  create,
  update,
  clone,
  deletePlan: async (organizationId, id) => {
    const { template, ...plan } = await deletePlan(organizationId, id);
    return { ...plan, id: String(template._id) };
  },
  remove,
  listVersions,
  markRulesChecked,
  preview,
  previewPeriod,
  PayTemplateServiceError,
  unavailableError,
  UNAVAILABLE_MESSAGES,
  LOCKED_PAYSLIP_STATUSES,
  LOCKED_RUN_STATUSES,
  ASSIGNMENT_PATH,
  NIGERIA_STARTER_DISCLAIMER,
  _internal: { serializeCalculation, fieldErrorsFromMongoose, countAssigned, isUsedByLockedPayroll },
};

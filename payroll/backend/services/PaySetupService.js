'use strict';

/**
 * Employee pay setup (SS-16 phase 3, build spec sections 4.3 and 10.2):
 * assigning a pay template, the employee's template inputs (payInputs), and
 * opening year-to-date figures; per employee, in bulk, and by CSV import.
 *
 * Writes follow the phase 2 write contract (PayTemplate.createWriteDeadline):
 * - one deadline per request (10 s, started when the request arrives, see
 *   middleware/payTemplateWriteDeadline.js), shared by the reads before the
 *   write and the write itself;
 * - on a replica set every write is one transaction that is committed only
 *   before the deadline (commitBeforeDeadline). After a "not saved" 503,
 *   nothing commits;
 * - transient failures (write conflicts) retry while time remains.
 *
 * - on a standalone server (local development) there is no transaction, so
 *   each write re-checks the deadline right before it is sent (beforeWrite,
 *   the N1 rule); the phase stays 'before-write' through the reads.
 *
 * Phase 2 review N2: every assignment transaction first writes the target
 * template's PayTemplateAssignmentGuard, and so does the template's hard
 * delete and archive (PayTemplateService.remove). Two of them can never both
 * commit. The guard is only ever written inside a transaction.
 *
 * Inputs a template does not have are kept when an employee moves to it
 * (phase 3 review S4), so moving back restores them; they are validated only
 * against the template they belong to, and the engine only sees the inputs
 * of the assigned template.
 *
 * Every query is scoped to the caller's organization.
 */

const crypto = require('crypto');
const mongoose = require('mongoose');
const PayTemplate = require('../models/PayTemplate');
const PayrollProfile = require('../models/PayrollProfile');
const PayTemplateAssignmentGuard = require('../models/PayTemplateAssignmentGuard');
const PaySetupChange = require('../models/PaySetupChange');
const { calculate } = require('./PayTemplateEngine');
const {
  validatePayInputs, validateOpeningYtd, missingRequiredInputs, employeeInputDefs, isBlank,
} = require('./paySetupValidation');
const csv = require('./paySetupCsv');
const payTemplateService = require('./PayTemplateService');
const payPeriods = require('./payPeriods');

const { serializeCalculation } = payTemplateService._internal;
const { previewPeriod } = payTemplateService;
const MAX_BULK_EMPLOYEES = 1000;

class PaySetupError extends Error {
  constructor(statusCode, code, message, details = {}) {
    super(message);
    this.name = 'PaySetupError';
    this.statusCode = statusCode;
    this.code = code;
    Object.assign(this, details);
  }
}

const TEMPLATE_NOT_FOUND = 'That pay template no longer exists. Reload and choose another.';
const { UNAVAILABLE_MESSAGES } = payTemplateService;
// Phases in which nothing has been sent that could still be committed.
const NOTHING_SENT = new Set(['before-write', 'in-transaction']);

/**
 * 503 for a write that did not finish. "Not saved" when the deadline passed
 * before a commit was sent, or when the database failed while nothing that
 * could commit had been sent yet (review N-2); otherwise "could not confirm".
 */
function unavailable(error, kind = 'paySetup', deadline = null) {
  const messages = UNAVAILABLE_MESSAGES[kind] || UNAVAILABLE_MESSAGES.save;
  const notSaved = error?.outcome ? error.outcome === 'not_saved' : Boolean(deadline && NOTHING_SENT.has(deadline.phase));
  return new PaySetupError(503, 'PAY_TEMPLATE_UNAVAILABLE', notSaved ? messages.notSaved : messages.unknown, { cause: error });
}

function isUnavailable(error) {
  if (!error) return false;
  if (error.code === 'PAY_TEMPLATE_UNAVAILABLE') return true;
  const labels = Array.isArray(error.errorLabels) ? error.errorLabels
    : (error.errorLabelSet ? [...error.errorLabelSet] : []);
  if (labels.includes('UnknownTransactionCommitResult') || labels.includes('TransientTransactionError')
    || labels.includes('RetryableWriteError')) return true;
  if (error.name === 'MongooseError' && /buffering timed out/.test(error.message || '')) return true;
  return /MongoNetwork|MongoServerSelection|MongoNotConnected|PoolClosed/.test(error.name || '');
}

function hasTransientLabel(error) {
  if (!error) return false;
  if (typeof error.hasErrorLabel === 'function' && error.hasErrorLabel('TransientTransactionError')) return true;
  return Array.isArray(error.errorLabels) && error.errorLabels.includes('TransientTransactionError');
}

function toObjectId(id) {
  if (id instanceof mongoose.Types.ObjectId) return id;
  if (typeof id !== 'string' || !mongoose.isValidObjectId(id) || !/^[a-f0-9]{24}$/i.test(id)) return null;
  return new mongoose.Types.ObjectId(id);
}

function writeDeadline() {
  return PayTemplate.createWriteDeadline(PayTemplate.db);
}

/** A read on the way to a write, bounded by the write's deadline. */
async function readBefore(deadline, read, kind = 'paySetup') {
  if (!deadline) return read;
  try {
    return await PayTemplate.raceDeadline(read, deadline);
  } catch (error) {
    // A network or buffering error is a 503 too, never a bare 500 (review N-3).
    if (error instanceof PaySetupError) throw error;
    if (isUnavailable(error)) throw unavailable(error, kind, deadline);
    throw error;
  }
}

/**
 * Run `work(session, beforeWrite)` as one transaction on a replica set,
 * committed only before the deadline; retried on a transient error while
 * time remains. On a standalone server (local development) `work(null,
 * beforeWrite)` runs without one, and `beforeWrite()` must be called right
 * before each write is sent: it refuses once the deadline has passed (the
 * request has answered 503 "not saved") and otherwise marks the outcome
 * unconfirmed (the N1 rule). In a transaction it does nothing: the commit
 * step is the gate. The whole call is raced against the deadline.
 */
async function inTransaction(deadline, kind, work) {
  const run = async () => {
    if (deadline.expired()) throw deadline.timeoutError();
    if (!(await PayTemplate.supportsTransactions(PayTemplate.db))) {
      // Phase stays 'before-write' through the reads.
      const beforeWrite = () => {
        if (deadline.expired()) throw deadline.timeoutError();
        deadline.phase = 'unconfirmed';
      };
      return work(null, beforeWrite);
    }
    const session = await PayTemplate.startSessionWithin(PayTemplate.db, deadline);
    const inTransactionWrite = () => {};
    try {
      for (let attempt = 0; ; attempt += 1) {
        if (deadline.expired()) throw deadline.timeoutError();
        session.startTransaction();
        deadline.phase = 'in-transaction';
        try {
          const result = await work(session, inTransactionWrite);
          await PayTemplate.commitBeforeDeadline(session, deadline);
          return result;
        } catch (error) {
          if (session.inTransaction()) await session.abortTransaction().catch(() => {});
          const retry = hasTransientLabel(error) && !(error instanceof PaySetupError) && !deadline.expired();
          if (!retry) throw error;
          deadline.phase = 'before-write';
          // A write conflict means another transaction holds the document:
          // wait a little (1, 2, 4 ... 50 ms) rather than spin.
          await new Promise((resolve) => { setTimeout(resolve, Math.min(deadline.remaining(), 2 ** Math.min(attempt, 6), 50)); });
        }
      }
    } finally {
      await session.endSession();
    }
  };
  try {
    return await PayTemplate.raceDeadline(run(), deadline);
  } catch (error) {
    if (error instanceof PaySetupError) throw error;
    if (isUnavailable(error)) throw unavailable(error, kind, deadline);
    throw error;
  }
}

/** 404 before anything is written when the template is not this organization's. */
async function assertTemplateInOrganization(organizationId, templateId, deadline) {
  const found = await readBefore(deadline, PayTemplate.exists({ _id: { $eq: templateId }, organizationId: { $eq: organizationId } }).exec());
  if (!found) {
    throw new PaySetupError(404, 'PAY_TEMPLATE_NOT_FOUND', TEMPLATE_NOT_FOUND, {
      fieldErrors: [{ path: 'templateId', field: 'templateId', code: 'NOT_FOUND', message: TEMPLATE_NOT_FOUND }],
    });
  }
}

/** Write the guards of `templateIds` in the transaction, before what depends on them is read (N2). */
async function touchGuards(organizationId, templateIds, session, kind) {
  if (!session) return;
  const sorted = [...new Set(templateIds.map(String))].sort();
  for (const id of sorted) {
    await PayTemplateAssignmentGuard.touch({ organizationId, templateId: new mongoose.Types.ObjectId(id), kind }, session);
  }
}

// ---------------------------------------------------------------------------
// Reading and serialising
// ---------------------------------------------------------------------------

const PROFILE_FIELDS = 'userId organizationId employeeInfo status isActive payTemplate payInputs openingYtd paySetupRevision paySetupUpdatedAt paySetupUpdatedBy';

function employeeSummary(profile) {
  const info = profile.employeeInfo || {};
  return {
    userId: profile.userId,
    name: info.name || '',
    email: info.email || '',
    employeeId: info.employeeId || '',
    department: info.department || '',
    dateOfJoining: info.dateOfJoining || null,
    status: profile.status || 'active',
  };
}

function employeeLabel(profile) {
  const info = profile?.employeeInfo || {};
  return info.name || info.employeeId || info.email || profile?.userId || '';
}

function plainInputs(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : {};
}

function plainOpening(value) {
  if (!value || value.taxYear === undefined || value.taxYear === null) return null;
  return { taxYear: value.taxYear, periods: value.periods, taxable: value.taxable, tax: value.tax };
}

function templateSummary(template) {
  return template ? {
    id: String(template._id),
    name: template.name,
    status: template.status,
    version: template.version,
    currency: template.currency,
    countryCode: template.countryCode || null,
    payFrequency: template.payFrequency || 'monthly',
  } : null;
}

/** Stored inputs that belong to the template (what the engine and the template's checks see). */
function templateInputs(template, values) {
  const keys = new Set(employeeInputDefs(template).map((def) => def.key));
  return Object.fromEntries(Object.entries(values || {}).filter(([key]) => keys.has(key)));
}

/** Stored inputs the template does not have: kept as they are (review S4). */
function otherInputs(template, values) {
  const keys = new Set((template?.inputs || []).map((def) => def.key));
  return Object.fromEntries(Object.entries(values || {}).filter(([key]) => !keys.has(key)));
}

/** What the employee list shows for one profile. */
function assignmentStatus(profile, template) {
  const assigned = profile.payTemplate?.templateId;
  if (!assigned) return { state: 'unassigned' };
  if (!template) return { state: 'missing_template' };
  const missing = missingRequiredInputs(template, plainInputs(profile.payInputs));
  const stale = Number(profile.payTemplate.version || 0) < Number(template.version || 0);
  return {
    state: template.status === 'archived' ? 'archived_template' : (missing.length > 0 ? 'incomplete' : (stale ? 'review' : 'ready')),
    missingRequired: missing,
    checkedAgainstVersion: profile.payTemplate.version || null,
  };
}

async function loadTemplatesById(organizationId, ids, session = null) {
  const objectIds = [...new Set(ids.filter(Boolean).map(String))].map(toObjectId).filter(Boolean);
  if (objectIds.length === 0) return new Map();
  const templates = await PayTemplate.find({ organizationId, _id: { $in: objectIds } }).session(session).lean();
  return new Map(templates.map((template) => [String(template._id), template]));
}

/** GET /employees: every profile with its template and readiness. No input values. */
async function listEmployees(organizationId) {
  const profiles = await PayrollProfile.find({ organizationId })
    .select(PROFILE_FIELDS)
    .sort({ 'employeeInfo.name': 1 })
    .lean();
  const templates = await loadTemplatesById(organizationId, profiles.map((profile) => profile.payTemplate?.templateId));
  return profiles.map((profile) => {
    const template = templates.get(String(profile.payTemplate?.templateId || '')) || null;
    return {
      ...employeeSummary(profile),
      template: templateSummary(template),
      assignedAt: profile.payTemplate?.assignedAt || null,
      hasOpeningYtd: Boolean(plainOpening(profile.openingYtd)),
      ...assignmentStatus(profile, template),
    };
  });
}

async function loadProfile(organizationId, userId, session = null) {
  if (typeof userId !== 'string' || !userId.trim()) return null;
  return PayrollProfile.findOne({ organizationId, userId }).select(PROFILE_FIELDS).session(session).lean();
}

function serializeEmployee(profile, template) {
  const inputs = plainInputs(profile.payInputs);
  const issues = template ? validatePayInputs(template, inputs, { unknown: 'drop' }).errors : [];
  return {
    employee: employeeSummary(profile),
    revision: profile.paySetupRevision || 0,
    template: templateSummary(template),
    assignment: profile.payTemplate?.templateId ? {
      templateId: String(profile.payTemplate.templateId),
      version: profile.payTemplate.version || null,
      assignedAt: profile.payTemplate.assignedAt || null,
      assignedBy: profile.payTemplate.assignedBy || null,
    } : null,
    // HR edits these, so they are not masked here (HR-only endpoint).
    payInputs: inputs,
    openingYtd: plainOpening(profile.openingYtd),
    issues,
    updatedAt: profile.paySetupUpdatedAt || null,
    updatedBy: profile.paySetupUpdatedBy || null,
    ...assignmentStatus(profile, template),
  };
}

/** GET /employees/:userId */
async function getEmployee(organizationId, userId) {
  const profile = await loadProfile(organizationId, userId);
  if (!profile) throw new PaySetupError(404, 'EMPLOYEE_NOT_FOUND', 'Employee payroll profile not found.');
  const templates = await loadTemplatesById(organizationId, [profile.payTemplate?.templateId]);
  return serializeEmployee(profile, templates.get(String(profile.payTemplate?.templateId || '')) || null);
}

/**
 * GET /employees/:userId/history (N-13): saved changes to this employee's pay
 * setup, newest first. HR only (the route's guard), organization-scoped.
 */
async function employeeHistory(organizationId, userId, { limit = 100 } = {}) {
  const profile = await loadProfile(organizationId, userId);
  if (!profile) throw new PaySetupError(404, 'EMPLOYEE_NOT_FOUND', 'Employee payroll profile not found.');
  const size = Math.min(Math.max(Number.parseInt(limit, 10) || 100, 1), 500);
  const records = await PaySetupChange.find({ organizationId, userId }).sort({ createdAt: -1, revision: -1 }).limit(size).lean();
  return {
    employee: employeeSummary(profile),
    changes: records.map((record) => ({
      id: String(record._id),
      revision: record.revision,
      source: record.source,
      action: record.action,
      template: record.templateId ? { id: String(record.templateId), name: record.templateName, version: record.templateVersion } : null,
      changes: record.changes || [],
      actorId: record.actorId,
      at: record.createdAt,
    })),
  };
}

// ---------------------------------------------------------------------------
// Planning a change (shared by single save, bulk and import)
// ---------------------------------------------------------------------------

function sameJson(left, right) {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

function sortedObject(value) {
  return Object.fromEntries(Object.entries(value || {}).sort(([left], [right]) => left.localeCompare(right)));
}

/**
 * Work out the update for one profile. `inputs` are the values to validate
 * (already merged as the caller wants); `opening` is undefined (keep),
 * null (clear) or a raw object. Returns { action, errors, update, changes }.
 */
function planProfileChange(profile, template, { inputs, unknownInputs = 'error', opening, actorId, now }) {
  const errors = [];
  if (profile.status === 'terminated') {
    errors.push({ path: 'employee', code: 'EMPLOYEE_TERMINATED', message: 'This employee has left, so they cannot be given a pay template.' });
  }
  const templateId = String(template._id);
  const sameTemplate = String(profile.payTemplate?.templateId || '') === templateId;
  // An archived template can't be given to anyone new; someone already on it
  // can still have their inputs corrected (review N-7).
  if (template.status !== 'active' && !sameTemplate) {
    errors.push({ path: 'templateId', field: 'templateId', code: 'PAY_TEMPLATE_ARCHIVED', message: `“${template.name}” is archived and can’t be given to employees.` });
  }
  const inputResult = validatePayInputs(template, inputs, { unknown: unknownInputs });
  errors.push(...inputResult.errors);
  let openingValue = plainOpening(profile.openingYtd);
  if (opening !== undefined) {
    const openingResult = validateOpeningYtd(opening, { payFrequency: template.payFrequency });
    errors.push(...openingResult.errors);
    openingValue = openingResult.value;
  }
  if (errors.length > 0) return { action: 'invalid', errors };

  // The template's inputs as validated, plus any stored inputs of other
  // templates, untouched (review S4: moving A -> B -> A restores them).
  const values = sortedObject({ ...otherInputs(template, plainInputs(profile.payInputs)), ...inputResult.values });
  const before = {
    templateId: profile.payTemplate?.templateId ? String(profile.payTemplate.templateId) : null,
    version: profile.payTemplate?.version ?? null,
    payInputs: sortedObject(plainInputs(profile.payInputs)),
    openingYtd: plainOpening(profile.openingYtd),
  };
  const after = { templateId, version: template.version, payInputs: values, openingYtd: openingValue };
  const changedInputs = [...new Set([...Object.keys(before.payInputs), ...Object.keys(values)])]
    .filter((key) => !sameJson(before.payInputs[key], values[key]));
  if (sameJson(before, after)) return { action: 'unchanged', errors: [], changes: [] };

  const $set = {
    'payTemplate.templateId': template._id,
    'payTemplate.version': template.version,
    payInputs: values,
    paySetupUpdatedAt: now,
    paySetupUpdatedBy: actorId || null,
  };
  if (!sameTemplate) {
    $set['payTemplate.assignedAt'] = now;
    $set['payTemplate.assignedBy'] = actorId || null;
  }
  const update = { $set, $inc: { paySetupRevision: 1 } };
  if (openingValue) $set.openingYtd = openingValue;
  else if (before.openingYtd) update.$unset = { openingYtd: '' };
  const changes = [
    ...(sameTemplate ? [] : ['template']),
    ...changedInputs.map((key) => `payInputs.${key}`),
    ...(sameJson(before.openingYtd, openingValue) ? [] : ['openingYtd']),
    ...(before.version !== template.version && sameTemplate ? ['version'] : []),
  ];
  const diff = describeChanges(template, before, after, { sameTemplate, changedInputs });
  return { action: sameTemplate ? 'update' : 'assign', errors: [], update, changes, diff, template };
}

/**
 * N-13: what changed, for the pay setup history. Sensitive inputs (a tax ID,
 * an RSA PIN) are recorded as changed without their values.
 */
function describeChanges(template, before, after, { sameTemplate, changedInputs }) {
  const defs = new Map((template?.inputs || []).map((def) => [def.key, def]));
  const diff = [];
  if (!sameTemplate) {
    diff.push({ field: 'template', label: 'Pay template', before: before.templateId, after: String(template._id) });
  } else if (before.version !== after.version) {
    diff.push({ field: 'version', label: 'Template version checked', before: before.version, after: after.version });
  }
  for (const key of changedInputs) {
    const def = defs.get(key);
    const sensitive = Boolean(def?.sensitive);
    diff.push({
      field: `payInputs.${key}`,
      label: def?.label || key,
      before: sensitive ? null : (before.payInputs[key] ?? null),
      after: sensitive ? null : (after.payInputs[key] ?? null),
      sensitive,
    });
  }
  if (!sameJson(before.openingYtd, after.openingYtd)) {
    diff.push({ field: 'openingYtd', label: 'Opening year to date', before: before.openingYtd, after: after.openingYtd });
  }
  return diff;
}

/** The history record of one applied change (N-13). */
function changeRecord(profile, { source, action, template = null, diff = [], actorId = null }) {
  return {
    organizationId: profile.organizationId,
    userId: profile.userId,
    revision: (profile.paySetupRevision || 0) + 1,
    source,
    action,
    templateId: template?._id || null,
    templateName: template?.name || '',
    templateVersion: template?.version ?? null,
    changes: diff,
    actorId: actorId || null,
  };
}

async function recordChanges(records, session, beforeWrite) {
  if (records.length === 0) return;
  beforeWrite();
  await PaySetupChange.insertMany(records, { session, ordered: true });
}

function writeFilter(profile) {
  return { _id: profile._id, organizationId: profile.organizationId, paySetupRevision: profile.paySetupRevision || 0 };
}

// Profiles created before phase 3 have no paySetupRevision: treat missing as 0.
function revisionFilter(profile) {
  const filter = writeFilter(profile);
  if (!profile.paySetupRevision) {
    delete filter.paySetupRevision;
    filter.$or = [{ paySetupRevision: 0 }, { paySetupRevision: { $exists: false } }];
  }
  return filter;
}

const CHANGED_MESSAGE = 'This employee’s pay setup was changed by someone else. Reload it and apply your edit again.';

// ---------------------------------------------------------------------------
// Single employee
// ---------------------------------------------------------------------------

function parseRevision(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Number(value.trim());
  return null;
}

/**
 * PUT /employees/:userId { templateId, payInputs?, openingYtd?, expectedRevision }
 * Assigns (or keeps) the template and saves inputs and opening YTD.
 * payInputs, when sent, replace this template's inputs; when left out the
 * stored ones are kept. Stored inputs of other templates are always kept, so
 * moving A -> B -> A restores them (review S4). openingYtd null clears it.
 */
async function saveEmployee(organizationId, userId, body = {}, actor = {}, { deadline = writeDeadline(), source = 'employee' } = {}) {
  deadline.kind = deadline.kind || 'paySetup';
  const expectedRevision = parseRevision(body.expectedRevision);
  const fieldErrors = [];
  if (expectedRevision === null) {
    fieldErrors.push({ path: 'expectedRevision', field: 'expectedRevision', code: 'REQUIRED', message: 'expectedRevision is required.' });
  }
  const templateId = toObjectId(body.templateId);
  if (!templateId) {
    fieldErrors.push({ path: 'templateId', field: 'templateId', code: 'REQUIRED', message: 'Choose a pay template.' });
  }
  const inputsGiven = Object.prototype.hasOwnProperty.call(body, 'payInputs');
  if (inputsGiven && (body.payInputs === null || typeof body.payInputs !== 'object' || Array.isArray(body.payInputs))) {
    fieldErrors.push({ path: 'payInputs', field: 'payInputs', code: 'NOT_AN_OBJECT', message: 'Send the pay inputs as an object of input keys and values.' });
  }
  if (fieldErrors.length > 0) throw invalid(fieldErrors);

  await assertTemplateInOrganization(organizationId, templateId, deadline);
  const now = new Date();
  return inTransaction(deadline, 'paySetup', async (session, beforeWrite) => {
    await touchGuards(organizationId, [templateId], session, 'assign');
    const template = await PayTemplate.findOne({ _id: { $eq: templateId }, organizationId: { $eq: organizationId } }).session(session).lean();
    if (!template) throw new PaySetupError(404, 'PAY_TEMPLATE_NOT_FOUND', TEMPLATE_NOT_FOUND, { fieldErrors: [{ path: 'templateId', field: 'templateId', code: 'NOT_FOUND', message: TEMPLATE_NOT_FOUND }] });
    const profile = await loadProfile(organizationId, userId, session);
    if (!profile) throw new PaySetupError(404, 'EMPLOYEE_NOT_FOUND', 'Employee payroll profile not found.');
    if ((profile.paySetupRevision || 0) !== expectedRevision) {
      throw new PaySetupError(409, 'PAY_SETUP_CONFLICT', CHANGED_MESSAGE, { currentRevision: profile.paySetupRevision || 0 });
    }
    const plan = planProfileChange(profile, template, {
      inputs: inputsGiven ? body.payInputs : plainInputs(profile.payInputs),
      unknownInputs: inputsGiven ? 'error' : 'drop',
      opening: Object.prototype.hasOwnProperty.call(body, 'openingYtd') ? body.openingYtd : undefined,
      actorId: actor.userId,
      now,
    });
    if (plan.action === 'invalid') throw invalid(plan.errors);
    if (plan.action !== 'unchanged') {
      beforeWrite();
      const result = await PayrollProfile.updateOne(revisionFilter(profile), plan.update, { session });
      if (result.matchedCount !== 1) {
        throw new PaySetupError(409, 'PAY_SETUP_CONFLICT', CHANGED_MESSAGE, { currentRevision: null });
      }
      await recordChanges([changeRecord(profile, { source, action: plan.action, template, diff: plan.diff, actorId: actor.userId })], session, beforeWrite);
    }
    const saved = plan.action === 'unchanged' ? profile : await loadProfile(organizationId, userId, session);
    return { ...serializeEmployee(saved, template), changed: plan.action !== 'unchanged', action: plan.action };
  });
}

function invalid(fieldErrors) {
  return new PaySetupError(400, 'PAY_SETUP_INVALID', 'Some pay setup fields need attention. Fix the highlighted fields and save again.', { fieldErrors });
}

/** DELETE /employees/:userId/template { expectedRevision }: unassign. Inputs are kept for a later reassignment. */
async function unassignEmployee(organizationId, userId, body = {}, actor = {}, { deadline = writeDeadline() } = {}) {
  deadline.kind = deadline.kind || 'unassign';
  const expectedRevision = parseRevision(body.expectedRevision);
  if (expectedRevision === null) {
    throw invalid([{ path: 'expectedRevision', field: 'expectedRevision', code: 'REQUIRED', message: 'expectedRevision is required.' }]);
  }
  return inTransaction(deadline, 'unassign', async (session, beforeWrite) => {
    const profile = await loadProfile(organizationId, userId, session);
    if (!profile) throw new PaySetupError(404, 'EMPLOYEE_NOT_FOUND', 'Employee payroll profile not found.');
    if ((profile.paySetupRevision || 0) !== expectedRevision) {
      throw new PaySetupError(409, 'PAY_SETUP_CONFLICT', CHANGED_MESSAGE, { currentRevision: profile.paySetupRevision || 0 });
    }
    if (!profile.payTemplate?.templateId) return { ...serializeEmployee(profile, null), changed: false, action: 'unchanged' };
    beforeWrite();
    const result = await PayrollProfile.updateOne(revisionFilter(profile), {
      $unset: { payTemplate: '' },
      $set: { paySetupUpdatedAt: new Date(), paySetupUpdatedBy: actor.userId || null },
      $inc: { paySetupRevision: 1 },
    }, { session });
    if (result.matchedCount !== 1) throw new PaySetupError(409, 'PAY_SETUP_CONFLICT', CHANGED_MESSAGE, { currentRevision: null });
    await recordChanges([unassignRecord(profile, 'unassign', actor.userId)], session, beforeWrite);
    return { ...serializeEmployee(await loadProfile(organizationId, userId, session), null), changed: true, action: 'unassign' };
  });
}

// ---------------------------------------------------------------------------
// Bulk assign / unassign (all or nothing)
// ---------------------------------------------------------------------------

function readUserIds(body) {
  const ids = Array.isArray(body?.userIds) ? body.userIds : null;
  if (!ids || ids.length === 0 || !ids.every((id) => typeof id === 'string' && id.trim())) {
    throw invalid([{ path: 'userIds', field: 'userIds', code: 'REQUIRED', message: 'Choose at least one employee.' }]);
  }
  if (ids.length > MAX_BULK_EMPLOYEES) {
    throw invalid([{ path: 'userIds', field: 'userIds', code: 'TOO_MANY', message: `Choose ${MAX_BULK_EMPLOYEES} employees or fewer at a time.` }]);
  }
  return [...new Set(ids.map((id) => id.trim()))];
}

async function loadProfilesFor(organizationId, userIds, session) {
  const profiles = await PayrollProfile.find({ organizationId, userId: { $in: userIds } }).select(PROFILE_FIELDS).session(session).lean();
  const byUserId = new Map(profiles.map((profile) => [profile.userId, profile]));
  const missing = userIds.filter((id) => !byUserId.has(id));
  return { byUserId, missing };
}

/**
 * Apply planned updates. A profile changed under us is a 409; in a
 * transaction nothing is then committed. On a standalone server (local
 * development) the writes before it stay: there is no transaction to undo them.
 */
async function applyUpdates(plans, session, beforeWrite, { source, actorId = null } = {}) {
  const operations = plans.map(({ profile, plan }) => ({ updateOne: { filter: revisionFilter(profile), update: plan.update } }));
  if (operations.length === 0) return;
  beforeWrite();
  const result = await PayrollProfile.bulkWrite(operations, { session, ordered: true });
  if (result.matchedCount !== operations.length) {
    throw new PaySetupError(409, 'PAY_SETUP_CONFLICT', 'Some employees were changed by someone else while this was saving. Reload and try again.');
  }
  // N-13: one history record per changed employee, in the same transaction.
  await recordChanges(plans.map(({ profile, plan, record }) => record || changeRecord(profile, {
    source, action: plan.action, template: plan.template, diff: plan.diff, actorId,
  })), session, beforeWrite);
}

function unassignRecord(profile, source, actorId) {
  return changeRecord(profile, {
    source,
    action: 'unassign',
    diff: [{ field: 'template', label: 'Pay template', before: String(profile.payTemplate.templateId), after: null }],
    actorId,
  });
}

/**
 * POST /bulk-assign { templateId, userIds }: move employees to a template,
 * keeping all their stored inputs (those the template does not have are kept
 * for a later move back). All or nothing: if any employee's inputs do not
 * fit the template, nobody moves.
 */
async function bulkAssign(organizationId, body = {}, actor = {}, { deadline = writeDeadline() } = {}) {
  deadline.kind = deadline.kind || 'assign';
  const userIds = readUserIds(body);
  const templateId = toObjectId(body.templateId);
  if (!templateId) throw invalid([{ path: 'templateId', field: 'templateId', code: 'REQUIRED', message: 'Choose a pay template.' }]);
  await assertTemplateInOrganization(organizationId, templateId, deadline);
  const now = new Date();
  return inTransaction(deadline, 'assign', async (session, beforeWrite) => {
    await touchGuards(organizationId, [templateId], session, 'bulk-assign');
    const template = await PayTemplate.findOne({ _id: { $eq: templateId }, organizationId: { $eq: organizationId } }).session(session).lean();
    if (!template) throw new PaySetupError(404, 'PAY_TEMPLATE_NOT_FOUND', TEMPLATE_NOT_FOUND);
    if (template.status !== 'active') {
      throw new PaySetupError(409, 'PAY_TEMPLATE_ARCHIVED', `“${template.name}” is archived and can’t be given to employees.`);
    }
    const { byUserId, missing } = await loadProfilesFor(organizationId, userIds, session);
    const employees = [];
    const plans = [];
    for (const userId of missing) {
      employees.push({ userId, action: 'invalid', errors: [{ path: 'employee', code: 'EMPLOYEE_NOT_FOUND', message: 'No payroll profile for this employee.' }] });
    }
    for (const userId of userIds) {
      const profile = byUserId.get(userId);
      if (!profile) continue;
      const plan = planProfileChange(profile, template, { inputs: plainInputs(profile.payInputs), unknownInputs: 'drop', actorId: actor.userId, now });
      employees.push({ userId, name: employeeLabel(profile), action: plan.action, errors: plan.errors });
      if (plan.update) plans.push({ profile, plan });
    }
    if (employees.some((employee) => employee.errors.length > 0)) {
      throw new PaySetupError(400, 'PAY_SETUP_BULK_INVALID', 'Some employees can’t be moved to this template yet, so nobody was moved. Fix their pay inputs first.', {
        employees: employees.filter((employee) => employee.errors.length > 0),
      });
    }
    await applyUpdates(plans, session, beforeWrite, { source: 'bulk_assign', actorId: actor.userId });
    return { template: templateSummary(template), summary: countActions(employees), employees };
  });
}

/** POST /bulk-unassign { userIds }. All or nothing. */
async function bulkUnassign(organizationId, body = {}, actor = {}, { deadline = writeDeadline() } = {}) {
  deadline.kind = deadline.kind || 'unassign';
  const userIds = readUserIds(body);
  return inTransaction(deadline, 'unassign', async (session, beforeWrite) => {
    const { byUserId, missing } = await loadProfilesFor(organizationId, userIds, session);
    if (missing.length > 0) {
      throw new PaySetupError(400, 'PAY_SETUP_BULK_INVALID', 'Some employees were not found, so nobody was changed.', {
        employees: missing.map((userId) => ({ userId, errors: [{ code: 'EMPLOYEE_NOT_FOUND', message: 'No payroll profile for this employee.' }] })),
      });
    }
    const now = new Date();
    const employees = [];
    const operations = [];
    for (const userId of userIds) {
      const profile = byUserId.get(userId);
      if (!profile.payTemplate?.templateId) {
        employees.push({ userId, name: employeeLabel(profile), action: 'unchanged', errors: [] });
        continue;
      }
      employees.push({ userId, name: employeeLabel(profile), action: 'unassign', errors: [] });
      operations.push({
        profile,
        plan: { update: { $unset: { payTemplate: '' }, $set: { paySetupUpdatedAt: now, paySetupUpdatedBy: actor.userId || null }, $inc: { paySetupRevision: 1 } } },
        record: unassignRecord(profile, 'bulk_unassign', actor.userId),
      });
    }
    await applyUpdates(operations, session, beforeWrite, { source: 'bulk_unassign', actorId: actor.userId });
    return { summary: countActions(employees), employees };
  });
}

function countActions(rows) {
  const summary = { total: rows.length, assign: 0, update: 0, unchanged: 0, unassign: 0, invalid: 0 };
  for (const row of rows) summary[row.action] = (summary[row.action] || 0) + 1;
  return summary;
}

// ---------------------------------------------------------------------------
// CSV import
// ---------------------------------------------------------------------------

function fileHashOf(text) {
  return crypto.createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
}

function columnForError(error) {
  if (error.input) return error.input;
  if (error.path?.startsWith('openingYtd.')) {
    const field = error.path.split('.')[1];
    return Object.entries(csv.OPENING_COLUMNS).find(([, name]) => name === field)?.[0] || 'opening_ytd';
  }
  if (error.path === 'templateId') return csv.TEMPLATE_COLUMN;
  if (error.path === 'employee') return 'employee_id';
  return error.column || '';
}

function rowError(column, code, message) {
  return { column, code, message };
}

/** The templates a template cell names exactly: by id, else by name (case-insensitive). */
function templatesNamedBy(cell, templates) {
  const text = String(cell || '').trim();
  if (!text) return [];
  const byId = toObjectId(text) ? templates.find((template) => String(template._id) === text.toLowerCase()) : null;
  if (byId) return [byId];
  const wanted = text.toLowerCase();
  return templates.filter((template) => template.name.trim().toLowerCase() === wanted);
}

/**
 * Resolve a row's template: by the template_id column when it is filled in
 * (the downloaded file has it, and an id survives any spreadsheet encoding,
 * review S2), else by the template cell (an id or a name).
 *
 * When both are filled and the template cell names a different template, the
 * row is an error rather than silently following the id (delta review D1):
 * HR who edits the name to move someone must see that the id disagrees. A
 * name that matches nothing (an en dash mangled by Excel) still follows the id.
 * An archived template is resolved either way; planProfileChange decides
 * (N-7: only someone already on it keeps it, delta review N-h).
 */
function resolveTemplateOfRow(values, templates) {
  const idCell = (values[csv.TEMPLATE_ID_COLUMN] || '').trim();
  if (idCell) {
    const found = toObjectId(idCell) ? templates.find((template) => String(template._id) === idCell.toLowerCase()) : null;
    if (!found) return { error: rowError(csv.TEMPLATE_ID_COLUMN, 'UNKNOWN_TEMPLATE', `No pay template has the id “${idCell.slice(0, 40)}”.`) };
    const named = templatesNamedBy(values[csv.TEMPLATE_COLUMN], templates);
    if (named.length > 0 && !named.includes(found)) {
      return {
        error: rowError(csv.TEMPLATE_COLUMN, 'TEMPLATE_MISMATCH', `The template column says “${String(values[csv.TEMPLATE_COLUMN]).trim().slice(0, 80)}” but template_id is “${found.name.slice(0, 80)}”. To move this employee, clear template_id or put the new template’s id in it; to keep them, put back “${found.name.slice(0, 80)}”.`),
      };
    }
    return { template: found };
  }
  return resolveTemplate(values[csv.TEMPLATE_COLUMN], templates);
}

/** Resolve the template named in a cell: by id, or by name among this organization's templates. */
function resolveTemplate(cell, templates) {
  if (!cell) return { error: rowError(csv.TEMPLATE_COLUMN, 'REQUIRED', 'Enter the pay template name.') };
  const byId = toObjectId(cell) ? templates.find((template) => String(template._id) === cell.toLowerCase()) : null;
  if (byId) return { template: byId };
  const wanted = cell.trim().toLowerCase();
  const named = templates.filter((template) => template.name.trim().toLowerCase() === wanted);
  const active = named.filter((template) => template.status === 'active');
  if (active.length === 1) return { template: active[0] };
  if (active.length > 1) {
    return { error: rowError(csv.TEMPLATE_COLUMN, 'AMBIGUOUS_TEMPLATE', `More than one active template is called “${cell.slice(0, 80)}”. Use the template id instead.`) };
  }
  // Only archived templates have this name: resolved like an id (N-h), and
  // planProfileChange lets only someone already on it keep it (N-7).
  if (named.length === 1) return { template: named[0] };
  if (named.length > 1) {
    return { error: rowError(csv.TEMPLATE_COLUMN, 'AMBIGUOUS_TEMPLATE', `More than one archived template is called “${cell.slice(0, 80)}”. Use the template id instead.`) };
  }
  // Excel's "CSV (Comma delimited)" can change characters such as an en dash
  // in the name (QA F5): the template_id column still matches.
  return { error: rowError(csv.TEMPLATE_COLUMN, 'UNKNOWN_TEMPLATE', `No pay template is called “${cell.slice(0, 80)}”. Check the name, or fill the template_id column with the template’s id (the downloaded file has it): a row with a template_id is matched by the id.`) };
}

/** Index profiles by employee ID and email (lower case), keeping duplicates so they can be reported. */
function indexProfiles(profiles) {
  const byEmployeeId = new Map();
  const byEmail = new Map();
  const add = (map, key, profile) => {
    if (!key) return;
    const list = map.get(key) || [];
    list.push(profile);
    map.set(key, list);
  };
  for (const profile of profiles) {
    add(byEmployeeId, String(profile.employeeInfo?.employeeId || '').trim().toLowerCase(), profile);
    add(byEmail, String(profile.employeeInfo?.email || '').trim().toLowerCase(), profile);
  }
  return { byEmployeeId, byEmail };
}

function resolveEmployee(values, index) {
  const employeeId = (values.employee_id || '').trim();
  const email = (values.email || '').trim();
  if (!employeeId && !email) return { error: rowError('employee_id', 'REQUIRED', 'Enter the employee ID or email.') };
  const pick = (list, column, label) => {
    if (!list || list.length === 0) return { error: rowError(column, 'UNKNOWN_EMPLOYEE', `No employee has ${label}.`) };
    if (list.length > 1) return { error: rowError(column, 'AMBIGUOUS_EMPLOYEE', `More than one employee has ${label}.`) };
    return { profile: list[0] };
  };
  // The employee ID decides when it is given; the email must then agree.
  // The email alone is used only when the employee ID cell is blank.
  if (employeeId) {
    const byId = pick(index.byEmployeeId.get(employeeId.toLowerCase()), 'employee_id', `employee ID “${employeeId.slice(0, 60)}”`);
    if (byId.error || !email) return byId;
    if (String(byId.profile.employeeInfo?.email || '').trim().toLowerCase() !== email.toLowerCase()) {
      return { error: rowError('email', 'EMPLOYEE_MISMATCH', 'This email does not belong to the employee with this employee ID.') };
    }
    return byId;
  }
  return pick(index.byEmail.get(email.toLowerCase()), 'email', `the email “${email.slice(0, 120)}”`);
}

const FIXED_COLUMNS = new Set(csv.FIXED_COLUMNS);

/**
 * Plan an import against the database state read with `session`.
 * Blank cells keep the stored value (the downloaded file leaves sensitive
 * values blank, so re-importing it must not erase them). Opening YTD columns:
 * all four blank keeps what is stored; all four filled replaces it.
 */
async function planImport(organizationId, text, { session = null, actorId = null, now = new Date(), touch = null, scope = null } = {}) {
  const file = csv.readImportFile(text);
  // HR of some countries: other countries' templates and people do not exist here.
  const templates = (await PayTemplate.find({ organizationId }).session(session).lean())
    .filter((template) => !scope || scope.templateIds.has(String(template._id)));

  // Header: every column must be known to at least one of this organization's templates.
  const inputKeys = new Set(templates.flatMap((template) => employeeInputDefs(template).map((def) => def.key)));
  const runKeys = new Set(templates.flatMap((template) => (template.inputs || []).filter((def) => def.scope === 'run').map((def) => def.key)));
  const unknownColumns = file.header.filter((column) => !FIXED_COLUMNS.has(column) && !inputKeys.has(column));
  // A misspelt column is a file error. But when a row names a template that
  // does not exist (deleted meanwhile, or another organization's), its columns
  // are unknown for that reason: report the template on those rows instead.
  const everyTemplateKnown = file.rows.every((row) => !resolveTemplateOfRow(row.values, templates).error);
  if (unknownColumns.length > 0 && everyTemplateKnown) {
    const runOnly = unknownColumns.filter((column) => runKeys.has(column));
    throw new csv.CsvFileError('CSV_UNKNOWN_COLUMNS', runOnly.length === unknownColumns.length
      ? `These columns are entered on each payroll run, not on the employee: ${runOnly.join(', ')}. Remove them.`
      : `These columns are not inputs of any pay template: ${unknownColumns.slice(0, 20).join(', ')}. Check the spelling or remove them.`, { columns: unknownColumns });
  }

  // Resolve templates first, so their guards are written before profiles are read (N2).
  const resolved = file.rows.map((row) => ({ row, ...resolveTemplateOfRow(row.values, templates) }));
  if (touch) {
    await touch(resolved.filter((item) => item.template && item.template.status === 'active').map((item) => item.template._id));
  }
  // Read templates again inside the transaction, after the guard writes: a
  // template deleted or archived meanwhile must not be assigned.
  const fresh = touch ? await loadTemplatesById(organizationId, resolved.filter((item) => item.template).map((item) => item.template._id), session) : null;

  const profiles = (await PayrollProfile.find({ organizationId }).select(PROFILE_FIELDS).session(session).lean())
    .filter((profile) => !scope || scope.userIds.has(profile.userId));
  const index = indexProfiles(profiles);
  const seen = new Map();
  const rows = [];
  for (const item of resolved) {
    const { row } = item;
    const errors = row.problems.map((problem) => rowError(problem.column || '', problem.code, problem.message));
    const employee = resolveEmployee(row.values, index);
    let template = item.template || null;
    if (template && fresh) template = fresh.get(String(template._id)) || null;
    if (item.error) errors.push(item.error);
    else if (!template) errors.push(rowError(csv.TEMPLATE_COLUMN, 'UNKNOWN_TEMPLATE', TEMPLATE_NOT_FOUND));
    if (employee.error) errors.push(employee.error);
    const profile = employee.profile || null;
    if (profile) {
      const previous = seen.get(profile.userId);
      if (previous) {
        errors.push(rowError('employee_id', 'DUPLICATE_EMPLOYEE', `This employee is also in row ${previous.row}. Keep one row per employee.`));
        if (!previous.errors.some((error) => error.code === 'DUPLICATE_EMPLOYEE')) {
          previous.errors.push(rowError('employee_id', 'DUPLICATE_EMPLOYEE', `This employee is also in row ${row.row}. Keep one row per employee.`));
          previous.action = 'invalid';
        }
      }
    }
    const result = {
      row: row.row,
      employee: profile ? employeeSummary(profile) : null,
      employeeLabel: profile ? employeeLabel(profile) : (row.values.employee_id || row.values.email || ''),
      template: templateSummary(template),
      action: 'invalid',
      changes: [],
      errors,
    };
    if (profile) seen.set(profile.userId, result);

    if (profile && template) {
      const defs = employeeInputDefs(template);
      const sameTemplate = String(profile.payTemplate?.templateId || '') === String(template._id);
      // Start from what is stored (only keys this template has), then apply non-blank cells.
      const merged = {};
      const stored = plainInputs(profile.payInputs);
      for (const def of defs) if (!isBlank(stored[def.key])) merged[def.key] = stored[def.key];
      for (const column of file.header) {
        if (FIXED_COLUMNS.has(column)) continue;
        const value = row.values[column];
        if (isBlank(value)) continue;
        if (!defs.some((def) => def.key === column)) {
          errors.push(rowError(column, 'NOT_IN_TEMPLATE', `“${column}” is not an input of “${template.name}”. Leave it blank for this employee.`));
          continue;
        }
        merged[column] = value;
      }
      let opening;
      if (file.openingColumns) {
        const raw = Object.fromEntries(Object.entries(csv.OPENING_COLUMNS).map(([column, field]) => [field, row.values[column]]));
        if (!Object.values(raw).every(isBlank)) opening = raw;
      }
      const plan = planProfileChange(profile, template, { inputs: merged, unknownInputs: 'drop', opening, actorId, now });
      errors.push(...plan.errors.map((error) => rowError(columnForError(error), error.code, error.message)));
      if (errors.length === 0) {
        result.action = plan.action;
        result.changes = plan.changes || [];
        result.plan = plan;
        result.profile = profile;
        result.sameTemplate = sameTemplate;
      }
    }
    rows.push(result);
  }
  for (const result of rows) if (result.errors.length > 0) result.action = 'invalid';
  return { rows, summary: countActions(rows), header: file.header };
}

/** A stable fingerprint of what a commit would change, so a commit matches the preview HR confirmed. */
function planHashOf(rows) {
  const content = rows.map((row) => ({
    row: row.row,
    userId: row.employee?.userId || null,
    // An HR edit to this employee since the preview makes the import stale
    // (409, preview again) instead of being overwritten unseen (review N-4).
    revision: row.profile?.paySetupRevision || 0,
    action: row.action,
    templateId: row.template?.id || null,
    version: row.template?.version ?? null,
    // Who and when are left out: they differ between the preview and the commit.
    update: row.plan?.update ? {
      set: { ...row.plan.update.$set, paySetupUpdatedAt: null, paySetupUpdatedBy: null, 'payTemplate.assignedAt': null, 'payTemplate.assignedBy': null },
      unset: row.plan.update.$unset || null,
    } : null,
  }));
  return crypto.createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

function publicRow(row) {
  return {
    row: row.row,
    employee: row.employee,
    employeeLabel: row.employeeLabel,
    template: row.template,
    action: row.action,
    changes: row.changes,
    errors: row.errors,
  };
}

function wrapCsvError(error) {
  if (error instanceof csv.CsvFileError) {
    return new PaySetupError(error.statusCode || 400, error.code, error.message, { ...(error.row ? { row: error.row } : {}), ...(error.columns ? { columns: error.columns } : {}) });
  }
  return error;
}

/** POST /import/preview (text/csv): what the import would do, row by row. Writes nothing. */
async function importPreview(organizationId, text, scope = null) {
  try {
    const plan = await planImport(organizationId, text, { scope });
    return {
      fileHash: fileHashOf(text),
      planHash: planHashOf(plan.rows),
      canCommit: plan.summary.invalid === 0,
      summary: plan.summary,
      rows: plan.rows.map(publicRow),
    };
  } catch (error) {
    throw wrapCsvError(error);
  }
}

/**
 * POST /import/commit (text/csv) ?planHash=: all or nothing, in one
 * transaction that first writes the guard of every template in the file. If
 * any row is invalid, nothing is written. If the plan differs from the
 * previewed one (planHash), nothing is written either (409: preview again).
 * Re-importing the same file changes nothing (every row is "unchanged").
 */
async function importCommit(organizationId, text, { planHash, scope = null } = {}, actor = {}, { deadline = writeDeadline() } = {}) {
  deadline.kind = 'import';
  if (typeof planHash !== 'string' || !/^[a-f0-9]{64}$/.test(planHash)) {
    throw invalid([{ path: 'planHash', field: 'planHash', code: 'REQUIRED', message: 'Preview the file first, then confirm the import.' }]);
  }
  // Fail fast on the file itself, before any write.
  try { csv.readImportFile(text); } catch (error) { throw wrapCsvError(error); }
  const now = new Date();
  return inTransaction(deadline, 'import', async (session, beforeWrite) => {
    let plan;
    try {
      plan = await planImport(organizationId, text, {
        session,
        actorId: actor.userId,
        now,
        scope,
        touch: session ? (ids) => touchGuards(organizationId, ids, session, 'import') : null,
      });
    } catch (error) {
      throw wrapCsvError(error);
    }
    if (plan.summary.invalid > 0) {
      throw new PaySetupError(400, 'PAY_IMPORT_INVALID', `${plan.summary.invalid} ${plan.summary.invalid === 1 ? 'row needs' : 'rows need'} fixing, so nothing was imported.`, {
        summary: plan.summary,
        rows: plan.rows.filter((row) => row.errors.length > 0).map(publicRow),
      });
    }
    if (planHashOf(plan.rows) !== planHash) {
      throw new PaySetupError(409, 'PAY_IMPORT_STALE', 'Employees or templates changed since you previewed this file, so nothing was imported. Preview it again.', { summary: plan.summary });
    }
    await applyUpdates(plan.rows.filter((row) => row.plan?.update).map((row) => ({ profile: row.profile, plan: row.plan })), session, beforeWrite, { source: 'import', actorId: actor.userId });
    return { fileHash: fileHashOf(text), summary: plan.summary, rows: plan.rows.map(publicRow) };
  });
}

/** POST /import/errors (text/csv): the preview's row errors as a spreadsheet-safe CSV. */
async function importErrorReport(organizationId, text, scope = null) {
  try {
    const plan = await planImport(organizationId, text, { scope });
    return csv.errorReportCsv(plan.rows.filter((row) => row.errors.length > 0));
  } catch (error) {
    if (error instanceof csv.CsvFileError) {
      // A file-level problem is the whole report.
      return csv.errorReportCsv([{ row: error.row || 1, employeeLabel: '', errors: [{ column: '', message: error.message }] }]);
    }
    throw error;
  }
}

/**
 * GET /import/template.csv?templateId=&employees=all|unassigned|assigned|none
 * The filter runs in the query, before the row limit (review S6). When more
 * employees match than one import file may hold, the first maxRows (by name)
 * are written and `capped` is true, so the client can say so.
 */
async function importTemplateFile(organizationId, { templateId, employees = 'all', scope = null } = {}) {
  const id = toObjectId(templateId);
  const template = id ? await PayTemplate.findOne({ _id: id, organizationId }).lean() : null;
  if (!template) throw new PaySetupError(404, 'PAY_TEMPLATE_NOT_FOUND', 'Pay template not found.');
  let rows = [];
  let capped = false;
  if (employees !== 'none') {
    const filter = { organizationId, status: { $ne: 'terminated' }, ...(scope ? { userId: { $in: [...scope.userIds] } } : {}) };
    if (employees === 'unassigned') filter['payTemplate.templateId'] = { $exists: false };
    if (employees === 'assigned') filter['payTemplate.templateId'] = template._id;
    const profiles = await PayrollProfile.find(filter).select(PROFILE_FIELDS)
      .sort({ 'employeeInfo.name': 1, _id: 1 }).limit(csv.LIMITS.maxRows + 1).lean();
    capped = profiles.length > csv.LIMITS.maxRows;
    rows = profiles.slice(0, csv.LIMITS.maxRows)
      .map((profile) => ({
        employeeId: profile.employeeInfo?.employeeId || '',
        email: profile.employeeInfo?.email || '',
        name: profile.employeeInfo?.name || '',
        templateId: profile.payTemplate?.templateId,
        payInputs: plainInputs(profile.payInputs),
        openingYtd: plainOpening(profile.openingYtd),
      }));
  }
  const safeName = template.name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'pay-template';
  return { filename: `pay-setup-${safeName}.csv`, content: csv.templateCsv(template, rows), capped };
}

// ---------------------------------------------------------------------------
// Preview for one employee
// ---------------------------------------------------------------------------

/**
 * POST /employees/:userId/preview { period?, runInputs?, templateId?, payInputs?, openingYtd? }
 * Runs the engine on the stored setup, or on unsaved form values when given.
 * Never writes. Default period: the first month of the current tax year.
 * Payslips from earlier runs (ytd) arrive with phase 4.
 */
async function previewEmployee(organizationId, userId, body = {}) {
  const profile = await loadProfile(organizationId, userId);
  if (!profile) throw new PaySetupError(404, 'EMPLOYEE_NOT_FOUND', 'Employee payroll profile not found.');
  const templateId = toObjectId(body.templateId) || profile.payTemplate?.templateId || null;
  const template = templateId ? await PayTemplate.findOne({ _id: { $eq: templateId }, organizationId: { $eq: organizationId } }).lean() : null;
  if (!template) throw new PaySetupError(400, 'PAY_TEMPLATE_REQUIRED', 'Choose a pay template to preview.');
  const byMonth = (template.payFrequency || 'monthly') === 'monthly' && payPeriods.startDayOf(template.taxYear) === 1;
  let period;
  if (body.period && typeof body.period === 'object') {
    period = { year: Number(body.period.year), month: Number(body.period.month), ...(body.period.paymentDate ? { paymentDate: body.period.paymentDate } : {}) };
    if (!byMonth) period = previewPeriod(template, period);
  } else period = byMonth ? { year: new Date().getUTCFullYear(), month: payPeriods.startMonthOf(template.taxYear) } : previewPeriod(template);
  // The form's values go through the same checks as save (QA F2, F3): one
  // parser for amounts ("1,200,000.00" is fine, 3 decimals or -5 are not),
  // and messages that name the field by its label.
  let employeeInputs = templateInputs(template, plainInputs(profile.payInputs));
  let openingYtd = plainOpening(profile.openingYtd) || undefined;
  const errors = [];
  if (body.payInputs !== undefined) {
    const checked = validatePayInputs(template, body.payInputs, { unknown: 'drop' });
    errors.push(...checked.errors);
    employeeInputs = checked.values;
  }
  if (Object.prototype.hasOwnProperty.call(body, 'openingYtd')) {
    const checked = validateOpeningYtd(body.openingYtd, { payFrequency: template.payFrequency });
    errors.push(...checked.errors);
    openingYtd = checked.value || undefined;
  }
  if (errors.length > 0) {
    return { template: templateSummary(template), period, valid: false, lines: [], totals: null, warnings: [], errors };
  }
  const result = calculate({
    template,
    employeeInputs,
    runInputs: body.runInputs && typeof body.runInputs === 'object' ? body.runInputs : {},
    openingYtd,
    employment: profile.employeeInfo?.dateOfJoining ? { startDate: profile.employeeInfo.dateOfJoining } : undefined,
    period,
  });
  return { template: templateSummary(template), period, ...serializeCalculation(result) };
}

module.exports = {
  listEmployees,
  getEmployee,
  saveEmployee,
  unassignEmployee,
  bulkAssign,
  bulkUnassign,
  importPreview,
  importCommit,
  importErrorReport,
  importTemplateFile,
  previewEmployee,
  employeeHistory,
  PaySetupError,
  MAX_BULK_EMPLOYEES,
  _internal: {
    planImport, planHashOf, fileHashOf, assignmentStatus, inTransaction, unavailable,
    // Shared with PayRunService (SS-16 phase 4): one write contract.
    readBefore, isUnavailable, writeDeadline, toObjectId, touchGuards, templateInputs, plainInputs, plainOpening,
    // Shared with PayrollMigrationService (SS-16 phase 6): the same assignment rules and history.
    planProfileChange, applyUpdates, changeRecord, unassignRecord, revisionFilter, PROFILE_FIELDS,
  },
};

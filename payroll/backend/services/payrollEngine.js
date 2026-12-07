'use strict';

/**
 * Which payroll engine an organization is on (SS-16 phase 6, spec section 11),
 * and the guards that keep legacy run writes away once it is on templates.
 *
 * resolveEngine(organizationId):
 * - the PayrollEngineSetting document, when there is one;
 * - otherwise the default rule (services/payrollEngineRule.js): 'legacy' when
 *   the organization has legacy payroll, else 'templates'.
 *
 * Guards:
 * - requireLegacyEngine: Express guard for legacy run writes. Reads the
 *   organization exactly as the payroll routes do (getUserInfo), and refuses
 *   when there is none.
 * - createLegacyRun: the insert of a new legacy run, made conditional on the
 *   engine inside its own write. On a replica set the insert and an increment
 *   of the setting document's `legacyWriteSeq` (filter engine 'legacy') commit
 *   together, so a switch committing at the same moment write-conflicts with
 *   it: either the run exists before the switch reads (and blocks it as an
 *   unfinished run), or the run is refused. Without transactions the run is
 *   checked again after the insert and cancelled if the switch won.
 * - legacyProfileScope: which profiles a legacy run pays. While the
 *   organization is on legacy that includes employees the migration put on a
 *   migrated template (apply changes nothing about legacy runs until the
 *   switch); employees HR put on any other template are paid by template
 *   runs only (phase 4, review D2).
 */

const PayrollEngineSetting = require('../models/PayrollEngineSetting');
const PayrollRun = require('../models/PayrollRun');
const PayrollProfile = require('../models/PayrollProfile');
const PayTemplate = require('../models/PayTemplate');
const { legacyRunFilter, legacyProfileFilter, engineFrom } = require('./payrollEngineRule');

const TEMPLATES_MESSAGE = 'This organisation now runs payroll on Pay templates. Salary-profile payroll runs are kept for history and can no longer be started, calculated, approved, paid or retracted.';
const NO_ORGANIZATION_MESSAGE = 'Choose an organization first.';

class PayrollEngineError extends Error {
  constructor(statusCode, code, message, extra = {}) {
    super(message);
    this.name = 'PayrollEngineError';
    this.statusCode = statusCode;
    this.code = code;
    Object.assign(this, extra);
  }
}

const templatesError = () => new PayrollEngineError(409, 'PAYROLL_ENGINE_TEMPLATES', TEMPLATES_MESSAGE);
const noOrganizationError = () => new PayrollEngineError(403, 'ORGANIZATION_REQUIRED', NO_ORGANIZATION_MESSAGE);

/** The default for an organization with no setting document (payrollEngineRule.js). */
async function defaultEngine(organizationId, session = null) {
  const hasLegacyRun = Boolean(await PayrollRun.exists(legacyRunFilter(organizationId)).session(session));
  const hasLegacyProfile = hasLegacyRun ? false : Boolean(await PayrollProfile.exists(legacyProfileFilter(organizationId)).session(session));
  return engineFrom({ hasLegacyRun, hasLegacyProfile });
}

/** { engine, setting } for the organization. `setting` is the lean document or null. */
async function resolveEngine(organizationId, { session = null } = {}) {
  if (!organizationId) throw noOrganizationError();
  const setting = await PayrollEngineSetting.findOne({ organizationId }).session(session).lean();
  if (setting) return { engine: setting.engine, setting };
  return { engine: await defaultEngine(organizationId, session), setting: null };
}

/** Throws 409 PAYROLL_ENGINE_TEMPLATES when the organization is on templates (403 with no organization). */
async function assertLegacyEngine(organizationId, { session = null } = {}) {
  const { engine } = await resolveEngine(organizationId, { session });
  if (engine === 'templates') throw templatesError();
}

/** The organization the payroll routes act on (routes/payroll.js getUserInfo, routes/payrollCycles.js actor). */
function organizationOf(req) {
  return req.currentOrganization?.id || req.session?.currentOrganizationId || null;
}

function sendEngineError(res, error) {
  if (error instanceof PayrollEngineError) {
    return res.status(error.statusCode).json({ success: false, error: error.message, code: error.code });
  }
  console.error('[payroll-engine] could not read the engine setting', error?.message || error);
  return res.status(503).json({ success: false, error: 'Payroll could not check which engine this organisation uses. Try again in a moment.', code: 'PAYROLL_ENGINE_UNAVAILABLE' });
}

/**
 * Express guard for legacy run writes (create, calculate, submit, approve,
 * finalize, pay). Mount it after the role check and after refuseTemplateRun,
 * so a template run id still answers PAY_RUN_TEMPLATE_ENGINE as before.
 */
async function requireLegacyEngine(req, res, next) {
  try {
    await assertLegacyEngine(organizationOf(req));
    return next();
  } catch (error) {
    return sendEngineError(res, error);
  }
}

/**
 * Express guard: 404 when `req.params.id` is not one of this organization's
 * records of `Model`. Put before requireLegacyEngine, so a made-up id answers
 * 404 rather than the engine's 409 (QA ph6 N4).
 */
function requireOwnRecord(Model, notFound) {
  return async (req, res, next) => {
    try {
      const organizationId = organizationOf(req);
      const found = organizationId && /^[a-f0-9]{24}$/i.test(String(req.params.id))
        ? await Model.exists({ _id: req.params.id, organizationId })
        : null;
      if (!found) return res.status(404).json({ error: notFound });
      return next();
    } catch (error) {
      return sendEngineError(res, error);
    }
  };
}

/**
 * Express guard for retracting a legacy run. Before the switch a retraction
 * is always allowed. After it, only a run that is still unfinished may be
 * retracted (normally there is none: the switch refuses while one exists);
 * finished history stays as it is (review S4).
 */
function requireRetractableAfterSwitch(Model, inFlightStatuses) {
  return async (req, res, next) => {
    try {
      const organizationId = organizationOf(req);
      const { engine } = await resolveEngine(organizationId);
      if (engine !== 'templates') return next();
      const found = /^[a-f0-9]{24}$/i.test(String(req.params.id))
        ? await Model.findOne({ _id: req.params.id, organizationId }).select('status').lean()
        : null;
      if (!found || inFlightStatuses.includes(found.status)) return next();
      return res.status(409).json({
        success: false,
        error: 'This organisation now runs payroll on Pay templates. Finished salary-profile payroll is kept as history and cannot be retracted.',
        code: 'PAYROLL_ENGINE_TEMPLATES',
      });
    } catch (error) {
      return sendEngineError(res, error);
    }
  };
}

/** In the caller's transaction: refuse when the organization is on templates, and mark the setting document written. */
async function claimLegacyWrite(organizationId, session) {
  const bumped = await PayrollEngineSetting.updateOne({ organizationId, engine: 'legacy' }, { $inc: { legacyWriteSeq: 1 } }, { session });
  if (bumped.matchedCount === 1) return;
  if (await PayrollEngineSetting.exists({ organizationId }).session(session)) throw templatesError();
  if (await defaultEngine(organizationId, session) === 'templates') throw templatesError();
  // No setting document yet: make it, on legacy (what the default rule just said).
  await PayrollEngineSetting.updateOne(
    { organizationId },
    { $setOnInsert: { organizationId, engine: 'legacy', revision: 0 }, $inc: { legacyWriteSeq: 1 } },
    { session, upsert: true },
  );
}

/**
 * Insert a new legacy run (or cycle) only while the organization is on
 * legacy, in the same write as the engine check (see the header).
 * `persist(session)` inserts the document (with the session when there is
 * one) and returns it. It may run more than once: withTransaction retries the
 * whole callback after a transient error, so it must insert afresh each time
 * (Model.create([doc], { session }), not doc.save(); delta review NN3).
 * Without transactions (local development only) the check-insert-recheck
 * fallback leaves a small window (delta review NN2, a known limitation);
 * `cancel(created)` undoes the insert when the switch won.
 */
async function createLegacyRun(organizationId, persist, { cancel = cancelRun(organizationId) } = {}) {
  if (!organizationId) throw noOrganizationError();
  if (await PayTemplate.supportsTransactions(PayrollEngineSetting.db)) {
    const session = await PayrollEngineSetting.db.startSession();
    try {
      let created = null;
      await session.withTransaction(async () => {
        await claimLegacyWrite(organizationId, session);
        created = await persist(session);
      });
      return created;
    } finally {
      await session.endSession();
    }
  }
  await assertLegacyEngine(organizationId);
  const created = await persist(null);
  const { engine } = await resolveEngine(organizationId);
  if (engine === 'templates') {
    // The switch won the race: this run must not survive it.
    if (created?._id) await cancel(created);
    throw templatesError();
  }
  return created;
}

function cancelRun(organizationId) {
  return (created) => PayrollRun.updateOne({ _id: created._id, organizationId, status: { $in: ['draft', 'calculating'] } }, { $set: { status: 'cancelled' } });
}

/**
 * persist() for createLegacyRun from an unsaved PayrollRun document: inserts
 * a fresh copy on every attempt, so a transaction retry is safe (NN3), then
 * hydrates the document as saved so later run.save() calls update it.
 */
function insertRun(run) {
  return async (session) => {
    const [created] = session
      ? await PayrollRun.create([run.toObject({ depopulate: true })], { session })
      : [await PayrollRun.create(run.toObject({ depopulate: true }))];
    // Hydrate the caller's document as the stored one (not new, nothing modified).
    run.init(created.toObject({ depopulate: true }));
    return created;
  };
}

/** Ids of the organization's migrated templates (made by the migration, any attempt). */
async function migratedTemplateIds(organizationId, session = null) {
  return PayTemplate.find({ organizationId, migrationSourceKey: { $exists: true, $ne: null } }).distinct('_id').session(session);
}

/**
 * The profile filter clause for a legacy run: employees with no template,
 * plus, while the organization is on legacy, those on a migrated template.
 */
async function legacyProfileScope(organizationId, session = null) {
  const migrated = await migratedTemplateIds(organizationId, session);
  const clauses = [{ 'payTemplate.templateId': null }];
  if (migrated.length > 0) clauses.push({ 'payTemplate.templateId': { $in: migrated } });
  return { $or: clauses };
}

// The salary-profile fields legacy payroll pays from (delta review N-4).
const LEGACY_PAY_PATHS = ['basicSalary', 'currency', 'payFrequency', 'compensationBasis', 'workTerms', 'allowances', 'benefits', 'benefitItems', 'recurringDeductions', 'taxConfig', 'statutoryContributions'];
// Bookkeeping inside those fields that pays nothing.
const NOT_PAY_KEYS = new Set(['_id', 'id', 'createdAt', 'updatedAt', 'taxValidation', 'withholdingReviewedBy', 'withholdingReviewedByName', 'withholdingReviewedAt']);

function payComparable(value) {
  if (value === undefined || value === null || value === '') return null;
  if (value instanceof Date) return value.toISOString();
  if (value?._bsontype === 'ObjectId' || value?._bsontype === 'Decimal128') return String(value);
  if (Array.isArray(value)) return value.length === 0 ? null : value.map(payComparable);
  if (typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (NOT_PAY_KEYS.has(key)) continue;
      const item = payComparable(value[key]);
      if (item !== null) out[key] = item;
    }
    return Object.keys(out).length === 0 ? null : out;
  }
  return value;
}

/** What a salary profile pays from, comparable before and after an edit (ids and validation metadata left out). */
function legacyPayFingerprint(profile) {
  const plain = typeof profile?.toObject === 'function' ? profile.toObject({ depopulate: true }) : (profile || {});
  return JSON.stringify(LEGACY_PAY_PATHS.map((path) => payComparable(plain[path])));
}

module.exports = {
  legacyPayFingerprint,
  resolveEngine,
  defaultEngine,
  assertLegacyEngine,
  requireLegacyEngine,
  requireRetractableAfterSwitch,
  requireOwnRecord,
  createLegacyRun,
  insertRun,
  legacyProfileScope,
  migratedTemplateIds,
  organizationOf,
  PayrollEngineError,
  TEMPLATES_MESSAGE,
};

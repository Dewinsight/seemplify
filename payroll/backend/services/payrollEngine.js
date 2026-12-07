'use strict';

/**
 * Which payroll engine an organization is on (SS-16 phase 6, spec section 11),
 * and the guard that keeps legacy run writes away once it is on templates.
 *
 * resolveEngine(organizationId):
 * - the PayrollEngineSetting document, when there is one;
 * - otherwise 'legacy' when the organization has legacy payroll: a
 *   salary-profile run, or an active profile with a basic salary and no pay
 *   template. Anything else is a new organization: 'templates'.
 *
 * Only reads. Nothing here creates the setting document: the migration does,
 * at its first step, with the same answer.
 */

const PayrollEngineSetting = require('../models/PayrollEngineSetting');
const PayrollRun = require('../models/PayrollRun');
const PayrollProfile = require('../models/PayrollProfile');

const TEMPLATES_MESSAGE = 'This organisation now runs payroll on Pay templates. Salary-profile payroll runs are kept for history and can no longer be started, calculated, approved or paid.';

class PayrollEngineError extends Error {
  constructor(statusCode, code, message, extra = {}) {
    super(message);
    this.name = 'PayrollEngineError';
    this.statusCode = statusCode;
    this.code = code;
    Object.assign(this, extra);
  }
}

/** The default for an organization with no setting document (see the header). */
async function defaultEngine(organizationId, session = null) {
  const legacyRun = await PayrollRun.exists({ organizationId, engine: { $ne: 'templates' } }).session(session);
  if (legacyRun) return 'legacy';
  const legacyProfile = await PayrollProfile.exists({
    organizationId,
    basicSalary: { $gt: 0 },
    status: { $ne: 'terminated' },
    $or: [{ 'payTemplate.templateId': null }, { 'payTemplate.templateId': { $exists: false } }],
  }).session(session);
  return legacyProfile ? 'legacy' : 'templates';
}

/** { engine, setting } for the organization. `setting` is the lean document or null. */
async function resolveEngine(organizationId, { session = null } = {}) {
  if (!organizationId) return { engine: 'legacy', setting: null };
  const setting = await PayrollEngineSetting.findOne({ organizationId }).session(session).lean();
  if (setting) return { engine: setting.engine, setting };
  return { engine: await defaultEngine(organizationId, session), setting: null };
}

/** Throws 409 PAYROLL_ENGINE_TEMPLATES when the organization is on templates. */
async function assertLegacyEngine(organizationId) {
  const { engine } = await resolveEngine(organizationId);
  if (engine === 'templates') throw new PayrollEngineError(409, 'PAYROLL_ENGINE_TEMPLATES', TEMPLATES_MESSAGE);
}

function organizationOf(req) {
  return req.currentOrganization?.id || req.session?.currentOrganizationId
    || req.session?.user?.currentOrganization?.id || null;
}

/**
 * Express guard for legacy run writes (create, calculate, submit, approve,
 * finalize, pay). Mount it after the role check and after refuseTemplateRun,
 * so a template run id still answers PAY_RUN_TEMPLATE_ENGINE as before.
 * Retractions and rejections stay open: they only undo.
 */
async function requireLegacyEngine(req, res, next) {
  try {
    await assertLegacyEngine(organizationOf(req));
    return next();
  } catch (error) {
    if (error instanceof PayrollEngineError) {
      return res.status(error.statusCode).json({ success: false, error: error.message, code: error.code });
    }
    console.error('[payroll-engine] could not read the engine setting', error?.message || error);
    return res.status(503).json({ success: false, error: 'Payroll could not check which engine this organisation uses. Try again in a moment.', code: 'PAYROLL_ENGINE_UNAVAILABLE' });
  }
}

module.exports = {
  resolveEngine,
  defaultEngine,
  assertLegacyEngine,
  requireLegacyEngine,
  PayrollEngineError,
  TEMPLATES_MESSAGE,
};

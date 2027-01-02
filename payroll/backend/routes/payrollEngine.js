const express = require('express');
const { requireAuth } = require('../middleware/rbac');
const { describeActor } = require('../services/payRunAccess');
const migrationService = require('../services/PayrollMigrationService');

/**
 * Payroll engine and the move to Pay Templates (SS-16 phase 6, build spec
 * sections 11 and 12). Mounted at /api/payroll/engine.
 *
 * Who may do what (Identity is the authority, AGENTS.md):
 * - GET /: which engine the organization is on, and the migration's state.
 *   HR (owner, admin, hr_manager, or central admin:settings), so the legacy
 *   screens can say when they are retired.
 * - every step (dry run, apply, reconcile, abort) and the switch: the
 *   organization owner, who must also be an HR administrator of payroll.
 *   Finance approvers never reach them (they write pay setup).
 *
 * Writes run under the pay template write deadline (server.js mounts
 * middleware/payTemplateWriteDeadline.js on this path).
 */
const router = express.Router();

router.use(requireAuth);

router.use((req, res, next) => {
  const actor = describeActor(req);
  req.engineActor = { ...actor, isOwner: actor.isHRAdmin && !actor.countries && actor.orgRole === 'owner' };
  if (!actor.organizationId) {
    return res.status(403).json({ error: 'Choose an organization first.', code: 'ORGANIZATION_REQUIRED' });
  }
  // The report shows pay amounts: never cached by the browser or a proxy.
  res.set('Cache-Control', 'no-store');
  return next();
});

function hr(req, res, next) {
  // The migration covers every country, so it is not for HR of some countries.
  if (req.engineActor.isHRAdmin && !req.engineActor.countries) return next();
  return res.status(403).json({ success: false, error: 'HR Admin access required', code: 'HR_ADMIN_REQUIRED' });
}

function owner(req, res, next) {
  if (req.engineActor.isOwner) return next();
  return res.status(403).json({ success: false, error: 'Only the organisation owner can migrate payroll or switch its engine.', code: 'ORGANIZATION_OWNER_REQUIRED' });
}

function respondError(res, error) {
  if (res.headersSent) return undefined;
  const status = error?.statusCode && error.statusCode >= 400 && error.statusCode < 600 ? error.statusCode : 500;
  // These 503s carry a message meant for the owner (delta review N-b): no detail of the server inside.
  const ownerFacing = ['PAY_TEMPLATE_UNAVAILABLE', 'PAYROLL_MIGRATION_KEY_MISSING', 'PAYROLL_MIGRATION_KEY_INVALID'].includes(error?.code);
  if (status >= 500 && error?.code !== 'PAY_TEMPLATE_UNAVAILABLE') console.error('[payroll-engine]', error);
  const safe = status < 500 || (status === 503 && ownerFacing);
  const { fieldErrors, blockers, runs, currentRevision, runningStep } = error || {};
  return res.status(status).json({
    success: false,
    error: safe ? error.message : 'Payroll migration request failed.',
    code: error?.code || 'PAYROLL_MIGRATION_ERROR',
    ...(fieldErrors ? { fieldErrors } : {}),
    ...(blockers ? { blockers } : {}),
    ...(runs ? { runs } : {}),
    ...(currentRevision !== undefined ? { currentRevision } : {}),
    ...(runningStep !== undefined ? { runningStep } : {}),
  });
}

const deadlineOf = (req) => (req.payTemplateWriteDeadline ? { deadline: req.payTemplateWriteDeadline } : {});

router.get('/', hr, async (req, res) => {
  try {
    return res.json(await migrationService.status(req.engineActor.organizationId, req.engineActor));
  } catch (error) {
    return respondError(res, error);
  }
});

router.post('/migration/dry-run', owner, async (req, res) => {
  try {
    const report = await migrationService.dryRun(req.engineActor.organizationId, req.engineActor, deadlineOf(req));
    return res.json({ report });
  } catch (error) {
    return respondError(res, error);
  }
});

router.post('/migration/apply', owner, async (req, res) => {
  try {
    const result = await migrationService.apply(req.engineActor.organizationId, req.engineActor, { ...deadlineOf(req), limit: req.body?.limit });
    return res.json({ result });
  } catch (error) {
    return respondError(res, error);
  }
});

router.post('/migration/reconcile', owner, async (req, res) => {
  try {
    const reconciliation = await migrationService.reconcile(req.engineActor.organizationId, req.engineActor, deadlineOf(req));
    return res.json({ reconciliation });
  } catch (error) {
    return respondError(res, error);
  }
});

router.post('/migration/abort', owner, async (req, res) => {
  try {
    const result = await migrationService.abort(req.engineActor.organizationId, req.engineActor, deadlineOf(req));
    return res.json({ result });
  } catch (error) {
    return respondError(res, error);
  }
});

router.post('/switch', owner, async (req, res) => {
  try {
    const result = await migrationService.switchEngine(req.engineActor.organizationId, req.engineActor, req.body || {}, deadlineOf(req));
    return res.json({ result });
  } catch (error) {
    return respondError(res, error);
  }
});

module.exports = router;

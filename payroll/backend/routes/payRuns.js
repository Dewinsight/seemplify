const express = require('express');
const { requireAuth } = require('../middleware/rbac');
const { describeActor } = require('../services/payRunAccess');
const payRunService = require('../services/PayRunService');
const policyService = require('../services/PayRunApprovalPolicyService');
const paySetupService = require('../services/PaySetupService');

/**
 * Pay template runs API (SS-16 phase 4). Mounted at /api/payroll/pay-runs.
 *
 * Who may do what (build spec section 8; Identity is the authority):
 * - read runs and the grid: HR (owner, admin, hr_manager, or central
 *   admin:settings) or anyone holding both payrollrun:view and
 *   payslip:view:all (the "Payroll finance approver" preset). A line manager's
 *   payrollrun:view alone is not enough: the grid shows everyone's pay.
 * - create, calculate, edit run inputs, exclude, submit, cancel: HR only.
 * - approve / reject: payrollrun:approve, then the run's current approval
 *   level must name one of the actor's roles (PayRunService.decisionFor).
 * - retract an approved run: organization owner or admin (as the legacy run).
 * - approval settings: read by HR, changed by an owner or admin only.
 *
 * Writes run under the write deadline started in server.js
 * (middleware/payTemplateWriteDeadline.js is mounted on this path too).
 */
const router = express.Router();

router.use(requireAuth);

router.use((req, res, next) => {
  req.payRunActor = describeActor(req);
  if (!req.payRunActor.organizationId) {
    return res.status(403).json({ error: 'Choose an organization first.', code: 'ORGANIZATION_REQUIRED' });
  }
  // Runs carry everyone's pay: never cached by the browser or a proxy.
  res.set('Cache-Control', 'no-store');
  return next();
});

const DENIED = {
  view: { error: 'You do not have access to payroll runs.', code: 'PAY_RUN_VIEW_REQUIRED' },
  hr: { error: 'HR Admin access required', code: 'HR_ADMIN_REQUIRED' },
  approve: { error: 'You do not have permission to approve payroll runs.', code: 'PAY_RUN_APPROVER_REQUIRED' },
  admin: { error: 'Organization owner or admin access is required.', code: 'ORGANIZATION_ADMIN_REQUIRED' },
};

function allow(check, denial) {
  return (req, res, next) => (check(req.payRunActor) ? next() : res.status(403).json({ success: false, ...DENIED[denial] }));
}
const viewer = allow((actor) => actor.canView, 'view');
const hr = allow((actor) => actor.isHRAdmin, 'hr');
const approver = allow((actor) => actor.canView && actor.canApprove, 'approve');
const orgAdmin = allow((actor) => actor.isOrganizationAdmin, 'admin');

function respondError(res, error) {
  if (res.headersSent) return undefined;
  const status = error?.statusCode && error.statusCode >= 400 && error.statusCode < 600 ? error.statusCode : 500;
  if (status >= 500 && error?.code !== 'PAY_TEMPLATE_UNAVAILABLE') console.error('[pay-runs]', error);
  const safe = status < 500 || (status === 503 && error?.code === 'PAY_TEMPLATE_UNAVAILABLE');
  const { fieldErrors, employees, templates, currentRevision, runId } = error || {};
  return res.status(status).json({
    error: safe ? error.message : 'Payroll run request failed.',
    code: error?.code || 'PAY_RUN_ERROR',
    ...(fieldErrors ? { fieldErrors } : {}),
    ...(employees ? { employees } : {}),
    ...(templates ? { templates } : {}),
    ...(currentRevision !== undefined ? { currentRevision } : {}),
    ...(error?.status && status === 409 ? { status: error.status } : {}),
    ...(runId !== undefined ? { runId } : {}),
  });
}

function handle(handler) {
  return async (req, res) => {
    try {
      return await handler(req, res, req.payRunActor);
    } catch (error) {
      return respondError(res, error);
    }
  };
}

function writeOptions(req) {
  return req.payTemplateWriteDeadline ? { deadline: req.payTemplateWriteDeadline } : {};
}

/** The pay run write helper for the policy service: the same deadline and transaction contract. */
function policyWriter(req) {
  const { inTransaction, writeDeadline } = paySetupService._internal;
  const deadline = req.payTemplateWriteDeadline || writeDeadline();
  deadline.kind = 'payRunPolicy';
  return (work) => inTransaction(deadline, 'payRunPolicy', work);
}

// --- approval settings -------------------------------------------------------

router.get('/approval-policy', hr, handle(async (_req, res, actor) => {
  res.json({
    policy: await policyService.getPolicy(actor.organizationId),
    presets: Object.values(policyService.PRESETS),
    roles: Object.entries(policyService.ROLE_LABELS).map(([value, label]) => ({ value, label })),
    canEdit: actor.isOrganizationAdmin,
  });
}));

router.put('/approval-policy', hr, orgAdmin, handle(async (req, res, actor) => {
  res.json({ policy: await policyService.savePolicy(actor.organizationId, req.body || {}, actor, policyWriter(req)) });
}));

// --- runs ----------------------------------------------------------------------

router.get('/', viewer, handle(async (req, res, actor) => {
  res.json({ runs: await payRunService.listRuns(actor.organizationId, actor, { status: req.query.status || null, limit: req.query.limit }) });
}));

router.post('/', hr, handle(async (req, res, actor) => {
  res.status(201).json(await payRunService.createRun(actor.organizationId, req.body || {}, actor, writeOptions(req)));
}));

router.get('/:id', viewer, handle(async (req, res, actor) => {
  res.json(await payRunService.getRun(actor.organizationId, req.params.id, actor));
}));

router.post('/:id/calculate', hr, handle(async (req, res, actor) => {
  res.json(await payRunService.calculateRun(actor.organizationId, req.params.id, req.body || {}, actor, writeOptions(req)));
}));

router.post('/:id/submit', hr, handle(async (req, res, actor) => {
  res.json(await payRunService.submitRun(actor.organizationId, req.params.id, req.body || {}, actor, writeOptions(req)));
}));

router.post('/:id/approve', approver, handle(async (req, res, actor) => {
  res.json(await payRunService.approveRun(actor.organizationId, req.params.id, req.body || {}, actor, writeOptions(req)));
}));

router.post('/:id/reject', approver, handle(async (req, res, actor) => {
  res.json(await payRunService.rejectRun(actor.organizationId, req.params.id, req.body || {}, actor, writeOptions(req)));
}));

router.post('/:id/cancel', hr, handle(async (req, res, actor) => {
  res.json(await payRunService.cancelRun(actor.organizationId, req.params.id, req.body || {}, actor, writeOptions(req)));
}));

router.post('/:id/retract', hr, orgAdmin, handle(async (req, res, actor) => {
  res.json(await payRunService.retractRun(actor.organizationId, req.params.id, req.body || {}, actor));
}));

module.exports = router;

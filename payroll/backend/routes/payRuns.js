const express = require('express');
const { requireAuth } = require('../middleware/rbac');
const { describeActor } = require('../services/payRunAccess');
const payRunService = require('../services/PayRunService');
const policyService = require('../services/PayRunApprovalPolicyService');
const paySetupService = require('../services/PaySetupService');
const outputService = require('../services/PayRunOutputService');
const payScope = require('../services/payCountryScope');
const planAllowance = require('../services/planAllowance');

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
 * - phase 5 outputs of an approved run (spec 7.2-7.5, 8):
 *   - download the bank file, remittance schedules, register and payslips:
 *     viewers with report:export (HR, and the finance approver preset). The
 *     bank file logs the export on the run; that is a status write, not pay;
 *   - mark paid: payrollrun:execute (HR) or the run's final approval level
 *     (checked per run in PayRunOutputService.markPaid);
 *   - email payslips: HR only;
 *   - output settings (narration prefix, default layout): read by HR,
 *     changed by an owner or admin.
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
  download: { error: 'You do not have permission to download payroll files.', code: 'PAY_RUN_EXPORT_REQUIRED' },
  admin: { error: 'Organization owner or admin access is required.', code: 'ORGANIZATION_ADMIN_REQUIRED' },
};

function allow(check, denial) {
  return (req, res, next) => (check(req.payRunActor) ? next() : res.status(403).json({ success: false, ...DENIED[denial] }));
}
const viewer = allow((actor) => actor.canView, 'view');
const hr = allow((actor) => actor.isHRAdmin, 'hr');
const approver = allow((actor) => actor.canView && actor.canApprove, 'approve');
const orgAdmin = allow((actor) => actor.isOrganizationAdmin, 'admin');
// Settings: an admin changes them without seeing anyone's pay.
const configurer = allow((actor) => actor.canConfigure, 'admin');
const settingsReader = allow((actor) => actor.canView || actor.canConfigure, 'view');
const downloader = allow((actor) => actor.canView && actor.canExport, 'download');

function respondError(res, error) {
  if (res.headersSent) return undefined;
  const status = error?.statusCode && error.statusCode >= 400 && error.statusCode < 600 ? error.statusCode : 500;
  if (status >= 500 && error?.code !== 'PAY_TEMPLATE_UNAVAILABLE') console.error('[pay-runs]', error);
  const safe = status < 500 || (status === 503 && error?.code === 'PAY_TEMPLATE_UNAVAILABLE');
  const { fieldErrors, employees, templates, currentRevision, runId, lastExport, exports, format } = error || {};
  return res.status(status).json({
    error: safe ? error.message : 'Payroll run request failed.',
    code: error?.code || 'PAY_RUN_ERROR',
    ...(fieldErrors ? { fieldErrors } : {}),
    ...(employees ? { employees } : {}),
    ...(templates ? { templates } : {}),
    ...(currentRevision !== undefined ? { currentRevision } : {}),
    ...(error?.status && status === 409 ? { status: error.status } : {}),
    ...(runId !== undefined ? { runId } : {}),
    // Phase 5 review: what a refusal is about (the earlier bank file, the exports, the layout).
    ...(status < 500 && lastExport ? { lastExport } : {}),
    ...(status < 500 && Array.isArray(exports) ? { exports } : {}),
    ...(status < 500 && typeof format === 'string' ? { format } : {}),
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

/** A file answer: never cached, always an attachment, with what the export log needs. */
function sendFile(res, file, extra = {}) {
  res.set({
    'Content-Type': file.contentType,
    'Content-Disposition': `attachment; filename="${file.fileName}"`,
    'Content-Length': String(file.bytes.length),
    'X-Content-Type-Options': 'nosniff',
    ...extra,
  });
  return res.status(200).end(file.bytes);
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

// Someone limited to some countries gets "not found" for any other run.
router.param('id', async (req, res, next, id) => {
  try {
    if (req.payRunActor.canView) await payScope.assertRun(req.payRunActor.organizationId, req.payRunActor.countries, id);
    return next();
  } catch (error) {
    return respondError(res, error);
  }
});

// --- approval settings -------------------------------------------------------

router.get('/approval-policy', allow((actor) => actor.isHRAdmin || actor.canConfigure, 'hr'), handle(async (_req, res, actor) => {
  res.json({
    policy: await policyService.getPolicy(actor.organizationId),
    presets: Object.values(policyService.PRESETS),
    roles: Object.entries(policyService.ROLE_LABELS).map(([value, label]) => ({ value, label })),
    canEdit: actor.canConfigure,
  });
}));

router.put('/approval-policy', configurer, handle(async (req, res, actor) => {
  res.json({ policy: await policyService.savePolicy(actor.organizationId, req.body || {}, actor, policyWriter(req)) });
}));

// --- output settings (phase 5) -------------------------------------------------

router.get('/output-settings', settingsReader, handle(async (_req, res, actor) => {
  res.json({ settings: await outputService.getSettings(actor.organizationId), canEdit: actor.canConfigure });
}));

router.put('/output-settings', configurer, handle(async (req, res, actor) => {
  res.json({ settings: await outputService.saveSettings(actor.organizationId, req.body || {}, actor, writeOptions(req)) });
}));

// --- runs ----------------------------------------------------------------------

router.get('/', viewer, handle(async (req, res, actor) => {
  const scope = await payScope.loadScope(actor.organizationId, actor.countries);
  res.json({ runs: await payRunService.listRuns(actor.organizationId, actor, { status: req.query.status || null, limit: req.query.limit, ...(scope ? { scope } : {}) }) });
}));

router.post('/', hr, handle(async (req, res, actor) => {
  const scope = await payScope.loadScope(actor.organizationId, actor.countries);
  if (scope) (Array.isArray(req.body?.templateIds) ? req.body.templateIds : []).forEach((id) => payScope.assertTemplate(scope, id));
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

// --- outputs of an approved run (phase 5) ------------------------------------

router.get('/:id/outputs', downloader, handle(async (req, res, actor) => {
  const files = await outputService.getOutputs(actor.organizationId, req.params.id, actor);
  const plan = await planAllowance.forRequest(req, actor.organizationId)();
  res.json(plan.bankFiles === 'preview' ? { ...files, bankFile: { ...files.bankFile, previewOnly: true } } : files);
}));

router.post('/:id/bank-file', downloader, handle(async (req, res, actor) => {
  await planAllowance.assertBankFile(planAllowance.forRequest(req, actor.organizationId));
  const result = await outputService.exportBankFile(actor.organizationId, req.params.id, req.body || {}, actor, writeOptions(req));
  return sendFile(res, result, {
    'X-Export-Id': result.entry.exportId,
    'X-File-Sha256': result.entry.fileSha256,
    'X-Run-Revision': String(result.run.revision),
  });
}));

router.get('/:id/remittance', downloader, handle(async (req, res, actor) => {
  sendFile(res, await outputService.remittanceFile(actor.organizationId, req.params.id, req.query || {}));
}));

router.get('/:id/register', downloader, handle(async (req, res, actor) => {
  sendFile(res, await outputService.registerFile(actor.organizationId, req.params.id, req.query || {}));
}));

router.get('/:id/payslips.zip', downloader, handle(async (req, res, actor) => {
  const file = await outputService.payslipsZip(actor.organizationId, req.params.id, {
    organization: req.currentOrganization || req.session?.user?.currentOrganization || {},
  });
  // Streamed (review N6): no Content-Length; one PDF at a time. A failure
  // after the first bytes cannot become a JSON error any more, so the
  // connection is cut and the browser reports a failed download, never a
  // truncated ZIP that looks whole.
  res.set({
    'Content-Type': file.contentType,
    'Content-Disposition': `attachment; filename="${file.fileName}"`,
    'X-Content-Type-Options': 'nosniff',
  });
  res.status(200);
  try {
    await file.write((chunk) => new Promise((resolve, reject) => {
      if (res.destroyed) { reject(new Error('client went away')); return; }
      if (res.write(chunk)) { resolve(); return; }
      const onDrain = () => { res.off('close', onClose); resolve(); };
      const onClose = () => { res.off('drain', onDrain); reject(new Error('client went away')); };
      res.once('drain', onDrain);
      res.once('close', onClose);
    }));
    res.end();
  } catch (error) {
    console.error('[pay-runs] payslips ZIP stopped', error?.message);
    res.destroy(error);
  }
}));

router.post('/:id/mark-paid', viewer, handle(async (req, res, actor) => {
  res.json(await outputService.markPaid(actor.organizationId, req.params.id, req.body || {}, actor, writeOptions(req)));
}));

router.post('/:id/payslips/email', hr, handle(async (req, res, actor) => {
  res.json(await outputService.emailPayslips(actor.organizationId, req.params.id, actor, writeOptions(req)));
}));

module.exports = router;

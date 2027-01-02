const express = require('express');
const { requireAuth } = require('../middleware/rbac');
const { describeActor } = require('../services/payRunAccess');
const reports = require('../services/PayReportsService');
const { loadScope } = require('../services/payCountryScope');
const { groupOverview } = require('../services/PayGroupService');

/**
 * Template-aware payroll reports (SS-16 phase 5, spec 9). Mounted at
 * /api/payroll/pay-reports. Read only (no write route: a finance approver
 * reaches no pay write here).
 *
 * - see a report: HR, or anyone holding payrollrun:view and payslip:view:all
 *   (the "Payroll finance approver" preset), like the pay runs grid;
 * - download it as CSV/XLSX: the same, plus report:export (HR always).
 * Everything is scoped to the caller's current organization.
 */
const router = express.Router();

router.use(requireAuth);
router.use((req, res, next) => {
  req.payRunActor = describeActor(req);
  if (!req.payRunActor.organizationId) return res.status(403).json({ error: 'Choose an organization first.', code: 'ORGANIZATION_REQUIRED' });
  if (!req.payRunActor.canView) return res.status(403).json({ error: 'You do not have access to payroll reports.', code: 'PAY_REPORT_VIEW_REQUIRED' });
  res.set('Cache-Control', 'no-store');
  return next();
});

function respondError(res, error) {
  const status = error?.statusCode && error.statusCode >= 400 && error.statusCode < 600 ? error.statusCode : 500;
  if (status >= 500) console.error('[pay-reports]', error);
  return res.status(status).json({
    error: status < 500 ? error.message : 'Payroll report request failed.',
    code: error?.code || 'PAY_REPORT_ERROR',
    ...(error?.fieldErrors ? { fieldErrors: error.fieldErrors } : {}),
  });
}

/** HR of some countries sees only those countries; null sees everything. */
const scopeOf = (req, options) => loadScope(req.payRunActor.organizationId, req.payRunActor.countries, options);

router.get('/options', async (req, res) => {
  try {
    res.json(await reports.reportOptions(req.payRunActor.organizationId, await scopeOf(req)));
  } catch (error) { respondError(res, error); }
});

/** Every country and company for one month. */
router.get('/group-overview', async (req, res) => {
  try {
    res.json(await groupOverview(req.payRunActor.organizationId, req.query || {}, await scopeOf(req, { employees: true })));
  } catch (error) { respondError(res, error); }
});

router.get('/:key', async (req, res) => {
  try {
    const format = String(req.query.format || 'json').toLowerCase();
    if (format !== 'json' && !req.payRunActor.canExport) {
      return res.status(403).json({ error: 'You do not have permission to download payroll reports.', code: 'PAY_RUN_EXPORT_REQUIRED' });
    }
    const result = await reports.reportResponse(req.payRunActor.organizationId, req.params.key, req.query || {}, await scopeOf(req));
    if (result.json) return res.json(result.json);
    res.set({
      'Content-Type': result.file.contentType,
      'Content-Disposition': `attachment; filename="${result.file.fileName}"`,
      'Content-Length': String(result.file.bytes.length),
      'X-Content-Type-Options': 'nosniff',
    });
    return res.status(200).end(result.file.bytes);
  } catch (error) { return respondError(res, error); }
});

module.exports = router;

const express = require('express');
const { requirePayrollHR } = require('../middleware/rbac');
const { payrollSettingsLimiter } = require('../middleware/rateLimiter');
const paySetupService = require('../services/PaySetupService');
const { LIMITS } = require('../services/paySetupCsv');
const payScope = require('../services/payCountryScope');

/**
 * Employee pay setup API (SS-16 phase 3). Mounted at /api/payroll/pay-setup.
 *
 * HR only (spec section 8: HR manager, admin, owner; a central permission
 * set needs admin:settings), the same guard as the pay templates and the
 * payroll profile routes. A finance approver, line manager or employee gets
 * 403. Every query is scoped to the caller's current organization and, for
 * HR of some countries, to the people paid in those countries.
 *
 * Writes run under the write deadline that server.js starts when the request
 * arrives (middleware/payTemplateWriteDeadline.js, also mounted on this path).
 *
 * CSV import bodies are sent as text/csv (at most LIMITS.maxBytes), so the
 * app-wide JSON parser and its 100 kb limit do not apply to them.
 */
const router = express.Router();

router.use(payrollSettingsLimiter);
router.use(requirePayrollHR);

const csvBody = express.text({ type: ['text/csv', 'text/plain', 'application/csv'], limit: LIMITS.maxBytes });

function actor(req) {
  return {
    organizationId: req.currentOrganization?.id || req.session?.currentOrganizationId || null,
    userId: req.session?.user?.sub || req.session?.user?.id || null,
  };
}

function respondError(res, error) {
  if (res.headersSent) return undefined;
  if (error?.type === 'entity.too.large') {
    return res.status(413).json({ error: `The file is larger than ${Math.round(LIMITS.maxBytes / 1024)} KB. Split it into smaller files.`, code: 'CSV_TOO_LARGE' });
  }
  const status = error?.statusCode && error.statusCode >= 400 && error.statusCode < 600 ? error.statusCode : 500;
  if (status >= 500) console.error('[pay-setup]', error);
  const safe = status < 500 || (status === 503 && error?.code === 'PAY_TEMPLATE_UNAVAILABLE');
  const { fieldErrors, employees, rows, summary, currentRevision, row, columns } = error || {};
  return res.status(status).json({
    error: safe ? error.message : 'Pay setup request failed.',
    code: error?.code || 'PAY_SETUP_ERROR',
    ...(fieldErrors ? { fieldErrors } : {}),
    ...(employees ? { employees } : {}),
    ...(rows ? { rows } : {}),
    ...(summary ? { summary } : {}),
    ...(currentRevision !== undefined ? { currentRevision } : {}),
    ...(row !== undefined ? { row } : {}),
    ...(columns ? { columns } : {}),
  });
}

function withOrg(handler) {
  return async (req, res) => {
    const current = actor(req);
    if (!current.organizationId) {
      return res.status(403).json({ error: 'Choose an organization first.', code: 'ORGANIZATION_REQUIRED' });
    }
    try {
      current.scope = await payScope.loadScope(current.organizationId, req.payCountries, { employees: true });
      if (req.params.userId) payScope.assertEmployees(current.scope, [req.params.userId]);
      return await handler(req, res, current);
    } catch (error) {
      return respondError(res, error);
    }
  };
}

/** Parse a text/csv body; a wrong content type is a 415 so the client knows how to send it. */
function withCsv(handler) {
  return (req, res, next) => {
    if (!req.is(['text/csv', 'text/plain', 'application/csv'])) {
      return res.status(415).json({ error: 'Send the file as text/csv.', code: 'CSV_CONTENT_TYPE' });
    }
    return csvBody(req, res, (error) => {
      if (error) return respondError(res, error);
      return withOrg(handler)(req, res, next);
    });
  };
}

function writeOptions(req) {
  return req.payTemplateWriteDeadline ? { deadline: req.payTemplateWriteDeadline } : {};
}

/** Pay setup answers carry salary inputs and IDs: never cached by the browser or a proxy. */
router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

router.get('/employees', withOrg(async (_req, res, current) => {
  const employees = await paySetupService.listEmployees(current.organizationId);
  res.json({ employees: current.scope ? employees.filter((employee) => current.scope.userIds.has(employee.userId)) : employees });
}));

router.get('/employees/:userId', withOrg(async (req, res, current) => {
  res.json(await payScope.limitEmployee(current.organizationId, current.scope, await paySetupService.getEmployee(current.organizationId, req.params.userId)));
}));

// N-13: who changed this employee's pay setup, and what.
router.get('/employees/:userId/history', withOrg(async (req, res, current) => {
  const history = await paySetupService.employeeHistory(current.organizationId, req.params.userId, { limit: req.query.limit });
  res.json(current.scope ? { ...history, changes: history.changes.filter((change) => !change.template || current.scope.templateIds.has(change.template.id)) } : history);
}));

router.put('/employees/:userId', withOrg(async (req, res, current) => {
  if (req.body?.templateId) payScope.assertTemplate(current.scope, req.body.templateId);
  res.json(await payScope.limitEmployee(current.organizationId, current.scope, await paySetupService.saveEmployee(current.organizationId, req.params.userId, req.body || {}, current, writeOptions(req))));
}));

router.delete('/employees/:userId/template', withOrg(async (req, res, current) => {
  const body = { ...(req.body || {}), ...(req.query.expectedRevision !== undefined ? { expectedRevision: req.query.expectedRevision } : {}) };
  res.json(await payScope.limitEmployee(current.organizationId, current.scope, await paySetupService.unassignEmployee(current.organizationId, req.params.userId, body, current, writeOptions(req))));
}));

// Reads only (left out of the write deadline by its /preview path).
router.post('/employees/:userId/preview', withOrg(async (req, res, current) => {
  if (req.body?.templateId) payScope.assertTemplate(current.scope, req.body.templateId);
  res.json(await paySetupService.previewEmployee(current.organizationId, req.params.userId, req.body || {}));
}));

router.post('/bulk-assign', withOrg(async (req, res, current) => {
  if (req.body?.templateId) payScope.assertTemplate(current.scope, req.body.templateId);
  payScope.assertEmployees(current.scope, Array.isArray(req.body?.userIds) ? req.body.userIds : []);
  res.json(await paySetupService.bulkAssign(current.organizationId, req.body || {}, current, writeOptions(req)));
}));

router.post('/bulk-unassign', withOrg(async (req, res, current) => {
  payScope.assertEmployees(current.scope, Array.isArray(req.body?.userIds) ? req.body.userIds : []);
  res.json(await paySetupService.bulkUnassign(current.organizationId, req.body || {}, current, writeOptions(req)));
}));

router.get('/import/template.csv', withOrg(async (req, res, current) => {
  if (current.scope) payScope.assertTemplate(current.scope, req.query.templateId);
  const { filename, content, capped } = await paySetupService.importTemplateFile(current.organizationId, {
    templateId: req.query.templateId,
    employees: ['all', 'unassigned', 'assigned', 'none'].includes(req.query.employees) ? req.query.employees : 'all',
    scope: current.scope,
  });
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="${filename}"`);
  // More employees match than one file can hold: the client says so.
  if (capped) res.set('X-Pay-Setup-Rows-Capped', String(LIMITS.maxRows));
  res.set('X-Content-Type-Options', 'nosniff');
  // BOM so Excel reads UTF-8 names correctly.
  res.send(`﻿${content}`);
}));

// Reads only (left out of the write deadline by its /preview path; /import/errors too).
router.post('/import/preview', withCsv(async (req, res, current) => {
  res.json(await paySetupService.importPreview(current.organizationId, req.body, current.scope));
}));

router.post('/import/commit', withCsv(async (req, res, current) => {
  res.json(await paySetupService.importCommit(current.organizationId, req.body, { planHash: req.query.planHash, scope: current.scope }, current, writeOptions(req)));
}));

router.post('/import/errors', withCsv(async (req, res, current) => {
  const content = await paySetupService.importErrorReport(current.organizationId, req.body, current.scope);
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', 'attachment; filename="pay-setup-import-errors.csv"');
  res.set('X-Content-Type-Options', 'nosniff');
  res.send(`﻿${content}`);
}));

module.exports = router;

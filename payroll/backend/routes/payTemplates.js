const express = require('express');
const { requireHRAdmin } = require('../middleware/rbac');
const payTemplateService = require('../services/PayTemplateService');

/**
 * Pay Templates API (SS-16 phase 2). Mounted at /api/payroll/pay-templates.
 * HR admin only (same guard as the other payroll settings routes); every
 * query is scoped to the caller's current organization.
 */
const router = express.Router();

router.use(requireHRAdmin);

function actor(req) {
  return {
    organizationId: req.currentOrganization?.id || req.session?.currentOrganizationId || null,
    userId: req.session?.user?.sub || req.session?.user?.id || null,
  };
}

function withOrg(handler) {
  return async (req, res) => {
    const current = actor(req);
    if (!current.organizationId) {
      return res.status(403).json({ error: 'Choose an organization first.', code: 'ORGANIZATION_REQUIRED' });
    }
    try {
      return await handler(req, res, current);
    } catch (error) {
      return respondError(res, error);
    }
  };
}

function respondError(res, error) {
  // The write deadline (middleware/payTemplateWriteDeadline.js) already answered 503.
  if (res.headersSent) return undefined;
  const status = error?.statusCode && error.statusCode >= 400 && error.statusCode < 600 ? error.statusCode : 500;
  if (status >= 500) console.error('[pay-templates]', error);
  // 503 messages are written for HR (reload and retry); other 5xx stay generic.
  const safe = status < 500 || (status === 503 && (error?.code === 'PAY_TEMPLATE_UNAVAILABLE'));
  return res.status(status).json({
    error: safe ? error.message : 'Pay template request failed.',
    code: error?.code || 'PAY_TEMPLATE_ERROR',
    ...(error?.fieldErrors ? { fieldErrors: error.fieldErrors } : {}),
    ...(error?.warnings ? { warnings: error.warnings } : {}),
    ...(error?.assignedCount !== undefined ? { assignedCount: error.assignedCount } : {}),
    ...(error?.currentVersion !== undefined ? { currentVersion: error.currentVersion } : {}),
  });
}

// The deadline set when the request arrived, if server.js mounted the middleware; else the service starts one.
function writeOptions(req) {
  return req.payTemplateWriteDeadline ? { deadline: req.payTemplateWriteDeadline } : {};
}

router.get('/', withOrg(async (req, res, current) => {
  const templates = await payTemplateService.list(current.organizationId, {
    includeArchived: req.query.includeArchived === 'true',
  });
  res.json({ templates });
}));

router.get('/starters', withOrg(async (_req, res) => {
  res.json({ starters: payTemplateService.listStarters() });
}));

// Preview an unsaved template (new template before its first save).
router.post('/preview', withOrg(async (req, res, current) => {
  res.json(await payTemplateService.preview(current.organizationId, null, req.body || {}));
}));

router.post('/', withOrg(async (req, res, current) => {
  const template = await payTemplateService.create(current.organizationId, req.body || {}, current, writeOptions(req));
  res.status(201).json({ template });
}));

router.get('/:id', withOrg(async (req, res, current) => {
  res.json({ template: await payTemplateService.get(current.organizationId, req.params.id) });
}));

router.put('/:id', withOrg(async (req, res, current) => {
  const { template, changed } = await payTemplateService.update(current.organizationId, req.params.id, req.body || {}, current, writeOptions(req));
  res.json({ template, changed });
}));

router.post('/:id/clone', withOrg(async (req, res, current) => {
  const template = await payTemplateService.clone(current.organizationId, req.params.id, req.body || {}, current, writeOptions(req));
  res.status(201).json({ template });
}));

router.get('/:id/delete-check', withOrg(async (req, res, current) => {
  res.json(await payTemplateService.deletePlan(current.organizationId, req.params.id));
}));

router.delete('/:id', withOrg(async (req, res, current) => {
  res.json(await payTemplateService.remove(current.organizationId, req.params.id, current, writeOptions(req)));
}));

router.get('/:id/versions', withOrg(async (req, res, current) => {
  res.json({ versions: await payTemplateService.listVersions(current.organizationId, req.params.id) });
}));

router.post('/:id/preview', withOrg(async (req, res, current) => {
  res.json(await payTemplateService.preview(current.organizationId, req.params.id, req.body || {}));
}));

module.exports = router;

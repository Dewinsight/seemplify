const express = require('express');
const { requirePayrollSettings } = require('../middleware/rbac');
const PayrollEmployerEntity = require('../models/PayrollEmployerEntity');
const employerEntityService = require('../services/PayrollEmployerEntityService');
const { resolveEngine } = require('../services/payrollEngine');
const payCompanyService = require('../services/PayCompanyService');
const planAllowance = require('../services/planAllowance');

const router = express.Router();
const { payrollSettingsLimiter } = require('../middleware/rateLimiter');
// Before the permission checks, which read the database too.
router.use(payrollSettingsLimiter);

function actor(req) {
  return {
    organizationId: req.currentOrganization?.id || req.session?.currentOrganizationId,
    organizationName: req.currentOrganization?.name || req.session?.currentOrganizationName || '',
    userId: req.session?.user?.sub || req.session?.user?.id,
    name: req.session?.user?.name || '',
  };
}

const countryOf = (value) => String(value || '').trim().toUpperCase();

/** The same plan limits as the Companies page (services/planAllowance.js). */
const assertPlan = (req, current, countryCode, exceptId = null) => payCompanyService.assertPlan(
  current.organizationId, { countryCode: countryOf(countryCode) }, { plan: planAllowance.forRequest(req, current.organizationId) }, exceptId,
);

function respondError(res, error) {
  if (error?.code === 11000) {
    return res.status(409).json({ error: 'A legal employer with this code already exists.', code: 'PAYROLL_EMPLOYER_ENTITY_DUPLICATE' });
  }
  return res.status(error?.statusCode || (error?.name === 'ValidationError' ? 400 : 500)).json({
    error: error?.message || 'Legal employer operation failed.',
    code: error?.code,
    details: error?.details,
  });
}

router.get('/adapter-candidates', requirePayrollSettings, (req, res) => {
  res.json({ candidates: employerEntityService.listAdapterCandidates() });
});

router.get('/', requirePayrollSettings, async (req, res) => {
  try {
    const current = actor(req);
    // Pay Templates organisations add their own companies, in any country.
    if ((await resolveEngine(current.organizationId)).engine !== 'templates') {
      await employerEntityService.ensurePlatformDefaults(current.organizationId, current);
    }
    const entities = await employerEntityService.list(current.organizationId, { status: req.query.status });
    res.json({ entities });
  } catch (error) {
    respondError(res, error);
  }
});

router.post('/', requirePayrollSettings, async (req, res) => {
  try {
    const current = actor(req);
    await assertPlan(req, current, req.body?.countryCode);
    const entity = await employerEntityService.create(current.organizationId, req.body || {}, current);
    res.status(201).json({ entity });
  } catch (error) {
    respondError(res, error);
  }
});

router.get('/:id', requirePayrollSettings, async (req, res) => {
  try {
    const current = actor(req);
    const entity = await employerEntityService.get(req.params.id, current.organizationId);
    if (!entity) return res.status(404).json({ error: 'Legal employer not found.' });
    return res.json({ entity });
  } catch (error) {
    return respondError(res, error);
  }
});

router.put('/:id', requirePayrollSettings, async (req, res) => {
  try {
    const current = actor(req);
    const existing = await employerEntityService.get(req.params.id, current.organizationId);
    const country = countryOf(req.body?.countryCode || existing?.countryCode);
    const active = (req.body?.status || existing?.status) === 'active';
    if (existing && active && (existing.status !== 'active' || country !== existing.countryCode)) {
      await assertPlan(req, current, country, existing._id);
    }
    const entity = await employerEntityService.update(req.params.id, current.organizationId, req.body || {}, current);
    res.json({ entity });
  } catch (error) {
    respondError(res, error);
  }
});

router.post('/:id/preview', requirePayrollSettings, async (req, res) => {
  try {
    const current = actor(req);
    const entity = await PayrollEmployerEntity.findOne({ _id: req.params.id, organizationId: current.organizationId });
    if (!entity) return res.status(404).json({ error: 'Legal employer not found.' });
    const preview = employerEntityService.calculateCandidatePreview(entity, req.body || {});
    return res.json({ entityId: String(entity._id), preview });
  } catch (error) {
    return respondError(res, error);
  }
});

module.exports = router;

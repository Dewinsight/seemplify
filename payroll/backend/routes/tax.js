const express = require('express');
const router = express.Router();

const taxJurisdictionService = require('../services/TaxJurisdictionService');
const { requireHRAdmin } = require('../middleware/rbac');

const getUserInfo = (req) => ({
  userId: req.session?.user?.sub || req.session?.user?.id,
  organizationId: req.currentOrganization?.id || req.session?.currentOrganizationId,
  name: req.session?.user?.name,
  role: req.currentOrganization?.role || req.session?.user?.currentOrganization?.role || req.session?.user?.organizationRole,
});

router.get('/jurisdictions', requireHRAdmin, async (req, res) => {
  try {
    const { organizationId } = getUserInfo(req);
    const jurisdictions = await taxJurisdictionService.listJurisdictions(organizationId, {
      includeGlobal: req.query.includeGlobal !== 'false',
    });

    res.json({ jurisdictions });
  } catch (err) {
    console.error('List Tax Jurisdictions Error:', err);
    res.status(500).json({ error: 'Failed to fetch tax jurisdictions' });
  }
});

router.get('/jurisdiction-backlog', requireHRAdmin, async (req, res) => {
  try {
    const { organizationId } = getUserInfo(req);
    const groups = await taxJurisdictionService.listRolloutBacklog(organizationId);
    res.json({ groups });
  } catch (err) {
    console.error('List Tax Jurisdiction Backlog Error:', err);
    res.status(err.statusCode || 500).json({
      error: err.message || 'Failed to fetch the tax jurisdiction rollout backlog',
      code: err.code,
      details: err.details,
    });
  }
});

router.post('/jurisdictions', requireHRAdmin, async (req, res) => {
  try {
    const actor = getUserInfo(req);
    const jurisdiction = await taxJurisdictionService.createJurisdiction(actor.organizationId, req.body || {}, actor);
    res.status(201).json({
      success: true,
      jurisdiction: jurisdiction.toSummary ? jurisdiction.toSummary() : jurisdiction,
    });
  } catch (err) {
    console.error('Create Tax Jurisdiction Error:', err);
    res.status(err.statusCode || 500).json({
      error: err.message || 'Failed to create tax jurisdiction',
      code: err.code,
      details: err.details,
    });
  }
});

router.get('/jurisdictions/:id', requireHRAdmin, async (req, res) => {
  try {
    const { organizationId } = getUserInfo(req);
    const jurisdiction = await taxJurisdictionService.getJurisdictionById(req.params.id, organizationId);
    if (!jurisdiction) {
      return res.status(404).json({ error: 'Tax jurisdiction not found' });
    }

    const serialized = jurisdiction.toObject ? jurisdiction.toObject() : jurisdiction;
    serialized.versions = (jurisdiction.versions || []).map((version) => ({
      ...(version.toObject ? version.toObject() : version),
      certification: taxJurisdictionService.getCertificationStatus(version, {
        reviewTeam: jurisdiction.reviewTeam || [],
      }),
    }));
    res.json({ jurisdiction: serialized });
  } catch (err) {
    console.error('Get Tax Jurisdiction Error:', err);
    res.status(500).json({ error: 'Failed to fetch tax jurisdiction' });
  }
});

router.put('/jurisdictions/:id', requireHRAdmin, async (req, res) => {
  try {
    const actor = getUserInfo(req);
    const jurisdiction = await taxJurisdictionService.updateJurisdiction(req.params.id, actor.organizationId, req.body || {}, actor);
    res.json({
      success: true,
      jurisdiction,
    });
  } catch (err) {
    console.error('Update Tax Jurisdiction Error:', err);
    res.status(err.statusCode || 500).json({ error: err.message || 'Failed to update tax jurisdiction', details: err.details });
  }
});

router.post('/jurisdictions/:id/versions', requireHRAdmin, async (req, res) => {
  try {
    const actor = getUserInfo(req);
    const version = await taxJurisdictionService.createVersion(req.params.id, actor.organizationId, req.body || {}, actor);
    res.status(201).json({
      success: true,
      version,
    });
  } catch (err) {
    console.error('Create Tax Jurisdiction Version Error:', err);
    res.status(err.statusCode || 500).json({ error: err.message || 'Failed to create tax jurisdiction version', details: err.details });
  }
});

/*
 * SS-16 phase 6 (build spec D1, sections 10.7 and 11): the tax-pack
 * certification workflow is retired. The reviewer registry, certification
 * reviews and their context, the automated technical review and publishing
 * have no routes any more, so they answer 404. Payroll is set up in Pay
 * templates; legacy tax packs stay readable (and published ones keep
 * calculating legacy runs until each organization switches engine).
 */

router.post('/preview', requireHRAdmin, async (req, res) => {
  try {
    const actor = getUserInfo(req);
    const result = await taxJurisdictionService.calculate({
      organizationId: actor.organizationId,
      grossPay: Number(req.body?.grossPay || 0),
      taxableIncome: Number(req.body?.taxableIncome || req.body?.grossPay || 0),
      basicSalary: Number(req.body?.basicSalary || 0),
      preTaxDeductions: Number(req.body?.preTaxDeductions || 0),
      paymentDate: req.body?.paymentDate ? new Date(req.body.paymentDate) : new Date(),
      payFrequency: req.body?.payFrequency || 'monthly',
      employeeInfo: req.body?.employeeInfo || {},
      statutoryContributions: req.body?.statutoryContributions || {},
      ytdGrossPay: Number(req.body?.ytdGrossPay || 0),
      ytdTaxableIncome: Number(req.body?.ytdTaxableIncome || 0),
      taxConfig: req.body?.taxConfig || {},
      versionDefinition: req.body?.versionDefinition,
      configDefinition: req.body?.configDefinition,
    });

    res.json(result);
  } catch (err) {
    console.error('Tax Preview Sandbox Error:', err);
    res.status(500).json({ error: err.message || 'Failed to preview tax jurisdiction' });
  }
});

module.exports = router;

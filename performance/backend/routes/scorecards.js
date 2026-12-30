const express = require('express');
const GoalPeriod = require('../models/GoalPeriod');
const scorecards = require('../services/scorecardService');
const { keepCurrent } = require('../services/goalPeriodService');

const router = express.Router();

// Who may do what is decided in scorecardService, next to the data it protects.
const answer = (work, status = 200) => async (req, res) => {
  try {
    const viewer = scorecards.viewerOf(req);
    viewer.organizationName = req.currentOrganization?.name;
    const data = await work(req, viewer, res);
    if (!res.headersSent) res.status(status).json({ success: true, data });
  } catch (error) {
    const code = Number(error.status) || 500;
    if (code >= 500) console.error('Scorecard request failed:', error);
    res.status(code).json({ success: false, error: code === 500 ? 'Something went wrong. Try again.' : error.message, code: error.code, errors: error.errors });
  }
};
const described = work => answer(async (req, viewer) => scorecards.describe(viewer, await work(req, viewer)));

router.get('/setup', answer(async (req, viewer) => {
  await keepCurrent(viewer.organizationId);
  return {
    can: { viewOwn: viewer.viewOwn, viewTeam: viewer.viewTeam, viewAll: viewer.viewAll, create: viewer.manageTeam || viewer.manageAll, manageTemplates: viewer.manageAll },
    periods: await GoalPeriod.find({ organizationId: viewer.organizationId, status: { $ne: 'archived' } }).select('name type fiscalYear startDate endDate status').sort({ startDate: -1 }).lean()
  };
}));
router.get('/templates', answer((req, viewer) => scorecards.listTemplates(viewer)));
router.post('/templates', answer((req, viewer) => scorecards.createTemplate(viewer, req.body || {}), 201));
router.put('/templates/:id', answer((req, viewer) => scorecards.updateTemplate(viewer, req.params.id, req.body || {})));
router.get('/owners', answer((req, viewer) => scorecards.listOwners(viewer)));
router.get('/parents', answer((req, viewer) => scorecards.parentsFor(viewer, req.query.periodId)));
router.get('/report', answer(async (req, viewer, res) => {
  const result = await scorecards.report(viewer, req.query);
  if (req.query.format !== 'csv') return result;
  res.type('text/csv').attachment('scorecards.csv').set('Cache-Control', 'no-store').send(scorecards.reportCsv(result));
  return undefined;
}));

router.get('/', answer((req, viewer) => scorecards.list(viewer, req.query)));
router.post('/', answer(async (req, viewer) => scorecards.describe(viewer, await scorecards.create(viewer, req.body || {})), 201));
router.get('/:id', described((req, viewer) => scorecards.load(viewer, req.params.id)));
router.put('/:id', described((req, viewer) => scorecards.edit(viewer, req.params.id, req.body || {})));
router.delete('/:id', answer((req, viewer) => scorecards.removeDraft(viewer, req.params.id)));
router.get('/:id/history', answer((req, viewer) => scorecards.history(viewer, req.params.id)));
router.post('/:id/start', described((req, viewer) => scorecards.activate(viewer, req.params.id, req.body || {})));
router.post('/:id/progress', described((req, viewer) => scorecards.recordProgress(viewer, req.params.id, req.body || {})));
router.post('/:id/finalise', described((req, viewer) => scorecards.finalise(viewer, req.params.id, req.body || {})));
router.post('/:id/reopen', described((req, viewer) => scorecards.reopen(viewer, req.params.id, req.body || {})));
router.post('/:id/cascade', answer((req, viewer) => scorecards.cascade(viewer, req.params.id, req.body || {}), 201));

module.exports = router;

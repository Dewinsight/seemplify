// SS-7: create and update routes report every cycle date problem at once,
// keyed by field, while keeping the legacy `error`/`errors` strings.
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const appraisalRoutes = require('../routes/appraisals');
const AppraisalCycle = require('../models/AppraisalCycle');
const { deriveDefaultCycleDates, deriveDefaultPeriod, todayDay } = require('../services/appraisalCycleDateRules');

const ORG = 'org-dates';
let mongo;
let app;

function hrUser() {
  const organization = { id: ORG, role: 'hr_manager', appAccess: { mode: 'all', appIds: [] } };
  return { id: 'hr-1', sub: 'hr-1', name: 'HR One', email: 'hr@example.com', currentOrganization: organization, organizations: [organization] };
}

function customerDates() {
  return {
    periodStart: '2026-01-01',
    periodEnd: '2026-12-31',
    phases: {
      goalSetting: { startDate: '', endDate: '' },
      selfAssessment: { startDate: '2026-12-15', endDate: '2026-12-31' },
      managerReview: { startDate: '2026-12-20', endDate: '2027-01-10' },
      calibration: { startDate: '2027-01-20', endDate: '2027-01-15' },
      finalReview: { startDate: '', endDate: '' }
    }
  };
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    const user = hrUser();
    req.session = { user, currentOrganizationId: ORG };
    req.currentOrganization = user.currentOrganization;
    next();
  });
  app.use('/api/appraisals', appraisalRoutes);
});

beforeEach(async () => {
  await mongoose.connection.db.dropDatabase();
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

test('create returns every date error at once, keyed by field, with legacy fields kept', async () => {
  const response = await request(app).post('/api/appraisals/cycles')
    .send({ name: 'Customer annual review', ...customerDates() }).expect(400);

  expect(response.body.fieldErrors.map((error) => [error.field, error.code])).toEqual([
    ['phases.managerReview.startDate', 'STEP_OVERLAP'],
    ['phases.calibration.endDate', 'STEP_END_BEFORE_START'],
    ['phases.selfAssessment.startDate', 'SELF_ASSESSMENT_BEFORE_PERIOD_END']
  ]);
  expect(response.body.fieldErrors[2]).toMatchObject({
    message: 'Self-assessment starts 15 Dec 2026, but the review period ends 31 Dec 2026. Start self-assessment on or after 1 Jan 2027.',
    dates: { startDate: '2026-12-15', periodEnd: '2026-12-31', suggested: '2027-01-01' }
  });
  // Backward compatible: first message as `error`, all messages as strings.
  expect(response.body.error).toBe(response.body.fieldErrors[0].message);
  expect(response.body.errors).toEqual(response.body.fieldErrors.map((error) => error.message));
  expect(await AppraisalCycle.countDocuments()).toBe(0);
});

test('a new cycle with the default dates saves without errors', async () => {
  const today = todayDay();
  await request(app).post('/api/appraisals/cycles')
    .send({ name: 'Default period only', cycleType: 'annual', ...deriveDefaultPeriod(today, 'annual') }).expect(201);
  const created = await request(app).post('/api/appraisals/cycles')
    .send({ name: 'Default schedule', cycleType: 'quarterly', ...deriveDefaultCycleDates(today, 'quarterly') }).expect(201);
  expect(created.body.data.phases.selfAssessment.startDate.slice(0, 10)).toBe(today);
});

test('update reports every error, then saves once HR follows the suggested dates', async () => {
  const created = await request(app).post('/api/appraisals/cycles')
    .send({ name: 'Customer annual review', periodStart: '2026-01-01', periodEnd: '2026-12-31' }).expect(201);
  const cycleId = created.body.data._id;

  let draft = customerDates();
  let response = await request(app).put(`/api/appraisals/cycles/${cycleId}`).send(draft).expect(400);
  expect(response.body.fieldErrors).toHaveLength(3);

  for (let round = 0; round < 5 && response.status === 400; round += 1) {
    draft = JSON.parse(JSON.stringify(draft));
    for (const error of response.body.fieldErrors) {
      const [, step, edge] = error.field.split('.');
      draft.phases[step][edge] = error.dates.suggested;
    }
    response = await request(app).put(`/api/appraisals/cycles/${cycleId}`).send(draft);
  }

  expect(response.status).toBe(200);
  const saved = await AppraisalCycle.findById(cycleId).lean();
  expect(saved.phases.selfAssessment.startDate.toISOString().slice(0, 10)).toBe('2027-01-01');
});

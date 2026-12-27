const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const express = require('express');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

process.env.JWT_SECRET ||= 'company-separation-test';
process.env.REDIS_ENABLED = 'false';
const stub = (path, exports) => { require.cache[require.resolve(path)] = { id: path, filename: path, loaded: true, exports }; };
const signedIn = (req, _res, next) => { req.user = { id: req.get('x-user'), _id: req.get('x-user') }; next(); };
stub('../middleware/authMiddleware', signedIn);
const membership = require('../middleware/organizationMiddleware');
stub('../middleware/organizationMiddleware', { ...membership, requireOrganization: (req, _res, next) => { req.user.currentOrganization = new mongoose.Types.ObjectId(req.get('x-company')); next(); } });

const Candidate = require('../models/Candidate');
const Interview = require('../models/Interview');
const InterviewStage = require('../models/InterviewStage');
const Job = require('../models/Job');
const User = require('../models/User');
const ToolService = require('../services/toolService');
const id = () => new mongoose.Types.ObjectId();
const [mine, other, me, them] = [id(), id(), id(), id()];
const ids = {};
let mongo; let server; let base;

before(async () => {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await mongoose.connect(mongo.getUri(), { autoIndex: false });
  for (const [key, organization, user] of [['mine', mine, me], ['other', other, them]]) {
    const own = { job: id(), candidate: id(), interview: id(), oldInterview: id(), stage: id() };
    ids[key] = own;
    await User.collection.insertOne({ _id: user, email: `${key}@example.test`, organizationMemberships: [{ organization, isActive: true }] });
    await Job.collection.insertOne({ _id: own.job, title: `${key} job`, organization, status: 'active', type: key, applicants: [], publicSlug: key, internalSlug: key, isEmbedded: true, embeddingCreatedAt: new Date() });
    await Candidate.collection.insertOne({ _id: own.candidate, firstName: `${key}Person`, lastName: 'X', email: `${key}@c.test`, organization, status: key, position: key, isEmbedded: true, embeddingCreatedAt: new Date() });
    await InterviewStage.collection.insertOne({ _id: own.stage, jobId: own.job, name: key, isActive: true });
    await Interview.collection.insertMany([
      { _id: own.interview, organizationId: organization, jobId: own.job, candidateId: own.candidate, status: 'scheduled', scheduledAt: new Date(Date.now() + 864e5), interviewerId: user, title: key, type: 'video', duration: 30, startTime: new Date(0), endTime: new Date(1) },
      { _id: own.oldInterview, jobId: own.job, candidateId: own.candidate, status: 'completed', scheduledAt: new Date(0) }
    ]);
  }
  const app = express();
  app.use(express.json());
  app.use('/api/ai', require('../routes/ai'));
  app.use('/api/interviews', require('../routes/interview'));
  app.use('/api/interview-stages', require('../routes/interviewStages'));
  app.use('/api/interview-status', require('../routes/interviewStatus'));
  app.use('/api/screening', require('../routes/screeningQuestions'));
  app.use('/api/pipeline', require('../routes/pipelineBatch'));
  app.use('/api/jobs', require('../routes/job'));
  app.use('/api/embeddings', require('../routes/embeddingRoutes'));
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server?.close(); await mongoose.disconnect(); await mongo?.stop(); });

const call = async (method, path, body) => {
  const response = await fetch(base + path, { method, headers: { 'content-type': 'application/json', 'x-user': String(me), 'x-company': String(mine) }, body: body && JSON.stringify(body) });
  return { status: response.status, body: await response.json().catch(() => null) };
};

test('records of another company are refused as if they did not exist', async () => {
  const { job, candidate, interview, oldInterview, stage } = ids.other;
  const own = ids.mine;
  const snapshot = async () => JSON.stringify(await Promise.all([Job, Candidate, Interview, InterviewStage].map((Model) => Model.collection.find({}).sort({ _id: 1 }).toArray())));
  const earlier = await snapshot();
  const requests = [
    ['GET', `/api/interviews/${interview}`], ['GET', `/api/interviews/${oldInterview}`],
    ['PUT', `/api/interviews/${interview}/status`, { status: 'completed' }], ['PUT', `/api/interviews/${interview}/cancel`],
    ['GET', `/api/interviews/${interview}/comments`], ['GET', `/api/interviews/${interview}/feedback/summary`],
    ['GET', `/api/interviews/${interview}/analytics-score`], ['GET', `/api/interviews/debug/${interview}/notetaker`],
    ['GET', `/api/interviews/availability/${them}`], ['GET', `/api/interviews/calendar-status/${them}`],
    ['POST', '/api/interviews/schedule', { candidateId: candidate }], ['POST', '/api/interviews/schedule', { candidateId: own.candidate, interviewerId: them }],
    ['POST', '/api/interviews/from-pipeline', { candidateId: own.candidate, jobId: job }],
    ['POST', '/api/interviews/schedule-multi', { candidateSlots: [{ candidateId: own.candidate }, { candidateId: candidate }] }],
    ['GET', `/api/interview-stages/jobs/${job}/stages`], ['GET', `/api/interview-stages/stages/${stage}`],
    ['DELETE', `/api/interview-stages/stages/${stage}`], ['PATCH', `/api/interview-stages/stages/${stage}/toggle-active`],
    ['POST', `/api/interview-stages/jobs/${own.job}/stages/clone`, { sourceJobId: job }],
    ['PUT', `/api/interview-stages/jobs/${own.job}/stages/bulk`, { stages: [{ stageId: stage, name: 'changed' }] }],
    ['GET', `/api/screening/jobs/${job}/questions`], ['POST', `/api/screening/jobs/${job}/questions`, { question: 'x' }],
    ['POST', '/api/pipeline/batch', { jobId: job, operations: [{ type: 'reject', candidateId: candidate }] }],
    ['POST', '/api/pipeline/batch', { operations: [{ type: 'reject', jobId: job, candidateId: candidate }] }],
    ['DELETE', `/api/pipeline/${job}/candidates/bulk-remove`, { candidateIds: [candidate] }],
    ['GET', `/api/jobs/${job}/pipeline/analytics`], ['GET', `/api/jobs/${job}/shortlist`],
    ['POST', `/api/embeddings/re-embed/job/${job}`], ['POST', `/api/embeddings/re-embed/candidate/${candidate}`],
    ['GET', '/api/interviews/not-an-id']
  ];
  for (const [method, path, body] of requests) {
    const response = await call(method, path, body);
    assert.equal(response.status, 404, `${method} ${path} ${JSON.stringify(body || '')} answered ${response.status}`);
  }
  assert.equal(await snapshot(), earlier);
});

test('a company still reaches its own records', async () => {
  const own = ids.mine;
  for (const path of [
    `/api/interviews/${own.interview}`, `/api/interviews/${own.oldInterview}/comments`, `/api/interviews/calendar-status/${me}`,
    `/api/interview-stages/jobs/${own.job}/stages`, `/api/interview-stages/stages/${own.stage}`, `/api/screening/jobs/${own.job}/questions`,
    `/api/jobs/${own.job}/shortlist`
  ]) assert.equal((await call('GET', path)).status, 200, path);
});

test('totals and recent names cover one company only', async () => {
  const { status } = (await call('GET', '/api/embeddings/status')).body;
  assert.deepEqual([status.jobs.total, status.candidates.total], [1, 1]);
  assert.deepEqual(status.candidates.recent.map((person) => person.firstName), ['minePerson']);
  assert.deepEqual((await call('GET', '/api/interview-status/stats')).body.data.statusCounts, { scheduled: 1, completed: 1 });
  await Interview.collection.updateMany({ status: 'scheduled' }, { $set: { scheduledAt: new Date(0) } });
  const missed = (await call('POST', '/api/interview-status/check-missed')).body.data;
  assert.deepEqual(missed.updatedInterviews.map((item) => item.candidateName), ['minePerson X']);
  assert.equal((await Interview.findById(ids.other.interview).lean()).status, 'scheduled');
});

test('assistant tools need a signed-in person and count only their company', async () => {
  const tools = new ToolService('http://127.0.0.1:1');
  const token = jwt.sign({ user: { id: String(me), currentOrganization: String(mine) } }, process.env.JWT_SECRET);
  const candidates = await tools.executeTool('get_candidate_analytics', {}, token);
  assert.deepEqual([candidates.totalCandidates, candidates.statusDistribution, candidates.positionDistribution], [1, { mine: 1 }, { mine: 1 }]);
  const jobs = await tools.executeTool('get_job_analytics', {}, token);
  assert.deepEqual([jobs.totalJobs, jobs.typeDistribution], [1, { mine: 1 }]);
  for (const name of Object.keys(tools.tools)) await assert.rejects(tools.executeTool(name, { jobId: 'x', candidateId: 'x' }, null), /Authentication token required/, name);
});

test('the chat and tool list that needed no sign-in are gone', async () => {
  assert.equal((await call('POST', '/api/ai/chat-public', { message: 'hi' })).status, 404);
  assert.equal((await call('GET', '/api/ai/tools-public')).status, 404);
});

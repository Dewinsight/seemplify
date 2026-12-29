const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

const { listJobSummaries } = require('../services/jobSummaryService');
const Job = require('../models/Job');
const id = () => new mongoose.Types.ObjectId();
const [mine, other, finance] = [id(), id(), id()];
let mongo;

before(async () => {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await mongoose.connect(mongo.getUri());
  await require('../models/Department').collection.insertOne({ _id: finance, name: 'Finance', organization: mine });
  const job = (index, more = {}) => ({ title: `Job ${index}`, organization: mine, department: finance, status: 'active', workflowType: 'recruitment', description: 'long text', createdAt: new Date(2026, 0, 1 + index), publicSlug: `s${index}`, internalSlug: `s${index}`, ...more });
  await Job.collection.insertMany([
    ...Array.from({ length: 45 }, (_, index) => job(index)),
    job(50, { title: 'Counted', applicants: [{ candidate: id() }, { candidate: id() }], shortlist: [{ candidate: id(), status: 'moved_to_pipeline' }, { candidate: id(), status: 'shortlisted' }] }),
    job(49, { title: 'Draft', status: 'draft', level: 'Senior', priority: 'high', openings: 3 }),
    job(51, { title: 'Damaged', department: 'not-an-id' }),
    job(52, { title: 'Assessment', workflowType: 'employee-assessment' }),
    job(53, { title: 'Another company', organization: other })
  ]);
});
after(async () => { await mongoose.disconnect(); await mongo?.stop(); });

test('every job in the company is listed, newest first, without its long text', async () => {
  const jobs = await listJobSummaries({ organizationId: String(mine) });
  assert.equal(jobs.length, 48);
  assert.equal(jobs[0].title, 'Damaged');
  assert.equal(jobs[0].department, null);
  assert.equal(jobs[2].department.name, 'Finance');
  assert.equal(jobs.some((job) => 'description' in job || 'applicants' in job), false);
});

test('a picker can ask for one status and gets every match', async () => {
  const active = await listJobSummaries({ organizationId: mine, status: 'active' });
  assert.equal(active.length, 47);
  assert.equal(active.some((job) => job.title === 'Draft'), false);
  const [draft, ...rest] = await listJobSummaries({ organizationId: mine, status: 'draft' });
  assert.deepEqual([draft.level, draft.priority, draft.openings, rest.length], ['Senior', 'high', 3, 0]);
});

test('people are counted once, and workflows and companies stay apart', async () => {
  const jobs = await listJobSummaries({ organizationId: mine, workflowType: 'recruitment' });
  assert.equal(jobs.find((job) => job.title === 'Counted').applicantCount, 3);
  assert.equal(jobs.find((job) => job.title === 'Job 1').applicantCount, 0);
  assert.deepEqual((await listJobSummaries({ organizationId: mine, workflowType: 'employee-assessment' })).map((job) => job.title), ['Assessment']);
  assert.deepEqual(await listJobSummaries({ organizationId: 'nonsense' }), []);
});

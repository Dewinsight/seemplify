const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const express = require('express');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

const listing = require('../services/publicJobListing');
const DAY = 24 * 60 * 60 * 1000;

test('a job stays open until its deadline day ends', () => {
  const job = { applicationDeadline: '2026-05-10T00:00:00.000Z', candidateApplyLimit: 5, publicApplicationCount: 0 };
  assert.equal(listing.applicationState(job, new Date('2026-05-10T23:59:00Z')).applicationStatus, 'accepting');
  assert.deepEqual(listing.applicationState(job, new Date('2026-05-11T00:00:00Z')), { acceptsApplications: false, applicationStatus: 'closed' });
  assert.equal(listing.deadlinePassed({}), false);
  assert.equal(listing.applicationState({ candidateApplyLimit: 1, publicApplicationCount: 1 }).applicationStatus, 'full');
});

test('filter values keep commas, and the older comma list still works', () => {
  assert.deepEqual(listing.filterValues(['Lagos, Nigeria']), ['Lagos, Nigeria']);
  assert.deepEqual(listing.filterValues('Lagos,Abuja'), ['Lagos,Abuja', 'Lagos', 'Abuja']);
  assert.deepEqual(listing.filterValues({ $ne: '' }), []);
  assert.equal(listing.containsText({ $ne: '' }), null);
  assert.equal(new RegExp(listing.containsText('C++ (').$regex).test('C++ (senior)'), true);
});

let mongo;
let server;
let base;
const organization = new mongoose.Types.ObjectId();
const get = async (path) => { const response = await fetch(`${base}${path}`); return { status: response.status, body: await response.json() }; };
const titles = (result) => result.body.jobs.map((job) => job.title).sort();

before(async () => {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await mongoose.connect(mongo.getUri());
  const Job = require('../models/Job');
  const finance = new mongoose.Types.ObjectId();
  await require('../models/Organization').collection.insertOne({ _id: organization, name: 'Listing Test Ltd' });
  await require('../models/Department').collection.insertOne({ _id: finance, name: 'Finance', organization });
  const job = (title, more = {}) => ({ title, department: finance, location: 'Lagos, Nigeria', type: 'Full-time', level: 'Mid', description: 'd', requirements: 'r', organization, isPublic: true, status: 'active', workflowType: 'recruitment', candidateApplyLimit: 5, publicApplicationCount: 0, createdAt: new Date(), ...more });
  await Job.collection.insertMany([
    job('Accountant'),
    job('C++ (embedded) Engineer', { location: 'Abuja, Nigeria', applicationDeadline: new Date(Date.now() + 5 * DAY) }),
    job('Past deadline', { location: 'Jos, Nigeria', applicationDeadline: new Date(Date.now() - 3 * DAY) }),
    job('Staff assessment', { workflowType: 'employee-assessment', location: 'Kano, Nigeria' }),
    job('Draft', { status: 'draft' }),
    job('Bad department', { department: 'not-an-id', location: 'Lagos' })
  ].map((item, index) => ({ ...item, publicSlug: `listing-${index}`, internalSlug: `listing-${index}` })));
  const app = express();
  app.use('/api/jobs', require('../routes/job'));
  server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${server.address().port}/api/jobs/public`;
});

after(async () => {
  server?.closeAllConnections();
  server?.close();
  await mongoose.disconnect();
  await mongo?.stop();
});

test('a place with a comma in its name can be chosen', async () => {
  assert.deepEqual(titles(await get(`?${new URLSearchParams([['location[]', 'Lagos, Nigeria']])}`)), ['Accountant']);
  assert.ok(titles(await get(`?${new URLSearchParams({ location: 'Lagos, Nigeria' })}`)).includes('Accountant'));
  assert.deepEqual(titles(await get(`?${new URLSearchParams([['department[]', 'Finance'], ['location[]', 'Abuja, Nigeria']])}`)), ['C++ (embedded) Engineer']);
});

test('symbols in a search are plain text', async () => {
  for (const search of ['(', 'C++ (']) {
    const result = await get(`?${new URLSearchParams({ search })}`);
    assert.equal(result.status, 200);
    assert.deepEqual(titles(result), ['C++ (embedded) Engineer']);
  }
});

test('the list and its filters leave out closed, draft and staff-only jobs', async () => {
  const result = await get('');
  assert.deepEqual(titles(result), ['Accountant', 'Bad department', 'C++ (embedded) Engineer']);
  assert.deepEqual(result.body.filters.locations, ['Abuja, Nigeria', 'Lagos', 'Lagos, Nigeria']);
  assert.deepEqual(result.body.filters.departments, ['Finance']);
  assert.deepEqual(result.body.filters.companies.map((item) => item.name), ['Listing Test Ltd']);
  assert.equal((await get('?company=nonsense&page=-2&limit=x')).status, 200);
});

test('a job past its deadline opens but takes no applications', async () => {
  const Job = require('../models/Job');
  const { _id } = await Job.collection.findOne({ title: 'Past deadline' });
  const result = await get(`/${_id}?countView=false`);
  assert.equal(result.status, 200);
  assert.equal(result.body.acceptsApplications, false);
  assert.equal(result.body.applicationStatus, 'closed');
  assert.equal((await Job.collection.findOne({ _id })).analytics?.publicViews, undefined);
  await get(`/${_id}`);
  assert.equal((await Job.collection.findOne({ _id })).analytics.publicViews, 1);
  assert.equal((await get('/not-a-job')).status, 404);
});

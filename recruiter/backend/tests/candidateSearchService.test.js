const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

const Candidate = require('../models/Candidate');
const Department = require('../models/Department');
const Job = require('../models/Job');
const { candidateQuery, listCandidates } = require('../services/candidateSearchService');
const { candidateTotals, jobTotals } = require('../services/recruitmentTotalsService');
const id = () => new mongoose.Types.ObjectId();
const [mine, other, finance] = [id(), id(), id()];
const names = ({ candidates }) => candidates.map((candidate) => candidate.firstName);
let mongo;

before(async () => {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await mongoose.connect(mongo.getUri(), { autoIndex: false });
  await Candidate.createIndexes();
  const person = (firstName, day, more = {}) => ({ firstName, lastName: 'Test', email: `${firstName}@example.test`, organization: mine, status: 'New', position: 'Clerk', resumeText: 'general work', createdAt: new Date(2026, 0, day), ...more });
  await Candidate.collection.insertMany([
    person('Oluwaseun', 1), person('Ada', 2, { resumeText: 'Ran payroll and wrote C++ (embedded)', status: 'Hired' }),
    person('Bola', 3, { skills: 'JavaScript', resumeText: 'letter c only', language: 'klingon' }), person('Chi', 4, { coverLetter: 'I love payroll', position: 'Nurse' }),
    person('Hidden', 5, { resumeText: 'payroll', deletionState: 'tombstoned' }), person('Elsewhere', 6, { resumeText: 'payroll', organization: other })
  ]);
  await Department.collection.insertOne({ _id: finance, name: 'Finance', organization: mine });
  const job = (index, more) => ({ title: `J${index}`, organization: mine, type: 'Contract', status: 'active', department: finance, publicSlug: `s${index}`, internalSlug: `s${index}`, createdAt: new Date(2026, 0, 1), updatedAt: new Date(2026, 0, 11), ...more });
  await Job.collection.insertMany([job(1), job(2, { status: 'closed' }), job(3, { department: 'damaged' }), job(4, { organization: other })]);
});
after(async () => { await mongoose.disconnect(); await mongo?.stop(); });

test('search finds part of a name and whole words inside a CV or cover letter', async () => {
  assert.deepEqual(names(await listCandidates(mine, { search: 'olu' })), ['Oluwaseun']);
  assert.deepEqual(names(await listCandidates(mine, { search: 'PAYROLL' })), ['Chi', 'Ada']);
  assert.deepEqual(names(await listCandidates(mine, { search: 'script' })), ['Bola']);
  assert.deepEqual(names(await listCandidates(mine, { search: 'olu payroll' })), ['Chi', 'Ada', 'Oluwaseun']);
  assert.deepEqual(names(await listCandidates(mine, { search: 'payroll', status: 'Hired' })), ['Ada']);
});

test('punctuation is searched for as typed instead of failing', async () => {
  assert.deepEqual(names(await listCandidates(mine, { search: 'c++' })), ['Ada']);
  for (const search of ['(', '"', '\\', '[a', '-payroll-', '   ']) await listCandidates(mine, { search });
});

test('pages and totals agree, and CVs stay out of the list', async () => {
  const [first, second] = [await listCandidates(mine, { search: 'test', limit: 3 }), await listCandidates(mine, { search: 'test', limit: 3, page: 2 })];
  assert.deepEqual([first.total, first.totalPages, [...names(first), ...names(second)]], [4, 2, ['Chi', 'Bola', 'Ada', 'Oluwaseun']]);
  const all = await listCandidates(mine, { limit: 'x' });
  assert.equal(all.total, 4);
  assert.equal(all.candidates.some((candidate) => 'resumeText' in candidate || 'coverLetter' in candidate), false);
});

test('a CV word is looked up in the index', async () => {
  const plan = await Candidate.find({ organization: mine, $text: { $search: 'payroll' } }).explain('executionStats');
  assert.ok(plan.executionStats.totalDocsExamined <= 3);
});

test('search still works while the index is missing', async () => {
  await Candidate.collection.dropIndex('candidate_cv_words');
  assert.deepEqual(names(await listCandidates(mine, { search: 'payroll' })), ['Chi', 'Ada']);
  assert.equal((await candidateQuery(mine, { search: 'x' })).$or.some((condition) => condition.resumeText), true);
});

test('totals count one company in the database', async () => {
  const since = new Date(2026, 0, 2, 12);
  const people = await candidateTotals(String(mine), { since });
  assert.deepEqual([people.total, people.byStatus, people.byPosition, people.recent], [4, { New: 3, Hired: 1 }, { Clerk: 3, Nurse: 1 }, 2]);
  const jobs = await jobTotals(mine, { since });
  assert.deepEqual([jobs.total, jobs.active, jobs.recent, jobs.averageDaysToFill], [3, 2, 0, 10]);
  assert.deepEqual(jobs.byDepartment, { Finance: { total: 2, open: 1 }, Unassigned: { total: 1, open: 1 } });
  await assert.rejects(candidateTotals(undefined), /Organization context/);
});

'use strict';

/**
 * Real legacy payroll history for tests (SS-16 phase 6 review): synthetic
 * profiles, then legacy runs made the way the app makes them, through the
 * real salary-profile routes (routes/payroll.js), never inserted by hand:
 *
 *   POST /runs (HR)                      -> calculating -> calculated
 *   POST /runs/:id/submit-for-approval   -> pending_approval
 *   POST /runs/:id/approve (the owner)   -> approved (separation of duties)
 *   POST /runs/:id/finalize (HR)         -> exported, with the payslips the
 *                                           legacy engine really writes
 *
 * No legacy path ever moves a run to 'paid'. A run can be stopped earlier
 * (`stopAt: 'calculated'`) to leave it unfinished.
 *
 * Used by the replica-set and standalone suites and by the browser stack
 * (e2e/payRunsStack.js). The leave service is external, so it answers "no
 * unpaid leave" while a run is calculated. Synthetic data only: example.test
 * addresses, placeholder bank and pension numbers.
 */

const express = require('express');
const mongoose = require('mongoose');
const taxJurisdictionService = require('../services/TaxJurisdictionService');
const employerEntityService = require('../services/PayrollEmployerEntityService');
const LeaveIntegrationService = require('../services/LeaveIntegrationService');

const ROLES = { hr: 'hr_manager', owner: 'owner' };

function personFor(organizationId, who) {
  const sub = `${who}-${organizationId}`;
  return { id: sub, sub, name: `Legacy ${who}`, email: `${who}@example.test`, currentOrganization: { id: organizationId, role: ROLES[who] } };
}

/** A synthetic legacy salary profile. `employee`: { userId, employeeId?, name, basic, housing?, transport?, rent?, status?, workTerms?, deductions? }. */
function profileDoc(organizationId, entityId, employee) {
  const terminated = employee.status === 'terminated';
  return {
    userId: employee.userId,
    organizationId,
    employerEntityId: entityId,
    basicSalary: employee.basic,
    currency: 'NGN',
    status: employee.status || 'active',
    isActive: !terminated,
    payFrequency: 'monthly',
    payrollFlags: { includeInNextRun: !terminated },
    ...(employee.workTerms ? { workTerms: employee.workTerms } : {}),
    employeeInfo: { name: employee.name, email: `${employee.userId}@example.test`, employeeId: employee.employeeId || employee.userId.toUpperCase(), dateOfJoining: new Date('2024-01-08') },
    allowances: [
      ...(employee.housing ? [{ type: 'hra', name: 'Housing', amount: employee.housing, isActive: true }] : []),
      ...(employee.transport ? [{ type: 'transport', name: 'Transport', amount: employee.transport, isActive: true }] : []),
    ],
    recurringDeductions: employee.deductions || [],
    taxConfig: { jurisdictionCode: 'NG', taxId: 'TEST-TIN-0001', employeeTaxInputs: { annualRentPaid: employee.rent || 0 } },
    statutoryContributions: { pensionOptIn: true, pensionAccountNumber: 'PEN000000000001' },
    bankAccounts: [{ isPrimary: true, accountName: 'Synthetic Account', accountNumber: '0000000001', bankName: 'Example Test Bank', branchCode: '999', isVerified: true }],
    paySetupRevision: 0,
    createdAt: new Date('2024-01-08'),
  };
}

/** The organization's NG employer (the global NG pack must be seeded: taxJurisdictionService.seedGlobalDefaults()). */
async function employerOf(organizationId) {
  const entity = await employerEntityService.ensureDefaultDraft(organizationId, 'NG', { userId: `owner-${organizationId}` });
  if (!entity) throw new Error('The NG employer could not be made: seed the global tax defaults first.');
  return new mongoose.Types.ObjectId(String(entity._id || entity.id));
}

/** Insert the profiles (once). Returns the employer entity id. */
async function seedProfiles(organizationId, employees) {
  const entityId = await employerOf(organizationId);
  const profiles = mongoose.connection.db.collection('payrollprofiles');
  for (const employee of employees) {
    await profiles.updateOne(
      { organizationId, userId: employee.userId },
      { $setOnInsert: profileDoc(organizationId, entityId, employee) },
      { upsert: true },
    );
  }
  return entityId;
}

/** A throwaway HTTP server with the real legacy routes and a session stub. */
async function legacyApp(organizationId) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.session = { user: personFor(organizationId, req.headers['x-legacy-user'] || 'hr') };
    next();
  });
  app.use('/api/payroll', require('../routes/payroll'));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/payroll`;
  const call = async (method, route, who, body) => {
    const response = await fetch(`${base}${route}`, {
      method, headers: { 'x-legacy-user': who, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch (error) { json = null; }
    return { status: response.status, body: json, text };
  };
  return { call, close: () => new Promise((resolve) => server.close(resolve)) };
}

function expectStatus(result, status, what) {
  if (result.status !== status) {
    throw new Error(`Legacy ${what} answered ${result.status}, expected ${status}: ${String(result.text).slice(0, 500)}`);
  }
}

/** The leave service is external: no unpaid leave while `work` runs. */
async function withoutLeaveService(work) {
  const original = LeaveIntegrationService.prototype.getUnpaidLeaveSummary;
  LeaveIntegrationService.prototype.getUnpaidLeaveSummary = async () => ({ unpaidDays: 0, workingDaysInPeriod: 20 });
  try {
    return await work();
  } finally {
    LeaveIntegrationService.prototype.getUnpaidLeaveSummary = original;
  }
}

/**
 * One legacy run for { year, month } through the real routes, finalized
 * (exported) unless `stopAt: 'calculated'`. `workInputs` as POST /runs takes
 * them (hours for hourly staff). Returns { runId, status }.
 */
async function legacyRun(organizationId, { year, month, paymentDate, workInputs = [], stopAt = 'exported' }) {
  const entityId = await employerOf(organizationId);
  const { call, close } = await legacyApp(organizationId);
  try {
    return await withoutLeaveService(async () => {
      const created = await call('POST', '/runs', 'hr', {
        month, year, employerEntityId: String(entityId), paymentDate: paymentDate || `${year}-${String(month).padStart(2, '0')}-25`, workInputs,
      });
      expectStatus(created, 201, 'POST /runs');
      const runId = String(created.body.run._id);
      if (created.body.run.status !== 'calculated') {
        throw new Error(`The legacy run calculated as ${created.body.run.status}: ${JSON.stringify(created.body.errors || created.body.run.errors || []).slice(0, 500)}`);
      }
      if (stopAt === 'calculated') return { runId, status: 'calculated' };
      expectStatus(await call('POST', `/runs/${runId}/submit-for-approval`, 'hr', {}), 200, 'submit-for-approval');
      const approved = await call('POST', `/runs/${runId}/approve`, 'owner', {});
      expectStatus(approved, 200, 'approve');
      const finalized = await call('POST', `/runs/${runId}/finalize`, 'hr', {});
      expectStatus(finalized, 200, 'finalize');
      const run = await mongoose.connection.db.collection('payrollruns').findOne({ _id: new mongoose.Types.ObjectId(runId) }, { projection: { status: 1 } });
      return { runId, status: run.status };
    });
  } finally {
    await close();
  }
}


/**
 * The legacy finalize needs transactions, so a standalone mongod cannot run
 * the real lifecycle. Standalone suites build the history on a throwaway
 * replica set instead (`build` runs while mongoose is connected to it) and
 * copy the documents and indexes the legacy code wrote, unchanged. Mongoose
 * must not be connected when this is called. Returns
 * { collectionName: { docs, indexes } }.
 */
async function replicaSetHistory(build) {
  // eslint-disable-next-line global-require
  const { MongoMemoryReplSet } = require('mongodb-memory-server');
  const replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    binary: { version: process.env.MONGOMS_VERSION || '8.0.28' },
    instanceOpts: [{ launchTimeout: 60000 }],
  });
  try {
    await mongoose.connect(replSet.getUri('legacy_history_builder'));
    await build();
    const { db } = mongoose.connection;
    const dump = {};
    for (const { name } of await db.listCollections().toArray()) {
      dump[name] = { docs: await db.collection(name).find({}).toArray(), indexes: await db.collection(name).indexes() };
    }
    return dump;
  } finally {
    await mongoose.disconnect();
    // The default connection is reused next: forget that this one had transactions.
    // eslint-disable-next-line global-require
    require('../models/PayTemplate').setTransactionSupportForTesting(mongoose.connection, undefined);
    await replSet.stop();
  }
}

/** Copy a replicaSetHistory dump (documents and indexes) into the connected database, skipping `except` collections. */
async function restoreHistory(dump, { except = [] } = {}) {
  const { db } = mongoose.connection;
  const existing = new Set((await db.listCollections().toArray()).map((collection) => collection.name));
  for (const [name, { docs, indexes }] of Object.entries(dump)) {
    if (except.includes(name)) continue;
    if (!existing.has(name)) await db.createCollection(name);
    const specs = indexes.filter((index) => index.name !== '_id_').map(({ v, ns, ...spec }) => spec);
    if (specs.length > 0) await db.collection(name).createIndexes(specs);
    if (docs.length > 0) await db.collection(name).insertMany(docs.map((doc) => ({ ...doc })));
  }
}

module.exports = { replicaSetHistory, restoreHistory, seedProfiles, legacyRun, profileDoc, employerOf, withoutLeaveService, legacyApp, taxJurisdictionService };

/**
 * Plan limits in Payroll, over real HTTP and MongoDB. Identity's answer is the
 * only thing replaced. Plans without the new limits must behave as before.
 */
const express = require('express');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

jest.mock('../idpSubscriptionService', () => ({ verifySubscriptionAccess: jest.fn() }));
const idp = require('../idpSubscriptionService');
const planAllowance = require('../planAllowance');
const outputService = require('../PayRunOutputService');
const PayTemplate = require('../../models/PayTemplate');
const PayTemplateVersion = require('../../models/PayTemplateVersion');
const PayrollProfile = require('../../models/PayrollProfile');
const PayrollEmployerEntity = require('../../models/PayrollEmployerEntity');

jest.setTimeout(300000);

let replSet; let server; let baseUrl; let session; let number = 0;
let ORG;
const plan = (limits, extra = {}) => ({ allowed: true, subscription: { limits, ...extra } });

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ binary: { version: process.env.MONGOMS_VERSION || '8.0.28' }, replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await mongoose.connect(replSet.getUri('payroll_plan_rs_test'));
  await Promise.all([PayTemplate, PayTemplateVersion, PayrollProfile, PayrollEmployerEntity].map((model) => model.init()));
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = session; next(); });
  app.use('/employer-entities', require('../../routes/employer-entities'));
  app.use('/pay-templates', require('../../routes/payTemplates'));
  app.use('/pay-runs', require('../../routes/payRuns'));
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  if (replSet) await replSet.stop();
});
beforeEach(() => {
  number += 1;
  ORG = `org-plan-${number}`;
  session = { user: { id: 'owner', sub: 'owner', name: 'Owner', accessToken: 'pass', currentOrganization: { id: ORG, role: 'owner' } } };
  idp.verifySubscriptionAccess.mockReset();
});

async function call(method, route, body) {
  const response = await fetch(`${baseUrl}${route}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: response.status, body: await response.json() };
}
const addCompany = (name, countryCode, currency) => call('POST', '/pay-templates/companies', { name, countryCode, currency });
const addTemplate = (name, countryCode) => call('POST', '/pay-templates', { name, countryCode, currency: 'USD' });

test('a plan without the new limits allows any number of companies and countries', async () => {
  idp.verifySubscriptionAccess.mockResolvedValue(plan({ maxMembers: 10 }));
  for (const [name, country, currency] of [['A', 'NG', 'NGN'], ['B', 'RW', 'RWF'], ['C', 'GH', 'GHS'], ['D', 'KE', 'KES']]) {
    expect((await addCompany(name, country, currency)).status).toBe(201);
  }
});

test('the company limit counts active companies only and covers every way to add one', async () => {
  idp.verifySubscriptionAccess.mockResolvedValue(plan({ maxCompanies: 2, maxCountries: null }));
  const first = await addCompany('One', 'NG', 'NGN');
  await addCompany('Two', 'NG', 'NGN');
  const third = await addCompany('Three', 'NG', 'NGN');
  expect(third).toMatchObject({ status: 403, body: { code: 'PLAN_COMPANY_LIMIT', error: expect.stringContaining('2 companies') } });
  const older = await call('POST', '/employer-entities', { code: 'THREE', legalName: 'Three', countryCode: 'NG', jurisdictionCode: 'NG', defaultCurrency: 'NGN', status: 'active' });
  expect(older).toMatchObject({ status: 403, body: { code: 'PLAN_COMPANY_LIMIT' } });

  // Renaming is not adding. Closing one makes room, and reopening it is checked again.
  const id = first.body.company.id;
  expect((await call('PUT', `/pay-templates/companies/${id}`, { name: 'One renamed' })).status).toBe(200);
  expect((await call('PUT', `/pay-templates/companies/${id}`, { status: 'inactive' })).status).toBe(200);
  expect((await addCompany('Three', 'NG', 'NGN')).status).toBe(201);
  expect(await call('PUT', `/pay-templates/companies/${id}`, { status: 'active' })).toMatchObject({ status: 403, body: { code: 'PLAN_COMPANY_LIMIT' } });
  expect((await call('PUT', `/employer-entities/${id}`, { status: 'active' })).status).toBe(403);
  expect(await PayrollEmployerEntity.countDocuments({ organizationId: ORG, status: 'active' })).toBe(2);
});

test('the country limit covers companies and pay templates', async () => {
  idp.verifySubscriptionAccess.mockResolvedValue(plan({ maxCompanies: null, maxCountries: 1 }));
  const nigeria = await addCompany('Lagos', 'NG', 'NGN');
  expect((await addCompany('Abuja', 'NG', 'NGN')).status).toBe(201);
  expect(await addCompany('Kigali', 'RW', 'RWF')).toMatchObject({ status: 403, body: { code: 'PLAN_COUNTRY_LIMIT', error: expect.stringContaining('1 country') } });
  expect(await addTemplate('Rwanda staff', 'RW')).toMatchObject({ status: 403, body: { code: 'PLAN_COUNTRY_LIMIT' } });
  const template = await addTemplate('Nigeria staff', 'NG');
  expect(template.status).toBe(201);
  const moved = await call('PUT', `/pay-templates/${template.body.template.id}`, { countryCode: 'RW', expectedVersion: template.body.template.version });
  expect(moved).toMatchObject({ status: 403, body: { code: 'PLAN_COUNTRY_LIMIT' } });
  expect((await call('PUT', `/pay-templates/companies/${nigeria.body.company.id}`, { countryCode: 'RW' })).status).toBe(403);
  expect(await PayTemplate.countDocuments({ organizationId: ORG, countryCode: 'RW' })).toBe(0);
});

test('another organisation’s companies do not count', async () => {
  idp.verifySubscriptionAccess.mockResolvedValue(plan({ maxCompanies: 1, maxCountries: 1 }));
  expect((await addCompany('Only', 'NG', 'NGN')).status).toBe(201);
  session = { user: { ...session.user, currentOrganization: { id: `${ORG}-other`, role: 'owner' } } };
  expect((await addCompany('Only', 'RW', 'RWF')).status).toBe(201);
});

test('when Identity cannot answer, the last known plan of the same organisation is used, else nothing is refused', async () => {
  idp.verifySubscriptionAccess.mockResolvedValue({ allowed: false, reason: 'verification_error' });
  session.planAllowance = { organizationId: 'someone-else', maxCompanies: 0, maxCountries: 0, bankFiles: 'preview' };
  expect((await addCompany('First', 'NG', 'NGN')).status).toBe(201);
  planAllowance.remember(session, ORG, { limits: { maxCompanies: 1 } });
  expect((await addCompany('Second', 'NG', 'NGN')).status).toBe(403);
});

test('a preview plan shows the payments but never makes the file', async () => {
  const make = jest.spyOn(outputService, 'exportBankFile').mockRejectedValue(Object.assign(new Error('reached'), { statusCode: 409 }));
  jest.spyOn(outputService, 'getOutputs').mockResolvedValue({ bankFile: { rowCount: 3 } });
  const id = String(new mongoose.Types.ObjectId());
  idp.verifySubscriptionAccess.mockResolvedValue(plan({}, { bankFiles: 'preview' }));
  expect((await call('GET', `/pay-runs/${id}/outputs`)).body.bankFile).toEqual({ rowCount: 3, previewOnly: true });
  expect(await call('POST', `/pay-runs/${id}/bank-file`, { expectedRevision: 1 })).toMatchObject({ status: 403, body: { code: 'PLAN_BANK_FILE_PREVIEW' } });
  expect(make).not.toHaveBeenCalled();
  idp.verifySubscriptionAccess.mockResolvedValue(plan({}));
  expect((await call('GET', `/pay-runs/${id}/outputs`)).body.bankFile).toEqual({ rowCount: 3 });
  expect((await call('POST', `/pay-runs/${id}/bank-file`, { expectedRevision: 1 })).status).toBe(409);
  expect(make).toHaveBeenCalledTimes(1);
});

test('bank files are refused only on a preview plan', async () => {
  const req = { session };
  idp.verifySubscriptionAccess.mockResolvedValue(plan({}));
  await expect(planAllowance.assertBankFile(planAllowance.forRequest(req, ORG))).resolves.toBeUndefined();
  idp.verifySubscriptionAccess.mockResolvedValue(plan({}, { bankFiles: 'preview' }));
  await expect(planAllowance.assertBankFile(planAllowance.forRequest(req, ORG))).rejects.toMatchObject({ statusCode: 403, code: 'PLAN_BANK_FILE_PREVIEW' });
});

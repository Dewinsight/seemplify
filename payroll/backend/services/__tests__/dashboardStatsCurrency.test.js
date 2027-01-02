const express = require('express');

jest.mock('../../middleware/rbac', () => {
  const allow = (req, _res, next) => {
    req.session = { user: { sub: 'u1' }, currentOrganizationId: 'org-1' };
    req.currentOrganization = { id: 'org-1', role: 'owner' };
    next();
  };
  return {
    requireAuth: allow, requireHRAdmin: allow, requireManager: allow, requirePermission: () => allow, canManagePayroll: () => true, hasPermission: () => true,
  };
});
jest.mock('../../models/PayrollProfile', () => ({ findOne: jest.fn() }));
jest.mock('../../models/PayTemplate', () => ({ findOne: jest.fn() }));
jest.mock('../../models/Payslip', () => ({ find: jest.fn() }));
jest.mock('../../models/PayrollRun', () => ({ findOne: jest.fn(() => ({ sort: async () => null })) }));
jest.mock('../CurrencyService', () => ({ ...jest.requireActual('../CurrencyService'), convert: jest.fn() }));
jest.mock('../OrganizationCurrencyService', () => ({
  getPolicy: jest.fn(async () => ({ functionalCurrency: 'USD', reportingCurrency: 'USD' })),
  getCompanyCurrency: jest.fn(async () => 'NGN'),
  assertReportingCurrency: jest.fn(async (_organizationId, code) => code),
  getMinorUnits: jest.fn(async () => 2),
}));

const PayrollProfile = require('../../models/PayrollProfile');
const PayTemplate = require('../../models/PayTemplate');
const Payslip = require('../../models/Payslip');
const currencyService = require('../CurrencyService');
const organizationCurrencyService = require('../OrganizationCurrencyService');
const payrollRouter = require('../../routes/payroll');

const slip = (currency, grossPay) => ({
  currency, userId: 'u1', payPeriod: { paymentDate: new Date('2027-01-31') },
  earningsSummary: { grossPay }, deductionsSummary: {}, taxBreakdown: { taxAmount: 10 }, netPay: grossPay - 10,
});

describe('dashboard pay currency', () => {
  let server;
  beforeAll(async () => {
    const app = express().use('/api/payroll', payrollRouter);
    await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  });
  afterAll(() => new Promise((resolve) => server.close(resolve)));

  async function stats({ profile = null, payslips = [], templateCurrency = null }) {
    PayrollProfile.findOne.mockResolvedValue(profile);
    Payslip.find.mockReturnValue({ sort: async () => payslips });
    PayTemplate.findOne.mockReturnValue({ select: () => ({ lean: async () => (templateCurrency ? { currency: templateCurrency } : null) }) });
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/payroll/dashboard-stats`);
    expect(response.status).toBe(200);
    return response.json();
  }

  test('someone not set up for pay sees the company currency, not the USD a blank profile carries', async () => {
    await expect(stats({ profile: { currency: 'USD', basicSalary: 0 } })).resolves.toMatchObject({ currency: 'NGN', companyCurrency: 'NGN', ytd: { netPay: 0 } });
    await expect(stats({})).resolves.toMatchObject({ currency: 'NGN' });
  });

  test('the pay template decides before the first payslip, looked up in this company only', async () => {
    const body = await stats({ profile: { currency: 'USD', payTemplate: { templateId: 't1' } }, templateCurrency: 'GBP' });
    expect(body).toMatchObject({ currency: 'GBP', paymentCurrency: 'GBP', companyCurrency: 'NGN' });
    expect(PayTemplate.findOne).toHaveBeenLastCalledWith({ _id: 't1', organizationId: 'org-1' });
  });

  test('payslip amounts are shown as paid, never converted', async () => {
    currencyService.convert.mockClear();
    const body = await stats({ payslips: [slip('NGN', 500), slip('NGN', 400)] });
    expect(body).toMatchObject({ currency: 'NGN', ytd: { grossEarnings: 900, totalTax: 20, netPay: 880 } });
    expect(currencyService.convert).not.toHaveBeenCalled();
  });

  test('payslips in two currencies still use the saved reporting currency', async () => {
    currencyService.convert.mockResolvedValue({ rate: 2 });
    await expect(stats({ payslips: [slip('NGN', 500), slip('USD', 100)] })).resolves.toMatchObject({ currency: 'USD', isMultiCurrency: true, ytd: { grossEarnings: 1100 } });
  });

  test('a pay currency switched off since falls back to the company currency', async () => {
    organizationCurrencyService.assertReportingCurrency.mockRejectedValueOnce(new Error('not enabled'));
    await expect(stats({ profile: { currency: 'GBP', basicSalary: 100 } })).resolves.toMatchObject({ currency: 'NGN' });
  });
});

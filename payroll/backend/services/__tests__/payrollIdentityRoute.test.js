const express = require('express');
const axios = require('axios');

jest.mock('axios');

jest.mock('../peopleTransitionsClient', () => ({
  getTransitionSummaries: jest.fn().mockResolvedValue({ summaries: [] }),
  startMemberOnboarding: jest.fn(),
  remindMemberOnboarding: jest.fn(),
}));

jest.mock('../../middleware/rbac', () => {
  const allow = (req, _res, next) => {
    req.session = {
      user: {
        sub: 'admin-idp-sub',
        name: 'Payroll Admin',
        accessToken: 'verified-session-token',
      },
      currentOrganizationId: 'org-idp',
    };
    req.currentOrganization = { id: 'org-idp', role: 'owner' };
    next();
  };

  return {
    requireAuth: allow,
    requireHRAdmin: allow,
    requireManager: allow,
    requirePermission: () => allow,
  };
});

jest.mock('../../models/PayrollProfile', () => {
  class PayrollProfileMock {
    constructor(values) {
      Object.assign(this, values);
      this.save = jest.fn().mockResolvedValue(this);
    }
  }

  PayrollProfileMock.findOne = jest.fn();
  PayrollProfileMock.find = jest.fn();
  PayrollProfileMock.countDocuments = jest.fn();
  PayrollProfileMock.updateMany = jest.fn();
  return PayrollProfileMock;
});

jest.mock('../OrganizationCurrencyService', () => ({
  getPolicy: jest.fn().mockResolvedValue({}),
  getDefaultPaymentCurrency: jest.fn().mockResolvedValue('NGN'),
  assertPaymentCurrency: jest.fn(async (_organizationId, currency) => currency),
}));

jest.mock('../PayrollCountryAutomationService', () => ({
  reconcileProfile: jest.fn().mockResolvedValue({
    country: null,
    employer: null,
    employerAmbiguous: false,
    paymentReady: true,
    bankComplete: false,
    taxErrors: [],
  }),
  applyReadiness: jest.fn(),
}));

const PayrollProfile = require('../../models/PayrollProfile');
const peopleTransitionsClient = require('../peopleTransitionsClient');
const payrollRouter = require('../../routes/payroll');

async function startApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/payroll', payrollRouter);
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  return {
    server,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
  };
}

describe('payroll identity ownership routes', () => {
  let server;
  let baseUrl;

  beforeEach(async () => {
    jest.clearAllMocks();
    ({ server, baseUrl } = await startApp());
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  test('retires arbitrary payroll-only employee creation', async () => {
    const response = await fetch(`${baseUrl}/api/payroll/profiles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userId: 'ghost-worker',
        employeeInfo: { name: 'Payroll-only Person' },
        basicSalary: 100000,
      }),
    });

    expect(response.status).toBe(410);
    await expect(response.json()).resolves.toMatchObject({
      code: 'PAYROLL_PROFILE_REQUIRES_IDP_MEMBER',
      replacement: '/api/payroll/profiles/sync-from-idp',
    });
    expect(axios.get).not.toHaveBeenCalled();
    expect(PayrollProfile.findOne).not.toHaveBeenCalled();
  });

  test('does not configure a person absent from the selected IDP organization', async () => {
    axios.get.mockRejectedValueOnce({
      response: { status: 404, data: { error: 'Member not found' } },
    });

    const response = await fetch(`${baseUrl}/api/payroll/profiles/sync-from-idp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: 'not-an-org-member' }),
    });

    expect(response.status).toBe(404);
    expect(PayrollProfile.findOne).not.toHaveBeenCalled();
  });

  test('initializes payroll-owned onboarding data from Recruiter rather than IDP', async () => {
    axios.get.mockResolvedValueOnce({
      data: {
        id: 'member-record-id',
        sub: 'verified-idp-sub',
        name: 'Verified IDP Worker',
        email: 'verified@example.invalid',
        employeeId: 'IDP-0042',
        designation: 'Analyst',
        departmentName: 'Operations',
        teamIds: ['team-ops'],
        teamNames: ['Operations'],
        payrollSync: { personalInfo: { mailingAddress: { country: 'Nigeria' } } },
      },
    });
    peopleTransitionsClient.getTransitionSummaries.mockResolvedValueOnce({
      summaries: [{
        subjectId: 'verified-idp-sub',
        payrollSync: {
          taxInfo: { taxId: 'TAX-0042' },
          banking: {
            country: 'Nigeria',
            accounts: [{
              country: 'Nigeria',
              bankName: 'Example Bank',
              accountHolderName: 'Verified IDP Worker',
              accountNumber: '0123456789',
              bankCode: '999',
              isPrimary: true,
            }],
          },
          dependentsDeclaration: { status: 'provided', count: 2 },
        },
      }],
    });
    PayrollProfile.findOne.mockResolvedValueOnce(null);

    const response = await fetch(`${baseUrl}/api/payroll/profiles/sync-from-idp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userId: 'member-record-id',
        employeeInfo: { name: 'Forged Browser Name' },
      }),
    });
    const payload = await response.json();

    expect(response.status).toBe(201);
    expect(payload).toMatchObject({
      identitySource: 'identity_provider',
      existed: false,
      profile: {
        userId: 'verified-idp-sub',
        organizationId: 'org-idp',
        employeeInfo: {
          name: 'Verified IDP Worker',
          email: 'verified@example.invalid',
          employeeId: 'IDP-0042',
        },
        basicSalary: 0,
        taxConfig: {
          taxId: 'TAX-0042',
          dependents: 2,
        },
        bankAccounts: [expect.objectContaining({
          bankName: 'Example Bank',
          accountNumber: '0123456789',
        })],
      },
    });
    expect(payload.profile.employeeInfo.name).not.toBe('Forged Browser Name');
  });

  test('uses the live IDP host for roster sync when production has no explicit issuer environment', async () => {
    const originalNodeEnv = process.env.NODE_ENV;
    const environmentKeys = ['IDP_URL', 'IDP_ISSUER_URL', 'OIDC_ISSUER_URL', 'OIDC_ISSUER'];
    const originalEnvironment = Object.fromEntries(environmentKeys.map((key) => [key, process.env[key]]));
    process.env.NODE_ENV = 'production';
    environmentKeys.forEach((key) => delete process.env[key]);
    axios.get.mockResolvedValueOnce({
      data: { organizationId: 'org-idp', members: [] },
    });

    try {
      const response = await fetch(`${baseUrl}/api/payroll/idp/members`);

      expect(response.status).toBe(200);
      expect(axios.get).toHaveBeenCalledWith(
        'https://auth.seemplifyai.com/api/organizations/org-idp/members',
        expect.objectContaining({
          headers: { Authorization: 'Bearer verified-session-token' },
        })
      );
    } finally {
      process.env.NODE_ENV = originalNodeEnv;
      environmentKeys.forEach((key) => {
        if (originalEnvironment[key] === undefined) delete process.env[key];
        else process.env[key] = originalEnvironment[key];
      });
    }
  });

  test('loads teams from the IDP teams router instead of an unmounted organization path', async () => {
    axios.get.mockResolvedValueOnce({ data: [] });

    const response = await fetch(`${baseUrl}/api/payroll/idp/teams`);

    expect(response.status).toBe(200);
    expect(axios.get).toHaveBeenCalledWith(
      'http://localhost:4000/api/teams/organizations/org-idp/teams',
      expect.objectContaining({
        headers: { Authorization: 'Bearer verified-session-token' },
      })
    );
  });

  test.each(['members', 'teams'])('an expired Identity pass asks for sign-in instead of an empty %s list', async (list) => {
    axios.get.mockRejectedValueOnce({ response: { status: 401, data: { error: 'Token expired' } } });
    const expired = await fetch(`${baseUrl}/api/payroll/idp/${list}`);
    expect(expired.status).toBe(401);
    await expect(expired.json()).resolves.toMatchObject({ code: 'SIGN_IN_EXPIRED' });

    axios.get.mockRejectedValueOnce({ response: { status: 403, data: { error: 'Forbidden' } } });
    const refused = await fetch(`${baseUrl}/api/payroll/idp/${list}`);
    expect(refused.status).toBe(200);
    await expect(refused.json()).resolves.toMatchObject({ [list]: [], syncAvailable: false });
  });

  test('starts onboarding in Recruiter People Transitions instead of the retired IDP workflow', async () => {
    peopleTransitionsClient.startMemberOnboarding.mockResolvedValueOnce({
      transitionId: 'transition-1',
      status: 'pending',
    });

    const response = await fetch(`${baseUrl}/api/payroll/idp/onboarding/assign`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        memberId: 'member-1',
        email: 'member@example.invalid',
        name: 'Example Member',
      }),
    });

    expect(response.status).toBe(201);
    expect(peopleTransitionsClient.startMemberOnboarding).toHaveBeenCalledWith(expect.objectContaining({
      idpOrganizationId: 'org-idp',
      member: expect.objectContaining({
        id: 'member-1',
        email: 'member@example.invalid',
      }),
    }));
    expect(axios.post).not.toHaveBeenCalled();
  });

  test('retires the manual legacy onboarding status override', async () => {
    const response = await fetch(`${baseUrl}/api/payroll/idp/onboarding/members/member-1/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'completed' }),
    });

    expect(response.status).toBe(410);
    expect(axios.patch).not.toHaveBeenCalled();
  });
});

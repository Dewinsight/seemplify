/**
 * SS-16 phase 4 review B1: the automation hub's payroll.finalize_run must not
 * approve a pay template run (those are approved level by level through
 * /api/payroll/pay-runs, which writes the payslips). The HMAC verifier is
 * replaced by a pass-through; no database. Synthetic data only.
 */
jest.mock('../automationHubSecurity', () => ({ createVerifier: () => (_req, _res, next) => next() }));

const express = require('express');
const PayrollRun = require('../../models/PayrollRun');
const automationRouter = require('../../routes/automation');

let server;
let baseUrl;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/automation/actions', automationRouter);
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${server.address().port}/api/automation/actions`;
});
afterAll(async () => { await new Promise((resolve) => server.close(resolve)); });
afterEach(() => jest.restoreAllMocks());

test('finalize_run refuses a pending pay template run with 409 and saves nothing', async () => {
  const save = jest.fn();
  const addApproval = jest.fn();
  jest.spyOn(PayrollRun, 'findOne').mockResolvedValue({
    _id: '0123456789abcdef01234567', organizationId: 'org-synthetic', engine: 'templates', status: 'pending_approval',
    createdBy: 'hr-a', approvalHistory: [], save, addApproval,
  });
  const response = await fetch(`${baseUrl}/payroll.finalize_run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      organizationId: 'org-synthetic', actorId: 'owner-a', subjectId: '0123456789abcdef01234567',
      input: { runId: '0123456789abcdef01234567', approvalId: 'approval-1', runRevision: '0', totalsHash: 'x' },
      authorizationContext: { role: 'owner' },
    }),
  });
  expect(response.status).toBe(409);
  expect((await response.json()).code).toBe('PAY_RUN_TEMPLATE_ENGINE');
  expect(addApproval).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
});

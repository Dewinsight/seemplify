/**
 * SS-16 phase 4: approval policy validation and the per-level decision
 * (who may approve or reject the current level). Pure functions, no database.
 */
const { normalizePolicy, presetPolicy, snapshotOf, PRESETS } = require('../PayRunApprovalPolicyService');
const { _internal: { decisionFor } } = require('../PayRunService');

describe('normalizePolicy', () => {
  test.each(Object.keys(PRESETS))('preset %s', (key) => {
    const policy = normalizePolicy({ preset: key });
    expect(policy).toEqual({ preset: key, levels: PRESETS[key].levels, requireSeparationOfDuties: PRESETS[key].requireSeparationOfDuties });
  });

  test('an unknown preset is refused', () => {
    expect(() => normalizePolicy({ preset: 'ceo_approves' })).toThrow(expect.objectContaining({ statusCode: 400, code: 'PAY_RUN_POLICY_INVALID' }));
  });

  test('custom levels that equal a preset are that preset', () => {
    const policy = normalizePolicy({
      requireSeparationOfDuties: true,
      levels: [
        { name: 'HR review', roles: ['owner', 'hr_manager', 'admin'], minimumApprovals: 1 },
        { name: 'Finance approval', roles: ['payroll_finance'] },
      ],
    });
    expect(policy.preset).toBe('hr_reviews_finance_approves');
    expect(policy.levels[0].roles).toEqual(['hr_manager', 'admin', 'owner']); // stored in a fixed order
  });

  test('separation of duties defaults to on for custom levels', () => {
    expect(normalizePolicy({ levels: [{ name: 'Finance', roles: ['payroll_finance'] }] })).toMatchObject({ preset: 'custom', requireSeparationOfDuties: true });
  });

  test.each([
    [{ levels: [] }, 'LEVEL_COUNT'],
    [{ levels: [1, 2, 3, 4].map((n) => ({ name: `L${n}`, roles: ['hr_manager'] })) }, 'LEVEL_COUNT'],
    [{ levels: [{ name: ' ', roles: ['hr_manager'] }] }, 'NAME_REQUIRED'],
    [{ levels: [{ name: 'x'.repeat(61), roles: ['hr_manager'] }] }, 'NAME_REQUIRED'],
    [{ levels: [{ name: 'L', roles: [] }] }, 'ROLES_REQUIRED'],
    [{ levels: [{ name: 'L', roles: ['employee'] }] }, 'UNKNOWN_ROLE'],
    [{ levels: [{ name: 'L', roles: ['hr_manager'], minimumApprovals: 0 }] }, 'MINIMUM_APPROVALS'],
    [{ levels: [{ name: 'L', roles: ['hr_manager'], minimumApprovals: 6 }] }, 'MINIMUM_APPROVALS'],
    [{ levels: [{ name: 'L', roles: ['hr_manager'], minimumApprovals: 1.5 }] }, 'MINIMUM_APPROVALS'],
    [{ levels: [{ name: 'L', roles: ['hr_manager'] }], requireSeparationOfDuties: 'yes' }, 'NOT_A_BOOLEAN'],
  ])('%j is refused (%s)', (body, code) => {
    let caught;
    try { normalizePolicy(body); } catch (error) { caught = error; }
    expect(caught).toMatchObject({ statusCode: 400, code: 'PAY_RUN_POLICY_INVALID' });
    expect(caught.fieldErrors.map((error) => error.code)).toContain(code);
  });
});

describe('decisionFor: the current level, its roles, separation of duties', () => {
  const HR = { userId: 'hr-1', canApprove: true, roles: ['hr_manager'] };
  const HR2 = { userId: 'hr-2', canApprove: true, roles: ['hr_manager'] };
  const OWNER = { userId: 'owner-1', canApprove: true, roles: ['hr_manager', 'owner'] };
  const FINANCE = { userId: 'fin-1', canApprove: true, roles: ['payroll_finance'] };
  const VIEWER = { userId: 'viewer-1', canApprove: false, roles: [] };

  function pending(presetKey, { level = 0, approvals = [], submittedBy = 'hr-1', submission = 1, policy } = {}) {
    return {
      status: 'pending_approval',
      submittedBy,
      submission,
      currentApprovalLevel: level,
      approvalPolicySnapshot: snapshotOf(policy || presetPolicy(presetKey)),
      approvals,
    };
  }
  const approved = (by, level, submission = 1) => ({ action: 'approved', actionBy: by, level, submission });

  test('not waiting for approval', () => {
    expect(decisionFor({ status: 'calculated' }, HR)).toMatchObject({ allowed: false, statusCode: 409, code: 'PAY_RUN_STATUS' });
    expect(decisionFor({ status: 'approved' }, HR)).toMatchObject({ allowed: false, statusCode: 409 });
  });

  test('without payrollrun:approve nobody approves or rejects', () => {
    expect(decisionFor(pending('hr_approves'), VIEWER)).toMatchObject({ allowed: false, statusCode: 403, code: 'PAY_RUN_APPROVER_REQUIRED' });
    expect(decisionFor(pending('hr_approves'), VIEWER, { forReject: true })).toMatchObject({ allowed: false, code: 'PAY_RUN_APPROVER_REQUIRED' });
  });

  test('"HR approves": HR (submitter included), never finance', () => {
    expect(decisionFor(pending('hr_approves'), HR)).toMatchObject({ allowed: true, index: 0 });
    expect(decisionFor(pending('hr_approves'), OWNER).allowed).toBe(true);
    expect(decisionFor(pending('hr_approves'), FINANCE)).toMatchObject({ allowed: false, statusCode: 403, code: 'PAY_RUN_LEVEL_ROLE_REQUIRED' });
    expect(decisionFor(pending('hr_approves'), FINANCE, { forReject: true }).code).toBe('PAY_RUN_LEVEL_ROLE_REQUIRED');
  });

  test('"HR reviews, Finance approves": level 1 is HR but not the submitter', () => {
    const run = pending('hr_reviews_finance_approves');
    expect(decisionFor(run, HR)).toMatchObject({ allowed: false, code: 'PAY_RUN_SEPARATION_OF_DUTIES' });
    expect(decisionFor(run, HR, { forReject: true }).allowed).toBe(true); // the submitter can still send it back
    expect(decisionFor(run, HR2).allowed).toBe(true);
    expect(decisionFor(run, FINANCE).code).toBe('PAY_RUN_LEVEL_ROLE_REQUIRED');
  });

  test('"HR reviews, Finance approves": level 2 is finance only', () => {
    const run = pending('hr_reviews_finance_approves', { level: 1, approvals: [approved('hr-2', 1)] });
    expect(decisionFor(run, FINANCE)).toMatchObject({ allowed: true, index: 1 });
    expect(decisionFor(run, HR2).code).toBe('PAY_RUN_LEVEL_ROLE_REQUIRED');
    expect(decisionFor(run, OWNER).code).toBe('PAY_RUN_LEVEL_ROLE_REQUIRED');
  });

  test('nobody approves two levels of one submission when separation of duties is on', () => {
    const policy = { ...presetPolicy('hr_reviews_finance_approves'), levels: [
      { name: 'One', roles: ['hr_manager', 'payroll_finance'], minimumApprovals: 1 },
      { name: 'Two', roles: ['hr_manager', 'payroll_finance'], minimumApprovals: 1 },
    ] };
    const run = pending(null, { policy, level: 1, approvals: [approved('fin-1', 1)] });
    expect(decisionFor(run, FINANCE)).toMatchObject({ allowed: false, code: 'PAY_RUN_SEPARATION_OF_DUTIES' });
    expect(decisionFor(run, HR2).allowed).toBe(true);
    // An approval from an earlier submission does not count.
    const resubmitted = pending(null, { policy, level: 1, submission: 2, approvals: [approved('fin-1', 1, 1), approved('hr-2', 1, 2)] });
    expect(decisionFor(resubmitted, FINANCE).allowed).toBe(true);
  });

  test('without separation of duties the same person may sign two levels, but never one level twice', () => {
    const policy = { ...presetPolicy('hr_approves'), requireSeparationOfDuties: false, levels: [
      { name: 'One', roles: ['hr_manager'], minimumApprovals: 2 },
      { name: 'Two', roles: ['hr_manager'], minimumApprovals: 1 },
    ] };
    const first = pending(null, { policy, level: 0, approvals: [approved('hr-1', 1)] });
    expect(decisionFor(first, HR)).toMatchObject({ allowed: false, statusCode: 409, code: 'PAY_RUN_ALREADY_APPROVED' });
    expect(decisionFor(first, HR2).allowed).toBe(true);
    const second = pending(null, { policy, level: 1, approvals: [approved('hr-1', 1), approved('hr-2', 1)] });
    expect(decisionFor(second, HR).allowed).toBe(true);
  });
});

const { listColleagues, relieverRequirement, resolveReliever } = require('../services/relieverService');

const roster = [
  { userId: 'employee-a', accountId: 'account-a', name: 'Amaka Obi', email: 'amaka@example.com' },
  { userId: 'employee-x', accountId: 'account-x', name: 'Tunde Bakare', email: 'tunde@example.com' },
  { userId: 'employee-y', accountId: 'account-y', name: 'Chioma Eze', email: 'chioma@example.com' },
];

describe('SS-5: reliever rules', () => {
  test('defaults to optional when HR has not chosen a setting', () => {
    expect(relieverRequirement({})).toBe('optional');
    expect(relieverRequirement({ relieverRequirement: 'required' })).toBe('required');
    expect(relieverRequirement({ relieverRequirement: 'something-else' })).toBe('optional');
  });

  test('lists colleagues by name, sorted, without the employee and without emails', () => {
    expect(listColleagues(roster, 'employee-a')).toEqual([
      { userId: 'employee-y', name: 'Chioma Eze' },
      { userId: 'employee-x', name: 'Tunde Bakare' },
    ]);
    // The employee can also be identified by their account id
    expect(listColleagues(roster, 'account-a').map((item) => item.userId)).not.toContain('employee-a');
  });

  test('accepts an active colleague', () => {
    expect(resolveReliever({ policy: {}, roster, relieverUserId: 'employee-x', requesterId: 'employee-a' }))
      .toEqual({ reliever: { userId: 'employee-x', userName: 'Tunde Bakare', userEmail: 'tunde@example.com' } });
  });

  test('allows no reliever when optional, but not when required', () => {
    expect(resolveReliever({ policy: { relieverRequirement: 'optional' }, roster, relieverUserId: '', requesterId: 'employee-a' }))
      .toEqual({ reliever: null });
    expect(resolveReliever({ policy: { relieverRequirement: 'required' }, roster, relieverUserId: '', requesterId: 'employee-a' }).code)
      .toBe('RELIEVER_REQUIRED');
  });

  test('ignores a chosen reliever when HR has turned relievers off', () => {
    expect(resolveReliever({ policy: { relieverRequirement: 'off' }, roster, relieverUserId: 'employee-x', requesterId: 'employee-a' }))
      .toEqual({ reliever: null });
  });

  test('rejects the employee themself and people outside the organization', () => {
    expect(resolveReliever({ policy: {}, roster, relieverUserId: 'employee-a', requesterId: 'employee-a' }).code).toBe('RELIEVER_INVALID');
    expect(resolveReliever({ policy: {}, roster, relieverUserId: 'someone-else', requesterId: 'employee-a' }).code).toBe('RELIEVER_INVALID');
  });
});

describe('SS-5: reliever emails', () => {
  let emailService;
  let sent;

  beforeAll(() => {
    jest.resetModules();
    jest.doMock('../services/mailClient', () => ({
      isConfigured: () => true,
      sendMail: async (message) => { sent.push(message); return { messageId: 'message-1' }; },
    }));
    emailService = require('../services/emailService');
    jest.spyOn(console, 'log').mockImplementation(() => {});
    emailService.initializeEmailService();
  });
  beforeEach(() => { sent = []; });
  afterAll(() => { jest.dontMock('../services/mailClient'); jest.restoreAllMocks(); });

  const request = {
    _id: 'request-1',
    userName: 'Amaka Obi',
    leaveType: 'sick',
    leaveTypeName: 'Sick Leave',
    reason: 'Private medical reason',
    startDate: new Date('2099-03-02T00:00:00Z'),
    endDate: new Date('2099-03-04T00:00:00Z'),
    status: 'pending',
    reliever: { userId: 'employee-x', userName: 'Tunde Bakare', userEmail: 'tunde@example.com' },
    handoverNote: 'Client calls on <Tuesday>',
  };

  test('the assignment email has the name, dates and handover note, but not the leave type or reason', async () => {
    await emailService.sendRelieverAssigned(request);
    expect(sent).toHaveLength(1);
    const body = JSON.stringify(sent[0]);
    expect(body).toContain('tunde@example.com');
    expect(body).toContain('Amaka Obi');
    expect(body).toContain('Mar 02, 2099');
    expect(body).toContain('Client calls on &lt;Tuesday&gt;');
    expect(body).not.toMatch(/Sick Leave|Private medical reason/);
  });

  test('sends an update for approved, rejected and cancelled leave', async () => {
    for (const outcome of ['approved', 'rejected', 'cancelled']) {
      await emailService.sendRelieverUpdate(request, outcome);
    }
    expect(sent).toHaveLength(3);
    expect(JSON.stringify(sent[0])).toContain('approved');
    expect(JSON.stringify(sent[2])).toContain('cancelled');
  });
});

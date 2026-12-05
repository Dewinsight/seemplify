/**
 * SS-6: approval routing resolver.
 *
 * Exercised through findApprover() (the existing entry point named in the
 * ticket) with an explicit Identity directory, so the same assertions run
 * against main and against this branch.
 */
const { findApprover } = require('../leaveCalculations');

const ORG = 'org-1';

// Identity directory as Leave normalises it from
// POST /api/internal/v1/memberships/reconcile:
// memberships[].userId = OIDC subject, accountId = Identity account id;
// teams[].managerId = Identity account id, memberSubjects = OIDC subjects.
function member(key, name) {
  return { userId: `sub-${key}`, accountId: `acc-${key}`, name, email: `${key}@example.com`, status: 'active' };
}

function team(id, { parent = null, manager = null, members = [] } = {}) {
  return {
    id,
    name: id,
    parentTeamId: parent,
    managerId: manager ? `acc-${manager}` : null,
    memberSubjects: members.map((key) => `sub-${key}`),
  };
}

function buildDirectory() {
  return {
    memberships: [
      member('ceo', 'Chief Executive'),
      member('eng', 'Engineering Head'),
      member('lead', 'Web Line Manager'),
      member('tl', 'Web Team Lead'),
      member('dev', 'Web Developer'),
      member('plat', 'Platform Engineer'),
      member('mob', 'Mobile Engineer'),
      member('loner', 'No Team Person'),
      member('cyc', 'Cycle Person'),
    ],
    teams: [
      team('company', { manager: 'ceo', members: ['ceo'] }),
      team('engineering', { parent: 'company', manager: 'eng', members: ['eng'] }),
      team('web', { parent: 'engineering', manager: 'lead', members: ['lead', 'tl', 'dev'] }),
      team('platform', { parent: 'engineering', members: ['plat'] }),
      team('mobile', { parent: 'platform', members: ['mob'] }),
      team('cycle-a', { parent: 'cycle-b', members: ['cyc'] }),
      team('cycle-b', { parent: 'cycle-a' }),
    ],
  };
}

// OIDC teams claim, as Seemplify Identity issues it (managerId is a subject).
function claim(teamId, { role = 'member', parent = null, manager = null, managerName = null } = {}) {
  return {
    id: teamId,
    name: teamId,
    organizationId: ORG,
    parentTeamId: parent,
    role,
    managerId: manager ? `sub-${manager}` : null,
    managerName,
  };
}

async function route(requesterKey, claims = [], options = {}) {
  return findApprover(`sub-${requesterKey}`, ORG, { teams: claims }, options.teamId || null, {
    directory: options.directory === undefined ? buildDirectory() : options.directory,
  });
}

describe('approval routing resolver (SS-6)', () => {
  test('direct line manager: routes to the manager of the employee\'s own team', async () => {
    const result = await route('dev', [claim('web', { parent: 'engineering', manager: 'lead', managerName: 'Web Line Manager' })]);
    expect(result).toMatchObject({
      approverId: 'sub-lead',
      approverName: 'Web Line Manager',
      approverEmail: 'lead@example.com',
      teamId: 'web',
      assignmentType: 'line_manager',
    });
    expect(result.route.rule).toBe('line_manager');
  });

  test('needs no manual setup: own team is found from the Identity directory even without team claims', async () => {
    const result = await route('dev', []);
    expect(result.assignmentType).toBe('line_manager');
    expect(result.approverId).toBe('sub-lead');
  });

  test('no line manager → manager of the team above', async () => {
    const result = await route('plat', [claim('platform', { parent: 'engineering' })]);
    expect(result).toMatchObject({
      approverId: 'sub-eng',
      approverEmail: 'eng@example.com',
      teamId: 'engineering',
      assignmentType: 'parent_team_manager',
    });
    expect(result.route.levelsUp).toBe(1);
    expect(result.route.noLineManagerReason).toBe('team_has_no_line_manager');
  });

  test('multi-level walk: skips every manager-less team until one has a manager', async () => {
    const result = await route('mob', [claim('mobile', { parent: 'platform' })]);
    expect(result).toMatchObject({ approverId: 'sub-eng', teamId: 'engineering', assignmentType: 'parent_team_manager' });
    expect(result.route.levelsUp).toBe(2);
  });

  test('no manager anywhere in the reporting line → HR', async () => {
    const directory = buildDirectory();
    directory.teams.push(team('island', { members: ['loner'] }));
    const result = await route('loner', [], { directory });
    expect(result.assignmentType).toBe('hr');
    expect(result.approverId).toBeUndefined();
    expect(result.route.rule).toBe('hr');
    expect(result.route.noLineManagerReason).toBe('team_has_no_line_manager');
  });

  test('employee in no team at all → HR', async () => {
    const result = await route('loner', []);
    expect(result.assignmentType).toBe('hr');
    expect(result.route.noLineManagerReason).toBe('no_team');
  });

  test('team lead submitting: goes to the team\'s line manager, with a schema-valid assignment type', async () => {
    const result = await route('tl', [claim('web', { role: 'team_lead', parent: 'engineering', manager: 'lead' })]);
    expect(result.approverId).toBe('sub-lead');
    // Previously "team_lead", which LeaveRequest.assignedApprover.assignmentType rejects.
    expect(result.assignmentType).toBe('line_manager');
  });

  test('line manager submitting: never self-approves, goes to the team above', async () => {
    const result = await route('lead', [claim('web', { role: 'line_manager', parent: 'engineering', manager: 'lead' })]);
    expect(result.approverId).not.toBe('sub-lead');
    expect(result).toMatchObject({ approverId: 'sub-eng', teamId: 'engineering', assignmentType: 'parent_team_manager' });
    expect(result.route.noLineManagerReason).toBe('manages_own_team');
  });

  test('top of the hierarchy (manages the root team) → HR, never self', async () => {
    const result = await route('ceo', [claim('company', { role: 'line_manager', manager: 'ceo' })]);
    expect(result.assignmentType).toBe('hr');
    expect(result.approverId).toBeUndefined();
  });

  test('cycle in the team hierarchy terminates and falls back to HR', async () => {
    const result = await route('cyc', [claim('cycle-a', { parent: 'cycle-b' })]);
    expect(result.assignmentType).toBe('hr');
    expect(result.route.cycleDetected).toBe(true);
  });

  test('a very deep chain stops at the depth limit', async () => {
    const directory = buildDirectory();
    for (let index = 0; index < 30; index += 1) {
      directory.teams.push(team(`deep-${index}`, { parent: `deep-${index + 1}`, members: index === 0 ? ['loner'] : [] }));
    }
    directory.teams.push(team('deep-30', { manager: 'ceo' }));
    const result = await route('loner', [], { directory });
    expect(result.assignmentType).toBe('hr');
  });

  test('a manager who left the organization is skipped', async () => {
    const directory = buildDirectory();
    directory.memberships = directory.memberships.filter((entry) => entry.userId !== 'sub-lead');
    const result = await route('dev', [claim('web', { parent: 'engineering', manager: 'lead' })], { directory });
    expect(result).toMatchObject({ approverId: 'sub-eng', assignmentType: 'parent_team_manager' });
  });

  test('a chosen team narrows the start point only to a team the employee belongs to', async () => {
    const own = await route('dev', [], { teamId: 'web' });
    expect(own.approverId).toBe('sub-lead');
    const foreign = await route('dev', [], { teamId: 'company' });
    expect(foreign.approverId).toBe('sub-lead');
  });

  test('no manager in the team chain → head of the employee\'s department, walking up departments', async () => {
    const directory = buildDirectory();
    directory.memberships.push(member('dee', 'Ops Head'), { ...member('olu', 'Ops Worker'), departmentId: 'ops' });
    directory.teams.push({ ...team('opsfloor', { members: ['olu'] }), departmentId: 'ops' });
    directory.departments = [
      { id: 'root-dept', name: 'Company', parentDepartmentId: null, headAccountId: 'acc-ceo' },
      { id: 'ops', name: 'Operations', parentDepartmentId: 'root-dept', headAccountId: 'acc-dee' },
    ];
    const result = await route('olu', [], { directory });
    expect(result).toMatchObject({ approverId: 'sub-dee', assignmentType: 'department_head' });
    expect(result.route.department).toEqual({ id: 'ops', name: 'Operations' });

    directory.departments[1].headAccountId = 'acc-olu'; // the employee heads their own department
    const walked = await route('olu', [], { directory });
    expect(walked).toMatchObject({ approverId: 'sub-ceo', assignmentType: 'department_head' });
    expect(walked.route.levelsUp).toBe(1);

    directory.departments[0].parentDepartmentId = 'ops'; // department cycle, no other head
    directory.departments[0].headAccountId = null;
    const cyclic = await route('olu', [], { directory });
    expect(cyclic.assignmentType).toBe('hr');
  });

  test('a team manager still wins over the department head', async () => {
    const directory = buildDirectory();
    directory.teams = directory.teams.map((entry) => (entry.id === 'web' ? { ...entry, departmentId: 'eng-dept' } : entry));
    directory.departments = [{ id: 'eng-dept', name: 'Engineering', parentDepartmentId: null, headAccountId: 'acc-ceo' }];
    expect((await route('dev', [], { directory })).approverId).toBe('sub-lead');
  });

  test('Identity directory unavailable: falls back to the requester\'s team claims', async () => {
    const result = await route('dev', [claim('web', { manager: 'lead', managerName: 'Web Line Manager' })], { directory: null });
    expect(result).toMatchObject({ approverId: 'sub-lead', approverName: 'Web Line Manager', assignmentType: 'line_manager' });
  });
});

describe('employees without a line manager (SS-6)', () => {
  test('lists everyone whose requests skip a line manager, with the reason and the fix', () => {
    // Required lazily so the findApprover cases above still run (and fail) on main.
    const { listEmployeesWithoutLineManager } = require('../approvalRouting');
    const rows = listEmployeesWithoutLineManager(buildDirectory());
    const byUser = Object.fromEntries(rows.map((row) => [row.userId, row]));
    expect(Object.keys(byUser).sort()).toEqual(['sub-ceo', 'sub-cyc', 'sub-eng', 'sub-lead', 'sub-loner', 'sub-mob', 'sub-plat'].sort());
    expect(byUser['sub-dev']).toBeUndefined();
    expect(byUser['sub-tl']).toBeUndefined();
    expect(byUser['sub-loner']).toMatchObject({ reason: 'no_team', currentRoute: { rule: 'hr', label: 'HR' } });
    expect(byUser['sub-plat']).toMatchObject({
      reason: 'team_has_no_line_manager',
      teams: [{ id: 'platform', name: 'platform' }],
      currentRoute: { rule: 'parent_team_manager', approverName: 'Engineering Head' },
    });
    expect(byUser['sub-lead']).toMatchObject({ reason: 'manages_own_team' });
    for (const row of rows) expect(row.fixInstruction).toMatch(/Seemplify Identity/);
  });
});

// Org: Engineering dept (head: dhead) has team "platform" (lead: lead) with child
// team "infra"; Sales dept has team "sales" with its own line manager.
export function peopleFixture() {
  const person = (key, extra = {}) => ({
    account: {
      _id: key,
      sub: `sub-${key}`,
      email: `${key}@example.test`,
      profile: { name: extra.name || `Person ${key}`, personalInfo: { phoneNumbers: extra.phones || {} } }
    },
    role: extra.role || 'staff',
    status: extra.status || 'active',
    employeeId: extra.employeeId || '',
    designation: extra.designation || '',
    department: extra.department || null
  })
  const organization = {
    _id: 'org',
    name: 'Acme',
    owner: 'owner',
    departments: [
      { _id: 'dept-eng', name: 'Engineering', headAccount: 'dhead' },
      { _id: 'dept-sales', name: 'Sales', headAccount: null }
    ],
    members: [
      person('owner', { role: 'owner' }),
      person('hr', { role: 'hr_manager', name: 'Hana Resources' }),
      person('dhead', { name: 'Dee Head' }),
      person('lead', { name: 'Lena Lead', designation: 'Engineering Manager', employeeId: 'EMP-010' }),
      person('emp', { name: 'Ada Lovelace', designation: 'Software Engineer', employeeId: 'EMP-042',
        department: 'dept-eng', phones: { work: '+1 555 0100', mobile: '+1 555 0199' } }),
      person('infra', { name: 'Ian Fraser', employeeId: 'EMP-077' }),
      person('seller', { name: 'Sam Seller', employeeId: 'EMP-300' }),
      person('smgr', { name: 'Sid Manager' }),
      person('loner', { name: 'Lone Wolf' }),
      person('gone', { name: 'Gone Person', status: 'inactive' })
    ]
  }
  const team = (id, name, department, parentTeam, members, manager = null) => ({
    _id: id, organization: 'org', name, department, parentTeam, manager,
    members: members.map(([account, role]) => ({ account, role, status: 'active' }))
  })
  const teams = [
    team('platform', 'Platform', 'dept-eng', null, [['lead', 'line_manager'], ['emp', 'member']], 'lead'),
    team('infra-team', 'Infrastructure', 'dept-eng', 'platform', [['infra', 'member']]),
    team('sales', 'Field Sales', 'dept-sales', null, [['smgr', 'line_manager'], ['seller', 'member']], 'smgr'),
    { ...team('foreign', 'Foreign', null, null, [['emp', 'line_manager'], ['seller', 'member']]), organization: 'other-org' }
  ]
  return { organization, teams }
}

/**
 * SS-16 phase 6, review N2: the legacy engine guard reads the organization
 * exactly as the payroll routes do, and refuses when there is none. No database:
 * the guard answers before any read.
 */
const { requireLegacyEngine, organizationOf, resolveEngine } = require('../payrollEngine');

function response() {
  const res = { statusCode: null, body: null };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; return res; };
  return res;
}

test('with no organization the guard refuses (403), it does not let the write through', async () => {
  const next = jest.fn();
  const res = response();
  await requireLegacyEngine({ session: { user: { sub: 'someone' } } }, res, next);
  expect(next).not.toHaveBeenCalled();
  expect(res.statusCode).toBe(403);
  expect(res.body.code).toBe('ORGANIZATION_REQUIRED');
  await expect(resolveEngine(null)).rejects.toMatchObject({ statusCode: 403, code: 'ORGANIZATION_REQUIRED' });
});

test('the organization comes from the same place as the routes (getUserInfo), not from the session user', () => {
  expect(organizationOf({ currentOrganization: { id: 'org-a' }, session: { currentOrganizationId: 'org-b', user: { currentOrganization: { id: 'org-c' } } } })).toBe('org-a');
  expect(organizationOf({ session: { currentOrganizationId: 'org-b', user: { currentOrganization: { id: 'org-c' } } } })).toBe('org-b');
  // A session user's own organization alone is not what the routes act on.
  expect(organizationOf({ session: { user: { currentOrganization: { id: 'org-c' } } } })).toBeNull();
});

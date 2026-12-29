'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const Interview = require('../models/Interview');
const User = require('../models/User');
const { RULES, recruiterView, recruitingRefusal } = require('../services/recruitingAccess');
const { applyAccessControlUpdated } = require('../services/idpAppAccessEventService');

const ORG = '507f191e810c19729de86201';
const INTERVIEW = '507f191e810c19729de86203';

const person = (permissions, schema = 10) => new User({
  email: 'Person@example.test',
  organizationMemberships: [{ organization: ORG, role: 'staff', isActive: true, idpPermissions: permissions, idpAuthorizationSchema: schema }]
});
const refused = (user, method, baseUrl, at = '/') => recruitingRefusal({ method, baseUrl, path: at }, user, ORG);

test('someone without recruiting permissions is refused in every hiring area', async () => {
  const staff = person(['people_transitions.open']);
  for (const area of Object.keys(RULES)) {
    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
      assert.equal((await refused(staff, method, area))?.status, 403, `${method} ${area}`);
    }
  }
  assert.equal((await refused(staff, 'GET', '/API/Candidates'))?.status, 403, 'letter case does not matter');
  assert.equal(await refused(staff, 'GET', '/api/people-transitions'), null);
  assert.deepEqual(new Set(Object.values(recruiterView(staff, ORG))), new Set([false]));
});

test('reading does not allow changing, and a job\'s applicants need candidate access', async () => {
  const reader = person(['app.open', 'view_jobs']);
  assert.equal(await refused(reader, 'GET', '/api/jobs'), null);
  assert.equal((await refused(reader, 'POST', '/api/jobs'))?.status, 403);
  assert.equal((await refused(reader, 'GET', '/api/jobs', `/${ORG}/pipeline/detailed`))?.status, 403);
  assert.equal((await refused(reader, 'GET', '/api/jobs', `/${ORG}/shortlist`))?.status, 403);
});

test('a recruiter keeps the whole of hiring', async () => {
  const recruiter = person(['app.open', 'view_jobs', 'manage_jobs', 'view_candidates', 'manage_candidates', 'manage_interviews']);
  for (const area of Object.keys(RULES)) {
    for (const method of ['GET', 'POST', 'DELETE']) assert.equal(await refused(recruiter, method, area), null, `${method} ${area}`);
  }
});

test('an interviewer reaches only the interviews they take part in', async (t) => {
  const interviewer = person(['app.open', 'submit_interview_feedback']);
  let mine = true;
  t.mock.method(Interview, 'exists', async (query) => {
    assert.equal(query._id, INTERVIEW);
    assert.equal(query.$or[1].participants.$elemMatch.email, 'person@example.test');
    return mine ? { _id: INTERVIEW } : null;
  });
  const list = { method: 'GET', baseUrl: '/api/interviews', path: '/' };
  assert.equal(await recruitingRefusal(list, interviewer, ORG), null);
  assert.ok(list.ownInterviewsOnly.$or.length, 'the list is limited to their own');
  assert.equal(await refused(interviewer, 'GET', '/api/interviews', `/${INTERVIEW}`), null);
  assert.equal(await refused(interviewer, 'POST', '/api/interviews', `/${INTERVIEW}/comments`), null);
  assert.equal((await refused(interviewer, 'PUT', '/api/interviews', `/${INTERVIEW}/cancel`))?.status, 403);
  assert.equal((await refused(interviewer, 'POST', '/api/interviews', '/schedule'))?.status, 403);
  assert.equal((await refused(interviewer, 'GET', '/api/interviews', `/candidate/${ORG}`))?.status, 403);
  assert.equal((await refused(interviewer, 'GET', '/api/candidates'))?.status, 403);
  mine = false;
  assert.equal((await refused(interviewer, 'GET', '/api/interviews', `/${INTERVIEW}`))?.status, 403);
});

test('People Transitions can be closed, but not by an Identity that does not issue it yet', async () => {
  assert.equal((await refused(person(['request_hire']), 'GET', '/api/onboarding'))?.body.code, 'PEOPLE_TRANSITIONS_NOT_OPEN');
  assert.equal(await refused(person(['view_jobs'], 9), 'GET', '/api/onboarding'), null);
});

test('every signed-in hiring route settles the organization, which applies the check', () => {
  const server = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  const OPEN_TO_PUBLIC = /\/public|\/cv-jobs\/|public\/apply|feedback\/(questions|public|bulk|generate-otp|verify-otp)|oauth\/callback|cache\/stats|(gpt|ai)\/(status|toggle)|\/templates\/:templateName|webhook/;
  for (const area of Object.keys(RULES)) {
    const file = new RegExp(`'${area}',.*require\\('\\./routes/([\\w]+)'\\)`).exec(server)?.[1];
    assert.ok(file, `${area} has a router`);
    const source = fs.readFileSync(path.join(__dirname, `../routes/${file}.js`), 'utf8');
    if (/router\.use\((?:[^)]*,\s*)?requireOrganization\)/.test(source)) continue;
    const routes = source.split(/(?=^router\.(?:get|post|put|patch|delete)\()/m).slice(1);
    for (const route of routes) {
      if (OPEN_TO_PUBLIC.test(route.slice(0, 120))) continue;
      assert.match(route.slice(0, 700), /requireOrganization/, `${file}: ${route.slice(0, 80)}`);
    }
  }
});

test('a permission change signs out only the people it affects', async () => {
  const revoked = [];
  const dependencies = {
    findOrganization: async () => ({ _id: ORG }),
    findMembers: async () => [{ _id: 'u1' }, { _id: 'u2' }],
    findUser: async () => ({ _id: 'u1' }),
    revokeSessions: async (userId) => revoked.push(userId)
  };
  await applyAccessControlUpdated({ organizationId: 'o', scope: 'organization', appIds: ['leave-management'] }, dependencies);
  assert.deepEqual(revoked, []);
  await applyAccessControlUpdated({ organizationId: 'o', scope: 'member', subject: 's1', appIds: ['smarthr'] }, dependencies);
  assert.deepEqual(revoked, ['u1']);
  await applyAccessControlUpdated({ organizationId: 'o', scope: 'organization' }, dependencies);
  assert.deepEqual(revoked, ['u1', 'u1', 'u2']);
});

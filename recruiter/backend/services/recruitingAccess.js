'use strict';

// Which permission each part of Recruiter needs. Identity decides who holds
// them; requireOrganization applies this to every signed-in request, so a new
// route under one of these addresses is covered without its own check.
const Interview = require('../models/Interview');

const PEOPLE_TRANSITIONS_OPEN = 'people_transitions.open';
// Identity started issuing "open" permissions with this version.
const OPEN_PERMISSIONS_SCHEMA = 10;

const candidates = (read) => (read ? 'view_candidates' : 'manage_candidates');
const jobs = (read) => (read ? 'view_jobs' : 'manage_jobs');
const interviews = () => 'manage_interviews';

const RULES = {
  '/api/candidates': candidates,
  '/api/candidate-lists': candidates,
  '/api/candidate-shortlists': candidates,
  '/api/candidate-emails': candidates,
  '/api/bulk-upload': () => 'manage_candidates',
  '/api/cv-ingestion': () => 'manage_candidates',
  '/api/enrichment': candidates,
  '/api/embeddings': candidates,
  '/api/pipeline': candidates,
  '/api/ai': () => 'view_candidates',
  '/api/chat-sessions': () => 'view_candidates',
  // A job's page also carries its applicants and shortlist.
  '/api/jobs': (read, path) => (/candidate|shortlist|pipeline|applicants/i.test(path) ? candidates(read) : jobs(read)),
  '/api/interview-stages': jobs,
  '/api/feedback-forms': jobs,
  '/api/interviews': interviews,
  '/api/interview-status': interviews,
  '/api/ai-interviews': interviews,
  '/api/ai-analysis': interviews,
  '/api/notetaker': interviews
};

const OWN_CALENDAR = /^\/(availability|calendar-status)\/[^/]+\/?$|^\/connect-calendar\/?$/;
const OWN_INTERVIEW = /^\/([a-f0-9]{24})(\/.*)?$/i;
const OWN_INTERVIEW_WRITES = /^\/(comments(\/[^/]+)?|feedback\/(question|access)|feedback\/[a-f0-9]{24})\/?$/i;

// Addresses match whatever their letter case, so the rules must too.
const area = (req) => String(req.baseUrl || '').toLowerCase();
const same = (left, right) => String(left?._id || left || '') === String(right?._id || right || '');

/** Interviews this person takes part in. */
const ownInterviewsFilter = (user) => ({
  $or: [
    { interviewerId: user._id },
    { participants: { $elemMatch: { email: String(user.email || '').toLowerCase(), role: { $ne: 'candidate' } } } }
  ]
});

const refusal = (message, code = 'RECRUITER_PERMISSION_REQUIRED') => ({ status: 403, body: { msg: message, message, code } });
const NOT_OPEN = 'Your role does not include this part of Recruiter. Ask an administrator if you need it.';

async function interviewerMay(req, user) {
  const path = req.path || '/';
  const reading = req.method === 'GET' || req.method === 'HEAD';
  if (area(req) !== '/api/interviews') return false;
  if (path === '/' && reading) {
    req.ownInterviewsOnly = ownInterviewsFilter(user);
    return true;
  }
  if (OWN_CALENDAR.test(path)) return true;
  const [, interviewId, rest = '/'] = OWN_INTERVIEW.exec(path) || [];
  if (!interviewId || !(reading || OWN_INTERVIEW_WRITES.test(rest))) return false;
  return Boolean(await Interview.exists({ _id: interviewId, ...ownInterviewsFilter(user) }));
}

/** Returns null when the request may go on, or the refusal to send. */
async function recruitingRefusal(req, user, organizationId) {
  const can = (permission) => user.hasOrganizationPermission(organizationId, permission);
  if (area(req) === '/api/people-transitions' || area(req) === '/api/onboarding') {
    const membership = (user.organizationMemberships || []).find((item) => item.isActive && same(item.organization, organizationId));
    const issuesOpen = Number(membership?.idpAuthorizationSchema) >= OPEN_PERMISSIONS_SCHEMA;
    return issuesOpen && !can(PEOPLE_TRANSITIONS_OPEN)
      ? refusal('People Transitions is not open to your role. Ask an administrator if you need it.', 'PEOPLE_TRANSITIONS_NOT_OPEN')
      : null;
  }
  const rule = RULES[area(req)];
  if (!rule) return null;
  const permission = rule(req.method === 'GET' || req.method === 'HEAD', req.path || '/');
  if (can(permission)) return null;
  if (permission === 'manage_interviews' && can('submit_interview_feedback') && await interviewerMay(req, user)) return null;
  return refusal(NOT_OPEN);
}

/** What the screens may show. The server checks again on every request. */
function recruiterView(user, organizationId) {
  const can = (permission) => Boolean(user?.hasOrganizationPermission(organizationId, permission));
  return {
    jobs: can('view_jobs'),
    candidates: can('view_candidates'),
    interviews: can('manage_interviews') || can('submit_interview_feedback'),
    analytics: can('view_analytics'),
    manageJobs: can('manage_jobs'),
    manageCandidates: can('manage_candidates')
  };
}

module.exports = { RULES, OPEN_PERMISSIONS_SCHEMA, ownInterviewsFilter, recruiterView, recruitingRefusal };

const { getAllowedOrigins, isAllowedOrigin } = require('../config/allowedOrigins');

// CSRF defence for the payroll API (CodeQL js/missing-token-validation #3136).
//
// requireAuth trusts the session cookie before any bearer token, so a write that
// carries connect.sid is authenticated by the cookie alone. This guard refuses
// such a write when the browser says it came from a page the API does not trust.
//
// Decision table, for POST, PUT, PATCH and DELETE under /api:
// - HMAC-signed server-to-server routes (/api/webhooks/*,
//   /api/integrations/v1/time-attendance/*): not checked, they carry their own
//   signature and no session.
// - No session cookie (bearer-only callers): not checked. Without the cookie
//   there is no ambient credential for another site to ride on.
// - Origin present: it must be on the allowlist. `Origin: null` (sandboxed
//   frames, data: URLs, opaque redirects) is refused.
// - No Origin, Sec-Fetch-Site present: `same-origin` and `none` (a user-typed
//   navigation) pass; `same-site` and `cross-site` are refused, because without
//   an Origin the sibling host cannot be checked against the allowlist.
// - Neither header: passes. Every browser that can be made to send a cross-site
//   write sends at least one of them (Origin on every cross-origin non-GET
//   request, Sec-Fetch-Site in all current engines), so a request with neither
//   comes from a non-browser client that already holds the cookie, which a
//   forged page cannot do. Refusing it would only break such clients.
//
// The refusal names no user, session or token, and the log line carries only
// the origin's host.
const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const EXEMPT_PREFIXES = ['/api/webhooks/', '/api/integrations/v1/time-attendance/'];
const SESSION_COOKIE_NAME = 'connect.sid';

function isExemptPath(path) {
  const normalized = path.endsWith('/') ? path : `${path}/`;
  return EXEMPT_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

function hasSessionCookie(req) {
  if (req.cookies && Object.prototype.hasOwnProperty.call(req.cookies, SESSION_COOKIE_NAME)) return true;
  // cookie-parser runs first in server.js; read the raw header as a fallback.
  return String(req.headers.cookie || '').split(';').some((part) => part.trim().startsWith(`${SESSION_COOKIE_NAME}=`));
}

function originHost(origin) {
  try { return new URL(origin).host || 'opaque'; } catch { return 'opaque'; }
}

function refuse(res) {
  return res.status(403).json({
    error: 'This request came from a page that is not allowed to change payroll data.',
    code: 'CSRF_ORIGIN_REJECTED',
  });
}

// Returns null when the request may continue, else what it was refused on.
function evaluateRequest(req, allowedOrigins) {
  if (!UNSAFE_METHODS.has(req.method)) return null;
  if (isExemptPath(String(req.originalUrl || req.url || '').split('?')[0])) return null;
  if (!hasSessionCookie(req)) return null;

  const origin = req.headers.origin;
  if (origin !== undefined) {
    return isAllowedOrigin(origin, allowedOrigins) ? null : { origin };
  }

  const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (!fetchSite || fetchSite === 'same-origin' || fetchSite === 'none') return null;
  return { fetchSite };
}

function createCsrfOriginGuard({ allowedOrigins = getAllowedOrigins(), logger = console } = {}) {
  return function csrfOriginGuard(req, res, next) {
    const refusal = evaluateRequest(req, allowedOrigins);
    if (!refusal) return next();
    const from = refusal.origin !== undefined ? originHost(refusal.origin) : `sec-fetch-site=${refusal.fetchSite}`;
    logger.warn(`Refused a cross-site payroll write (${from}).`);
    return refuse(res);
  };
}

module.exports = {
  EXEMPT_PREFIXES,
  SESSION_COOKIE_NAME,
  createCsrfOriginGuard,
  evaluateRequest,
  isExemptPath,
};

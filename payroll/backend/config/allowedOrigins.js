// Browser origins the payroll API trusts. CORS and the CSRF origin check
// (middleware/csrfOriginGuard.js) both read this one list, so a page the API
// will not answer is also a page whose writes it refuses.
//
// Hostnames only, no secrets. Each deployment adds its own frontend through
// FRONTEND_URL (deploy/hostinger/core-apps.compose.yml), and can add more
// through PAYROLL_ALLOWED_ORIGINS (comma-separated, full origins).

// Production Seemplify origins: the payroll frontend, the API itself, and the
// Identity Provider. smarthr-payroll.netlify.app is the one Netlify origin the
// payroll client is registered for (Identityprovider/clients.json); the old
// `*.netlify.app` wildcard trusted every Netlify site and is gone.
const PRODUCTION_ORIGINS = Object.freeze([
  'https://payroll.seemplifyai.com',
  'https://api-payroll.seemplifyai.com',
  'https://auth.seemplifyai.com',
  'https://smarthr-payroll.netlify.app',
]);

// Local development and the Playwright stacks (frontend 5007, API 5006), plus
// the hub (3000) and SmartHR (5000) dev servers. Never trusted in production.
const DEVELOPMENT_ORIGINS = Object.freeze([
  'http://localhost:5007',
  'http://127.0.0.1:5007',
  'http://localhost:5006',
  'http://127.0.0.1:5006',
  'http://localhost:3000',
  'http://localhost:5000',
]);

// The scheme://host[:port] form browsers send in the Origin header, or null.
function normalizeOrigin(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

function getAllowedOrigins(env = process.env) {
  const origins = new Set(PRODUCTION_ORIGINS);
  if (env.NODE_ENV !== 'production') DEVELOPMENT_ORIGINS.forEach((origin) => origins.add(origin));
  const configured = [env.FRONTEND_URL, ...String(env.PAYROLL_ALLOWED_ORIGINS || '').split(',')];
  for (const value of configured) {
    const origin = normalizeOrigin(value);
    if (origin) origins.add(origin);
  }
  return origins;
}

// Exact match only: an Origin header is already in scheme://host[:port] form, so
// anything that normalises to something else (a path, a trailing slash, odd
// casing) is not a real browser origin and is refused.
function isAllowedOrigin(origin, allowedOrigins = getAllowedOrigins()) {
  const normalized = normalizeOrigin(origin);
  return Boolean(normalized && normalized === origin && allowedOrigins.has(normalized));
}

module.exports = {
  DEVELOPMENT_ORIGINS,
  PRODUCTION_ORIGINS,
  getAllowedOrigins,
  isAllowedOrigin,
  normalizeOrigin,
};

// Attributes of the payroll session cookie (connect.sid).
//
// SameSite is set explicitly to Lax. Left unset, Chrome treats it as Lax but
// still sends a cookie younger than two minutes on a cross-site top-level POST
// (the "Lax+POST" exception), which is exactly the window after an OIDC login.
// Lax keeps the OIDC callback working: the Identity Provider returns the user
// with a top-level GET navigation, and the frontend (payroll.seemplifyai.com)
// is same-site with the API (api-payroll.seemplifyai.com).
// No Domain attribute: the cookie stays host-only on the API host.
const SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function getSessionCookieOptions(env = process.env) {
  return {
    secure: env.NODE_ENV === 'production',
    httpOnly: true,
    sameSite: 'lax',
    maxAge: SESSION_MAX_AGE_MS,
  };
}

module.exports = { SESSION_MAX_AGE_MS, getSessionCookieOptions };

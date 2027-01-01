import { getApiBaseUrl } from './env';

const STORE = 'recruiter_sign_in_again';
const VALID_FOR = 2 * 60 * 1000;
let leaving = false;
let cameFrom: string | undefined;

function saved(): { page: string; at: number; returned?: boolean } | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(STORE) ?? 'null');
    return value && Date.now() - value.at < VALID_FOR ? value : null;
  } catch {
    return null;
  }
}

/** Renews the person's Seemplify sign-in, then brings them back to this page. */
export function signInAgain() {
  leaving = true;
  try {
    const page = `${window.location.pathname}${window.location.search}`;
    sessionStorage.setItem(STORE, JSON.stringify({ page, at: Date.now() }));
  } catch {
    // Storage is blocked: they still sign in, and start at the dashboard.
  }
  const returnTo = encodeURIComponent(`${window.location.origin}/login`);
  window.location.assign(`${getApiBaseUrl()}/api/auth/oidc/start?returnTo=${returnTo}`);
}

/**
 * Signs in again without asking, at most once every two minutes so a sign-in
 * that keeps failing cannot loop. False means the page should say what happened.
 */
export function signInAgainOnce(): boolean {
  if (leaving) return true;
  if (saved()) return false;
  try {
    // With storage blocked nothing could stop a loop, so do not start one.
    sessionStorage.setItem(`${STORE}_check`, '1');
    sessionStorage.removeItem(`${STORE}_check`);
  } catch {
    return false;
  }
  signInAgain();
  return true;
}

/** The page someone was on before signing in again. Only the first page load after it gets an answer. */
export function pageBeforeSignIn(): string {
  if (cameFrom !== undefined) return cameFrom;
  const value = saved();
  if (!value || value.returned) return (cameFrom = '');
  sessionStorage.setItem(STORE, JSON.stringify({ ...value, returned: true }));
  return (cameFrom = /^\/(?![/\\])/.test(value.page) ? value.page : '');
}

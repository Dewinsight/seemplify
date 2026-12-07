const PayTemplate = require('../models/PayTemplate');
const { unavailableError } = require('../services/PayTemplateService');

/**
 * Pay template writes answer within one time limit, counted from when the
 * request arrives (QA r3/r4: a frozen database).
 *
 * Mounted in server.js ahead of the session store, claims refresh and RBAC,
 * which also read MongoDB: when the database stops answering, a request can
 * hang there before it reaches the pay template code. The limit is
 * Mongoose's bufferTimeoutMS (default 10 s), the same one PayTemplate uses.
 *
 * - The deadline goes on the request (req.payTemplateWriteDeadline) and the
 *   service uses it, so a write that only gets going after the limit refuses
 *   before touching anything, and a write in progress is never committed
 *   after it (see PayTemplate.createWriteDeadline).
 * - When the timer fires it marks the deadline timed out before answering,
 *   so expired() agrees with the 503 even if Date.now() is a few ms short of
 *   the deadline (review N1).
 * - If nothing has answered by then, this answers 503 PAY_TEMPLATE_UNAVAILABLE
 *   itself. The message says "nothing was saved" unless the commit had
 *   already been sent, when it says the outcome could not be confirmed.
 * - The session store must not hold that answer back. express-session wraps
 *   res.end and only finishes the response once its store.set / store.touch
 *   returns, which a frozen database never does (QA r4: 503 headers at 10 s,
 *   body at unpause). skipSessionWhenLate (mounted right after the session
 *   middleware) ends a late or 503 response with the res.end from before the
 *   session wrapped it, so the whole body goes out at once. Nothing is lost:
 *   the write was refused, and a session touch only extends its expiry.
 * - Known limit (code review nit): an answer given in time and not a 503 (a
 *   saved change, a 400, a fast 409) still goes through express-session, so
 *   if the store freezes during that touch/save its body waits for the store
 *   even though its headers are out. The change itself is already decided by
 *   then; only the delivery is late. The timer also answers for any write
 *   under this path that no route handles in time (a fall-through), which is
 *   the same "nothing was saved" outcome.
 * Previews (POST .../preview) and the pay setup import problem report
 * (POST /pay-setup/import/errors) only read, so they are left alone.
 * The timeout wording follows the operation (kindOf), decided here, before
 * the session store and auth run, so a freeze there is worded right too.
 */
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const END_BEFORE_SESSION = Symbol('payTemplateEndBeforeSession');

function isPaySetup(req) {
  return /\/pay-setup$/.test(req.baseUrl || '');
}

function isPayRun(req) {
  return /\/pay-runs$/.test(req.baseUrl || '');
}

// SS-16 phase 6: the legacy -> Pay Templates migration and the engine switch.
function isPayrollEngine(req) {
  return /\/payroll\/engine$/.test(req.baseUrl || '');
}

function isWrite(req) {
  if (!WRITE_METHODS.has(req.method) || /\/preview\/?$/.test(req.path)) return false;
  // A run retraction keeps the existing PayrollRetractionService semantics
  // (its own transaction, admin only), as on the legacy run route.
  if (isPayRun(req) && /\/retract\/?$/.test(req.path)) return false;
  return !(isPaySetup(req) && /^\/import\/errors\/?$/.test(req.path));
}

/** Which "not saved" wording a timeout uses (PayTemplateService UNAVAILABLE_MESSAGES). */
function kindOf(req) {
  if (isPayrollEngine(req)) return /^\/switch\/?$/.test(req.path) ? 'engineSwitch' : 'migration';
  if (isPayRun(req)) return /^\/approval-policy\/?$/.test(req.path) ? 'payRunPolicy' : 'payRun';
  if (isPaySetup(req)) {
    if (/^\/import\/commit\/?$/.test(req.path)) return 'import';
    if (req.method === 'DELETE' || /^\/bulk-unassign\/?$/.test(req.path)) return 'unassign';
    if (/^\/bulk-assign\/?$/.test(req.path)) return 'assign';
    return 'paySetup';
  }
  return req.method === 'DELETE' ? 'delete' : 'save';
}

/** The answer has nothing to save in the session: the deadline passed, or the database is unavailable. */
function isLate(res, deadline) {
  return deadline.expired() || res.statusCode === 503;
}

function payTemplateWriteDeadline(req, res, next) {
  if (!isWrite(req)) return next();
  const deadline = PayTemplate.createWriteDeadline(PayTemplate.db);
  deadline.kind = kindOf(req);
  req.payTemplateWriteDeadline = deadline;
  const endBeforeSession = res.end;
  res[END_BEFORE_SESSION] = endBeforeSession;

  const timer = setTimeout(() => {
    // Mark first, even if a handler already answered: from here on no write
    // under this deadline may commit (review N1, the timer can run a few ms
    // before Date.now() reaches the deadline).
    deadline.timedOut = true;
    if (res.headersSent) return;
    const error = unavailableError(deadline.timeoutError(), deadline.kind);
    console.warn('[pay-templates] write timed out', req.method, req.originalUrl, deadline.phase);
    const body = JSON.stringify({ error: error.message, code: error.code });
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Length', Buffer.byteLength(body));
    // Straight past any session wrapper: it may be waiting on the frozen store.
    endBeforeSession.call(res, body);
  }, deadline.remaining());
  const clear = () => clearTimeout(timer);
  res.once('finish', clear);
  res.once('close', clear);
  return next();
}

/** Mounted after the session middleware: a late or 503 answer does not wait for the session store. */
function skipSessionWhenLate(req, res, next) {
  const deadline = req.payTemplateWriteDeadline;
  const endBeforeSession = res[END_BEFORE_SESSION];
  if (!deadline || !endBeforeSession) return next();
  const sessionEnd = res.end;
  res.end = function end(...args) {
    return (isLate(res, deadline) ? endBeforeSession : sessionEnd).apply(this, args);
  };
  return next();
}

module.exports = payTemplateWriteDeadline;
module.exports.isWrite = isWrite;
module.exports.kindOf = kindOf;
module.exports.skipSessionWhenLate = skipSessionWhenLate;

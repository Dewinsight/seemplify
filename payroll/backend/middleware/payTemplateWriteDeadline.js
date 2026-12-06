const PayTemplate = require('../models/PayTemplate');
const { unavailableError } = require('../services/PayTemplateService');

/**
 * Pay template writes answer within one time limit, counted from when the
 * request arrives (QA r3: a frozen database).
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
 * - If nothing has answered by then, this answers 503 PAY_TEMPLATE_UNAVAILABLE
 *   itself. The message says "nothing was saved" unless the commit had
 *   already been sent, when it says the outcome could not be confirmed.
 * Previews (POST .../preview) only read, so they are left alone.
 */
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function isWrite(req) {
  return WRITE_METHODS.has(req.method) && !/\/preview\/?$/.test(req.path);
}

function payTemplateWriteDeadline(req, res, next) {
  if (!isWrite(req)) return next();
  const deadline = PayTemplate.createWriteDeadline(PayTemplate.db);
  deadline.kind = req.method === 'DELETE' ? 'delete' : 'save';
  req.payTemplateWriteDeadline = deadline;
  const timer = setTimeout(() => {
    if (res.headersSent) return;
    const error = unavailableError(deadline.timeoutError(), deadline.kind);
    console.warn('[pay-templates] write timed out', req.method, req.originalUrl, deadline.phase);
    res.status(503).json({ error: error.message, code: error.code });
  }, deadline.remaining());
  const clear = () => clearTimeout(timer);
  res.once('finish', clear);
  res.once('close', clear);
  return next();
}

module.exports = payTemplateWriteDeadline;
module.exports.isWrite = isWrite;

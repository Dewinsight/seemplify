'use strict';

/**
 * Write guard for PayTemplate (SS-16 phase 1 review, deferred item).
 *
 * Every PayTemplate content change must go through `doc.save()`, because the
 * model's save middleware validates the template, recomputes the content hash
 * and writes the immutable PayTemplateVersion snapshot. Mongoose's query-level
 * writers (`updateOne`, `findOneAndUpdate`, `bulkWrite`, `insertMany`, ...) skip
 * document middleware, so one stray call would change a template without a
 * version and break the "past payslips are frozen" guarantee (spec D4).
 *
 * This module replaces those writers on the PayTemplate model with functions
 * that throw PayTemplateWriteBypassError. It lives outside models/PayTemplate.js
 * on purpose: that file is frozen while the phase 1 concurrency fix lands.
 *
 * Plan once that fix is merged and this branch is rebased:
 *   move `installPayTemplateWriteGuard` into models/PayTemplate.js (call it
 *   right after `mongoose.model(...)`), keep this file as a re-export for one
 *   release, and keep tests/payTemplateWriteGuard.test.js pointed at the model
 *   so the guard is on for every importer, not only for those that load this
 *   module. Until then, services/PayTemplateService.js and server.js load it.
 *
 * Not covered: the raw driver (`PayTemplate.collection.*`). Mongoose's own
 * save path uses it, so it cannot be blocked here; code review must keep it
 * out of routes and services.
 */

const BLOCKED_STATICS = Object.freeze([
  'updateOne',
  'updateMany',
  'replaceOne',
  'findOneAndUpdate',
  'findByIdAndUpdate',
  'findOneAndReplace',
  'bulkWrite',
  'insertMany',
  'bulkSave',
]);

const BLOCKED_DOCUMENT_METHODS = Object.freeze(['updateOne', 'replaceOne']);

const GUARD_MARK = Symbol.for('seemplify.payTemplateWriteGuard');

class PayTemplateWriteBypassError extends Error {
  constructor(method) {
    super(`PayTemplate.${method}() is blocked: it would skip validation and versioning. Load the template and call save() instead.`);
    this.name = 'PayTemplateWriteBypassError';
    this.code = 'PAY_TEMPLATE_WRITE_BYPASS';
    this.statusCode = 500;
    this.method = method;
  }
}

function blocked(method) {
  return function blockedPayTemplateWrite() {
    throw new PayTemplateWriteBypassError(method);
  };
}

/** Idempotent. Returns the model so it can wrap `mongoose.model(...)`. */
function installPayTemplateWriteGuard(Model) {
  if (!Model || Model[GUARD_MARK]) return Model;
  for (const method of BLOCKED_STATICS) {
    Object.defineProperty(Model, method, {
      value: blocked(method), configurable: true, writable: false, enumerable: false,
    });
  }
  for (const method of BLOCKED_DOCUMENT_METHODS) {
    Object.defineProperty(Model.prototype, method, {
      value: blocked(`prototype.${method}`), configurable: true, writable: false, enumerable: false,
    });
  }
  Object.defineProperty(Model, GUARD_MARK, { value: true });
  return Model;
}

function isPayTemplateWriteGuardInstalled(Model) {
  return Boolean(Model && Model[GUARD_MARK]);
}

module.exports = {
  installPayTemplateWriteGuard,
  isPayTemplateWriteGuardInstalled,
  PayTemplateWriteBypassError,
  BLOCKED_STATICS,
  BLOCKED_DOCUMENT_METHODS,
};

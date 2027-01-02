const crypto = require('crypto');
const mongoose = require('mongoose');
const PayTemplateVersion = require('./PayTemplateVersion');
const { PAY_FREQUENCIES, MAX_START_DAY } = require('../services/payPeriods');
const {
  validateTemplate,
  COMPONENT_KINDS,
  INPUT_TYPES,
  INPUT_SCOPES,
  TAX_METHODS,
  ROUNDING_UNITS,
} = require('../services/PayTemplateEngine');

const Schema = mongoose.Schema;

/**
 * PayTemplate Model (SS-16, build spec section 4.1)
 *
 * An HR-owned list of pay inputs and components for one country/entity.
 * Formulas are evaluated by services/PayTemplateEngine.js.
 *
 * Every save that changes the template's content:
 * - is validated by the engine's save-time validator (cycles, unknown
 *   identifiers, parse errors, duplicate or invalid codes), and
 * - bumps `version` and writes an immutable PayTemplateVersion snapshot with a
 *   sha256 `contentHash` of { inputs, components }.
 * Pass a session (`doc.$session(session)`) to write both in one transaction.
 *
 * Atomicity: the template update and its version snapshot are one unit.
 * - With a caller session that is in a transaction, both writes join it, and
 *   the caller's commit or abort decides for both.
 * - Otherwise (no session, or a session with no transaction running), on a
 *   replica set or sharded cluster (production) save() opens its own session
 *   and transaction and commits it after the template update wins. A refused
 *   save therefore never leaves a snapshot behind. A caller session without a
 *   transaction is put back on the document afterwards.
 * - On a standalone server (local development only) transactions don't
 *   exist; the writes then run without one, as before.
 * - Whether transactions exist is read from the server once per connection.
 *   Until the connection is open that is unknown: save() waits for a
 *   connection that is still connecting and refuses (503) when there is none.
 *   It never assumes a standalone server.
 * - If the connection drops after that, save() and hardDelete() wait for it
 *   no longer than Mongoose's bufferTimeoutMS (default 10s), then refuse
 *   (503), so a request never hangs and then commits late.
 * - A server that stops answering while the driver still reports "connected"
 *   (a frozen process, a stalled network) is bounded by a write deadline
 *   (createWriteDeadline, the same 10s). saveWithin() and hardDelete() answer
 *   503 when it passes, and our own transaction is never committed after it:
 *   the commit step checks the deadline and aborts instead. Writes already
 *   sent stay inside the uncommitted transaction, so nothing becomes visible.
 *   The one case that stays unknown is a server that stops answering after
 *   the commit itself was sent; that 503 says the outcome is unconfirmed.
 *
 * Concurrent edits: the schema uses optimistic concurrency. A stale or racing
 * save rejects with PayTemplateConflictError (statusCode 409) instead of
 * overwriting another editor's change. Only real concurrency failures map to
 * 409: a write conflict (code 112), a VersionError, or a duplicate
 * { templateId, version } snapshot. Inside a caller's transaction, a write
 * conflict keeps the TransientTransactionError label, so
 * session.withTransaction() retries the callback as usual. A retry that
 * reloads the template succeeds; a retry with a stale copy ends in a
 * non-transient 409. Every other error (network, stepdown, a commit whose
 * result is unknown, other transient errors) is rethrown unchanged, labels
 * and all, so retries and callers see what really happened.
 *
 * A refused save, including one whose own commit failed, puts the document
 * back as it was before save(): version, contentHash, __v, isNew and the
 * modified paths, so the same document can be saved again. After an error
 * whose outcome is unknown (UnknownTransactionCommitResult), reload instead.
 */

const TRANSIENT_TRANSACTION_ERROR = 'TransientTransactionError';
const WRITE_CONFLICT = 112;

// A MongoError (of the driver Mongoose uses) so session.withTransaction()
// honours the transient label; routes check `code` / `statusCode`.
class PayTemplateConflictError extends mongoose.mongo.MongoError {
  constructor(message, { cause, transient = false } = {}) {
    super(message);
    this.code = 'PAY_TEMPLATE_CONFLICT';
    this.statusCode = 409;
    if (cause) this.cause = cause;
    if (transient) this.addErrorLabel(TRANSIENT_TRANSACTION_ERROR);
  }

  get name() {
    return 'PayTemplateConflictError';
  }
}

/** The database could not be reached, so whether a save is safe is unknown (HTTP 503). */
class PayTemplateUnavailableError extends Error {
  constructor(message, { cause } = {}) {
    super(message);
    this.name = 'PayTemplateUnavailableError';
    this.code = 'PAY_TEMPLATE_UNAVAILABLE';
    this.statusCode = 503;
    this.expose = true;
    if (cause) this.cause = cause;
  }
}

function hasTransientLabel(error) {
  if (!error) return false;
  if (typeof error.hasErrorLabel === 'function' && error.hasErrorLabel(TRANSIENT_TRANSACTION_ERROR)) return true;
  return Array.isArray(error.errorLabels) && error.errorLabels.includes(TRANSIENT_TRANSACTION_ERROR);
}

const VERSION_INDEX_KEYS = Object.freeze(['templateId', 'version']);

/** E11000 on PayTemplateVersion's unique { templateId, version } index: two saves picked the same number. */
function isVersionNumberDuplicate(error) {
  if (!error || error.code !== 11000) return false;
  const pattern = error.keyPattern || error.errorResponse?.keyPattern;
  if (!pattern) return false;
  const keys = Object.keys(pattern).sort();
  return keys.length === VERSION_INDEX_KEYS.length && keys.every((key, index) => key === VERSION_INDEX_KEYS[index]);
}

/** Only these mean "someone else saved first". Anything else is not a 409. */
function isConcurrencyConflict(error) {
  if (!error) return false;
  return error.code === WRITE_CONFLICT || error.name === 'VersionError' || isVersionNumberDuplicate(error);
}

const transactionSupport = new WeakMap();
const CONNECTING = 2;

/**
 * True when the connected deployment is a replica set or mongos, where
 * transactions exist. The answer is cached per connection. When it is not
 * known yet, this waits for a connection that is still connecting, and
 * otherwise throws PayTemplateUnavailableError: it never guesses "standalone",
 * which would silently drop the transaction on a replica set.
 */
async function supportsTransactions(connection) {
  if (!connection) throw new PayTemplateUnavailableError('Pay templates are not connected to a database.');
  if (transactionSupport.has(connection)) return transactionSupport.get(connection);
  if ((connection.readyState !== 1 || !connection.db) && connection.readyState === CONNECTING
    && typeof connection.asPromise === 'function') {
    await connection.asPromise().catch(() => {});
  }
  if (connection.readyState !== 1 || !connection.db) {
    throw new PayTemplateUnavailableError('The payroll database is not reachable right now. Try again in a moment.');
  }
  if (!transactionSupport.has(connection)) {
    const check = connection.db.admin().command({ hello: 1 })
      .then((hello) => Boolean(hello.setName) || hello.msg === 'isdbgrid')
      .catch((error) => {
        transactionSupport.delete(connection);
        throw new PayTemplateUnavailableError('The payroll database is not reachable right now. Try again in a moment.', { cause: error });
      });
    transactionSupport.set(connection, check);
  }
  return transactionSupport.get(connection);
}

const CONNECTED = 1;
const DEFAULT_CONNECTION_WAIT_MS = 10000;

/** How long to wait for a dropped connection: Mongoose's own buffer limit for queries (bufferTimeoutMS, default 10s). */
function connectionWaitMS(connection) {
  const configured = connection?.config?.bufferTimeoutMS ?? connection?.base?.get?.('bufferTimeoutMS');
  return Number.isFinite(configured) && configured >= 0 ? configured : DEFAULT_CONNECTION_WAIT_MS;
}

/**
 * Connection#startSession() waits with no time limit while the connection is
 * down, and the save then commits whenever the link returns, long after the
 * request gave up. Wait no longer than a buffered query would, then refuse
 * with PayTemplateUnavailableError (a 503) so nothing is written late.
 */
async function startSessionWithin(connection, deadline = null) {
  if (connection.readyState !== CONNECTED) {
    const waitMS = deadline ? deadline.remaining() : connectionWaitMS(connection);
    await new Promise((resolve, reject) => {
      let timer = null;
      const onConnected = () => { clearTimeout(timer); resolve(); };
      timer = setTimeout(() => {
        connection.removeListener('connected', onConnected);
        reject(new PayTemplateUnavailableError('The payroll database is not reachable right now. Try again in a moment.'));
      }, waitMS);
      connection.once('connected', onConnected);
    });
  }
  return connection.startSession();
}

const NOT_SAVED_MESSAGE = 'The payroll database did not answer in time, so nothing was saved. Try again in a moment.';
const UNCONFIRMED_MESSAGE = 'The payroll database did not answer in time, so the change could not be confirmed. Reload to check, then try again.';

/**
 * A time limit for one write (load, checks, transaction and commit), measured
 * from when the request started it. Defaults to the connection wait above.
 * `phase` records how far the write got, which decides what a timeout means:
 * - 'before-write' / 'in-transaction': nothing can become visible (our own
 *   transaction is never committed after the deadline), so "not saved";
 * - 'committing' (commit sent, no answer) or 'unconfirmed' (writing without a
 *   transaction, standalone or a caller's session): the outcome is unknown;
 * - 'done' (committed): the change is saved, so a timeout after it (a slow
 *   read afterwards) must never say "not saved" (code review S1). It says
 *   the outcome could not be confirmed.
 *
 * The timer is the authority (review N1). A deadline timer (the middleware's
 * 503, raceDeadline) sets `timedOut` before it answers, and expired() is
 * true from then on. Without this, libuv can run a timer a few ms before
 * Date.now() reaches `at` (timers are scheduled from its cached loop time),
 * and a write checking expired() in that gap would commit after the client
 * was told "not saved". A write outside our own transaction (a standalone
 * server, local development only) re-checks expired() right before each
 * write it sends, since there is no commit step to stop it.
 */
function createWriteDeadline(connection, ms = connectionWaitMS(connection)) {
  const at = Date.now() + ms;
  return {
    at,
    phase: 'before-write',
    timedOut: false,
    remaining() { return this.expired() ? 0 : Math.max(0, at - Date.now()); },
    // Latches: once past the deadline (by the timer or the clock) it stays
    // past, even if the wall clock later steps back (NTP, VM resume).
    expired() {
      if (!this.timedOut && Date.now() >= at) this.timedOut = true;
      return this.timedOut;
    },
    timeoutError() {
      const unknown = this.phase === 'committing' || this.phase === 'unconfirmed' || this.phase === 'done';
      const error = new PayTemplateUnavailableError(unknown ? UNCONFIRMED_MESSAGE : NOT_SAVED_MESSAGE);
      error.outcome = unknown ? 'unknown' : 'not_saved';
      return error;
    },
  };
}

/** Settles with `work`, or rejects with the deadline's 503 when it passes first. `work` carries on in the background. */
function raceDeadline(work, deadline) {
  const promise = Promise.resolve(work);
  promise.catch(() => {}); // its late outcome is handled where it runs (the commit step aborts)
  if (deadline.expired()) return Promise.reject(deadline.timeoutError());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      // Mark first, so a write checking expired() after this never commits (review N1).
      deadline.timedOut = true;
      reject(deadline.timeoutError());
    }, deadline.remaining());
    promise.then((value) => { clearTimeout(timer); resolve(value); }, (error) => { clearTimeout(timer); reject(error); });
  });
}

/** Commit our own transaction only while the deadline has not passed; past it, the caller aborts. */
async function commitBeforeDeadline(session, deadline) {
  if (deadline.expired()) throw deadline.timeoutError();
  deadline.phase = 'committing';
  await session.commitTransaction();
  deadline.phase = 'done';
}

/**
 * Tests without a database only: record what the deployment supports, since
 * an unconnected connection is otherwise refused. Pass undefined to forget,
 * or a promise to model a slow answer (the hello still in flight).
 */
function setTransactionSupportForTesting(connection, supported) {
  if (supported === undefined) transactionSupport.delete(connection);
  else transactionSupport.set(connection, Promise.resolve(supported).then(Boolean));
}

const SelectOptionSchema = new Schema({
  value: { type: String, required: true, trim: true },
  label: { type: String, trim: true },
}, { _id: false });

const InputDefSchema = new Schema({
  key: { type: String, required: true, trim: true },
  label: { type: String, trim: true },
  type: { type: String, enum: INPUT_TYPES, required: true },
  scope: { type: String, enum: INPUT_SCOPES, required: true, default: 'employee' },
  required: { type: Boolean, default: false },
  options: { type: [SelectOptionSchema], default: undefined },
  defaultValue: { type: Schema.Types.Mixed, default: undefined },
  sensitive: { type: Boolean, default: false },
}, { _id: false });

const TaxBandSchema = new Schema({
  upTo: { type: Number, default: null }, // ANNUAL upper limit; null = open-ended top band
  rate: { type: Number, required: true, min: 0, max: 100 }, // percent
}, { _id: false });

const TaxConfigSchema = new Schema({
  taxableFormula: { type: String, required: true, trim: true },
  bands: { type: [TaxBandSchema], required: true },
  method: { type: String, enum: TAX_METHODS, required: true },
  exemptWhenFormula: { type: String, trim: true },
  allowRefund: { type: Boolean, default: false },
}, { _id: false });

const RemittanceSchema = new Schema({
  payee: { type: String, enum: ['fixed', 'employee_input'], required: true },
  value: { type: String, required: true, trim: true },
  employeeIdInput: { type: String, trim: true },
}, { _id: false });

const ComponentDefSchema = new Schema({
  code: { type: String, required: true, trim: true },
  name: { type: String, required: true, trim: true },
  kind: { type: String, enum: COMPONENT_KINDS, required: true },
  formula: { type: String, trim: true },
  tax: { type: TaxConfigSchema, default: undefined },
  taxable: { type: Boolean },
  showOnPayslip: { type: Boolean },
  rounding: {
    unit: { type: Number, enum: ROUNDING_UNITS, default: 0.01 },
    mode: { type: String, enum: ['half_up'], default: 'half_up' },
  },
  remittance: { type: RemittanceSchema, default: undefined },
  sortOrder: { type: Number },
  active: { type: Boolean, default: true },
}, { _id: false });

const PayTemplateSchema = new Schema({
  organizationId: { type: String, required: true, index: true },
  employerEntityId: { type: Schema.Types.ObjectId, ref: 'PayrollEmployerEntity', default: null },
  name: { type: String, required: true, trim: true },
  countryCode: { type: String, trim: true, uppercase: true },
  currency: { type: String, required: true, trim: true, uppercase: true, match: /^[A-Z]{3}$/ },
  payFrequency: { type: String, enum: PAY_FREQUENCIES, default: 'monthly' },
  taxYear: {
    startMonth: { type: Number, min: 1, max: 12, default: 1 },
    // Only stored when it is not the 1st, so existing content hashes stay the same.
    startDay: { type: Number, min: 1, max: MAX_START_DAY },
  },
  status: { type: String, enum: ['active', 'archived'], default: 'active' },
  version: { type: Number, default: 0, min: 0 },
  contentHash: { type: String, default: null },
  inputs: { type: [InputDefSchema], default: [] },
  components: { type: [ComponentDefSchema], default: [] },
  createdBy: { type: String },
  updatedBy: { type: String },
  updatedByName: { type: String },
  // When someone last confirmed the rules for a new tax year. Not versioned content.
  rulesChangedAt: { type: Date, default: null },
  rulesCheckedAt: { type: Date, default: null },
  rulesCheckedBy: { type: String, default: null },
  // SS-16 phase 6: set only on a template the legacy migration made, so a
  // rerun finds it instead of making a second one. Not versioned content.
  migrationSourceKey: { type: String, default: undefined },
}, {
  timestamps: true,
  minimize: false,
  optimisticConcurrency: true,
});

PayTemplateSchema.index({ organizationId: 1, status: 1 });
PayTemplateSchema.index({ organizationId: 1, employerEntityId: 1, status: 1 });
// One migrated template per legacy source group and attempt (SS-16 phase 6): a rerun or a
// concurrent apply that tries to make it again gets E11000 and reuses the first.
PayTemplateSchema.index(
  { organizationId: 1, migrationSourceKey: 1 },
  { unique: true, partialFilterExpression: { migrationSourceKey: { $type: 'string' } } },
);

/** Fields whose change makes a new template version. A status-only change (archive) does not. */
const VERSIONED_PATHS = Object.freeze([
  'name', 'countryCode', 'currency', 'payFrequency', 'taxYear', 'employerEntityId', 'inputs', 'components',
]);

function canonicalize(value) {
  if (value === null || value === undefined) return value === null ? null : undefined;
  if (value instanceof mongoose.Types.ObjectId) return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => (item === undefined ? null : canonicalize(item)));
  if (typeof value === 'object') {
    const result = {};
    for (const key of Object.keys(value).sort()) {
      if (key === '_id' || key === '__v') continue;
      const canonical = canonicalize(value[key]);
      if (canonical !== undefined) result[key] = canonical;
    }
    return result;
  }
  return value;
}

/** Canonical plain copy of the versioned content of a template document or object. */
function buildSnapshot(template) {
  const plain = typeof template.toObject === 'function'
    ? template.toObject({ depopulate: true, virtuals: false, versionKey: false })
    : template;
  const snapshot = {};
  for (const path of VERSIONED_PATHS) snapshot[path] = canonicalize(plain[path] ?? null);
  return snapshot;
}

/**
 * sha256 (hex) of the canonical JSON of everything that changes a calculation:
 * inputs and components (spec 4.2) plus currency, payFrequency and taxYear
 * (the tax-year start moves the period index and so cumulative tax).
 * The name, country and entity are labels and are left out.
 */
function computeContentHash(template) {
  const snapshot = buildSnapshot(template);
  const content = JSON.stringify({
    components: snapshot.components || [],
    currency: snapshot.currency ?? null,
    inputs: snapshot.inputs || [],
    payFrequency: snapshot.payFrequency ?? null,
    taxYear: snapshot.taxYear ?? null,
  });
  return crypto.createHash('sha256').update(content).digest('hex');
}

PayTemplateSchema.pre('validate', function validatePayTemplate(next) {
  const { errors } = validateTemplate(this);
  const used = new Set();
  for (const error of errors) {
    let path = error.component ? `components.${error.component}` : (error.input ? `inputs.${error.input}` : (error.field || 'template'));
    if (used.has(path)) path = `${path}.${used.size}`;
    used.add(path);
    this.invalidate(path, error.message, undefined, error.code);
  }
  next();
});

PayTemplateSchema.pre('save', async function writeTemplateVersion() {
  const contentChanged = this.isNew || VERSIONED_PATHS.some((path) => this.isModified(path));
  // A save with nothing to write sends nothing, so it needs no deadline or transaction.
  if (!contentChanged && this.modifiedPaths().length === 0) return;

  // saveWithin() passes the request's deadline; a plain save() gets its own,
  // so our transaction is never committed late either way. A status-only
  // change (archive) makes no new version but still runs in our own
  // transaction under the deadline (code review B1): sent as a bare update,
  // a freeze after the send would answer "nothing was deleted" and the
  // archive would apply when the database came back.
  const deadline = this.$locals.payTemplateDeadline || createWriteDeadline(this.constructor.db);
  if (deadline.expired()) throw deadline.timeoutError();

  const attached = this.$session() || null;
  // A session only joins the caller's unit of work when a transaction is
  // running on it. Without one, writing through it would not be atomic, so
  // treat it as no session and put it back afterwards.
  const callerSession = attached && attached.inTransaction() ? attached : null;
  // Remembered so the post hooks can commit or abort our own transaction and
  // put the document back as it was if the save is refused.
  const state = {
    callerSession,
    restoreSession: callerSession ? null : attached,
    ownSession: null,
    deadline,
    previous: {
      version: this.version, contentHash: this.contentHash, versionKey: this.__v, isNew: this.isNew,
    },
  };
  this.$locals.payTemplateSave = state;

  let session = callerSession;
  // Without our own transaction there is no commit step to stop a late write,
  // so each write re-checks the deadline right before it is sent (N1 review).
  // supportsTransactions() can wait (the first write after start-up, or after
  // a failed hello), and the request may have answered 503 meanwhile.
  const beforeUnguardedWrite = () => {
    if (deadline.expired()) throw deadline.timeoutError();
    deadline.phase = 'unconfirmed';
  };
  if (!session && await supportsTransactions(this.constructor.db)) {
    session = await startSessionWithin(this.constructor.db, deadline);
    session.startTransaction();
    state.ownSession = session;
    deadline.phase = 'in-transaction';
    // Mongoose reads the document's session after the pre hooks, so the
    // template update joins this transaction too.
    this.$session(session);
  } else if (callerSession) {
    // The caller's transaction: the caller commits it, so a timeout cannot say it was not saved.
    beforeUnguardedWrite();
  }
  // Standalone (no session): nothing is sent until the first write below, so
  // the phase stays 'before-write' through the reads.
  const unguarded = !session;
  // A caller's first step inside the transaction (phase 3 review N-8: the
  // archive writes the assignment guard and re-checks its rules here).
  if (session && typeof this.$locals.payTemplateInTransaction === 'function') {
    await this.$locals.payTemplateInTransaction(session);
  }

  if (!this.isNew) {
    // Refuse a stale copy before writing a snapshot of it. The update itself is
    // also guarded by optimistic concurrency for the remaining race window.
    const current = await this.constructor.findOne({ _id: this._id })
      .select('__v')
      .session(session)
      .lean();
    if (!current) {
      throw new PayTemplateConflictError('This pay template no longer exists');
    }
    if (current.__v !== this.__v) {
      throw new PayTemplateConflictError('This pay template was changed by someone else; reload it and apply your edit again');
    }
  }
  // Only a content change makes a new version.
  if (!contentChanged) {
    if (unguarded) beforeUnguardedWrite(); // the template update Mongoose sends next
    return;
  }

  // Number from the latest stored version, so a version left behind by a
  // failed template write leaves a gap instead of blocking later saves. Two
  // concurrent edits pick the same number and the unique index rejects one.
  const latest = await PayTemplateVersion.findOne({ templateId: this._id })
    .sort({ version: -1 })
    .select('version')
    .session(session)
    .lean();
  const nextVersion = Math.max(this.isNew ? 0 : Number(this.version) || 0, latest?.version || 0) + 1;

  const snapshot = buildSnapshot(this);
  const contentHash = computeContentHash(this);
  if (unguarded) beforeUnguardedWrite();
  await PayTemplateVersion.create([{
    organizationId: this.organizationId,
    templateId: this._id,
    version: nextVersion,
    contentHash,
    snapshot,
    createdBy: this.updatedBy || this.createdBy || null,
    createdByName: this.updatedByName || null,
  }], { session });
  // Standalone: the snapshot is out; still refuse the template update after
  // the deadline. A snapshot without its template write only leaves a gap in
  // the version numbers (see above). The phase is already 'unconfirmed'.
  if (unguarded && deadline.expired()) throw deadline.timeoutError();

  this.version = nextVersion;
  this.contentHash = contentHash;
});

const CONFLICT_MESSAGE = 'This pay template was changed by someone else; reload it and apply your edit again';

/**
 * Put the document back as it was before save(): Mongoose had already marked
 * the save done (modified paths cleared, __v bumped, isNew false) before our
 * own commit ran. Uses Mongoose's own undo for a failed write ($__undoReset).
 */
function restoreUnsaved(doc, previous, { written = false } = {}) {
  doc.version = previous.version;
  doc.contentHash = previous.contentHash;
  // On a failed write Mongoose already undid its own bookkeeping, and its
  // undo backup may belong to an earlier save, so only undo after a write
  // that Mongoose counted as done.
  if (!written) return;
  if (typeof doc.$__undoReset === 'function') doc.$__undoReset();
  if (previous.versionKey === undefined) doc.$__setValue('__v', undefined);
  else doc.$__setValue('__v', previous.versionKey);
  doc.$isNew = previous.isNew;
}

async function endOwnSession(doc, state, outcome) {
  const session = state.ownSession;
  doc.$session(state.restoreSession || null);
  try {
    if (outcome === 'commit') {
      // Never after the deadline: the request has already answered 503.
      try {
        await commitBeforeDeadline(session, state.deadline);
      } catch (error) {
        if (session.inTransaction()) await session.abortTransaction().catch(() => {});
        throw error;
      }
    } else if (session.inTransaction()) {
      await session.abortTransaction();
    }
  } finally {
    await session.endSession();
  }
}

// Success: the template update won, so commit our own transaction. The
// snapshot and the template become visible together.
PayTemplateSchema.post('save', async function commitTemplateVersion() {
  const state = this.$locals.payTemplateSave;
  if (!state) return;
  delete this.$locals.payTemplateSave;
  if (!state.ownSession) return;
  try {
    await endOwnSession(this, state, 'commit');
  } catch (error) {
    // The commit failed, so the template change and its snapshot were not
    // made together. Put the document back so it can be saved again. Only a
    // concurrency failure is a 409; anything else (network, stepdown, an
    // unknown commit result) is rethrown unchanged, labels included.
    restoreUnsaved(this, state.previous, { written: true });
    if (isConcurrencyConflict(error)) throw new PayTemplateConflictError(CONFLICT_MESSAGE, { cause: error });
    throw error;
  }
});

// Failure: abort our own transaction (dropping the snapshot), restore the
// in-memory version, and map concurrency errors to PayTemplateConflictError.
PayTemplateSchema.post('save', function mapSaveConflict(error, doc, next) {
  const state = this.$locals.payTemplateSave;
  delete this.$locals.payTemplateSave;
  if (state) restoreUnsaved(this, state.previous);
  const callerSession = state ? state.callerSession : this.$session();
  const callerOwnsTransaction = Boolean(callerSession && callerSession.inTransaction());

  let mapped = error;
  if (!(error instanceof PayTemplateConflictError) && isConcurrencyConflict(error)) {
    // Only a caller's withTransaction can retry; our own transaction cannot.
    mapped = new PayTemplateConflictError(CONFLICT_MESSAGE, {
      cause: error,
      transient: callerOwnsTransaction && hasTransientLabel(error),
    });
  }

  if (!state?.ownSession) return next(mapped);
  return endOwnSession(this, state, 'abort').then(() => next(mapped), () => next(mapped));
});

/**
 * save() bounded by a write deadline (default: createWriteDeadline). Answers
 * with PayTemplateUnavailableError (503) once it passes, even while the server
 * is silent; the save keeps running in the background and is then aborted
 * before commit, so it never lands after the 503.
 */
PayTemplateSchema.methods.saveWithin = function saveWithin(deadline = createWriteDeadline(this.constructor.db), options) {
  // Past the deadline nothing is sent at all (the request has answered 503).
  if (deadline.expired()) return Promise.reject(deadline.timeoutError());
  this.$locals.payTemplateDeadline = deadline;
  const saving = this.save(options).finally(() => { delete this.$locals.payTemplateDeadline; });
  return raceDeadline(saving, deadline);
};

/**
 * Hard delete (spec section 11): removes this template and every one of its
 * versions as one unit. Only for a template that no locked payslip or run
 * used; the caller (PayTemplateService.remove) decides that. On a replica set
 * both deletes run in one transaction; on a standalone server (local
 * development only) they run in order, template first, so a failure can only
 * leave unreachable versions behind, never a template without its history.
 * Rejects with PayTemplateConflictError if the template was already deleted.
 * Bounded by a write deadline like saveWithin(): never committed after it.
 */
PayTemplateSchema.methods.hardDelete = function hardDelete(deadline = createWriteDeadline(this.constructor.db), { assertDeletable = null } = {}) {
  if (deadline.expired()) return Promise.reject(deadline.timeoutError());
  return raceDeadline(hardDeleteBefore(this, deadline, assertDeletable), deadline);
};

/**
 * `assertDeletable(session)`, when given, re-checks the delete rules inside
 * the delete's own transaction, with its session (code review S3), and throws
 * to stop the delete. The rules read earlier could be stale by then.
 */
async function hardDeleteBefore(doc, deadline, assertDeletable = null) {
  const Model = doc.constructor;
  const filter = { _id: doc._id, organizationId: doc.organizationId };
  const PayTemplateVersion = mongoose.model('PayTemplateVersion');
  const run = async (session) => {
    if (assertDeletable) await assertDeletable(session);
    if (!session) {
      // Standalone: no commit step to stop a late delete, so re-check right
      // before it is sent. supportsTransactions() and the rule reads above can
      // wait past the deadline (N1 review). Once the template delete is out,
      // the purge of its versions follows, so no orphaned versions are left.
      if (deadline.expired()) throw deadline.timeoutError();
      deadline.phase = 'unconfirmed';
    }
    const result = await Model.deleteOne(filter).session(session);
    if (!result || result.deletedCount !== 1) {
      throw new PayTemplateConflictError('This pay template was already deleted');
    }
    return PayTemplateVersion.purgeForHardDeletedTemplate(
      { organizationId: doc.organizationId, templateId: doc._id },
      { session },
    );
  };
  if (!(await supportsTransactions(Model.db))) return run(null);
  const session = await startSessionWithin(Model.db, deadline);
  try {
    if (deadline.expired()) throw deadline.timeoutError(); // fail fast; the commit gate would stop it anyway
    // Like session.withTransaction(): retry a transient failure, but only while
    // time remains, and commit only before the deadline.
    for (;;) {
      session.startTransaction();
      deadline.phase = 'in-transaction';
      try {
        const purged = await run(session);
        await commitBeforeDeadline(session, deadline);
        return purged;
      } catch (error) {
        if (session.inTransaction()) await session.abortTransaction().catch(() => {});
        const retry = hasTransientLabel(error) && !(error instanceof PayTemplateConflictError) && !error?.stopsDelete && !deadline.expired();
        if (!retry) throw error;
        deadline.phase = 'before-write';
      }
    }
  } finally {
    await session.endSession();
  }
}

PayTemplateSchema.statics.computeContentHash = computeContentHash;
PayTemplateSchema.statics.PayTemplateConflictError = PayTemplateConflictError;
PayTemplateSchema.statics.buildSnapshot = buildSnapshot;
PayTemplateSchema.statics.VERSIONED_PATHS = VERSIONED_PATHS;

// ---------------------------------------------------------------------------
// Write guard (SS-16 phase 1 review, deferred item)
//
// Three layers: the Model statics below, the document methods, and query
// middleware for a write started from a query (PayTemplate.find().updateOne(),
// PayTemplate.where().findOneAndUpdate()). save() never goes through a Query.
//
// Every content change must go through save(): that is where validation, the
// content hash and the PayTemplateVersion snapshot (in one transaction) run.
// Mongoose's query-level writers skip document middleware, so on this model
// they throw instead. save() is unaffected: it writes through the driver
// collection (insertOne/updateOne), and its pre-save hook only reads with
// findOne and writes versions with PayTemplateVersion.create. deleteOne stays
// available for hardDelete(). The raw driver (`PayTemplate.collection`) cannot
// be blocked because save() itself uses it; keep it out of routes/services.
// ---------------------------------------------------------------------------

const BLOCKED_STATICS = Object.freeze([
  'updateOne', 'updateMany', 'replaceOne', 'findOneAndUpdate', 'findByIdAndUpdate',
  'findOneAndReplace', 'bulkWrite', 'insertMany', 'bulkSave',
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

function blockedWrite(method) {
  return function blockedPayTemplateWrite() {
    throw new PayTemplateWriteBypassError(method);
  };
}

/** Idempotent. Installed on PayTemplate below, so every importer gets it. */
function installPayTemplateWriteGuard(Model) {
  if (!Model || Model[GUARD_MARK]) return Model;
  for (const method of BLOCKED_STATICS) {
    Object.defineProperty(Model, method, { value: blockedWrite(method), configurable: true, writable: false, enumerable: false });
  }
  for (const method of BLOCKED_DOCUMENT_METHODS) {
    Object.defineProperty(Model.prototype, method, { value: blockedWrite(`prototype.${method}`), configurable: true, writable: false, enumerable: false });
  }
  Object.defineProperty(Model, GUARD_MARK, { value: true });
  return Model;
}

function isPayTemplateWriteGuardInstalled(Model) {
  return Boolean(Model && Model[GUARD_MARK]);
}

const BLOCKED_QUERY_OPS = Object.freeze([
  'updateOne', 'updateMany', 'replaceOne', 'findOneAndUpdate', 'findOneAndReplace',
]);
PayTemplateSchema.pre(BLOCKED_QUERY_OPS, { query: true, document: false }, function blockQueryWrite() {
  throw new PayTemplateWriteBypassError(`find().${this.op}`);
});

const PayTemplate = installPayTemplateWriteGuard(mongoose.model('PayTemplate', PayTemplateSchema));

module.exports = PayTemplate;
module.exports.PayTemplateConflictError = PayTemplateConflictError;
module.exports.PayTemplateUnavailableError = PayTemplateUnavailableError;
module.exports.setTransactionSupportForTesting = setTransactionSupportForTesting;
module.exports.supportsTransactions = supportsTransactions;
module.exports.startSessionWithin = startSessionWithin;
module.exports.createWriteDeadline = createWriteDeadline;
module.exports.raceDeadline = raceDeadline;
module.exports.commitBeforeDeadline = commitBeforeDeadline; // phase 3: assignment and import transactions
module.exports.isConcurrencyConflict = isConcurrencyConflict;
module.exports.writeGuard = Object.freeze({
  installPayTemplateWriteGuard,
  isPayTemplateWriteGuardInstalled,
  PayTemplateWriteBypassError,
  BLOCKED_STATICS,
  BLOCKED_DOCUMENT_METHODS,
  BLOCKED_QUERY_OPS,
});

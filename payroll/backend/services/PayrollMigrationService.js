'use strict';

/**
 * Moving an organization from the legacy salary-profile engine to Pay
 * Templates (SS-16 phase 6, build spec sections 11 and 12).
 *
 * Steps, each one organization at a time and safe to run again:
 * 1. dryRun: works out the templates, the assignments, what cannot be carried
 *    over, and a reconciliation preview against the last locked legacy run.
 *    Writes nothing at all: the report is only returned.
 * 2. apply: makes the templates (one per legacy tax rule version and
 *    currency) and puts the employees on them with their inputs, through the
 *    phase 3 pay setup rules and history. A template is found again by its
 *    `migrationSourceKey`, and an employee already on a template is left
 *    alone, so a rerun or a step that stopped part way just carries on.
 *    At most `limit` employees per call; the answer says how many remain.
 *    Apply changes nothing about legacy runs: until the switch they still pay
 *    the employees on migrated templates (services/payrollEngine.js), and no
 *    template run may use a migrated template (PayRunService).
 * 3. reconcile: every employee on a migrated template who has a payslip in
 *    the last locked legacy period is checked: the template, run on the
 *    inputs actually stored for them (plus that payslip's one-off pay), must
 *    give the payslip's net pay, PAYE and employer cost to the kobo. Every
 *    difference is listed. Every migrated template needs at least one checked
 *    employee, or it counts as not verified. Employees with no such payslip
 *    (joined since), and an organization with no locked legacy run at all,
 *    are reported, and the owner must confirm them at the switch.
 * 4. abort (before the switch): takes off the employees the migration put on
 *    a template and deletes the migrated templates (or archives one that a
 *    locked run used). Refused while an open template run uses them.
 * 5. switchEngine (owner): engine 'legacy' -> 'templates'. Needs the last
 *    reconciliation to have passed and still be current (same template
 *    versions, same employee pay setups, same last legacy period), no
 *    unfinished legacy run or cycle, every active employee on a template,
 *    and the owner's confirmation of anything that could not be checked.
 *    One conditional update on the setting document (revision, engine,
 *    status and no running step), in a transaction with those checks that
 *    also touches the migrated templates' guards, so a pay setup change or a
 *    new legacy run committing at the same moment conflicts with it.
 *
 * Never changes or deletes a legacy run, payslip, profile salary field or tax
 * pack: they are only read. Every query is scoped to the organization. No
 * bank account is read.
 *
 * Writes follow the pay template write contract: one deadline per request;
 * every write outside a transaction is preceded by a deadline check
 * (`beforeWrite`), so nothing is sent after a 503; transactions commit only
 * before the deadline; after the last write the answer is built from what is
 * already in memory.
 */

const crypto = require('crypto');
const fs = require('fs');
const mongoose = require('mongoose');
const PayTemplate = require('../models/PayTemplate');
const PayrollProfile = require('../models/PayrollProfile');
const PayrollRun = require('../models/PayrollRun');
const PayrollCycle = require('../models/PayrollCycle');
const Payslip = require('../models/Payslip');
const PaySetupChange = require('../models/PaySetupChange');
const PayrollEngineSetting = require('../models/PayrollEngineSetting');
const TaxJurisdictionConfig = require('../models/TaxJurisdictionConfig');
const taxJurisdictionService = require('./TaxJurisdictionService');
const payTemplateService = require('./PayTemplateService');
const paySetupService = require('./PaySetupService');
const { calculate } = require('./PayTemplateEngine');
const { validatePayInputs } = require('./paySetupValidation');
const { defaultEngine } = require('./payrollEngine');
const mapping = require('./legacyPayrollMapping');

const {
  readBefore, inTransaction, touchGuards, planProfileChange, applyUpdates, changeRecord, revisionFilter, PROFILE_FIELDS, plainInputs,
} = paySetupService._internal;
const { PaySetupError } = paySetupService;

const LEASE_MS = 60 * 1000;
const APPLY_LIMIT = 200;
const ASSIGN_BATCH = 100;
// Every employee is checked; the stored result lists at most this many rows
// (every difference first), plus the counts.
const RECONCILE_RESULTS_LIMIT = 500;
const NOT_CHECKED_LIMIT = 200;
const REPORT_EMPLOYEE_LIMIT = 2000;
const OPEN_TEMPLATE_RUN_STATUSES = ['draft', 'calculated', 'pending_approval'];
const KIND = 'migration';

class PayrollMigrationError extends Error {
  constructor(statusCode, code, message, extra = {}) {
    super(message);
    this.name = 'PayrollMigrationError';
    this.statusCode = statusCode;
    this.code = code;
    Object.assign(this, extra);
  }
}

// ---------------------------------------------------------------------------
// Deadline helpers
// ---------------------------------------------------------------------------

function writeDeadline() {
  return PayTemplate.createWriteDeadline(PayTemplate.db);
}

function read(deadline, query) {
  return readBefore(deadline, typeof query?.exec === 'function' ? query.exec() : query, deadline.kind || KIND);
}

/**
 * One write outside a transaction: refused once the deadline has passed
 * (the request has answered, or is answering, 503), otherwise sent and raced
 * against what is left of the deadline.
 */
async function writeNow(deadline, send) {
  if (deadline.expired()) throw paySetupService._internal.unavailable(deadline.timeoutError(), deadline.kind || KIND, deadline);
  deadline.phase = 'unconfirmed';
  return read(deadline, send());
}

function actorFields(actor) {
  return { by: actor.userId || null, byName: actor.name || '' };
}

function historyEntry(action, actor, outcome, detail) {
  return { action, at: new Date(), ...actorFields(actor), outcome, ...(detail ? { detail } : {}) };
}

function pushHistory(entry) {
  return { history: { $each: [entry], $slice: -PayrollEngineSetting.HISTORY_LIMIT } };
}

function leaseFree(now = new Date()) {
  return { $or: [{ lease: null }, { lease: { $exists: false } }, { 'lease.until': { $lt: now } }] };
}

// ---------------------------------------------------------------------------
// The setting document and the step lease
// ---------------------------------------------------------------------------

async function loadSetting(organizationId, deadline) {
  return read(deadline, PayrollEngineSetting.findOne({ organizationId }).lean());
}

/** Make the setting document if there is none, with the engine the organization is on now. */
async function ensureSetting(organizationId, deadline) {
  const existing = await loadSetting(organizationId, deadline);
  if (existing) return existing;
  const engine = await read(deadline, defaultEngine(organizationId));
  try {
    await writeNow(deadline, () => PayrollEngineSetting.updateOne(
      { organizationId },
      { $setOnInsert: { organizationId, engine, revision: 0, lease: null, migration: { status: 'not_started', attempt: 1, templates: [], assignedUserIds: [] }, history: [] } },
      { upsert: true },
    ).exec());
  } catch (error) {
    if (error?.code !== 11000 && error?.cause?.code !== 11000) throw error; // made at the same moment by another request
  }
  return loadSetting(organizationId, deadline);
}

/**
 * Hold the organization's migration lease for one step (apply, reconcile,
 * abort), so two of them never interleave. It lapses by itself after
 * LEASE_MS, so a step that died never locks the organization.
 */
async function claimLease(organizationId, op, deadline) {
  await ensureSetting(organizationId, deadline);
  const token = crypto.randomUUID();
  const now = new Date();
  const setting = await writeNow(deadline, () => PayrollEngineSetting.findOneAndUpdate(
    { organizationId, ...leaseFree(now) },
    { $set: { lease: { op, token, until: new Date(now.getTime() + LEASE_MS) } } },
    { new: true },
  ).lean().exec());
  if (!setting) {
    const current = await loadSetting(organizationId, deadline);
    throw new PayrollMigrationError(409, 'PAYROLL_MIGRATION_BUSY',
      `Another migration step (${current?.lease?.op || 'unknown'}) is running for this organisation. Wait for it to finish, then try again.`,
      { runningStep: current?.lease?.op || null });
  }
  return { setting, token };
}

/** Let go of the lease after a step that failed, if there is still time to say so. */
async function releaseLease(organizationId, token, deadline) {
  if (deadline.expired()) return; // it lapses by itself
  try {
    await writeNow(deadline, () => PayrollEngineSetting.updateOne({ organizationId, 'lease.token': token }, { $set: { lease: null } }).exec());
  } catch (error) {
    // Best effort: the lease lapses after LEASE_MS anyway.
  }
}

/** The step's last write: its result, the history entry and the lease, in one conditional update. */
async function finishStep(organizationId, token, deadline, update) {
  const result = await writeNow(deadline, () => PayrollEngineSetting.updateOne(
    { organizationId, 'lease.token': token },
    { ...update, $set: { ...(update.$set || {}), lease: null }, $inc: { revision: 1 } },
  ).exec());
  if (result.matchedCount !== 1) {
    throw new PayrollMigrationError(409, 'PAYROLL_MIGRATION_TAKEN_OVER',
      'This step ran longer than expected and another step started meanwhile. What it saved is kept; reload to see where things stand.');
  }
}

function assertOnLegacy(setting) {
  if (setting?.engine === 'templates') {
    throw new PayrollMigrationError(409, 'PAYROLL_ENGINE_ALREADY_TEMPLATES', 'This organisation already runs payroll on Pay templates, so there is nothing to migrate.');
  }
}

// ---------------------------------------------------------------------------
// Reading the legacy setup
// ---------------------------------------------------------------------------

// The legacy salary-profile fields the migration maps from (and legacy runs pay from).
const LEGACY_PAY_FIELDS = 'basicSalary currency payFrequency compensationBasis workTerms allowances benefitItems recurringDeductions taxConfig statutoryContributions';
const PROFILE_MIGRATION_FIELDS = `${PROFILE_FIELDS} ${LEGACY_PAY_FIELDS}`;
// What the staleness check on the status page needs (delta review NN5, N-3): no legacy pay fields at all.
const DIGEST_FIELDS = 'userId payTemplate paySetupRevision';

// ---------------------------------------------------------------------------
// The legacy source of the stored inputs (delta reviews NB1, S-1, S-2, N-2)
//
// Until the switch, legacy runs pay from the salary profile; after it,
// template runs pay from the inputs apply stored. A salary-profile change
// between apply and the switch (PUT /profiles/:userId, an approved
// compensation revision) must not be lost.
//
// What is compared is the employee's "pay view": what the mapping makes of
// the salary profile for their template (the input values, and the notes on
// what the template cannot carry: pay frequency, benefits, exemptions,
// employee-paid tax, loan balances, a pension opt-out). Not the raw
// documents: viewing a profile rewrites tax validation metadata and subdocument
// ids, which pay nothing (S-1).
//
// Apply records, on each legacy_migration pay setup record, keyed HMACs
// (HMAC-SHA256 with the server's PAYROLL_MIGRATION_HMAC_SECRET) of the whole
// view, of each input and of each note. The values themselves are not
// stored; without the key the HMACs cannot be checked against guesses (N-2).
// Then:
// - reconcile lists every input the profile now maps differently, unless the
//   stored input already has the new value, and every note added or removed
//   since apply (S-2), as differences that block the switch;
// - the reconciliation records a digest of everyone's view; a change after
//   reconciling makes it stale, and the switch (which recomputes it) refuses;
// - apply again brings changed inputs over where HR has not changed that
//   stored input since, and accepts the notes (listing them in its summary).
// ---------------------------------------------------------------------------

const MIGRATION_KEY_NAME = 'PAYROLL_MIGRATION_HMAC_SECRET';
// Development and tests only, never production or staging: a fixed key derived from a public label (N-d).
const DEV_ONLY_ENVIRONMENTS = new Set(['development', 'test']);
let cachedKey = null;

function keyError(code, message) {
  return new PayrollMigrationError(503, code, message);
}

/**
 * The HMAC key, from `<name>_FILE` (a root-only file under
 * /opt/seemplify/secrets in production) or `<name>`, at least 32 characters.
 * Read once per process (N-a): rotating it needs a restart, and must not
 * happen during a migration (records made with the old key ask for the
 * migration to be undone and applied again). With NODE_ENV development or test
 * and no key, a fixed dev-only key derived from a public label; anywhere else
 * a missing or unreadable key refuses the migration steps with 503 (N-d).
 */
function migrationKey(env = process.env) {
  if (env === process.env && cachedKey) return cachedKey;
  const file = String(env[`${MIGRATION_KEY_NAME}_FILE`] || '').trim();
  let value;
  try {
    value = file ? fs.readFileSync(file, 'utf8').trim() : String(env[MIGRATION_KEY_NAME] || '').trim();
  } catch (error) {
    throw keyError('PAYROLL_MIGRATION_KEY_MISSING', `The migration's signing key file (${MIGRATION_KEY_NAME}_FILE) cannot be read on this server. Ask your administrator to check it.`);
  }
  if (value && value.length < 32) {
    throw keyError('PAYROLL_MIGRATION_KEY_INVALID', `The migration's signing key (${MIGRATION_KEY_NAME}) is too short. Ask your administrator to provision a key of at least 32 characters.`);
  }
  if (!value) {
    if (!DEV_ONLY_ENVIRONMENTS.has(String(env.NODE_ENV || ''))) {
      throw keyError('PAYROLL_MIGRATION_KEY_MISSING', `Payroll migration is not set up on this server: its signing key (${MIGRATION_KEY_NAME}) is missing. Ask your administrator to provision it.`);
    }
    value = crypto.createHash('sha256').update('seemplify payroll migration: development and tests only, not a secret').digest('hex');
  }
  if (env === process.env) cachedKey = value;
  return value;
}

const mac = (text) => crypto.createHmac('sha256', migrationKey()).update(text).digest('hex');
const migrationKeyId = () => mac('payroll-migration-key-id').slice(0, 16);

/** JSON with sorted keys, ids and dates as strings: the same data always gives the same text. */
function canonical(value) {
  if (value === undefined || value === null) return 'null';
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (value?._bsontype === 'ObjectId' || value instanceof mongoose.Types.ObjectId) return JSON.stringify(String(value));
  if (value?._bsontype === 'Decimal128') return JSON.stringify(String(value));
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object') {
    return `{${Object.keys(value).sort().filter((key) => value[key] !== undefined).map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

const NOTE_LABELS = {
  PAY_BASIS: 'Pay basis', PAY_FREQUENCY: 'Pay frequency', ALLOWANCE_TAX_TREATMENT: 'Allowance tax treatment', BENEFIT: 'Benefit',
  LOAN_BALANCE: 'Loan balance', EMPLOYEE_RESPONSIBLE_TAX: 'Employee-paid tax', STATUTORY_EXEMPTION: 'Statutory exemption', PENSION_OPT_OUT: 'Pension opt-out',
};

/**
 * What the mapping makes of the salary profile for `template` (mapping.payView):
 * validated input values, and notes as code counts ("BENEFIT#2"), so renaming
 * an allowance or a benefit is not a change (N-f). `messages` is for display.
 */
function legacyView(profile, template) {
  const { values, notes, messages } = mapping.payView(profile, template);
  return { values: validatePayInputs(template, values, { unknown: 'drop' }).values, notes, messages };
}

const viewMac = (userId, view) => mac(`${userId}|view|${canonical({ values: view.values, notes: view.notes })}`);
const inputMac = (userId, key, value) => mac(`${userId}|input|${key}|${canonical(value)}`).slice(0, 32);
const noteMac = (userId, note) => mac(`${userId}|note|${note}`).slice(0, 32);

/** What apply records about the legacy source (on the legacy_migration record): HMACs only. */
function legacySourceRecord(profile, view) {
  return {
    keyId: migrationKeyId(),
    view: viewMac(profile.userId, view),
    inputs: Object.fromEntries(Object.entries(view.values).map(([key, value]) => [key, inputMac(profile.userId, key, value)])),
    notes: view.notes.map((note) => noteMac(profile.userId, note)).sort(),
  };
}

/**
 * What changed in the salary profile since apply recorded it.
 * - kind 'input': an input now maps to `now` and the stored value is not
 *   `now`. `refreshable`: the stored value is still what apply stored (HR has
 *   not changed it), so apply again may replace it.
 * - kind 'note': something the template cannot carry was added or removed.
 *   Apply again accepts it.
 * - kind 'rekey': the record was made with another key (or by an earlier
 *   build), so nothing can be checked: undo the migration and apply again.
 * No record (an employee HR put on a migrated template by hand): no drift;
 * their stored inputs are HR's own (delta review N-6, a documented limit).
 */
function legacyDrift(profile, record, template, view = null) {
  const source = record?.legacySource;
  if (!source) return [];
  if (!source.view || source.keyId !== migrationKeyId()) {
    return [{ kind: 'rekey', key: '*', label: 'Salary profile check', refreshable: false }];
  }
  const current = view || legacyView(profile, template);
  if (viewMac(profile.userId, current) === source.view) return [];
  const stored = plainInputs(profile.payInputs);
  const recorded = source.inputs || {};
  const defs = new Map((template.inputs || []).map((def) => [def.key, def]));
  const drift = [];
  for (const key of [...new Set([...Object.keys(current.values), ...Object.keys(recorded)])].sort()) {
    const now = current.values[key];
    if (inputMac(profile.userId, key, now) === recorded[key]) continue; // maps as it did at apply
    if (recorded[key] === undefined && now === undefined) continue;
    if (canonical(stored[key]) === canonical(now)) continue; // already brought over
    const def = defs.get(key) || {};
    drift.push({
      kind: 'input',
      key,
      label: def.label || key,
      sensitive: Boolean(def.sensitive),
      now,
      stored: stored[key],
      refreshable: inputMac(profile.userId, key, stored[key]) === recorded[key],
    });
  }
  const recordedNotes = new Set(source.notes || []);
  const currentNotes = new Map(current.notes.map((note) => [noteMac(profile.userId, note), note]));
  for (const [hash, note] of currentNotes) {
    if (recordedNotes.has(hash)) continue;
    const [code, nth] = note.split('#');
    const message = (current.messages?.[code] || [])[Number(nth) - 1] || '';
    drift.push({ kind: 'note', key: code, label: NOTE_LABELS[code] || code, message, added: true, refreshable: true });
  }
  const removed = [...recordedNotes].filter((hash) => !currentNotes.has(hash)).length;
  if (removed > 0) drift.push({ kind: 'note', key: 'removed', label: 'Salary profile setting', removed, refreshable: true });
  return drift;
}

/** A drift item as a reconciliation difference (no value of a sensitive input). */
function driftDifference(item) {
  if (item.kind === 'rekey') {
    return {
      field: 'legacySource',
      label: 'Salary profile check',
      message: 'This server cannot check what changed in the salary profile since apply (the migration was applied with another signing key). Undo the migration and apply it again.',
    };
  }
  if (item.kind === 'note') {
    return {
      field: `note.${item.key}`,
      label: `${item.label}: salary profile changed after apply`,
      message: item.added
        ? `${item.message} This changed after apply. Change the employee's pay setup or the template to match, then apply again to accept it.`
        : `${item.removed} salary-profile ${item.removed === 1 ? 'setting' : 'settings'} the template could not carry ${item.removed === 1 ? 'was' : 'were'} removed after apply. Check the employee's pay setup, then apply again to accept it.`,
    };
  }
  const money = (value) => (value === undefined || value === null || item.sensitive ? undefined : String(value));
  return {
    field: `input.${item.key}`,
    label: `${item.label}: salary profile changed after apply`,
    legacy: money(item.now),
    template: money(item.stored),
    message: item.refreshable
      ? 'The salary profile changed after apply. Apply again to bring the change over, then reconcile.'
      : 'The salary profile changed after apply, and this input was also changed in Pay setup. Set it in Pay setup, then reconcile.',
  };
}

/**
 * The latest legacy_migration record of each of `userIds` on one of
 * `templateIds`, with `refreshedAt`: when apply again last brought an input
 * over (a record with changes; accepting notes alone changes no input, N-e).
 */
async function legacyRecordsOf(organizationId, templateIds, userIds, deadline, session = null) {
  if (templateIds.length === 0 || userIds.length === 0) return new Map();
  const records = await read(deadline, PaySetupChange.find({
    organizationId, source: 'legacy_migration', templateId: { $in: templateIds }, userId: { $in: userIds },
  }).select('userId templateId action changes legacySource createdAt revision').sort({ createdAt: -1, revision: -1 }).session(session).lean());
  const latest = new Map();
  for (const record of records) {
    if (!latest.has(record.userId)) latest.set(record.userId, { ...record, refreshedAt: null });
    const entry = latest.get(record.userId);
    if (!entry.refreshedAt && record.action === 'update' && (record.changes || []).length > 0) entry.refreshedAt = record.createdAt;
  }
  return latest;
}
const PAYSLIP_FIELDS = 'userId payrollRunId status createdAt currency payPeriod earnings deductions employerContributions earningsSummary netPay taxBreakdown.jurisdictionConfigId taxBreakdown.jurisdictionVersionId employeeSnapshot.name';

/** Unfinished legacy runs and cycles: they block the switch. */
async function inFlightLegacy(organizationId, deadline, session = null) {
  const runs = await read(deadline, PayrollRun.find({
    organizationId, engine: { $ne: 'templates' }, status: { $in: mapping.IN_FLIGHT_LEGACY_RUN_STATUSES },
  }).select('runNumber payPeriod.month payPeriod.year status employerEntitySnapshot.legalName').sort({ 'payPeriod.year': -1, 'payPeriod.month': -1 }).limit(50).session(session).lean());
  const cycles = await read(deadline, PayrollCycle.find({
    organizationId, status: { $in: mapping.IN_FLIGHT_CYCLE_STATUSES },
  }).select('period status').limit(50).session(session).lean());
  return {
    runs: runs.map((run) => ({
      runId: String(run._id),
      runNumber: run.runNumber || null,
      period: { year: run.payPeriod?.year, month: run.payPeriod?.month },
      status: run.status,
      employer: run.employerEntitySnapshot?.legalName || null,
    })),
    cycles: cycles.map((cycle) => ({ cycleId: String(cycle._id), period: cycle.period ? { year: cycle.period.year, month: cycle.period.month } : null, status: cycle.status })),
  };
}

/** The most recent period with a locked legacy run, and that period's runs. */
async function lastLegacyPeriod(organizationId, deadline, session = null) {
  const [latest] = await read(deadline, PayrollRun.find({
    organizationId, engine: { $ne: 'templates' }, status: { $in: mapping.LOCKED_LEGACY_RUN_STATUSES },
  }).select('payPeriod.year payPeriod.month').sort({ 'payPeriod.year': -1, 'payPeriod.month': -1, createdAt: -1 }).limit(1).session(session).lean());
  if (!latest) return null;
  const year = latest.payPeriod.year;
  const month = latest.payPeriod.month;
  const runs = await read(deadline, PayrollRun.find({
    organizationId, engine: { $ne: 'templates' }, status: { $in: mapping.LOCKED_LEGACY_RUN_STATUSES },
    'payPeriod.year': year, 'payPeriod.month': month,
  }).select('_id status').sort({ _id: 1 }).session(session).lean());
  return { year, month, runIds: runs.map((run) => String(run._id)) };
}

/** The locked legacy payslips of that period, latest per employee. */
async function legacyPayslipsOf(organizationId, period, deadline) {
  if (!period) return new Map();
  const slips = await read(deadline, Payslip.find({
    organizationId,
    payrollRunId: { $in: period.runIds.map((id) => new mongoose.Types.ObjectId(id)) },
    status: { $in: mapping.LOCKED_LEGACY_PAYSLIP_STATUSES },
    templateRef: { $exists: false },
  }).select(PAYSLIP_FIELDS).sort({ createdAt: 1 }).lean());
  const byUser = new Map();
  for (const slip of slips) byUser.set(slip.userId, slip);
  return byUser;
}

function plainVersion(version) {
  if (!version) return null;
  return typeof version.toObject === 'function' ? version.toObject() : version;
}

/**
 * The legacy tax rule version for one employee: the one their last legacy
 * payslip was calculated with, otherwise the one the legacy engine would
 * pick for them today (TaxJurisdictionService.resolveJurisdictionConfig).
 */
async function resolveRules(organizationId, profile, payslip, cache, deadline) {
  const configId = payslip?.taxBreakdown?.jurisdictionConfigId;
  const versionId = payslip?.taxBreakdown?.jurisdictionVersionId;
  if (configId && versionId) {
    const key = `slip:${configId}:${versionId}`;
    if (!cache.has(key)) {
      const config = await read(deadline, TaxJurisdictionConfig.findOne({
        _id: configId, $or: [{ scope: 'global' }, { organizationId }],
      }).lean());
      const version = config ? (config.versions || []).find((item) => String(item._id) === String(versionId)) : null;
      cache.set(key, config && version ? { config, version } : null);
    }
    if (cache.get(key)) return cache.get(key);
  }
  const taxConfig = profile.taxConfig || {};
  const key = `profile:${taxConfig.jurisdictionConfigId || ''}:${taxConfig.jurisdictionVersionId || ''}:${taxConfig.jurisdictionCode || ''}`;
  if (!cache.has(key)) {
    const resolved = await read(deadline, taxJurisdictionService.resolveJurisdictionConfig({ organizationId, taxConfig, paymentDate: new Date() }));
    const config = resolved?.config ? (typeof resolved.config.toObject === 'function' ? resolved.config.toObject() : resolved.config) : null;
    cache.set(key, config && resolved.version ? { config, version: plainVersion(resolved.version) } : { config, version: null });
  }
  return cache.get(key);
}

function employeeName(profile) {
  return profile.employeeInfo?.name || profile.employeeInfo?.email || profile.userId;
}

function maskedInputs(content, values) {
  const defs = new Map((content.inputs || []).map((def) => [def.key, def]));
  const shown = {};
  for (const [key, value] of Object.entries(values || {})) {
    shown[key] = defs.get(key)?.sensitive ? 'Set' : value;
  }
  return shown;
}

function templateLike(content, existing) {
  if (existing) return existing;
  return { ...content, _id: new mongoose.Types.ObjectId(), status: 'active', version: 1 };
}

/**
 * Everything the migration would do for the organization now, plus the
 * reconciliation preview. Reads only.
 */
async function buildPlan(organizationId, setting, deadline) {
  const attempt = setting?.migration?.attempt || 1;
  const profiles = await read(deadline, PayrollProfile.find({ organizationId }).select(PROFILE_MIGRATION_FIELDS).sort({ userId: 1 }).lean());
  const period = await lastLegacyPeriod(organizationId, deadline);
  const payslips = await legacyPayslipsOf(organizationId, period, deadline);
  const inFlight = await inFlightLegacy(organizationId, deadline);

  const cache = new Map();
  const groups = new Map();
  const employees = [];
  for (const profile of profiles) {
    const base = { userId: profile.userId, name: employeeName(profile), employeeId: profile.employeeInfo?.employeeId || null };
    if (profile.status === 'terminated' || profile.isActive === false) {
      employees.push({ ...base, action: 'skipped', reason: 'Has left or is inactive.' });
      continue;
    }
    if (profile.payTemplate?.templateId) {
      employees.push({ ...base, action: 'already_on_template', templateId: String(profile.payTemplate.templateId) });
      continue;
    }
    const rules = await resolveRules(organizationId, profile, payslips.get(profile.userId), cache, deadline);
    const currency = String(profile.currency || 'USD').toUpperCase();
    const groupKey = `${rules?.config?._id || '-'}|${rules?.version?._id || '-'}|${currency}`;
    if (!groups.has(groupKey)) {
      const config = rules?.config || null;
      const label = config?.displayName || config?.countryName || 'Legacy payroll';
      groups.set(groupKey, {
        configId: config?._id ? String(config._id) : null,
        versionId: rules?.version?._id ? String(rules.version._id) : null,
        versionLabel: rules?.version?.label || null,
        countryCode: config?.countryCode || null,
        currency,
        label,
        version: rules?.version || null,
        profiles: [],
      });
    }
    groups.get(groupKey).profiles.push(profile);
    employees.push({ ...base, action: 'assign', groupKey });
  }

  // Name each group, then build its template.
  const labelCount = new Map();
  for (const group of groups.values()) labelCount.set(group.label, (labelCount.get(group.label) || 0) + 1);
  const sourceKeys = [];
  for (const group of groups.values()) {
    group.name = `${group.label}${labelCount.get(group.label) > 1 ? ` ${group.currency}` : ''} (migrated)`;
    group.sourceKey = mapping.sourceKeyOf(organizationId, attempt, group);
    sourceKeys.push(group.sourceKey);
  }
  const existing = sourceKeys.length > 0
    ? await read(deadline, PayTemplate.find({ organizationId, migrationSourceKey: { $in: sourceKeys } }).lean())
    : [];
  const existingByKey = new Map(existing.map((template) => [template.migrationSourceKey, template]));

  const templates = [];
  for (const [groupKey, group] of groups) {
    const built = mapping.templateFromLegacy(group);
    const found = existingByKey.get(group.sourceKey) || null;
    // A template already made by an earlier apply is the one employees get,
    // with any edits HR made since.
    const content = found ? { ...found, inputs: found.inputs, components: found.components } : built.content;
    group.content = content;
    group.reconcile = built.reconcile;
    group.template = templateLike(content, found);
    templates.push({
      sourceKey: group.sourceKey,
      groupKey,
      name: found ? found.name : built.content.name,
      currency: group.currency,
      countryCode: group.countryCode,
      source: { configId: group.configId, versionId: group.versionId, versionLabel: group.versionLabel, label: group.label },
      templateId: found ? String(found._id) : null,
      templateVersion: found ? found.version : null,
      templateStatus: found ? found.status : null,
      employees: group.profiles.length,
      inputs: content.inputs.map((def) => ({ key: def.key, label: def.label, type: def.type, scope: def.scope, required: Boolean(def.required) })),
      components: content.components.map((component) => ({
        code: component.code,
        name: component.name,
        kind: component.kind,
        formula: component.formula || null,
        tax: component.tax ? { taxableFormula: component.tax.taxableFormula, method: component.tax.method, bands: component.tax.bands, exemptWhenFormula: component.tax.exemptWhenFormula || null } : null,
      })),
      unmapped: built.unmapped,
      notes: built.notes,
      reconcileTaxCodes: built.reconcile.taxCodes,
    });
  }

  // Each employee's inputs, checked against the template as the assignment will check them.
  const now = new Date();
  for (const row of employees) {
    if (row.action !== 'assign') continue;
    const group = groups.get(row.groupKey);
    const profile = group.profiles.find((item) => item.userId === row.userId);
    const { values, unmapped } = mapping.inputsFromProfile(profile, group.content);
    const plan = planProfileChange(profile, group.template, { inputs: values, unknownInputs: 'drop', actorId: null, now });
    row.sourceKey = group.sourceKey;
    row.templateName = group.name;
    row.inputs = maskedInputs(group.content, values);
    row.unmapped = unmapped;
    row.values = values;
    if (plan.action === 'invalid') {
      row.action = 'invalid';
      row.errors = plan.errors.map((error) => ({ code: error.code, message: error.message, field: error.field || error.path || null }));
    }
  }

  // The preview runs each template on the inputs apply would store (row.values).
  const reconciliation = reconcileRows({
    rows: employees.filter((row) => row.action === 'assign' || row.action === 'invalid').map((row) => {
      const group = groups.get(row.groupKey);
      return { row, group, payslip: payslips.get(row.userId), employeeInputs: row.values };
    }),
    templates,
    period,
  });

  return { attempt, period, inFlight, groups, templates, employees, reconciliation, profilesTotal: profiles.length };
}

/**
 * Check every employee: run their template on `employeeInputs` (the inputs
 * stored for them, or in a dry run the inputs apply would store) plus the
 * one-off pay of their last legacy payslip, and compare with that payslip.
 * `rows`: [{ row: { userId, name }, group: { content, reconcile, sourceKey }, payslip, employeeInputs }].
 *
 * - ok: every checked employee matches to the kobo, every template with
 *   employees had at least one of them checked, and something was checked
 *   (or the organization has no locked legacy run at all, see noHistory).
 * - noHistory: no locked legacy run to compare with. Nothing can be checked;
 *   the owner must confirm that at the switch (review S2).
 * - notChecked: employees with no payslip in that period (joined since). The
 *   owner must confirm them at the switch (review S3).
 */
function reconcileRows({ rows, templates, period }) {
  const results = [];
  const notChecked = [];
  const ordered = [...rows].sort((a, b) => a.row.userId.localeCompare(b.row.userId));
  for (const { row, group, payslip, employeeInputs, drift = [], refreshedAt = null } of ordered) {
    const driftDifferences = drift.map(driftDifference);
    if (!payslip && driftDifferences.length > 0) {
      // No payslip to compare with, but the stored inputs are already behind the salary profile (NB1).
      results.push({ userId: row.userId, name: row.name, sourceKey: group.sourceKey, payslipId: null, period: null, ok: false, legacy: {}, template: {}, differences: driftDifferences, notes: [] });
      continue;
    }
    if (!payslip) {
      notChecked.push({ userId: row.userId, name: row.name, sourceKey: group.sourceKey });
      continue;
    }
    const { runInputs, notes } = mapping.runInputsFromPayslip(payslip, group.content);
    const result = calculate({
      template: group.content,
      employeeInputs: { ...(employeeInputs || {}) },
      runInputs,
      period: { year: payslip.payPeriod?.year, month: payslip.payPeriod?.month },
    });
    const comparison = mapping.compareToLegacy(payslip, result, group.reconcile?.taxCodes || ['paye']);
    // Delta review N-5: say why a payslip older than a refresh no longer matches.
    const refreshedAfter = !comparison.ok && refreshedAt && payslip.createdAt && new Date(refreshedAt) > new Date(payslip.createdAt);
    results.push({
      userId: row.userId,
      name: row.name,
      sourceKey: group.sourceKey,
      payslipId: String(payslip._id),
      period: { year: payslip.payPeriod?.year, month: payslip.payPeriod?.month },
      ok: comparison.ok && driftDifferences.length === 0,
      legacy: comparison.legacy,
      template: comparison.template,
      differences: [...driftDifferences, ...comparison.differences],
      notes: refreshedAfter
        ? [{ code: 'REFRESHED_AFTER_PAYSLIP', message: 'Apply again brought a salary-profile change over after this payslip, so it no longer matches. It should match the next locked legacy run.' }, ...notes]
        : notes,
    });
  }
  const noHistory = !period;
  const verified = new Set(results.filter((result) => result.payslipId).map((result) => result.sourceKey));
  const unverifiedTemplates = noHistory ? [] : templates
    .filter((template) => template.employees > 0 && !verified.has(template.sourceKey))
    .map((template) => ({ sourceKey: template.sourceKey, name: template.name, reason: 'None of its employees has a payslip in the last locked legacy period, so it could not be checked.' }));
  const different = results.filter((result) => !result.ok);
  const same = results.filter((result) => result.ok);
  const listed = [...different, ...same].slice(0, RECONCILE_RESULTS_LIMIT);
  return {
    period: period ? { year: period.year, month: period.month, runIds: period.runIds } : null,
    employees: rows.length,
    checked: results.length,
    matched: same.length,
    mismatched: different.length,
    notCheckedCount: notChecked.length,
    notChecked: notChecked.slice(0, NOT_CHECKED_LIMIT),
    unverifiedTemplates,
    noHistory,
    ok: different.length === 0 && unverifiedTemplates.length === 0 && (noHistory || results.length > 0),
    needsConfirmation: noHistory || notChecked.length > 0,
    results: listed,
    resultsTruncated: listed.length < results.length,
    reason: noHistory ? 'There is no locked legacy payroll run to reconcile against, so nothing could be checked.' : null,
  };
}

/** The report a dry run returns and stores: no internal fields, no sensitive values. */
function reportOf(organizationId, plan, actor) {
  const counts = { assign: 0, invalid: 0, already_on_template: 0, skipped: 0 };
  for (const row of plan.employees) counts[row.action] = (counts[row.action] || 0) + 1;
  return {
    organizationId,
    generatedAt: new Date().toISOString(),
    generatedBy: actor.name || actor.userId || null,
    attempt: plan.attempt,
    summary: {
      profiles: plan.profilesTotal,
      templates: plan.templates.length,
      toAssign: counts.assign,
      cannotAssign: counts.invalid,
      alreadyOnTemplate: counts.already_on_template,
      skipped: counts.skipped,
      unmappedItems: plan.templates.reduce((sum, template) => sum + template.unmapped.length, 0)
        + plan.employees.reduce((sum, row) => sum + (row.unmapped?.length || 0), 0),
      inFlightRuns: plan.inFlight.runs.length,
      inFlightCycles: plan.inFlight.cycles.length,
      reconciliationOk: plan.reconciliation.ok,
    },
    lastLegacyPeriod: plan.period ? { year: plan.period.year, month: plan.period.month, runs: plan.period.runIds.length } : null,
    inFlight: plan.inFlight,
    templates: plan.templates.map(({ groupKey, ...template }) => template),
    employees: plan.employees.slice(0, REPORT_EMPLOYEE_LIMIT).map(({ groupKey, values, ...row }) => row),
    employeesTruncated: plan.employees.length > REPORT_EMPLOYEE_LIMIT,
    reconciliation: plan.reconciliation,
  };
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

/** The setting document, or what it would say if there is none yet. Reads only. */
async function settingOrDefault(organizationId, deadline) {
  const setting = await loadSetting(organizationId, deadline);
  if (setting) return setting;
  return { engine: await read(deadline, defaultEngine(organizationId)), revision: 0, migration: { status: 'not_started', attempt: 1 }, history: [] };
}

/** Writes nothing at all (review N1): the report is only returned. */
async function dryRun(organizationId, actor = {}, { deadline = writeDeadline() } = {}) {
  deadline.kind = deadline.kind || KIND;
  const setting = await settingOrDefault(organizationId, deadline);
  assertOnLegacy(setting);
  const plan = await buildPlan(organizationId, setting, deadline);
  return reportOf(organizationId, plan, actor);
}

/** Make (or find) the migrated template of a group. */
async function ensureTemplate(organizationId, group, actor, deadline) {
  const found = await read(deadline, PayTemplate.findOne({ organizationId, migrationSourceKey: group.sourceKey }).lean());
  if (found) return { template: found, created: false };
  try {
    await payTemplateService.create(organizationId, group.content, actor, { deadline, migrationSourceKey: group.sourceKey });
  } catch (error) {
    const duplicate = error?.code === 11000 || error?.cause?.code === 11000 || /E11000/.test(error?.message || '');
    if (!duplicate) throw error;
  }
  const created = await read(deadline, PayTemplate.findOne({ organizationId, migrationSourceKey: group.sourceKey }).lean());
  if (!created) throw new PayrollMigrationError(503, 'PAY_TEMPLATE_UNAVAILABLE', 'The migrated pay template could not be read back. Run the step again.');
  return { template: created, created: true };
}

/**
 * Put up to `rows.length` employees on `templateId`, in one transaction.
 * Anyone already on a template is left alone (counted, not changed).
 * Employees whose inputs do not fit are reported and skipped; the others go ahead.
 */
async function assignBatch(organizationId, templateId, rows, actor, deadline) {
  const now = new Date();
  return inTransaction(deadline, KIND, async (session, beforeWrite) => {
    await touchGuards(organizationId, [templateId], session, 'legacy-migration');
    const template = await PayTemplate.findOne({ _id: templateId, organizationId }).session(session).lean();
    if (!template) throw new PayrollMigrationError(409, 'PAY_TEMPLATE_NOT_FOUND', 'A migrated pay template was deleted while the migration ran. Run the step again.');
    const profiles = await PayrollProfile.find({ organizationId, userId: { $in: rows.map((row) => row.userId) } })
      .select(PROFILE_MIGRATION_FIELDS).session(session).lean();
    const byUser = new Map(profiles.map((profile) => [profile.userId, profile]));
    const outcome = { assigned: [], already: [], invalid: [] };
    const plans = [];
    for (const row of rows) {
      const profile = byUser.get(row.userId);
      if (!profile) continue;
      if (profile.payTemplate?.templateId) {
        outcome.already.push(row.userId);
        continue;
      }
      const { values } = mapping.inputsFromProfile(profile, template);
      const plan = planProfileChange(profile, template, { inputs: values, unknownInputs: 'drop', actorId: actor.userId, now });
      if (plan.action === 'invalid') {
        outcome.invalid.push({ userId: row.userId, name: row.name, errors: plan.errors.map((error) => ({ code: error.code, message: error.message })) });
        continue;
      }
      if (!plan.update) continue;
      plans.push({
        profile,
        plan,
        record: {
          ...changeRecord(profile, { source: 'legacy_migration', action: plan.action, template, diff: plan.diff, actorId: actor.userId }),
          legacySource: legacySourceRecord(profile, legacyView(profile, template)),
        },
      });
      outcome.assigned.push(row.userId);
    }
    await applyUpdates(plans, session, beforeWrite, { source: 'legacy_migration', actorId: actor.userId });
    return outcome;
  });
}

/**
 * Delta reviews NB1 and S-2: bring salary-profile changes made since apply
 * over to the stored inputs of the employees apply put on a migrated
 * template, input by input, where HR has not changed that input in Pay setup
 * since, and accept added or removed notes (what the template cannot carry),
 * listing them. Inputs HR did change keep their HMAC, and the profile keeps
 * the old view HMAC while any remain, so reconcile keeps listing them.
 */
async function refreshBatch(organizationId, userIds, templateIds, actor, deadline) {
  const now = new Date();
  return inTransaction(deadline, KIND, async (session, beforeWrite) => {
    await touchGuards(organizationId, templateIds, session, 'legacy-migration');
    const templates = new Map((await PayTemplate.find({ _id: { $in: templateIds }, organizationId }).session(session).lean())
      .map((template) => [String(template._id), template]));
    const profiles = await PayrollProfile.find({ organizationId, userId: { $in: userIds } })
      .select(PROFILE_MIGRATION_FIELDS).session(session).lean();
    const records = await legacyRecordsOf(organizationId, templateIds, userIds, deadline, session);
    const outcome = { refreshed: [], accepted: [], invalid: [] };
    const plans = [];
    for (const profile of profiles) {
      const template = templates.get(String(profile.payTemplate?.templateId || ''));
      const record = records.get(profile.userId);
      if (!template || !record) continue;
      const view = legacyView(profile, template);
      const drift = legacyDrift(profile, record, template, view);
      const refreshInputs = drift.filter((item) => item.kind === 'input' && item.refreshable);
      const notes = drift.filter((item) => item.kind === 'note');
      if (refreshInputs.length === 0 && notes.length === 0) continue;
      let plan = { action: 'update', diff: [], template };
      if (refreshInputs.length > 0) {
        const inputs = { ...plainInputs(profile.payInputs) };
        for (const item of refreshInputs) {
          if (item.now === undefined) delete inputs[item.key];
          else inputs[item.key] = item.now;
        }
        plan = planProfileChange(profile, template, { inputs, unknownInputs: 'drop', actorId: actor.userId, now });
        if (plan.action === 'invalid') {
          outcome.invalid.push({ userId: profile.userId, name: employeeName(profile), errors: plan.errors.map((error) => ({ code: error.code, message: error.message })) });
          continue;
        }
      }
      if (!plan.update) {
        // Only notes to accept: a pay setup revision with no input change, so the record has its place in the history.
        plan = { ...plan, action: 'update', diff: [], update: { $set: { paySetupUpdatedAt: now, paySetupUpdatedBy: actor.userId || null }, $inc: { paySetupRevision: 1 } } };
      }
      // Refreshed and unchanged inputs take the new HMAC; conflicting ones keep theirs.
      const conflicts = new Set(drift.filter((item) => item.kind === 'input' && !item.refreshable).map((item) => item.key));
      const fresh = legacySourceRecord(profile, view);
      const inputs = { ...fresh.inputs };
      for (const key of conflicts) {
        if (record.legacySource.inputs?.[key] === undefined) delete inputs[key];
        else inputs[key] = record.legacySource.inputs[key];
      }
      const legacySource = { ...fresh, inputs, view: conflicts.size > 0 ? record.legacySource.view : fresh.view };
      plans.push({
        profile,
        plan,
        record: {
          ...changeRecord(profile, { source: 'legacy_migration', action: 'update', template, diff: plan.diff, actorId: actor.userId }),
          legacySource,
        },
      });
      if (refreshInputs.length > 0) outcome.refreshed.push(profile.userId);
      if (notes.length > 0) {
        outcome.accepted.push({
          userId: profile.userId,
          name: employeeName(profile),
          notes: notes.map((item) => (item.added ? `${item.label}: ${item.message}` : `${item.label}: ${item.removed} removed`)),
        });
      }
    }
    await applyUpdates(plans, session, beforeWrite, { source: 'legacy_migration', actorId: actor.userId });
    return outcome;
  });
}

/** Employees apply put on a migrated template whose salary profile changed since in a way apply can bring over or accept. */
async function refreshCandidates(organizationId, setting, deadline) {
  const { templates, userIds } = await migratedState(organizationId, setting, deadline);
  if (templates.length === 0 || userIds.length === 0) return { templateIds: [], userIds: [] };
  const byId = new Map(templates.map((template) => [String(template._id), template]));
  const profiles = (await migratedProfiles(organizationId, templates, deadline, null, PROFILE_MIGRATION_FIELDS))
    .filter((profile) => userIds.includes(profile.userId));
  const records = await legacyRecordsOf(organizationId, templates.map((template) => template._id), profiles.map((profile) => profile.userId), deadline);
  const due = profiles.filter((profile) => legacyDrift(profile, records.get(profile.userId), byId.get(String(profile.payTemplate.templateId)))
    .some((item) => item.refreshable));
  return { templateIds: templates.map((template) => template._id), userIds: due.map((profile) => profile.userId) };
}

async function apply(organizationId, actor = {}, { deadline = writeDeadline(), limit = APPLY_LIMIT } = {}) {
  deadline.kind = deadline.kind || KIND;
  migrationKey(); // N-b: refuse before writing anything when the key is missing
  const { setting, token } = await claimLease(organizationId, 'apply', deadline);
  try {
    assertOnLegacy(setting);
    if (setting.migration?.status === 'switched') assertOnLegacy({ engine: 'templates' });
    const plan = await buildPlan(organizationId, setting, deadline);
    const pending = plan.employees.filter((row) => row.action === 'assign');
    const cap = Math.max(1, Math.min(Number(limit) || APPLY_LIMIT, APPLY_LIMIT));
    const now = pending.slice(0, cap);
    const due = await refreshCandidates(organizationId, setting, deadline);
    const refreshNow = due.userIds.slice(0, Math.max(0, cap - now.length));
    const remaining = pending.length - now.length + due.userIds.length - refreshNow.length;

    const madeTemplates = [];
    const outcome = { assigned: [], already: [], invalid: plan.employees.filter((row) => row.action === 'invalid').map((row) => ({ userId: row.userId, name: row.name, errors: row.errors })) };
    const byGroup = new Map();
    for (const row of now) {
      if (!byGroup.has(row.groupKey)) byGroup.set(row.groupKey, []);
      byGroup.get(row.groupKey).push(row);
    }
    for (const [groupKey, rows] of byGroup) {
      const group = plan.groups.get(groupKey);
      const { template, created } = await ensureTemplate(organizationId, group, actor, deadline);
      madeTemplates.push({ sourceKey: group.sourceKey, templateId: template._id, name: template.name, created });
      for (let index = 0; index < rows.length; index += ASSIGN_BATCH) {
        const batch = await assignBatch(organizationId, template._id, rows.slice(index, index + ASSIGN_BATCH), actor, deadline);
        outcome.assigned.push(...batch.assigned);
        outcome.already.push(...batch.already);
        outcome.invalid.push(...batch.invalid);
      }
    }
    const refreshed = [];
    const accepted = [];
    for (let index = 0; index < refreshNow.length; index += ASSIGN_BATCH) {
      const batch = await refreshBatch(organizationId, refreshNow.slice(index, index + ASSIGN_BATCH), due.templateIds, actor, deadline);
      refreshed.push(...batch.refreshed);
      accepted.push(...batch.accepted);
      outcome.invalid.push(...batch.invalid);
    }

    const known = new Set((setting.migration?.templates || []).map((item) => item.sourceKey));
    const newTemplates = madeTemplates.filter((item) => !known.has(item.sourceKey))
      .map((item) => ({ sourceKey: item.sourceKey, templateId: item.templateId, name: item.name }));
    const summary = {
      at: new Date().toISOString(),
      by: actor.name || actor.userId || null,
      templatesCreated: madeTemplates.filter((item) => item.created).length,
      templatesReused: madeTemplates.filter((item) => !item.created).length,
      assigned: outcome.assigned.length,
      alreadyOnTemplate: outcome.already.length,
      refreshed: refreshed.length,
      // Salary-profile changes the templates cannot carry, accepted by this apply (delta review S-2).
      accepted: accepted.slice(0, 50),
      acceptedCount: accepted.length,
      cannotAssign: outcome.invalid,
      remaining,
    };
    const statusUpdate = setting.migration?.status === 'not_started' || setting.migration?.status === 'aborted'
      || outcome.assigned.length > 0 || newTemplates.length > 0 || refreshed.length > 0 || accepted.length > 0
      ? { 'migration.status': 'applied' } : {};
    await finishStep(organizationId, token, deadline, {
      $set: { ...statusUpdate, 'migration.lastApply': summary },
      $addToSet: { 'migration.templates': { $each: newTemplates }, 'migration.assignedUserIds': { $each: outcome.assigned } },
      $push: pushHistory(historyEntry('apply', actor, remaining > 0 ? 'partial' : 'applied', {
        assigned: summary.assigned, refreshed: summary.refreshed, accepted: accepted.length, templatesCreated: summary.templatesCreated, cannotAssign: outcome.invalid.length, remaining,
      })),
    });
    return summary;
  } catch (error) {
    await releaseLease(organizationId, token, deadline);
    throw error;
  }
}

/**
 * The templates this migration attempt made and who it put on them, read
 * from the data itself rather than from the setting document: a step that
 * stopped before its last write still left its templates (found by their
 * source key) and its assignments (each written with a 'legacy_migration'
 * pay setup history record in the same transaction).
 */
async function migratedState(organizationId, setting, deadline, session = null) {
  const attempt = setting?.migration?.attempt || 1;
  const templates = await read(deadline, PayTemplate.find({
    organizationId, migrationSourceKey: { $regex: `^legacy-${attempt}-` },
  }).sort({ createdAt: 1 }).session(session).lean());
  const ids = templates.map((template) => template._id);
  const userIds = ids.length > 0
    ? await read(deadline, PaySetupChange.distinct('userId', { organizationId, source: 'legacy_migration', templateId: { $in: ids } }).session(session))
    : [];
  return { templates, userIds: [...userIds].sort() };
}

/**
 * Every profile on one of `templates`. `fields`: DIGEST_FIELDS for the
 * staleness check (the default: no stored inputs, delta review NN5), or
 * PROFILE_MIGRATION_FIELDS for the reconciliation itself.
 */
async function migratedProfiles(organizationId, templates, deadline, session = null, fields = DIGEST_FIELDS) {
  if (templates.length === 0) return [];
  return read(deadline, PayrollProfile.find({
    organizationId, 'payTemplate.templateId': { $in: templates.map((template) => template._id) },
  }).select(fields).sort({ userId: 1 }).session(session).lean());
}

/**
 * Who is on a migrated template, on which one, at which pay setup revision.
 * Any pay setup change (an input edited, someone put on or taken off, review
 * B3) changes it, so a reconciliation made before it is stale.
 */
function inputsDigestOf(profiles) {
  const rows = profiles
    .map((profile) => `${profile.userId}|${String(profile.payTemplate?.templateId || '')}|${Number(profile.paySetupRevision || 0)}`)
    .sort();
  return crypto.createHash('sha256').update(rows.join('\n')).digest('hex');
}

/**
 * Everyone's pay view (delta reviews NB1, S-1): a salary-profile change that
 * pays differently changes it; viewing a profile does not. Needs the legacy
 * pay fields, so only reconcile and the switch compute it, not the status page (N-3).
 */
function legacyDigestOf(profiles, templatesById) {
  const rows = profiles
    .map((profile) => {
      const template = templatesById.get(String(profile.payTemplate?.templateId || ''));
      return `${profile.userId}|${template ? viewMac(profile.userId, legacyView(profile, template)) : ''}`;
    })
    .sort();
  return mac(rows.join('\n'));
}

async function reconcile(organizationId, actor = {}, { deadline = writeDeadline() } = {}) {
  deadline.kind = deadline.kind || KIND;
  migrationKey();
  const { setting, token } = await claimLease(organizationId, 'reconcile', deadline);
  try {
    assertOnLegacy(setting);
    if (!['applied', 'reconciled', 'mismatch'].includes(setting.migration?.status)) {
      throw new PayrollMigrationError(409, 'PAYROLL_MIGRATION_NOT_APPLIED', 'Apply the migration before reconciling it.');
    }
    const { templates } = await migratedState(organizationId, setting, deadline);
    const period = await lastLegacyPeriod(organizationId, deadline);
    const payslips = await legacyPayslipsOf(organizationId, period, deadline);
    const sourceByTemplate = new Map(templates.map((template) => [String(template._id), template.migrationSourceKey]));
    // Every employee on a migrated template (whoever put them there), with the inputs stored for them.
    const profiles = await migratedProfiles(organizationId, templates, deadline, null, PROFILE_MIGRATION_FIELDS);
    // What apply recorded about each one's salary profile (delta review NB1).
    const records = await legacyRecordsOf(organizationId, templates.map((template) => template._id), profiles.map((profile) => profile.userId), deadline);

    // Rebuild each template's tax codes from its own lines (HR may have edited it).
    const groups = new Map();
    for (const template of templates) {
      const taxCodes = (template.components || []).filter((component) => component.kind === 'tax' || component.code === 'additional_withholding').map((component) => component.code);
      groups.set(String(template._id), { content: template, reconcile: { taxCodes }, sourceKey: sourceByTemplate.get(String(template._id)) });
    }
    const rows = [];
    const employeesByTemplate = new Map();
    for (const profile of profiles) {
      const templateId = String(profile.payTemplate?.templateId || '');
      const group = groups.get(templateId);
      if (!group) continue;
      employeesByTemplate.set(templateId, (employeesByTemplate.get(templateId) || 0) + 1);
      rows.push({
        row: { userId: profile.userId, name: employeeName(profile) },
        group,
        payslip: payslips.get(profile.userId),
        employeeInputs: plainInputs(profile.payInputs),
        drift: legacyDrift(profile, records.get(profile.userId), group.content),
        refreshedAt: records.get(profile.userId)?.refreshedAt || null,
      });
    }
    const templateRows = templates.map((template) => ({
      sourceKey: sourceByTemplate.get(String(template._id)), name: template.name, employees: employeesByTemplate.get(String(template._id)) || 0,
    }));
    const result = reconcileRows({ rows, templates: templateRows, period });
    const reconciliation = {
      ...result,
      at: new Date().toISOString(),
      by: actor.name || actor.userId || null,
      templateVersions: templates.map((template) => ({ templateId: String(template._id), version: template.version, name: template.name })),
      inputsDigest: inputsDigestOf(profiles),
      legacyDigest: legacyDigestOf(profiles, new Map(templates.map((template) => [String(template._id), template]))),
    };
    await finishStep(organizationId, token, deadline, {
      $set: { 'migration.status': reconciliation.ok ? 'reconciled' : 'mismatch', 'migration.reconciliation': reconciliation },
      $push: pushHistory(historyEntry('reconcile', actor, reconciliation.ok ? 'reconciled' : 'mismatch', {
        checked: reconciliation.checked,
        mismatched: reconciliation.mismatched,
        notChecked: reconciliation.notCheckedCount,
        noHistory: reconciliation.noHistory,
        unverifiedTemplates: reconciliation.unverifiedTemplates.length,
      })),
    });
    return reconciliation;
  } catch (error) {
    await releaseLease(organizationId, token, deadline);
    throw error;
  }
}

async function assertNoOpenTemplateRuns(organizationId, templateIds, session) {
  if (templateIds.length === 0) return;
  const openRuns = await PayrollRun.find({
    organizationId, engine: 'templates', status: { $in: OPEN_TEMPLATE_RUN_STATUSES }, 'payTemplateRefs.templateId': { $in: templateIds },
  }).select('runNumber status payPeriod.month payPeriod.year').limit(20).session(session).lean();
  if (openRuns.length > 0) {
    throw new PayrollMigrationError(409, 'PAYROLL_MIGRATION_OPEN_RUNS',
      'Some pay template runs still use the migrated templates. Cancel them before undoing the migration.',
      { runs: openRuns.map((run) => ({ runId: String(run._id), runNumber: run.runNumber || null, status: run.status, period: run.payPeriod })) });
  }
}

async function abort(organizationId, actor = {}, { deadline = writeDeadline() } = {}) {
  deadline.kind = deadline.kind || KIND;
  const { setting, token } = await claimLease(organizationId, 'abort', deadline);
  try {
    assertOnLegacy(setting);
    if (!['applied', 'reconciled', 'mismatch'].includes(setting.migration?.status)) {
      throw new PayrollMigrationError(409, 'PAYROLL_MIGRATION_NOT_APPLIED', 'There is no applied migration to undo.');
    }
    const migrated = await migratedState(organizationId, setting, deadline);
    const templateIds = migrated.templates.map((template) => template._id);

    // Take off only the employees the migration put on, and only while they are still on a migrated template.
    const idSet = new Set(templateIds.map(String));
    const profiles = await read(deadline, PayrollProfile.find({
      organizationId, userId: { $in: migrated.userIds }, 'payTemplate.templateId': { $in: templateIds },
    }).select(PROFILE_FIELDS).lean());
    // At least one transaction, even with nobody to take off, so the open-run check always runs in one.
    const batches = [];
    for (let index = 0; index < profiles.length; index += ASSIGN_BATCH) batches.push(profiles.slice(index, index + ASSIGN_BATCH).map((profile) => profile.userId));
    if (batches.length === 0) batches.push([]);
    let unassigned = 0;
    for (const batchIds of batches) {
      unassigned += await inTransaction(deadline, KIND, async (session, beforeWrite) => {
        await touchGuards(organizationId, templateIds, session, 'legacy-migration-abort');
        // Inside the transaction, after the guards (review nit): a template run
        // made at the same moment conflicts instead of slipping past this check.
        await assertNoOpenTemplateRuns(organizationId, templateIds, session);
        if (batchIds.length === 0) return 0;
        const fresh = await PayrollProfile.find({ organizationId, userId: { $in: batchIds } }).select(PROFILE_FIELDS).session(session).lean();
        const now = new Date();
        const plans = fresh.filter((profile) => idSet.has(String(profile.payTemplate?.templateId || ''))).map((profile) => ({
          profile,
          plan: { update: { $unset: { payTemplate: '' }, $set: { paySetupUpdatedAt: now, paySetupUpdatedBy: actor.userId || null }, $inc: { paySetupRevision: 1 } } },
          record: changeRecord(profile, {
            source: 'legacy_migration_abort',
            action: 'unassign',
            diff: [{ field: 'template', label: 'Pay template', before: String(profile.payTemplate.templateId), after: null }],
            actorId: actor.userId,
          }),
        }));
        await applyUpdates(plans, session, beforeWrite, { source: 'legacy_migration_abort', actorId: actor.userId });
        return plans.length;
      });
    }

    // Then the templates: deleted when no locked run used them, archived otherwise, kept when HR put others on them.
    const templates = [];
    for (const item of migrated.templates) {
      try {
        const removed = await payTemplateService.remove(organizationId, String(item._id), actor, { deadline });
        templates.push({ templateId: String(item._id), name: item.name, outcome: removed.action });
      } catch (error) {
        if (error?.code === 'PAY_TEMPLATE_NOT_FOUND') {
          templates.push({ templateId: String(item._id), name: item.name, outcome: 'already_gone' });
        } else if (error?.code === 'PAY_TEMPLATE_ASSIGNED') {
          templates.push({ templateId: String(item._id), name: item.name, outcome: 'kept', reason: error.message });
        } else {
          throw error;
        }
      }
    }
    // The delete above set the deadline kind to 'delete'; this step's wording stays the migration's.
    deadline.kind = KIND;
    const summary = { at: new Date().toISOString(), by: actor.name || actor.userId || null, unassigned, templates };
    await finishStep(organizationId, token, deadline, {
      $set: {
        'migration.status': 'aborted',
        'migration.attempt': (setting.migration.attempt || 1) + 1,
        'migration.templates': [],
        'migration.assignedUserIds': [],
        'migration.reconciliation': null,
        'migration.lastAbort': summary,
      },
      $push: pushHistory(historyEntry('abort', actor, 'aborted', { unassigned, templates: templates.length })),
    });
    return summary;
  } catch (error) {
    await releaseLease(organizationId, token, deadline);
    throw error;
  }
}

// ---------------------------------------------------------------------------
// The switch
// ---------------------------------------------------------------------------

/** Active employees with no pay template: after the switch nobody could pay them. */
async function employeesWithoutTemplate(organizationId, deadline, session = null) {
  return read(deadline, PayrollProfile.countDocuments({
    organizationId,
    status: { $ne: 'terminated' },
    isActive: { $ne: false },
    $or: [{ 'payTemplate.templateId': null }, { 'payTemplate.templateId': { $exists: false } }],
  }).session(session));
}

function samePeriod(left, right) {
  if (!left && !right) return true;
  if (!left || !right) return false;
  return left.year === right.year && left.month === right.month
    && JSON.stringify([...(left.runIds || [])].sort()) === JSON.stringify([...(right.runIds || [])].sort());
}

/**
 * Why the organization cannot switch right now: [{ code, message }].
 * Empty means it can. Reads only (inside the switch transaction when `session` is set).
 */
/**
 * `full`: also recompute everyone's pay view against the reconciliation (the
 * switch does; the status page does not load legacy pay fields, N-3).
 */
async function switchBlockers(organizationId, setting, deadline, session = null, { full = false } = {}) {
  const blockers = [];
  if (setting?.engine === 'templates') {
    blockers.push({ code: 'ALREADY_TEMPLATES', message: 'This organisation already runs payroll on Pay templates.' });
    return { blockers, inFlight: { runs: [], cycles: [] }, unassigned: 0 };
  }
  const status = setting?.migration?.status || 'not_started';
  const reconciliation = setting?.migration?.reconciliation || null;
  if (status !== 'reconciled' || !reconciliation?.ok) {
    blockers.push({ code: 'NOT_RECONCILED', message: status === 'mismatch'
      ? 'The last reconciliation found differences. Fix the templates or employee setups, then reconcile again.'
      : 'Apply the migration and reconcile it before switching.' });
  }
  if (reconciliation?.ok) {
    const { templates } = await migratedState(organizationId, setting, deadline, session);
    const now = new Map(templates.map((template) => [String(template._id), template.version]));
    const changed = (reconciliation.templateVersions || []).filter((item) => now.get(item.templateId) !== item.version);
    if (changed.length > 0 || now.size !== (reconciliation.templateVersions || []).length) {
      blockers.push({ code: 'RECONCILIATION_STALE', message: `${changed.map((item) => `“${item.name}”`).join(', ') || 'A migrated template'} changed after the reconciliation. Reconcile again.` });
    }
    const profiles = await migratedProfiles(organizationId, templates, deadline, session, full ? PROFILE_MIGRATION_FIELDS : DIGEST_FIELDS);
    if (inputsDigestOf(profiles) !== reconciliation.inputsDigest) {
      blockers.push({ code: 'RECONCILIATION_STALE', message: 'An employee’s pay setup on a migrated template changed after the reconciliation. Reconcile again.' });
    } else if (full && legacyDigestOf(profiles, new Map(templates.map((template) => [String(template._id), template]))) !== reconciliation.legacyDigest) {
      blockers.push({ code: 'RECONCILIATION_STALE', message: 'An employee’s salary profile changed after the reconciliation in a way that pays differently. Reconcile again.' });
    }
    const period = await lastLegacyPeriod(organizationId, deadline, session);
    if (!samePeriod(period, reconciliation.period)) {
      blockers.push({ code: 'RECONCILIATION_STALE', message: 'A legacy payroll run was locked or retracted after the reconciliation. Reconcile again.' });
    }
  }
  if (setting?.lease && new Date(setting.lease.until) > new Date()) {
    blockers.push({ code: 'STEP_RUNNING', message: `A migration step (${setting.lease.op}) is running. Wait for it to finish.` });
  }
  const inFlight = await inFlightLegacy(organizationId, deadline, session);
  if (inFlight.runs.length > 0 || inFlight.cycles.length > 0) {
    blockers.push({ code: 'LEGACY_IN_FLIGHT', message: `${inFlight.runs.length + inFlight.cycles.length} legacy payroll ${inFlight.runs.length + inFlight.cycles.length === 1 ? 'run is' : 'runs are'} not finished. Finalize or retract ${inFlight.runs.length + inFlight.cycles.length === 1 ? 'it' : 'them'} first.` });
  }
  const unassigned = await employeesWithoutTemplate(organizationId, deadline, session);
  if (unassigned > 0) {
    blockers.push({ code: 'EMPLOYEES_WITHOUT_TEMPLATE', message: `${unassigned} active ${unassigned === 1 ? 'employee has' : 'employees have'} no pay template. Put them on one (apply again, or in Pay setup) first.` });
  }
  return { blockers, inFlight, unassigned };
}

/** What the owner confirms when part of the organization could not be checked (reviews S2, S3). */
function unreconciledMessage(reconciliation) {
  if (reconciliation.noHistory) {
    return 'There is no locked legacy payroll run to check the templates against. Confirm that you have checked them yourself, then switch.';
  }
  const count = reconciliation.notCheckedCount || 0;
  return `${count} ${count === 1 ? 'employee has' : 'employees have'} no payslip in the last locked legacy run, so their pay was not checked. Confirm that you have checked ${count === 1 ? 'it' : 'them'} yourself, then switch.`;
}

async function switchEngine(organizationId, actor = {}, body = {}, { deadline = writeDeadline() } = {}) {
  deadline.kind = 'engineSwitch';
  if (body.confirm !== true) {
    throw new PayrollMigrationError(400, 'PAYROLL_SWITCH_CONFIRM_REQUIRED', 'Confirm the switch: send confirm: true.');
  }
  const expectedRevision = Number(body.expectedRevision);
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    throw new PayrollMigrationError(400, 'PAYROLL_SWITCH_REVISION_REQUIRED', 'Reload the page and try again (the page did not say which state it showed).');
  }
  migrationKey();
  return inTransaction(deadline, 'engineSwitch', async (session, beforeWrite) => {
    const setting = await PayrollEngineSetting.findOne({ organizationId }).session(session).lean();
    if (!setting) throw new PayrollMigrationError(409, 'PAYROLL_SWITCH_BLOCKED', 'Apply and reconcile the migration before switching.', { blockers: [{ code: 'NOT_RECONCILED', message: 'Apply and reconcile the migration before switching.' }] });
    if (setting.revision !== expectedRevision) {
      throw new PayrollMigrationError(409, 'PAYROLL_SWITCH_STALE', 'The migration changed since you opened this page. Reload it, check the reconciliation, and switch again.', { currentRevision: setting.revision });
    }
    // Touch the migrated templates' guards before reading what depends on them
    // (review N3): a pay setup change on them committing meanwhile conflicts.
    const migrated = await migratedState(organizationId, setting, deadline, session);
    await touchGuards(organizationId, migrated.templates.map((template) => template._id), session, 'engine-switch');
    const { blockers } = await switchBlockers(organizationId, setting, deadline, session, { full: true });
    if (blockers.length > 0) {
      throw new PayrollMigrationError(409, 'PAYROLL_SWITCH_BLOCKED', blockers[0].message, { blockers });
    }
    const reconciliation = setting.migration.reconciliation || {};
    if (reconciliation.needsConfirmation && body.confirmUnreconciled !== true) {
      throw new PayrollMigrationError(409, 'PAYROLL_SWITCH_CONFIRM_UNRECONCILED', unreconciledMessage(reconciliation), {
        blockers: [{ code: 'CONFIRM_UNRECONCILED', message: unreconciledMessage(reconciliation) }],
      });
    }
    const now = new Date();
    beforeWrite();
    const result = await PayrollEngineSetting.updateOne(
      { organizationId, revision: expectedRevision, engine: 'legacy', 'migration.status': 'reconciled', ...leaseFree(now) },
      {
        $set: { engine: 'templates', 'migration.status': 'switched', switchedAt: now, switchedBy: actor.userId || null, switchedByName: actor.name || '' },
        $inc: { revision: 1 },
        $push: pushHistory(historyEntry('switch', actor, 'switched', {
          reconciledAt: reconciliation.at || null,
          templates: migrated.templates.map((template) => template.name),
          checked: reconciliation.checked ?? null,
          ...(reconciliation.needsConfirmation ? {
            confirmedUnreconciled: true, noHistory: Boolean(reconciliation.noHistory), notChecked: reconciliation.notCheckedCount || 0,
          } : {}),
        })),
      },
      { session },
    );
    if (result.matchedCount !== 1) {
      throw new PayrollMigrationError(409, 'PAYROLL_SWITCH_STALE', 'Someone else changed the migration at the same moment. Reload and check before switching.');
    }
    // Delta review N-1: write every migrated profile in this transaction. A
    // salary-profile save that committed after this transaction read them now
    // conflicts, so the switch retries, sees the change, and refuses as stale;
    // one that comes later lands after the switch, where PUT /profiles refuses
    // pay changes (N-4).
    beforeWrite(); // N-c: the deadline again before this second write (standalone has no transaction to undo it)
    await PayrollProfile.updateMany(
      { organizationId, 'payTemplate.templateId': { $in: migrated.templates.map((template) => template._id) } },
      { $set: { 'payTemplate.engineSwitchedAt': now } },
      session ? { session } : {},
    );
    return { engine: 'templates', switchedAt: now.toISOString(), switchedBy: actor.name || actor.userId || null, revision: expectedRevision + 1 };
  });
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

async function status(organizationId, actor = {}) {
  const deadline = writeDeadline();
  deadline.kind = KIND;
  const setting = await loadSetting(organizationId, deadline);
  const engine = setting?.engine || await read(deadline, defaultEngine(organizationId));
  const view = setting || { engine, revision: 0, migration: { status: 'not_started', attempt: 1, templates: [], assignedUserIds: [] }, history: [] };
  const { blockers, inFlight, unassigned } = await switchBlockers(organizationId, view, deadline);
  const { templates, userIds } = await migratedState(organizationId, view, deadline);
  const migration = view.migration || {};
  const canManage = Boolean(actor.isOwner);
  const reconciliation = migration.reconciliation || null;
  return {
    organizationId,
    engine,
    revision: view.revision || 0,
    switchedAt: view.switchedAt || null,
    switchedByName: view.switchedByName || null,
    stepRunning: view.lease && new Date(view.lease.until) > new Date() ? view.lease.op : null,
    migration: {
      status: migration.status || 'not_started',
      attempt: migration.attempt || 1,
      templates: templates.map((template) => ({
        templateId: String(template._id), name: template.name, version: template.version, status: template.status,
      })),
      assignedCount: userIds.length,
      lastApply: migration.lastApply ? applyView(migration.lastApply, canManage) : null,
      reconciliation: reconciliation ? reconciliationView(reconciliation, canManage) : null,
      lastAbort: migration.lastAbort || null,
    },
    checks: { inFlight, employeesWithoutTemplate: unassigned, blockers: engine === 'templates' ? [] : blockers },
    canSwitch: engine === 'legacy' && blockers.length === 0,
    confirmation: engine === 'legacy' && reconciliation?.ok && reconciliation.needsConfirmation
      ? { required: true, message: unreconciledMessage(reconciliation) } : { required: false, message: null },
    history: (view.history || []).slice(-30).reverse(),
    actor: { canManage },
  };
}

/**
 * The reconciliation as the status shows it. Only the owner, who runs the
 * steps, sees per-employee rows and pay amounts; HR following along sees the
 * counts and template names (review N9).
 */
function reconciliationView(reconciliation, canManage) {
  if (canManage) return reconciliation;
  const { results, notChecked, inputsDigest, legacyDigest, ...counts } = reconciliation;
  return { ...counts, results: [], notChecked: [], detailHidden: true };
}

function applyView(lastApply, canManage) {
  if (canManage) return lastApply;
  // Counts only for non-owners (N9, delta review S-C): no names, no per-employee notes.
  return {
    ...lastApply,
    cannotAssign: [],
    cannotAssignCount: (lastApply.cannotAssign || []).length,
    accepted: [],
    acceptedCount: lastApply.acceptedCount ?? (lastApply.accepted || []).length,
    detailHidden: true,
  };
}

module.exports = {
  status,
  dryRun,
  apply,
  reconcile,
  abort,
  switchEngine,
  PayrollMigrationError,
  PaySetupError,
  _internal: { buildPlan, reportOf, reconcileRows, switchBlockers, writeDeadline, migrationKey, MIGRATION_KEY_NAME, LEASE_MS, APPLY_LIMIT },
};

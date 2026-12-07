'use strict';

/**
 * Moving an organization from the legacy salary-profile engine to Pay
 * Templates (SS-16 phase 6, build spec sections 11 and 12).
 *
 * Steps, each one organization at a time and safe to run again:
 * 1. dryRun: works out the templates, the assignments, what cannot be carried
 *    over, and a reconciliation preview against the last locked legacy run.
 *    Writes nothing but the report (on the PayrollEngineSetting document).
 * 2. apply: makes the templates (one per legacy tax rule version and
 *    currency) and puts the employees on them with their inputs, through the
 *    phase 3 pay setup rules and history. A template is found again by its
 *    `migrationSourceKey`, and an employee already on a template is left
 *    alone, so a rerun or a step that stopped part way just carries on.
 *    At most `limit` employees per call; the answer says how many remain.
 * 3. reconcile: for every employee the migration put on a template who has a
 *    payslip in the last locked legacy period, the template's net pay, PAYE
 *    and employer cost for that payslip's pay must equal the payslip to the
 *    kobo. Every difference is listed. Every migrated template needs at least
 *    one such employee, or it counts as not verified.
 * 4. abort (before the switch): takes off the employees the migration put on
 *    a template and deletes the migrated templates (or archives one that a
 *    locked run used). Refused while an open template run uses them.
 * 5. switchEngine (owner): engine 'legacy' -> 'templates'. Needs the last
 *    reconciliation to have passed and still be current (same template
 *    versions, same last legacy period), no unfinished legacy run or cycle,
 *    and every active employee on a template. One conditional update on the
 *    setting document (revision, engine, status and no running step), in a
 *    transaction with those checks.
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
const RECONCILE_SAMPLE_LIMIT = 500;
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

const PROFILE_MIGRATION_FIELDS = `${PROFILE_FIELDS} basicSalary currency payFrequency compensationBasis workTerms allowances benefitItems recurringDeductions taxConfig statutoryContributions`;
const PAYSLIP_FIELDS = 'userId payrollRunId status currency payPeriod earnings deductions employerContributions earningsSummary netPay taxBreakdown.jurisdictionConfigId taxBreakdown.jurisdictionVersionId employeeSnapshot.name';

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

  const reconciliation = reconcileRows({
    rows: employees.filter((row) => row.action === 'assign' || row.action === 'invalid').map((row) => {
      const group = groups.get(row.groupKey);
      return { row, group, payslip: payslips.get(row.userId), profileValues: row.values };
    }),
    templates,
    period,
  });

  return { attempt, period, inFlight, groups, templates, employees, reconciliation, profilesTotal: profiles.length };
}

/**
 * Run the template on each employee's last legacy payslip and compare.
 * `items`: [{ row: { userId, name }, group: { content, reconcile, sourceKey }, payslip, profileValues }].
 */
function reconcileRows({ rows, templates, period }) {
  const results = [];
  const sampled = rows.filter((item) => item.payslip).sort((a, b) => a.row.userId.localeCompare(b.row.userId)).slice(0, RECONCILE_SAMPLE_LIMIT);
  for (const { row, group, payslip, profileValues } of sampled) {
    const { employeeInputs, runInputs, unmapped } = mapping.inputsFromPayslip(payslip, group.content, profileValues || {});
    const result = calculate({
      template: group.content,
      employeeInputs,
      runInputs,
      period: { year: payslip.payPeriod?.year, month: payslip.payPeriod?.month },
    });
    const comparison = mapping.compareToLegacy(payslip, result, group.reconcile?.taxCodes || ['paye']);
    results.push({
      userId: row.userId,
      name: row.name,
      sourceKey: group.sourceKey,
      payslipId: String(payslip._id),
      period: { year: payslip.payPeriod?.year, month: payslip.payPeriod?.month },
      ok: comparison.ok,
      legacy: comparison.legacy,
      template: comparison.template,
      differences: comparison.differences,
      notes: unmapped,
    });
  }
  const verified = new Set(results.map((result) => result.sourceKey));
  const unverifiedTemplates = templates
    .filter((template) => template.employees > 0 && !verified.has(template.sourceKey))
    .map((template) => ({ sourceKey: template.sourceKey, name: template.name, reason: 'None of its employees has a payslip in the last locked legacy period, so it could not be checked.' }));
  const mismatched = results.filter((result) => !result.ok).length;
  return {
    period: period ? { year: period.year, month: period.month, runIds: period.runIds } : null,
    sampled: results.length,
    matched: results.length - mismatched,
    mismatched,
    unverifiedTemplates,
    ok: results.length > 0 && mismatched === 0 && unverifiedTemplates.length === 0,
    results,
    reason: !period ? 'There is no locked legacy payroll run to reconcile against.' : null,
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

async function dryRun(organizationId, actor = {}, { deadline = writeDeadline() } = {}) {
  deadline.kind = deadline.kind || KIND;
  const setting = await ensureSetting(organizationId, deadline);
  assertOnLegacy(setting);
  const plan = await buildPlan(organizationId, setting, deadline);
  const report = reportOf(organizationId, plan, actor);
  await writeNow(deadline, () => PayrollEngineSetting.updateOne(
    { organizationId },
    { $set: { 'migration.lastDryRun': report }, $push: pushHistory(historyEntry('dry_run', actor, report.summary.reconciliationOk ? 'reconciles' : 'needs_attention', report.summary)), $inc: { revision: 1 } },
  ).exec());
  return report;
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
      plans.push({ profile, plan, record: changeRecord(profile, { source: 'legacy_migration', action: plan.action, template, diff: plan.diff, actorId: actor.userId }) });
      outcome.assigned.push(row.userId);
    }
    await applyUpdates(plans, session, beforeWrite, { source: 'legacy_migration', actorId: actor.userId });
    return outcome;
  });
}

async function apply(organizationId, actor = {}, { deadline = writeDeadline(), limit = APPLY_LIMIT } = {}) {
  deadline.kind = deadline.kind || KIND;
  const { setting, token } = await claimLease(organizationId, 'apply', deadline);
  try {
    assertOnLegacy(setting);
    if (setting.migration?.status === 'switched') assertOnLegacy({ engine: 'templates' });
    const plan = await buildPlan(organizationId, setting, deadline);
    const pending = plan.employees.filter((row) => row.action === 'assign');
    const cap = Math.max(1, Math.min(Number(limit) || APPLY_LIMIT, APPLY_LIMIT));
    const now = pending.slice(0, cap);
    const remaining = pending.length - now.length;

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
      cannotAssign: outcome.invalid,
      remaining,
    };
    const statusUpdate = setting.migration?.status === 'not_started' || setting.migration?.status === 'aborted'
      || outcome.assigned.length > 0 || newTemplates.length > 0
      ? { 'migration.status': 'applied' } : {};
    await finishStep(organizationId, token, deadline, {
      $set: { ...statusUpdate, 'migration.lastApply': summary },
      $addToSet: { 'migration.templates': { $each: newTemplates }, 'migration.assignedUserIds': { $each: outcome.assigned } },
      $push: pushHistory(historyEntry('apply', actor, remaining > 0 ? 'partial' : 'applied', {
        assigned: summary.assigned, templatesCreated: summary.templatesCreated, cannotAssign: outcome.invalid.length, remaining,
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

async function reconcile(organizationId, actor = {}, { deadline = writeDeadline() } = {}) {
  deadline.kind = deadline.kind || KIND;
  const { setting, token } = await claimLease(organizationId, 'reconcile', deadline);
  try {
    assertOnLegacy(setting);
    if (!['applied', 'reconciled', 'mismatch'].includes(setting.migration?.status)) {
      throw new PayrollMigrationError(409, 'PAYROLL_MIGRATION_NOT_APPLIED', 'Apply the migration before reconciling it.');
    }
    const { templates, userIds: assignedUserIds } = await migratedState(organizationId, setting, deadline);
    const period = await lastLegacyPeriod(organizationId, deadline);
    const payslips = await legacyPayslipsOf(organizationId, period, deadline);
    const sourceByTemplate = new Map(templates.map((template) => [String(template._id), template.migrationSourceKey]));
    const profiles = assignedUserIds.length > 0
      ? await read(deadline, PayrollProfile.find({ organizationId, userId: { $in: assignedUserIds } }).select(PROFILE_FIELDS).lean())
      : [];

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
      rows.push({ row: { userId: profile.userId, name: employeeName(profile) }, group, payslip: payslips.get(profile.userId), profileValues: plainInputs(profile.payInputs) });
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
    };
    await finishStep(organizationId, token, deadline, {
      $set: { 'migration.status': reconciliation.ok ? 'reconciled' : 'mismatch', 'migration.reconciliation': reconciliation },
      $push: pushHistory(historyEntry('reconcile', actor, reconciliation.ok ? 'reconciled' : 'mismatch', {
        sampled: reconciliation.sampled, mismatched: reconciliation.mismatched, unverifiedTemplates: reconciliation.unverifiedTemplates.length,
      })),
    });
    return reconciliation;
  } catch (error) {
    await releaseLease(organizationId, token, deadline);
    throw error;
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
    const openRuns = templateIds.length > 0 ? await read(deadline, PayrollRun.find({
      organizationId, engine: 'templates', status: { $in: OPEN_TEMPLATE_RUN_STATUSES }, 'payTemplateRefs.templateId': { $in: templateIds },
    }).select('runNumber status payPeriod.month payPeriod.year').limit(20).lean()) : [];
    if (openRuns.length > 0) {
      throw new PayrollMigrationError(409, 'PAYROLL_MIGRATION_OPEN_RUNS',
        'Some pay template runs still use the migrated templates. Cancel them before undoing the migration.',
        { runs: openRuns.map((run) => ({ runId: String(run._id), runNumber: run.runNumber || null, status: run.status, period: run.payPeriod })) });
    }

    // Take off only the employees the migration put on, and only while they are still on a migrated template.
    const idSet = new Set(templateIds.map(String));
    const profiles = await read(deadline, PayrollProfile.find({
      organizationId, userId: { $in: migrated.userIds }, 'payTemplate.templateId': { $in: templateIds },
    }).select(PROFILE_FIELDS).lean());
    let unassigned = 0;
    for (let index = 0; index < profiles.length; index += ASSIGN_BATCH) {
      const batchIds = profiles.slice(index, index + ASSIGN_BATCH).map((profile) => profile.userId);
      unassigned += await inTransaction(deadline, KIND, async (session, beforeWrite) => {
        await touchGuards(organizationId, templateIds, session, 'legacy-migration-abort');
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
async function switchBlockers(organizationId, setting, deadline, session = null) {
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
    blockers.push({ code: 'LEGACY_IN_FLIGHT', message: `${inFlight.runs.length + inFlight.cycles.length} legacy payroll ${inFlight.runs.length + inFlight.cycles.length === 1 ? 'run is' : 'runs are'} not finished. Mark them paid or cancel them first.` });
  }
  const unassigned = await employeesWithoutTemplate(organizationId, deadline, session);
  if (unassigned > 0) {
    blockers.push({ code: 'EMPLOYEES_WITHOUT_TEMPLATE', message: `${unassigned} active ${unassigned === 1 ? 'employee has' : 'employees have'} no pay template. Put them on one (apply again, or in Pay setup) first.` });
  }
  return { blockers, inFlight, unassigned };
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
  return inTransaction(deadline, 'engineSwitch', async (session, beforeWrite) => {
    const setting = await PayrollEngineSetting.findOne({ organizationId }).session(session).lean();
    if (!setting) throw new PayrollMigrationError(409, 'PAYROLL_SWITCH_BLOCKED', 'Apply and reconcile the migration before switching.', { blockers: [{ code: 'NOT_RECONCILED', message: 'Apply and reconcile the migration before switching.' }] });
    if (setting.revision !== expectedRevision) {
      throw new PayrollMigrationError(409, 'PAYROLL_SWITCH_STALE', 'The migration changed since you opened this page. Reload it, check the reconciliation, and switch again.', { currentRevision: setting.revision });
    }
    const { blockers } = await switchBlockers(organizationId, setting, deadline, session);
    if (blockers.length > 0) {
      throw new PayrollMigrationError(409, 'PAYROLL_SWITCH_BLOCKED', blockers[0].message, { blockers });
    }
    const now = new Date();
    beforeWrite();
    const result = await PayrollEngineSetting.updateOne(
      { organizationId, revision: expectedRevision, engine: 'legacy', 'migration.status': 'reconciled', ...leaseFree(now) },
      {
        $set: { engine: 'templates', 'migration.status': 'switched', switchedAt: now, switchedBy: actor.userId || null, switchedByName: actor.name || '' },
        $inc: { revision: 1 },
        $push: pushHistory(historyEntry('switch', actor, 'switched', {
          reconciledAt: setting.migration.reconciliation?.at || null,
          templates: (setting.migration.templates || []).map((item) => item.name),
        })),
      },
      { session },
    );
    if (result.matchedCount !== 1) {
      throw new PayrollMigrationError(409, 'PAYROLL_SWITCH_STALE', 'Someone else changed the migration at the same moment. Reload and check before switching.');
    }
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
      lastDryRun: migration.lastDryRun || null,
      lastApply: migration.lastApply || null,
      reconciliation: migration.reconciliation || null,
      lastAbort: migration.lastAbort || null,
    },
    checks: { inFlight, employeesWithoutTemplate: unassigned, blockers: engine === 'templates' ? [] : blockers },
    canSwitch: engine === 'legacy' && blockers.length === 0,
    history: (view.history || []).slice(-30).reverse(),
    actor: { canManage: Boolean(actor.isOwner) },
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
  _internal: { buildPlan, reportOf, reconcileRows, switchBlockers, writeDeadline, LEASE_MS, APPLY_LIMIT },
};

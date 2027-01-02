'use strict';

/**
 * Pay template runs (SS-16 phase 4, build spec sections 4.4, 7.1 and 8).
 *
 *   create (draft) -> calculate (calculated) -> submit (pending_approval)
 *   -> approve per level -> approved (locked)
 *   reject at any level -> calculated (comment required)
 *   cancel (draft / calculated) -> cancelled
 *   retract (approved / exported, not paid) -> cancelled (PayrollRetractionService)
 *
 * Employees: active payroll profiles assigned to the run's templates. Each
 * calculation pins the templates' current versions and stores, per employee,
 * the engine's lines, totals, blocking errors and the change against the last
 * locked payslip (the grid). Approval locks exactly those lines: payslips are
 * written with the pinned template version and the year-to-date figures used,
 * so later template edits or deletes never change them (D4).
 *
 * Writes follow the phase 2/3 write contract (PaySetupService inTransaction):
 * one deadline per request, one transaction on a replica set committed only
 * before the deadline, nothing written after a "not saved" 503, and on a
 * standalone server each write re-checks the deadline first.
 *
 * Every state change is a conditional update on { status, revision }: two
 * approvals, an approval and a rejection, or a double submit can never both
 * apply. The client sends the revision it saw (expectedRevision); a stale one
 * is a 409 with the current revision.
 */

const crypto = require('crypto');
const mongoose = require('mongoose');
const PayrollRun = require('../models/PayrollRun');
const Payslip = require('../models/Payslip');
const PayrollProfile = require('../models/PayrollProfile');
const PayrollSequence = require('../models/PayrollSequence');
const PayTemplate = require('../models/PayTemplate');
const PayTemplateVersion = require('../models/PayTemplateVersion');
const { calculate, analyzeFormula, _internal: engineInternal } = require('./PayTemplateEngine');
const { validateRunInputs, runInputDefs, isBlank } = require('./paySetupValidation');
const paySetupService = require('./PaySetupService');
const policyService = require('./PayRunApprovalPolicyService');
const retractionService = require('./PayrollRetractionService');
const { bankOf, accountProblem, bankCountryOf, HOME_COUNTRY } = require('./payRunOutputs');
const { resolveEngine } = require('./payrollEngine');
const salaryRevisions = require('./salaryRevisionService');
const PayrollEmployerEntity = require('../models/PayrollEmployerEntity');
const payPeriods = require('./payPeriods');

const { minorToString } = engineInternal;
const {
  inTransaction, readBefore, writeDeadline, toObjectId, touchGuards, templateInputs, plainInputs, plainOpening,
} = paySetupService._internal;

const LOCKED_PAYSLIP_STATUSES = Object.freeze(['approved', 'exported', 'processing', 'paid', 'disputed', 'revised']);
const LOCKED_RUN_STATUSES = Object.freeze(['approved', 'exported', 'processing_payment', 'paid', 'partially_paid']);
const ACTIVE_PROFILE_STATUSES = Object.freeze(['active', 'on_notice', 'on_leave']);

/** Who a run on these templates pays. */
const assignedTo = (organizationId, templateIds) => ({
  organizationId,
  'payTemplate.templateId': { $in: templateIds },
  status: { $in: ACTIVE_PROFILE_STATUSES },
  isActive: { $ne: false },
});
const EDITABLE_STATUSES = Object.freeze(['draft', 'calculated']);
const RETRACTABLE_STATUSES = Object.freeze(['approved', 'exported']);
const MAX_TEMPLATES = 10;
const MAX_COMMENT = 1000;

const PROFILE_FIELDS = 'userId organizationId employeeInfo status isActive payTemplate payInputs openingYtd paySetupRevision bankAccounts';

class PayRunError extends Error {
  constructor(statusCode, code, message, details = {}) {
    super(message);
    this.name = 'PayRunError';
    this.statusCode = statusCode;
    this.code = code;
    Object.assign(this, details);
  }
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function money(minor) {
  if (minor === null || minor === undefined) return null;
  return minorToString(BigInt(Math.round(Number(minor))));
}

function toMinor(amount) {
  if (amount === null || amount === undefined) return null;
  return Math.round(Number(amount) * 100);
}

function sha256(value) {
  return crypto.createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
}

function sortedObject(value) {
  return Object.fromEntries(Object.entries(value || {}).sort(([left], [right]) => left.localeCompare(right)));
}

const { periodKey, periodLabel, comparePeriods, overlapConditions } = payPeriods;

function parseRevision(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Number(value.trim());
  return null;
}

function invalid(fieldErrors, message = 'Some details need attention. Fix the highlighted fields and try again.') {
  return new PayRunError(400, 'PAY_RUN_INVALID', message, { fieldErrors });
}

function requireRevision(body) {
  const revision = parseRevision(body?.expectedRevision);
  if (revision === null) {
    throw invalid([{ path: 'expectedRevision', field: 'expectedRevision', code: 'REQUIRED', message: 'expectedRevision is required. Reload the run and try again.' }]);
  }
  return revision;
}

function readComment(body, { required = false } = {}) {
  const comment = typeof body?.comment === 'string' ? body.comment.trim() : '';
  if (required && !comment) {
    throw invalid([{ path: 'comment', field: 'comment', code: 'REQUIRED', message: 'Say why, so HR knows what to fix.' }], 'A comment is required.');
  }
  if (comment.length > MAX_COMMENT) {
    throw invalid([{ path: 'comment', field: 'comment', code: 'TOO_LONG', message: `Keep the comment to ${MAX_COMMENT} characters or fewer.` }]);
  }
  return comment;
}

function notFound() {
  return new PayRunError(404, 'PAY_RUN_NOT_FOUND', 'Payroll run not found.');
}

function conflict(run) {
  return new PayRunError(409, 'PAY_RUN_CONFLICT', 'This payroll run was changed by someone else. Reload it and try again.', {
    currentRevision: run?.revision ?? null,
    status: run?.status ?? null,
  });
}

const STATUS_MESSAGES = {
  approved: 'This payroll run is approved and locked, so it can no longer be changed.',
  exported: 'This payroll run is exported and locked, so it can no longer be changed.',
  paid: 'This payroll run is paid and locked, so it can no longer be changed.',
  pending_approval: 'This payroll run is waiting for approval. Reject it first to make changes.',
  cancelled: 'This payroll run was cancelled.',
  draft: 'Calculate this payroll run first.',
  calculated: 'This payroll run has not been submitted for approval.',
};

function wrongStatus(run) {
  const locked = LOCKED_RUN_STATUSES.includes(run.status);
  return new PayRunError(409, locked ? 'PAY_RUN_LOCKED' : 'PAY_RUN_STATUS', STATUS_MESSAGES[run.status] || `This payroll run is ${run.status}.`, {
    currentRevision: run.revision ?? 0,
    status: run.status,
  });
}

function assertRevision(run, expectedRevision) {
  if ((run.revision || 0) !== expectedRevision) throw conflict(run);
}

async function loadRun(organizationId, runId, session = null, { fields = null } = {}) {
  const id = toObjectId(runId);
  if (!id) throw notFound();
  let query = PayrollRun.findOne({ _id: id, organizationId }).session(session);
  if (fields) query = query.select(fields);
  const run = await query.lean();
  if (!run) throw notFound();
  if (run.engine !== 'templates') {
    throw new PayRunError(404, 'PAY_RUN_LEGACY', 'This run was made by the earlier payroll engine. Open it from the legacy run history.');
  }
  return run;
}

/** One state change, applied only if nobody changed the run since it was read. */
async function transition(run, update, session) {
  const updated = await PayrollRun.findOneAndUpdate(
    { _id: run._id, organizationId: run.organizationId, engine: 'templates', status: run.status, revision: run.revision || 0 },
    { ...update, $inc: { ...(update.$inc || {}), revision: 1 } },
    { new: true, session },
  ).lean();
  if (!updated) {
    const current = await PayrollRun.findOne({ _id: run._id }).select('status revision').session(session).lean();
    throw conflict(current || run);
  }
  return updated;
}

async function reserveSequence(key, count, session) {
  const row = await PayrollSequence.findOneAndUpdate(
    { _id: key },
    { $inc: { value: count } },
    { upsert: true, new: true, setDefaultsOnInsert: true, session },
  ).lean();
  return Number(row.value) - count + 1;
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

/** A weekly or two-weekly period: { payFrequency, startDate, paymentDate? }. It lasts 7 or 14 days. */
function readWeekPeriod(body, payFrequency, errors) {
  const startDate = payPeriods.parseDay(body.startDate);
  if (!startDate || startDate.getUTCFullYear() < 2000 || startDate.getUTCFullYear() > 2200) {
    errors.push({ path: 'startDate', field: 'startDate', code: 'INVALID', message: 'Enter the first day of the pay period.' });
    return null;
  }
  const lastDay = new Date(startDate.getTime() + (payPeriods.FREQUENCIES[payFrequency].days - 1) * payPeriods.DAY_MS);
  const paymentDate = isBlank(body.paymentDate) ? lastDay : payPeriods.parseDay(body.paymentDate);
  if (!paymentDate) {
    errors.push({ path: 'paymentDate', field: 'paymentDate', code: 'INVALID', message: 'Enter the payment date as YYYY-MM-DD.' });
    return null;
  }
  return {
    type: payFrequency,
    year: paymentDate.getUTCFullYear(),
    month: paymentDate.getUTCMonth() + 1,
    startDate,
    endDate: new Date(lastDay.getTime() + payPeriods.DAY_MS - 1),
    paymentDate,
  };
}

function readMonthPeriod(body, errors) {
  const year = Number(body?.year);
  const month = Number(body?.month);
  if (!Number.isInteger(year) || year < 2000 || year > 2200) errors.push({ path: 'year', field: 'year', code: 'INVALID', message: 'Enter a year between 2000 and 2200.' });
  if (!Number.isInteger(month) || month < 1 || month > 12) errors.push({ path: 'month', field: 'month', code: 'INVALID', message: 'Choose a month.' });
  if (errors.length > 0) return null;
  let paymentDate = null;
  {
    const endDate = new Date(Date.UTC(year, month, 0));
    if (isBlank(body.paymentDate)) paymentDate = endDate;
    else if (typeof body.paymentDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.paymentDate.trim())) {
      paymentDate = new Date(`${body.paymentDate.trim()}T00:00:00.000Z`);
      if (Number.isNaN(paymentDate.getTime())) paymentDate = null;
    }
    if (!paymentDate) errors.push({ path: 'paymentDate', field: 'paymentDate', code: 'INVALID', message: 'Enter the payment date as YYYY-MM-DD.' });
  }
  return {
    type: 'monthly',
    month,
    year,
    startDate: new Date(Date.UTC(year, month - 1, 1)),
    endDate: new Date(Date.UTC(year, month, 0, 23, 59, 59, 999)),
    paymentDate,
  };
}

function readPeriod(body) {
  const errors = [];
  const payFrequency = isBlank(body?.payFrequency) ? 'monthly' : String(body.payFrequency);
  let payPeriod = null;
  if (!payPeriods.PAY_FREQUENCIES.includes(payFrequency)) {
    errors.push({ path: 'payFrequency', field: 'payFrequency', code: 'INVALID', message: 'Choose monthly, every two weeks or weekly.' });
  } else payPeriod = payFrequency === 'monthly' ? readMonthPeriod(body, errors) : readWeekPeriod(body, payFrequency, errors);
  const templateIds = Array.isArray(body?.templateIds) ? [...new Set(body.templateIds.map(String))] : [];
  const objectIds = templateIds.map(toObjectId);
  if (templateIds.length === 0 || templateIds.length > MAX_TEMPLATES || objectIds.some((id) => !id)) {
    errors.push({ path: 'templateIds', field: 'templateIds', code: 'REQUIRED', message: `Choose between 1 and ${MAX_TEMPLATES} pay templates.` });
  }
  if (errors.length > 0) throw invalid(errors);
  return { payPeriod, templateIds: objectIds };
}

const LEGACY_PERIOD_INDEX = 'template_payslip_period_unique';
/**
 * A database made before weekly pay still has the index that allows one
 * payslip per person per month, so a second week could never be approved.
 * Say so before anyone prepares a run (scripts/enableWeeklyPay.js removes it).
 */
async function assertWeeklyPayReady() {
  const indexes = await Payslip.collection.indexes().catch((error) => {
    if (error?.codeName === 'NamespaceNotFound') return [];
    throw error;
  });
  if (indexes.some((index) => index.name === LEGACY_PERIOD_INDEX)) {
    throw new PayRunError(409, 'WEEKLY_PAY_NOT_READY', 'Weekly pay is not switched on for this system yet. Ask your Seemplify administrator to finish the weekly pay setup.');
  }
}

/**
 * One run is one company, one country, one currency and one pay period
 * length: its bank file, tax and payslips all belong to that company.
 */
function templateMixProblem(templates) {
  const differ = (read) => new Set(templates.map(read)).size > 1;
  if (differ((template) => String(template.employerEntityId || ''))) return { code: 'MIXED_COMPANY', message: 'Choose pay templates from the same company, or run each company separately.' };
  if (differ((template) => bankCountryOf(template.countryCode))) return { code: 'MIXED_COUNTRY', message: 'Choose pay templates from the same country, or run each country separately.' };
  if (differ((template) => template.currency)) return { code: 'MIXED_CURRENCY', message: 'Choose pay templates that pay in the same currency, or run them separately.' };
  if (differ((template) => template.payFrequency || 'monthly')) return { code: 'MIXED_FREQUENCY', message: 'Choose pay templates that pay equally often, or run them separately.' };
  return null;
}

/** The company these templates belong to, or null for an organisation that has not set companies up. */
async function companyOf(organizationId, templates, session) {
  const id = templates[0]?.employerEntityId;
  if (!id) return null;
  return PayrollEmployerEntity.findOne({ _id: id, organizationId })
    .select('code legalName employerType countryCode jurisdictionCode defaultCurrency status').session(session).lean();
}

const companySnapshot = (company) => (company ? {
  code: company.code, legalName: company.legalName, employerType: company.employerType,
  countryCode: company.countryCode, jurisdictionCode: company.jurisdictionCode, currency: company.defaultCurrency,
} : undefined);

/**
 * POST / { year, month, paymentDate?, templateIds }: a draft run. One live
 * run per template and period (409 PAY_RUN_EXISTS names the existing run).
 */
/**
 * A template the legacy migration made pays nobody through a template run
 * until the organization switches (SS-16 phase 6, review B2): before the
 * switch its employees are still paid by legacy runs, so a template run
 * would pay them twice.
 */
async function assertNotMigrationPending(organizationId, templates, session) {
  const migrated = templates.find((template) => template.migrationSourceKey);
  if (!migrated) return;
  const { engine } = await resolveEngine(organizationId, { session });
  if (engine === 'templates') return;
  throw new PayRunError(409, 'PAY_TEMPLATE_MIGRATION_PENDING',
    `“${migrated.name}” was made by the move to Pay templates. Its employees are paid by salary-profile runs until the organisation owner switches payroll to Pay templates.`);
}

async function createRun(organizationId, body = {}, actor = {}, { deadline = writeDeadline() } = {}) {
  deadline.kind = deadline.kind || 'payRun';
  const period = readPeriod(body);
  const { payPeriod } = period;
  const keys = period.templateIds.flatMap((id) => payPeriods.claimKeys(id, payPeriod));
  if (payPeriods.isWeekBased(payPeriod)) await assertWeeklyPayReady();
  try {
    return await inTransaction(deadline, 'payRun', async (session, beforeWrite) => {
      const templates = await PayTemplate.find({ _id: { $in: period.templateIds }, organizationId }).session(session).lean();
      if (templates.length !== period.templateIds.length) {
        throw new PayRunError(404, 'PAY_TEMPLATE_NOT_FOUND', 'One of the chosen pay templates no longer exists. Reload and choose again.');
      }
      const archived = templates.find((template) => template.status !== 'active');
      if (archived) throw new PayRunError(409, 'PAY_TEMPLATE_ARCHIVED', `“${archived.name}” is archived, so it can’t be run.`);
      await assertNotMigrationPending(organizationId, templates, session);
      const currencies = [...new Set(templates.map((template) => template.currency))];
      const mixed = templateMixProblem(templates);
      if (mixed) throw invalid([{ path: 'templateIds', field: 'templateIds', ...mixed }]);
      if ((templates[0].payFrequency || 'monthly') !== payPeriod.type) {
        throw invalid([{ path: 'payFrequency', field: 'payFrequency', code: 'WRONG_FREQUENCY', message: 'The pay period does not match how often these templates pay. Reload and choose again.' }]);
      }
      const company = await companyOf(organizationId, templates, session);
      if (company && company.status === 'inactive') {
        throw new PayRunError(409, 'PAY_COMPANY_INACTIVE', `“${company.legalName}” is not active. Restore it under Companies, then run payroll.`);
      }
      const ordered = period.templateIds.map((id) => templates.find((template) => String(template._id) === String(id)));
      // Right before each write, never once for several (reviews S6, D1).
      beforeWrite();
      const sequence = await reserveSequence(`payroll-run:${organizationId}:${periodKey(payPeriod)}`, 1, session);
      beforeWrite();
      const [run] = await PayrollRun.create([{
        runNumber: `PR-${periodKey(payPeriod)}-${String(sequence).padStart(3, '0')}`,
        organizationId,
        engine: 'templates',
        payPeriod,
        ...(company ? { employerEntityId: company._id, employerEntitySnapshot: companySnapshot(company) } : {}),
        status: 'draft',
        payTemplateRefs: ordered.map((template) => ({
          templateId: template._id, version: template.version, contentHash: template.contentHash, name: template.name, currency: template.currency, countryCode: template.countryCode || null,
        })),
        templatePeriodKeys: keys,
        runInputs: [],
        excludedUserIds: [],
        templateResults: [],
        revision: 0,
        submission: 0,
        summary: { totalEmployees: 0, currency: currencies[0] || 'NGN', currencies },
        createdBy: actor.userId,
        createdByName: actor.name || '',
      }], { session });
      return serializeRun(run.toObject(), actor);
    });
  } catch (error) {
    if (error?.code === 11000 && /template_period_unique|templatePeriodKeys/.test(String(error.message))) {
      const existing = await PayrollRun.findOne({ organizationId, templatePeriodKeys: { $in: keys } }).select('_id runNumber status payPeriod').lean();
      throw new PayRunError(409, 'PAY_RUN_EXISTS', `There is already a payroll run for ${existing ? periodLabel(existing.payPeriod) : periodLabel(payPeriod)} with one of these templates${existing ? ` (${existing.runNumber})` : ''}. Open it, or cancel it first.`, {
        runId: existing ? String(existing._id) : null,
      });
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Calculate
// ---------------------------------------------------------------------------

function readRunInputsBody(body) {
  if (body?.runInputs === undefined) return null;
  const value = body.runInputs;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw invalid([{ path: 'runInputs', field: 'runInputs', code: 'NOT_AN_OBJECT', message: 'Send run inputs as { employeeId: { input: value } }.' }]);
  }
  return value;
}

function readExcludedBody(body) {
  if (body?.excludedUserIds === undefined) return null;
  const value = body.excludedUserIds;
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string' && item.trim())) {
    throw invalid([{ path: 'excludedUserIds', field: 'excludedUserIds', code: 'INVALID', message: 'Send the excluded employees as a list of employee ids.' }]);
  }
  return [...new Set(value.map((item) => item.trim()))];
}

function approvedAccountOf(profile) {
  const accounts = profile.bankAccounts || [];
  const account = accounts.find((item) => item.isPrimary) || accounts[0];
  return account && account.isVerified && String(account.accountNumber || '').trim() ? account : null;
}

/**
 * Review S4: what pays the employee and dates their tax (the approved primary
 * account and the joining date). Neither bumps paySetupRevision, so submit and
 * final approval compare this instead.
 *
 * Version 2 (phase 5 review B2): the bank file routes a payment by the CBN
 * code in `branchCode` first and the bank name only as a fallback
 * (payRunOutputs.bankOf), so the hash covers both raw fields and the bank
 * they resolve to: changing the code after approval re-routes pay and must be
 * seen. Version 1 hashed `bankCode || bankName` (no such `bankCode` field on
 * the profile, so in effect the name only); rows calculated under it are
 * still compared under it, so they do not all turn stale at once.
 */
const PAYOUT_HASH_VERSION = 2;
/**
 * Version 3: people paid outside Nigeria. Their bank file carries the IBAN,
 * SWIFT and local codes as typed, so a change to any of them must be seen.
 */
const INTERNATIONAL_HASH_VERSION = 3;
const payoutVersionFor = (countryCode) => (bankCountryOf(countryCode) === HOME_COUNTRY ? PAYOUT_HASH_VERSION : INTERNATIONAL_HASH_VERSION);

function payoutHashOf(profile, version = PAYOUT_HASH_VERSION) {
  const account = approvedAccountOf(profile || {});
  const joined = profile?.employeeInfo?.dateOfJoining ? new Date(profile.employeeInfo.dateOfJoining).toISOString().slice(0, 10) : null;
  const number = account ? String(account.accountNumber || '').trim() : '';
  const name = account ? String(account.accountName || '').trim() : '';
  if (version === 1) {
    // The account's content, not its subdocument _id: re-saving an unchanged account is not a change (review N-F).
    return sha256({ account: account ? { number, bank: String(account.bankCode || account.bankName || ''), name } : null, joined });
  }
  if (version === INTERNATIONAL_HASH_VERSION) {
    const fields = ['bankName', 'branchCode', 'bankCode', 'routingNumber', 'iban', 'swiftCode'];
    return sha256({
      v: 3,
      account: account ? { number, name, ...Object.fromEntries(fields.map((field) => [field, String(account[field] || '').trim()])) } : null,
      joined,
    });
  }
  return sha256({
    v: 2,
    account: account ? {
      number,
      name,
      bankName: String(account.bankName || '').trim(),
      branchCode: String(account.branchCode || '').trim(),
      bankCode: String(account.bankCode || '').trim(),
      routesTo: bankOf(account)?.code || null,
    } : null,
    joined,
  });
}

/** True when the employee's payout (account, routing, joining date) changed since the row was calculated. */
function payoutChanged(row, profile) {
  return payoutHashOf(profile, row.payoutHashVersion || 1) !== row.payoutHash;
}

const periodWord = (payPeriod) => (payPeriods.isWeekBased(payPeriod) ? 'period' : 'month');

const OPEN_RUN_STATUSES = Object.freeze(['calculated', 'pending_approval']);

/**
 * Review S1: months lock in order within a tax year, or cumulative PAYE and
 * YTD would ignore a month approved later. Per employee in `rows`:
 * - EARLIER_PERIOD_OPEN: an earlier month of the same tax year is in another
 *   calculated or pending template run that includes them;
 * - LATER_PERIOD_LOCKED: a later month of the same tax year is already locked.
 *
 * Two final approvals of different months for one employee cannot both pass:
 * while January is being locked it is pending, so February sees it open; once
 * January has committed, February's YTD basis changed (PAY_RUN_YTD_CHANGED).
 */
async function periodOrderIssues(organizationId, run, rows, session) {
  const issues = new Map();
  if (rows.length === 0) return issues;
  const here = run.payPeriod;
  const { year } = here;
  const templateIds = [...new Set(rows.map((row) => String(row.templateId)))];
  const templates = await PayTemplate.find({ _id: { $in: templateIds }, organizationId }).select('_id taxYear').session(session).lean();
  const startOf = new Map(templates.map((template) => [String(template._id), template.taxYear || {}]));
  const taxYearByUser = new Map(rows.map((row) => {
    const start = startOf.get(String(row.templateId)) || {};
    return [row.userId, { start, taxYear: payPeriods.taxYearOf(here, start) }];
  }));
  const sameTaxYear = (userId, period) => {
    const { start, taxYear } = taxYearByUser.get(userId);
    return payPeriods.taxYearOf(period, start) === taxYear;
  };
  const userIds = rows.map((row) => row.userId);
  const window = { 'payPeriod.year': { $gte: year - 1, $lte: year + 1 } };

  const openRuns = await PayrollRun.find({
    organizationId, engine: 'templates', _id: { $ne: run._id }, status: { $in: OPEN_RUN_STATUSES }, ...window,
    'templateResults.userId': { $in: userIds },
  }).select('runNumber payPeriod excludedUserIds templateResults.userId templateResults.status').session(session).lean();
  for (const other of openRuns) {
    if (comparePeriods(other.payPeriod, here) >= 0) continue;
    const excluded = new Set(other.excludedUserIds || []);
    for (const row of other.templateResults || []) {
      if (row.status === 'leaver' || excluded.has(row.userId) || !taxYearByUser.has(row.userId) || issues.has(row.userId)) continue;
      if (!sameTaxYear(row.userId, other.payPeriod)) continue;
      issues.set(row.userId, {
        code: 'EARLIER_PERIOD_OPEN',
        message: `${periodLabel(other.payPeriod)} (run ${other.runNumber}) is not approved yet. Approve or cancel it first, or exclude this employee from it, so this ${periodWord(here)}’s tax counts it.`,
      });
    }
  }

  const later = await Payslip.find({
    organizationId, userId: { $in: userIds }, 'templateRef.templateId': { $exists: true }, status: { $in: LOCKED_PAYSLIP_STATUSES }, ...window,
  }).select('userId payPeriod').session(session).lean();
  for (const slip of later) {
    if (comparePeriods(slip.payPeriod, here) <= 0 || issues.has(slip.userId) || !sameTaxYear(slip.userId, slip.payPeriod)) continue;
    issues.set(slip.userId, {
      code: 'LATER_PERIOD_LOCKED',
      message: `${periodLabel(slip.payPeriod)} is already approved for this employee, so this earlier ${periodWord(here)} would not be in its tax. Retract the later ${periodWord(slip.payPeriod)} first.`,
    });
  }
  return issues;
}

/** Review S3: payslips for this month from any other run (legacy ones too). */
async function samePeriodPayslips(organizationId, run, userIds, session) {
  if (userIds.length === 0) return [];
  return Payslip.find({
    organizationId, userId: { $in: userIds }, $or: overlapConditions(run.payPeriod),
    status: { $ne: 'cancelled' }, payrollRunId: { $ne: run._id },
  }).select('userId payrollRunId').session(session).lean();
}

/** Locked pay template payslips for these employees from the year before this period on. */
async function historyFor(organizationId, userIds, payPeriod, session) {
  if (userIds.length === 0) return [];
  const slips = await Payslip.find({
    organizationId,
    userId: { $in: userIds },
    'templateRef.templateId': { $exists: true },
    status: { $in: LOCKED_PAYSLIP_STATUSES },
    // The year after too: a week that ends in December can be paid in January.
    'payPeriod.year': { $gte: payPeriod.year - 1, $lte: payPeriod.year + 1 },
  }).select('_id userId payrollRunId payPeriod currency netPay lines templateRef templateInputsHash earningsSummary deductionsSummary totalEmployerContributions')
    .session(session).lean();
  return slips
    .filter((slip) => comparePeriods(slip.payPeriod, payPeriod) < 0)
    .sort((left, right) => comparePeriods(right.payPeriod, left.payPeriod));
}

/**
 * Which locked payslips the YTD figures could come from. Final approval
 * refuses when this changed since the calculation (a run approved or
 * retracted meanwhile would make cumulative tax wrong).
 */
function ytdBasisHashOf(history) {
  return sha256(history.map((slip) => String(slip._id)).sort());
}

const ISSUE_MESSAGES = {
  MISSING_REQUIRED_INPUT: (input, scope) => (scope === 'run'
    ? `${input} is required for this run. Enter it in the grid.`
    : `${input} is missing from the employee’s pay setup.`),
};

function blockerFrom(issue, template) {
  const def = (template.inputs || []).find((item) => item.key === issue.input);
  const label = def?.label || issue.input;
  const message = ISSUE_MESSAGES[issue.code] && label
    ? ISSUE_MESSAGES[issue.code](label, def?.scope || 'employee')
    : issue.message;
  return { code: issue.code, message, ...(issue.input ? { input: issue.input } : {}), ...(issue.component ? { component: issue.component } : {}) };
}

function lineFromEngine(line) {
  return {
    code: line.code,
    name: line.name,
    kind: line.kind,
    amountMinor: line.amountMinor,
    baseMinor: line.baseMinor ?? null,
    formula: line.formula || null,
    ...(line.taxable !== undefined ? { taxable: line.taxable } : {}),
    showOnPayslip: line.showOnPayslip !== false,
    ...(line.refundOf ? { refundOf: line.refundOf } : {}),
    sortOrder: line.sortOrder,
    remittancePayee: line.remittancePayee ?? null,
    remittanceEmployeeId: line.remittanceEmployeeId ?? null,
    ...(line.ytd ? { ytdTaxableMinor: toMinor(line.ytd.taxable), ytdTaxMinor: toMinor(line.ytd.tax) } : {}),
  };
}

/** YTD in the engine's shape, plus the period totals before this run, from locked payslips. */
/**
 * Someone who moved to another country's template mid-year starts again
 * there: tax paid in one country never counts in another. Payslips from
 * before the country was recorded are matched on currency alone.
 */
function sameTaxCountry(slip, template) {
  if (slip.currency && slip.currency !== template.currency) return false;
  return !slip.templateRef?.countryCode || slip.templateRef.countryCode === bankCountryOf(template.countryCode);
}

function ytdFrom(slips) {
  const components = new Map();
  const taxable = new Map();
  const add = (map, code, value) => map.set(code, (map.get(code) || 0n) + BigInt(Math.round(Number(value || 0))));
  const before = { gross: 0n, tax: 0n, deductions: 0n, net: 0n, employerContributions: 0n, periods: slips.length };
  for (const slip of slips) {
    for (const line of slip.lines || []) {
      if (line.kind === 'tax') {
        add(components, line.code, line.ytdTaxMinor ?? line.amountMinor);
        add(taxable, line.code, line.ytdTaxableMinor ?? line.baseMinor ?? 0);
        before.tax += BigInt(Math.round(line.ytdTaxMinor ?? line.amountMinor ?? 0));
      } else {
        add(components, line.code, line.amountMinor ?? toMinor(line.amount));
        if (line.kind === 'earning') before.gross += BigInt(Math.round(line.amountMinor ?? 0));
        if (line.kind === 'deduction') before.deductions += BigInt(Math.round(line.amountMinor ?? 0));
        if (line.kind === 'employer_cost') before.employerContributions += BigInt(Math.round(line.amountMinor ?? 0));
      }
    }
    before.net += BigInt(toMinor(slip.netPay) || 0);
  }
  const strings = (map) => Object.fromEntries([...map.entries()].map(([code, minor]) => [code, minorToString(minor)]));
  return {
    ytd: { components: strings(components), taxable: strings(taxable) },
    beforeMinor: Object.fromEntries(Object.entries(before).map(([key, value]) => [key, Number(value)])),
  };
}

function hasValue(value) {
  if (isBlank(value)) return false;
  const number = Number(value);
  return Number.isNaN(number) ? true : number !== 0;
}

/**
 * Work out every employee's row for this run. Reads only. Throws 400 for run
 * inputs that do not fit the templates, 409 when a template is gone.
 */
async function computeRun(organizationId, run, { runInputs, excluded }, session) {
  const { payPeriod } = run;
  const templateIds = run.payTemplateRefs.map((ref) => ref.templateId);
  const templates = await PayTemplate.find({ _id: { $in: templateIds }, organizationId }).session(session).lean();
  if (templates.length !== templateIds.length) {
    throw new PayRunError(409, 'PAY_TEMPLATE_GONE', 'A pay template of this run was deleted. Cancel this run and create a new one.');
  }
  await assertNotMigrationPending(organizationId, templates, session);
  // A template moved to another company, country or pay frequency since this
  // run was made no longer fits it.
  const company = await companyOf(organizationId, templates, session);
  if (templateMixProblem(templates) || (templates[0].payFrequency || 'monthly') !== payPeriods.frequencyOf(payPeriod)
    || String(run.employerEntityId || '') !== String(company?._id || '')) {
    throw new PayRunError(409, 'PAY_RUN_TEMPLATES_CHANGED', 'The company, country, currency or pay frequency of a pay template changed after this run was created. Cancel this run and create a new one.');
  }
  const templatesById = new Map(templates.map((template) => [String(template._id), template]));
  const profiles = await PayrollProfile.find(assignedTo(organizationId, templateIds)).select(PROFILE_FIELDS).session(session).lean();
  profiles.sort((left, right) => String(left.employeeInfo?.name || left.userId).localeCompare(String(right.employeeInfo?.name || right.userId)));
  const userIds = profiles.map((profile) => profile.userId);
  const known = new Set(userIds);

  // Run inputs: only for employees in this run, only the templates' run inputs.
  const fieldErrors = [];
  const cleanedInputs = new Map();
  for (const [userId, values] of runInputs.entries()) {
    if (!known.has(userId)) {
      // Someone who left the run since: their one-off values are dropped.
      continue;
    }
    const profile = profiles.find((item) => item.userId === userId);
    const template = templatesById.get(String(profile.payTemplate.templateId));
    const checked = validateRunInputs(template, values);
    for (const error of checked.errors) fieldErrors.push({ ...error, path: `runInputs.${userId}.${error.input || ''}`, userId });
    if (Object.keys(checked.values).length > 0) cleanedInputs.set(userId, checked.values);
  }
  if (fieldErrors.length > 0) throw invalid(fieldErrors, 'Some run inputs need attention. Fix them and recalculate.');

  const history = await historyFor(organizationId, userIds, payPeriod, session);
  const historyByUser = new Map();
  for (const slip of history) {
    if (!historyByUser.has(slip.userId)) historyByUser.set(slip.userId, []);
    historyByUser.get(slip.userId).push(slip);
  }

  // Already paid, or included, in another run for this period.
  const samePeriodSlips = await samePeriodPayslips(organizationId, run, userIds, session);
  const orderIssues = await periodOrderIssues(organizationId, run, profiles.map((profile) => ({ userId: profile.userId, templateId: profile.payTemplate.templateId })), session);
  const otherRuns = await PayrollRun.find({
    organizationId, engine: 'templates', _id: { $ne: run._id }, status: { $in: ['draft', 'calculated', 'pending_approval'] },
    $or: overlapConditions(payPeriod),
  }).select('runNumber excludedUserIds templateResults.userId templateResults.status').session(session).lean();
  const elsewhere = new Map();
  for (const slip of samePeriodSlips) elsewhere.set(slip.userId, `already has a payslip for this ${periodWord(payPeriod)} from another run`);
  for (const other of otherRuns) {
    const otherExcluded = new Set(other.excludedUserIds || []);
    for (const row of other.templateResults || []) {
      if (row.status === 'ok' && !otherExcluded.has(row.userId) && !elsewhere.has(row.userId)) elsewhere.set(row.userId, `is included in run ${other.runNumber} for this ${periodWord(payPeriod)}`);
    }
  }

  const lateRaises = await salaryRevisions.unappliedFor(organizationId, userIds, run.payPeriod.endDate, session);

  const results = [];
  for (const profile of profiles) {
    const template = templatesById.get(String(profile.payTemplate.templateId));
    const { taxYear } = payPeriods.taxPosition(payPeriod, { payFrequency: template.payFrequency || 'monthly', taxYear: template.taxYear });
    const earlier = historyByUser.get(profile.userId) || [];
    const ytdSlips = earlier.filter((slip) => sameTaxCountry(slip, template) && payPeriods.taxYearOf(slip.payPeriod, template.taxYear) === taxYear);
    const { ytd, beforeMinor } = ytdFrom(ytdSlips);
    const employeeInputs = templateInputs(template, plainInputs(profile.payInputs));
    const opening = plainOpening(profile.openingYtd);
    const values = cleanedInputs.get(profile.userId) || {};
    const outcome = calculate({
      template,
      employeeInputs,
      runInputs: values,
      ytd,
      period: payPeriod,
      employment: { startDate: profile.employeeInfo?.dateOfJoining || null },
      openingYtd: opening || undefined,
    });
    const blockers = outcome.errors.map((issue) => blockerFrom(issue, template));
    const account = approvedAccountOf(profile);
    if (!account) {
      blockers.push({ code: 'NO_APPROVED_BANK_ACCOUNT', message: 'No approved primary bank account. The employee adds one under Banking, then HR approves it under Bank changes.' });
    } else {
      // QA M1: the bank file would refuse this account; say so before approval.
      const invalid = accountProblem(account, template.countryCode);
      if (invalid) blockers.push(invalid);
    }
    if (orderIssues.has(profile.userId)) blockers.push(orderIssues.get(profile.userId));
    if (elsewhere.has(profile.userId)) {
      blockers.push({ code: 'ALREADY_IN_RUN', message: `This employee ${elsewhere.get(profile.userId)}.` });
    }
    const totalsMinor = outcome.totals ? { ...outcome.totals.minor } : null;
    const inputsHash = sha256({ inputs: sortedObject(employeeInputs), opening });

    // Change against the last locked payslip (spec 7.1.2).
    const previous = earlier[0] || null;
    const reasons = [];
    const joined = profile.employeeInfo?.dateOfJoining ? new Date(profile.employeeInfo.dateOfJoining) : null;
    const joinedThisPeriod = joined && joined >= new Date(payPeriod.startDate) && joined <= new Date(payPeriod.endDate);
    if (!previous) reasons.push(joinedThisPeriod ? 'new_starter' : 'no_previous_run');
    else {
      if (previous.templateInputsHash !== inputsHash) reasons.push('input_changed');
      if (String(previous.templateRef?.templateId) !== String(template._id) || previous.templateRef?.version !== template.version) reasons.push('template_changed');
    }
    const runKeys = new Set(runInputDefs(template).map((def) => def.key));
    const oneOffNow = Object.entries(values).some(([key, value]) => runKeys.has(key) && hasValue(value));
    const oneOffBefore = (previous?.lines || []).some((line) => runKeys.has(line.code) && Number(line.amountMinor || 0) !== 0);
    if (oneOffNow || oneOffBefore) reasons.push('one_off_line');
    const previousNetMinor = previous ? toMinor(previous.netPay) : null;

    results.push({
      userId: profile.userId,
      employeeName: profile.employeeInfo?.name || profile.employeeInfo?.email || profile.userId,
      employeeId: profile.employeeInfo?.employeeId || '',
      templateId: template._id,
      templateVersion: template.version,
      currency: template.currency,
      paySetupRevision: profile.paySetupRevision || 0,
      payoutHash: payoutHashOf(profile, payoutVersionFor(template.countryCode)),
      payoutHashVersion: payoutVersionFor(template.countryCode),
      inputsHash,
      status: blockers.length > 0 ? 'blocked' : 'ok',
      blockers,
      warnings: [
        ...outcome.warnings.map((issue) => ({ code: issue.code, message: issue.message, ...(issue.component ? { component: issue.component } : {}) })),
        ...(lateRaises.has(profile.userId) ? [{
          code: 'SALARY_CHANGE_NOT_INCLUDED',
          message: `An approved salary change takes effect on ${lateRaises.get(profile.userId).effectiveDate.toISOString().slice(0, 10)} and is not in these figures. Recalculate on or after that date, or update their pay setup.`,
        }] : []),
      ],
      lines: outcome.lines.map(lineFromEngine),
      totalsMinor,
      ytdBeforeMinor: beforeMinor,
      runInputs: values,
      delta: {
        previousRunId: previous?.payrollRunId || null,
        previousPayslipId: previous?._id || null,
        previousNetMinor,
        netDeltaMinor: totalsMinor && previousNetMinor !== null ? totalsMinor.net - previousNetMinor : null,
        reasons,
      },
    });
  }

  // Leavers: on the last locked run of these templates, not on this one.
  const previousRun = await PayrollRun.findOne({
    organizationId, engine: 'templates', status: { $in: LOCKED_RUN_STATUSES },
    'payTemplateRefs.templateId': { $in: templateIds },
    _id: { $ne: run._id },
    'payPeriod.endDate': { $lt: new Date(payPeriod.startDate) },
  }).sort({ 'payPeriod.endDate': -1 }).select('_id').session(session).lean();
  if (previousRun) {
    const candidates = await Payslip.find({
      organizationId, payrollRunId: previousRun._id, userId: { $nin: userIds }, 'templateRef.templateId': { $in: templateIds },
    }).select('_id userId netPay currency employeeSnapshot templateRef').session(session).lean();
    // Review N3: someone still employed and now on a template outside this run
    // moved, they did not leave; their new template's run pays them.
    const stillHere = candidates.length === 0 ? [] : await PayrollProfile.find({
      organizationId, userId: { $in: candidates.map((slip) => slip.userId) }, status: { $in: ACTIVE_PROFILE_STATUSES }, isActive: { $ne: false },
      'payTemplate.templateId': { $exists: true, $nin: templateIds },
    }).select('userId').session(session).lean();
    const moved = new Set(stillHere.map((profile) => profile.userId));
    const leavers = candidates.filter((slip) => !moved.has(slip.userId));
    for (const slip of leavers) {
      results.push({
        userId: slip.userId,
        employeeName: slip.employeeSnapshot?.name || slip.userId,
        employeeId: slip.employeeSnapshot?.employeeId || '',
        templateId: slip.templateRef?.templateId || null,
        templateVersion: slip.templateRef?.version || null,
        currency: slip.currency,
        status: 'leaver',
        blockers: [],
        warnings: [],
        lines: [],
        totalsMinor: null,
        runInputs: {},
        delta: { previousRunId: previousRun._id, previousPayslipId: slip._id, previousNetMinor: toMinor(slip.netPay), netDeltaMinor: -toMinor(slip.netPay), reasons: ['leaver'] },
      });
    }
  }

  const refs = run.payTemplateRefs.map((ref) => {
    const template = templatesById.get(String(ref.templateId));
    return { templateId: template._id, version: template.version, contentHash: template.contentHash, name: template.name, currency: template.currency, countryCode: template.countryCode || null };
  });
  const excludedIds = [...excluded].filter((userId) => known.has(userId));
  return { company, results, refs, excludedIds, ytdBasisHash: ytdBasisHashOf(history), runInputs: cleanedInputs };
}

function summaryOf(results, excludedIds, currency) {
  const excluded = new Set(excludedIds);
  const paid = results.filter((row) => row.status !== 'leaver');
  const included = paid.filter((row) => row.status === 'ok' && !excluded.has(row.userId));
  const sum = (key) => included.reduce((total, row) => total + BigInt(row.totalsMinor?.[key] || 0), 0n);
  const major = (minor) => Number(minorToString(minor));
  const tax = sum('tax');
  const deductions = sum('deductions');
  return {
    totalEmployees: paid.length,
    processedCount: included.length,
    skippedCount: paid.filter((row) => excluded.has(row.userId)).length,
    errorCount: paid.filter((row) => row.status === 'blocked' && !excluded.has(row.userId)).length,
    totalGrossPayroll: major(sum('gross')),
    totalDeductions: major(deductions + tax),
    totalNetPayroll: major(sum('net')),
    totalTaxWithheld: major(tax),
    totalEmployerContributions: major(sum('employerContributions')),
    totalEmployerCost: major(sum('employerCost')),
    currency,
    currencies: [currency],
    hasAggregateTotals: true,
    isMultiCurrency: false,
  };
}

/**
 * POST /:id/calculate { expectedRevision, runInputs?, excludedUserIds? }
 * Saves run inputs (per employee, replacing that employee's values) and the
 * exclusion list, then recalculates every employee. Draft or calculated only.
 */
async function calculateRun(organizationId, runId, body = {}, actor = {}, { deadline = writeDeadline() } = {}) {
  deadline.kind = deadline.kind || 'payRun';
  const expectedRevision = requireRevision(body);
  const inputBody = readRunInputsBody(body);
  const excludedBody = readExcludedBody(body);
  // A salary change due today must be in today's figures. One that cannot be
  // applied shows as a warning on that employee's row.
  await salaryRevisions.applyDue({ organizationId }).catch((error) => console.error('Due salary changes were not checked:', error.message));
  return inTransaction(deadline, 'payRun', async (session, beforeWrite) => {
    const run = await loadRun(organizationId, runId, session);
    assertRevision(run, expectedRevision);
    if (!EDITABLE_STATUSES.includes(run.status)) throw wrongStatus(run);
    const runInputs = new Map((run.runInputs || []).map((entry) => [entry.userId, entry.values || {}]));
    if (inputBody) for (const [userId, values] of Object.entries(inputBody)) runInputs.set(userId, values);
    const excluded = new Set(excludedBody || run.excludedUserIds || []);
    const computed = await computeRun(organizationId, run, { runInputs, excluded }, session);
    const now = new Date();
    const previousInputs = new Map((run.runInputs || []).map((entry) => [entry.userId, entry]));
    const storedInputs = [...computed.runInputs.entries()].map(([userId, values]) => {
      const before = previousInputs.get(userId);
      const same = before && JSON.stringify(sortedObject(before.values)) === JSON.stringify(sortedObject(values));
      return { userId, values, updatedBy: same ? before.updatedBy : actor.userId, updatedAt: same ? before.updatedAt : now };
    });
    const currency = computed.refs[0]?.currency || run.summary?.currency || 'NGN';
    beforeWrite();
    const updated = await transition(run, {
      $set: {
        status: 'calculated',
        payTemplateRefs: computed.refs,
        ...(computed.company ? { employerEntitySnapshot: companySnapshot(computed.company) } : {}),
        templateResults: computed.results,
        runInputs: storedInputs,
        excludedUserIds: computed.excludedIds,
        ytdBasisHash: computed.ytdBasisHash,
        summary: summaryOf(computed.results, computed.excludedIds, currency),
        calculatedAt: now,
        processedBy: actor.userId,
        processedByName: actor.name || '',
      },
      $inc: { calculationRevision: 1 },
    }, session);
    return serializeRun(updated, actor);
  });
}

// ---------------------------------------------------------------------------
// Submit
// ---------------------------------------------------------------------------

function includedRows(run) {
  const excluded = new Set(run.excludedUserIds || []);
  return (run.templateResults || []).filter((row) => row.status !== 'leaver' && !excluded.has(row.userId));
}

/**
 * POST /:id/submit { expectedRevision, comment? }: calculated -> pending_approval.
 * Only when no included employee has a blocking error (exclude them first),
 * and nothing the calculation used has changed since (else recalculate).
 */
async function submitRun(organizationId, runId, body = {}, actor = {}, { deadline = writeDeadline() } = {}) {
  deadline.kind = deadline.kind || 'payRun';
  const expectedRevision = requireRevision(body);
  const comment = readComment(body);
  return inTransaction(deadline, 'payRun', async (session, beforeWrite) => {
    const run = await loadRun(organizationId, runId, session);
    assertRevision(run, expectedRevision);
    if (run.status !== 'calculated') throw wrongStatus(run);
    const rows = includedRows(run);
    const blocked = rows.filter((row) => row.status === 'blocked');
    if (blocked.length > 0) {
      throw new PayRunError(409, 'PAY_RUN_BLOCKED', `${blocked.length} ${blocked.length === 1 ? 'employee has' : 'employees have'} blocking errors. Fix them and recalculate, or exclude them from this run.`, {
        employees: blocked.map((row) => ({ userId: row.userId, name: row.employeeName, blockers: row.blockers })),
      });
    }
    if (rows.length === 0) throw new PayRunError(409, 'PAY_RUN_EMPTY', 'Nobody is included in this run, so there is nothing to submit.');

    // Stale: an input, assignment or template changed after the calculation.
    const profiles = await PayrollProfile.find({ organizationId, userId: { $in: rows.map((row) => row.userId) } })
      .select('userId paySetupRevision payTemplate status bankAccounts employeeInfo').session(session).lean();
    const byUser = new Map(profiles.map((profile) => [profile.userId, profile]));
    const changedPeople = rows.filter((row) => {
      const profile = byUser.get(row.userId);
      return !profile || (profile.paySetupRevision || 0) !== (row.paySetupRevision || 0)
        || String(profile.payTemplate?.templateId) !== String(row.templateId) || !ACTIVE_PROFILE_STATUSES.includes(profile.status)
        || payoutChanged(row, profile);
    });
    const templates = await PayTemplate.find({ _id: { $in: run.payTemplateRefs.map((ref) => ref.templateId) }, organizationId }).select('_id version').session(session).lean();
    const changedTemplates = run.payTemplateRefs.filter((ref) => templates.find((template) => String(template._id) === String(ref.templateId))?.version !== ref.version);
    const history = await historyFor(organizationId, (run.templateResults || []).filter((row) => row.status !== 'leaver').map((row) => row.userId), run.payPeriod, session);
    if (changedPeople.length > 0 || changedTemplates.length > 0 || ytdBasisHashOf(history) !== run.ytdBasisHash) {
      throw new PayRunError(409, 'PAY_RUN_STALE', 'Pay setup, a pay template or earlier payslips changed since this run was calculated. Recalculate it, check the grid, then submit.', {
        employees: changedPeople.map((row) => ({ userId: row.userId, name: row.employeeName })),
        templates: changedTemplates.map((ref) => ({ id: String(ref.templateId), name: ref.name })),
      });
    }

    await assertStillPayable(run, rows, session);

    const policy = await policyService.getPolicy(organizationId, session);
    const submission = (run.submission || 0) + 1;
    beforeWrite();
    const updated = await transition(run, {
      $set: {
        status: 'pending_approval',
        approvalPolicySnapshot: policyService.snapshotOf(policy),
        requiredApprovalLevels: policy.levels.length,
        currentApprovalLevel: 0,
        submission,
        submittedBy: actor.userId,
        submittedByName: actor.name || '',
        submittedAt: new Date(),
        submittedRevision: run.calculationRevision,
      },
      $push: { approvals: { action: 'submitted', actionBy: actor.userId, actionByName: actor.name || '', actionByRole: actor.orgRole || 'hr_manager', comments: comment, level: 0, submission } },
    }, session);
    return serializeRun(updated, actor);
  });
}

// ---------------------------------------------------------------------------
// Approve / reject
// ---------------------------------------------------------------------------

/**
 * At submit and at final approval: nobody in the run was paid for this month
 * elsewhere since the calculation (S3), and months still lock in order (S1).
 */
async function assertStillPayable(run, rows, session) {
  const userIds = rows.map((row) => row.userId);
  const nameOf = new Map(rows.map((row) => [row.userId, row.employeeName]));
  const paid = await samePeriodPayslips(run.organizationId, run, userIds, session);
  if (paid.length > 0) {
    throw new PayRunError(409, 'PAY_RUN_EMPLOYEE_ALREADY_PAID', 'Someone in this run already has a payslip for this month from another run. Reject this run so HR can recalculate it.', {
      employees: [...new Set(paid.map((slip) => slip.userId))].map((userId) => ({ userId, name: nameOf.get(userId) })),
    });
  }
  const order = await periodOrderIssues(run.organizationId, run, rows, session);
  if (order.size > 0) {
    const [first] = order.values();
    throw new PayRunError(409, first.code === 'LATER_PERIOD_LOCKED' ? 'PAY_RUN_LATER_PERIOD_LOCKED' : 'PAY_RUN_EARLIER_PERIOD_OPEN', first.message, {
      employees: [...order.entries()].map(([userId, issue]) => ({ userId, name: nameOf.get(userId), code: issue.code, message: issue.message })),
    });
  }
}

function approvalsOf(run, level) {
  return (run.approvals || []).filter((entry) => entry.action === 'approved' && entry.submission === run.submission && entry.level === level);
}

/**
 * Can `actor` act on the run's current level? { allowed, statusCode, code, message }.
 * `forReject` skips the rules that only stop an approval (separation of
 * duties, approving twice): anyone who can approve this level can send it back.
 */
function decisionFor(run, actor, { forReject = false } = {}) {
  if (run.status !== 'pending_approval') return { allowed: false, statusCode: 409, code: 'PAY_RUN_STATUS', message: STATUS_MESSAGES[run.status] || 'This run is not waiting for approval.' };
  const snapshot = run.approvalPolicySnapshot || { levels: [] };
  const index = run.currentApprovalLevel || 0;
  const level = snapshot.levels[index];
  if (!level) return { allowed: false, statusCode: 409, code: 'PAY_RUN_STATUS', message: 'This run has no approval level waiting.' };
  if (!actor.canApprove) return { allowed: false, statusCode: 403, code: 'PAY_RUN_APPROVER_REQUIRED', message: 'You do not have permission to approve payroll runs.' };
  const roles = new Set(actor.roles || []);
  if (!level.roles.some((role) => roles.has(role))) {
    const names = level.roles.map((role) => policyService.ROLE_LABELS[role] || role).join(' or ');
    return { allowed: false, statusCode: 403, code: 'PAY_RUN_LEVEL_ROLE_REQUIRED', message: `“${level.name}” is approved by ${names}.` };
  }
  if (forReject) return { allowed: true, level, index };
  if (snapshot.requireSeparationOfDuties) {
    if (String(run.submittedBy) === String(actor.userId)) {
      return { allowed: false, statusCode: 403, code: 'PAY_RUN_SEPARATION_OF_DUTIES', message: 'You submitted this run, so someone else must approve it.' };
    }
    const earlier = (run.approvals || []).some((entry) => entry.action === 'approved' && entry.submission === run.submission
      && entry.level <= index && String(entry.actionBy) === String(actor.userId));
    if (earlier) {
      return { allowed: false, statusCode: 403, code: 'PAY_RUN_SEPARATION_OF_DUTIES', message: 'You approved an earlier level of this run, so someone else must approve this one.' };
    }
  }
  if (approvalsOf(run, index + 1).some((entry) => String(entry.actionBy) === String(actor.userId))) {
    return { allowed: false, statusCode: 409, code: 'PAY_RUN_ALREADY_APPROVED', message: 'You already approved this level. It needs another approver.' };
  }
  return { allowed: true, level, index };
}

function refuse(decision, run) {
  return new PayRunError(decision.statusCode, decision.code, decision.message, { currentRevision: run.revision || 0, status: run.status });
}

/**
 * POST /:id/approve { expectedRevision, comment? }. Records this approver on
 * the current level; when the level has its minimum, moves to the next; on
 * the last level locks the run (approved) and writes the payslips.
 */
async function approveRun(organizationId, runId, body = {}, actor = {}, { deadline = writeDeadline() } = {}) {
  deadline.kind = deadline.kind || 'payRun';
  const expectedRevision = requireRevision(body);
  const comment = readComment(body);
  return inTransaction(deadline, 'payRun', async (session, beforeWrite) => {
    const run = await loadRun(organizationId, runId, session);
    assertRevision(run, expectedRevision);
    const decision = decisionFor(run, actor);
    if (!decision.allowed) throw refuse(decision, run);
    const { level, index } = decision;
    const entry = {
      action: 'approved', actionBy: actor.userId, actionByName: actor.name || '', actionByRole: (actor.roles || []).filter((role) => level.roles.includes(role)).join(','),
      comments: comment, level: index + 1, levelName: level.name, submission: run.submission, actionAt: new Date(),
    };
    const count = approvalsOf(run, index + 1).length + 1;
    const levelDone = count >= (level.minimumApprovals || 1);
    const final = levelDone && index + 1 >= run.approvalPolicySnapshot.levels.length;
    if (!final) {
      beforeWrite();
      const updated = await transition(run, {
        $push: { approvals: entry },
        ...(levelDone ? { $set: { currentApprovalLevel: index + 1 } } : {}),
      }, session);
      return serializeRun(updated, actor);
    }
    const locked = await lockRun(run, entry, session, beforeWrite);
    return serializeRun(locked, actor);
  });
}

/** POST /:id/reject { expectedRevision, comment }: back to calculated, at any level. */
async function rejectRun(organizationId, runId, body = {}, actor = {}, { deadline = writeDeadline() } = {}) {
  deadline.kind = deadline.kind || 'payRun';
  const expectedRevision = requireRevision(body);
  const comment = readComment(body, { required: true });
  return inTransaction(deadline, 'payRun', async (session, beforeWrite) => {
    const run = await loadRun(organizationId, runId, session);
    assertRevision(run, expectedRevision);
    const decision = decisionFor(run, actor, { forReject: true });
    if (!decision.allowed) throw refuse(decision, run);
    beforeWrite();
    const updated = await transition(run, {
      $set: { status: 'calculated', currentApprovalLevel: 0 },
      $push: {
        approvals: {
          action: 'rejected', actionBy: actor.userId, actionByName: actor.name || '', actionByRole: (actor.roles || []).filter((role) => decision.level.roles.includes(role)).join(','),
          comments: comment, level: decision.index + 1, levelName: decision.level.name, submission: run.submission, actionAt: new Date(),
        },
      },
    }, session);
    return serializeRun(updated, actor);
  });
}

// ---------------------------------------------------------------------------
// Lock (final approval): payslips with the exact lines and template version
// ---------------------------------------------------------------------------

const EARNING_TYPES = { basic: 'basic', housing: 'hra', transport: 'transport', bonus: 'bonus', arrears: 'arrears', overtime: 'overtime', commission: 'commission' };

function earningType(code) {
  return EARNING_TYPES[code] || 'other';
}

function deductionType(code, kind) {
  if (kind === 'tax') return 'income_tax';
  if (/pension/.test(code)) return 'pension';
  if (/loan/.test(code)) return 'loan_repayment';
  return 'other';
}

function employerType(code) {
  if (/pension/.test(code)) return 'pension_match';
  if (/nsitf|social/.test(code)) return 'social_security';
  if (/itf|training/.test(code)) return 'training_allowance';
  return 'other';
}

/** Deductions the tax component's taxable formula subtracts: shown as pre-tax (spec 4.4). */
function preTaxCodes(snapshot) {
  const codes = new Set();
  for (const component of snapshot?.components || []) {
    if (component.kind !== 'tax' || !component.tax?.taxableFormula) continue;
    try {
      for (const identifier of analyzeFormula(component.tax.taxableFormula).identifiers) codes.add(String(identifier).split('.')[0]);
    } catch (error) { /* validated at save time */ }
  }
  return codes;
}

function major(minor) {
  return Number(minorToString(BigInt(Math.round(Number(minor || 0)))));
}

function payslipFor(run, row, { number, profile, version, entry, runInputKeys }) {
  const pre = preTaxCodes(version.snapshot);
  const lines = row.lines.map((line) => ({
    code: line.code,
    name: line.name,
    kind: line.kind,
    amount: major(line.amountMinor),
    amountMinor: line.amountMinor,
    base: line.baseMinor === null || line.baseMinor === undefined ? null : major(line.baseMinor),
    baseMinor: line.baseMinor ?? null,
    formula: line.formula || null,
    ...(line.taxable !== undefined ? { taxable: line.taxable } : {}),
    showOnPayslip: line.showOnPayslip !== false,
    ...(line.refundOf ? { refundOf: line.refundOf } : {}),
    remittancePayee: line.remittancePayee || null,
    remittanceEmployeeId: line.remittanceEmployeeId || null,
    ...(line.ytdTaxMinor !== undefined && line.ytdTaxMinor !== null ? { ytdTaxableMinor: line.ytdTaxableMinor, ytdTaxMinor: line.ytdTaxMinor } : {}),
  }));
  const totals = row.totalsMinor;
  const earnings = lines.filter((line) => line.kind === 'earning').map((line) => ({
    type: line.refundOf ? 'other' : earningType(line.code),
    name: line.name,
    amount: line.amount,
    taxable: line.taxable !== false,
    isRecurring: !runInputKeys.has(line.code),
    metadata: { code: line.code },
  }));
  const deductions = lines.filter((line) => line.kind === 'deduction' || line.kind === 'tax').map((line) => ({
    type: deductionType(line.code, line.kind),
    name: line.name,
    amount: line.amount,
    isPreTax: line.kind === 'deduction' && pre.has(line.code),
    isRecurring: !runInputKeys.has(line.code),
    metadata: { code: line.code },
  }));
  const employerContributions = lines.filter((line) => line.kind === 'employer_cost').map((line) => ({
    type: employerType(line.code),
    name: line.name,
    amount: line.amount,
    liabilityCode: line.code,
    remittanceAuthority: line.remittancePayee || '',
    metadata: { code: line.code },
  }));
  const taxLine = lines.find((line) => line.kind === 'tax');
  const sumOf = (kind, predicate = () => true) => lines.filter((line) => line.kind === kind && predicate(line)).reduce((total, line) => total + BigInt(line.amountMinor), 0n);
  const before = row.ytdBeforeMinor || {};
  const info = profile?.employeeInfo || {};
  const company = run.employerEntityId ? run.employerEntitySnapshot : null;
  return {
    payslipNumber: `PS-${periodKey(run.payPeriod)}-${String(number).padStart(4, '0')}`,
    payrollRunId: run._id,
    userId: row.userId,
    organizationId: run.organizationId,
    employerEntityId: run.employerEntityId || null,
    ...(company ? {
      employerEntitySnapshot: {
        code: company.code, legalName: company.legalName, countryCode: company.countryCode, jurisdictionCode: company.jurisdictionCode, currency: company.currency,
      },
    } : {}),
    payPeriod: { ...run.payPeriod },
    employeeSnapshot: {
      name: row.employeeName || info.name || row.userId,
      email: info.email || '',
      employeeId: row.employeeId || info.employeeId || '',
      designation: info.designation || '',
      department: info.department || '',
      dateOfJoining: info.dateOfJoining || undefined,
    },
    earnings,
    earningsSummary: {
      basicSalary: major(sumOf('earning', (line) => line.code === 'basic')),
      totalAllowances: major(sumOf('earning', (line) => ['hra', 'transport'].includes(earningType(line.code)))),
      totalBonuses: major(sumOf('earning', (line) => line.code === 'bonus')),
      otherEarnings: major(sumOf('earning', (line) => earningType(line.code) === 'other' || line.refundOf)),
      taxableGrossPay: major(totals.grossTaxable),
      cashGrossPay: major(totals.gross + (totals.refunds || 0)),
      grossPay: major(totals.gross + (totals.refunds || 0)),
    },
    deductions,
    deductionsSummary: {
      taxDeductions: major(totals.tax),
      statutoryDeductions: major(sumOf('deduction', (line) => pre.has(line.code))),
      otherDeductions: major(sumOf('deduction', (line) => !pre.has(line.code))),
      totalDeductions: major(totals.deductions + totals.tax),
    },
    taxBreakdown: {
      grossTaxableIncome: major(totals.grossTaxable),
      deductionsBeforeTax: major(sumOf('deduction', (line) => pre.has(line.code))),
      netTaxableIncome: taxLine?.base ?? 0,
      taxAmount: major(totals.tax),
      taxRate: totals.gross > 0 ? Math.round((totals.tax / totals.gross) * 10000) / 100 : 0,
      calculationMode: 'pay_template',
      method: (version.snapshot?.components || []).find((component) => component.kind === 'tax')?.tax?.method || null,
      yearToDateTax: major((before.tax || 0) + totals.tax),
      details: { templateId: String(row.templateId), version: row.templateVersion },
    },
    employerContributions,
    totalEmployerContributions: major(totals.employerContributions),
    netPay: major(totals.net),
    currency: row.currency || run.summary?.currency || 'NGN',
    ytdSummary: {
      grossEarnings: major((before.gross || 0) + totals.gross + (totals.refunds || 0)),
      totalDeductions: major((before.deductions || 0) + totals.deductions + (before.tax || 0) + totals.tax),
      totalTax: major((before.tax || 0) + totals.tax),
      netPay: major((before.net || 0) + totals.net),
      employerContributions: major((before.employerContributions || 0) + totals.employerContributions),
      periods: (before.periods || 0) + 1,
    },
    status: 'approved',
    approvals: [{ action: 'approved', actionBy: entry.actionBy, actionByName: entry.actionByName, actionAt: entry.actionAt, comments: entry.comments || '' }],
    createdBy: run.submittedBy,
    lastModifiedBy: entry.actionBy,
    templateRef: {
      templateId: row.templateId, version: row.templateVersion, contentHash: version.contentHash, countryCode: bankCountryOf(version.snapshot?.countryCode),
    },
    lines,
    templateInputsHash: row.inputsHash,
  };
}

async function lockRun(run, entry, session, beforeWrite) {
  const { organizationId } = run;
  const refs = run.payTemplateRefs || [];
  // N2: write each template's guard first, so a concurrent hard delete of a
  // template conflicts with this lock; one of them retries and sees the other.
  await touchGuards(organizationId, refs.map((ref) => ref.templateId), session, 'run-lock');
  const versions = refs.length === 0 ? [] : await PayTemplateVersion.find({
    organizationId,
    $or: refs.map((ref) => ({ templateId: ref.templateId, version: ref.version })),
  }).session(session).lean();
  const versionOf = (templateId, version) => versions.find((item) => String(item.templateId) === String(templateId) && item.version === version);
  const missing = refs.filter((ref) => !versionOf(ref.templateId, ref.version));
  if (missing.length > 0) {
    throw new PayRunError(409, 'PAY_TEMPLATE_VERSION_GONE', `The version of “${missing[0].name}” this run was calculated with no longer exists. Reject the run so HR can recalculate it.`);
  }
  const rows = includedRows(run);
  const paidRows = rows.filter((row) => row.status === 'ok');
  if (paidRows.length !== rows.length || paidRows.length === 0) {
    throw new PayRunError(409, 'PAY_RUN_BLOCKED', 'This run has employees with blocking errors. Reject it so HR can fix or exclude them.');
  }
  const history = await historyFor(organizationId, (run.templateResults || []).filter((row) => row.status !== 'leaver').map((row) => row.userId), run.payPeriod, session);
  if (ytdBasisHashOf(history) !== run.ytdBasisHash) {
    throw new PayRunError(409, 'PAY_RUN_YTD_CHANGED', 'Earlier payslips this tax year changed since this run was calculated (another run was approved or retracted), so its tax may be wrong. Reject it so HR can recalculate.', {
      currentRevision: run.revision || 0, status: run.status,
    });
  }
  const profiles = await PayrollProfile.find({ organizationId, userId: { $in: paidRows.map((row) => row.userId) } }).select('userId employeeInfo bankAccounts').session(session).lean();
  const profileOf = new Map(profiles.map((profile) => [profile.userId, profile]));
  const payoutMoved = paidRows.filter((row) => payoutChanged(row, profileOf.get(row.userId)));
  if (payoutMoved.length > 0) {
    throw new PayRunError(409, 'PAY_RUN_STALE', 'A bank account or joining date changed since this run was calculated. Reject it so HR can recalculate.', {
      employees: payoutMoved.map((row) => ({ userId: row.userId, name: row.employeeName })),
      currentRevision: run.revision || 0, status: run.status,
    });
  }
  await assertStillPayable(run, paidRows, session);
  const templateRunKeys = new Map();
  for (const ref of refs) {
    const version = versionOf(ref.templateId, ref.version);
    templateRunKeys.set(String(ref.templateId), new Set((version.snapshot?.inputs || []).filter((def) => def.scope === 'run').map((def) => def.key)));
  }
  // Right before each write, never once for several (reviews S6, D1).
  // Review S2: on a standalone server (no transaction) claim the run first, so
  // a concurrent final approval loses here, before writing any payslip.
  let holder = run;
  const attempt = session ? null : crypto.randomUUID();
  if (!session) {
    beforeWrite();
    holder = await transition(run, { $set: { lockAttempt: attempt } }, null);
  }
  beforeWrite();
  const first = await reserveSequence(`payslip:${organizationId}:${periodKey(run.payPeriod)}`, paidRows.length, session);
  const docs = paidRows.map((row, offset) => payslipFor(run, row, {
    number: first + offset,
    profile: profileOf.get(row.userId),
    version: versionOf(row.templateId, row.templateVersion),
    entry,
    runInputKeys: templateRunKeys.get(String(row.templateId)) || new Set(),
  })).map((doc) => ({ _id: new mongoose.Types.ObjectId(), ...doc })); // ids known up front: a cleanup removes exactly these (review N-C)
  beforeWrite();
  let inserted;
  try {
    inserted = await Payslip.insertMany(docs, { session, ordered: true });
  } catch (error) {
    if (!session) await cleanUpStandalone(holder, docs, attempt, beforeWrite);
    if (error?.code === 11000 && /template_payslip_period_unique/.test(String(error.message))) {
      throw new PayRunError(409, 'PAY_RUN_EMPLOYEE_ALREADY_PAID', 'Someone in this run already has a payslip for this month from another run. Reject this run so HR can recalculate it.');
    }
    throw error;
  }
  const slipOf = new Map(inserted.map((slip) => [slip.userId, slip]));
  const excluded = new Set(run.excludedUserIds || []);
  const employees = (run.templateResults || []).filter((row) => row.status !== 'leaver').map((row) => ({
    userId: row.userId,
    employeeName: row.employeeName,
    currency: row.currency,
    grossPay: row.totalsMinor ? major(row.totalsMinor.gross) : 0,
    deductions: row.totalsMinor ? major(row.totalsMinor.deductions + row.totalsMinor.tax) : 0,
    netPay: row.totalsMinor ? major(row.totalsMinor.net) : 0,
    status: slipOf.has(row.userId) ? 'processed' : 'skipped',
    ...(slipOf.has(row.userId) ? { payslipId: slipOf.get(row.userId)._id } : {}),
    ...(excluded.has(row.userId) ? { errorMessage: 'Excluded from this run' } : {}),
  }));
  beforeWrite();
  try {
    return await transition(holder, {
      $set: {
        status: 'approved',
        approvedAt: entry.actionAt,
        currentApprovalLevel: run.approvalPolicySnapshot.levels.length,
        employees,
      },
      $push: { approvals: entry },
    }, session);
  } catch (error) {
    if (!session) await cleanUpStandalone(holder, docs, attempt, beforeWrite);
    throw error;
  }
}

/**
 * Standalone server only (local development): undo the payslips of a lock that
 * did not complete: exactly the documents this attempt tried to insert, so it
 * never removes payslips another approval wrote (reviews S2, N-C). Not when
 * this attempt's own final transition did reach the server (the driver threw
 * after the write): the run is locked with these payslips (review N5). Only
 * before the deadline, checked again right before the delete: no write
 * after a 503 (review S1).
 *
 * Known gap (review N2, standalone only): a deadline that passes while the
 * payslips are being inserted leaves them with a run still waiting, since
 * nothing may be written after the 503. Retries then answer
 * PAY_RUN_EMPLOYEE_ALREADY_PAID; delete that run's payslips by hand
 * (db.payslips.deleteMany({ payrollRunId })) and approve again. Replica sets
 * are not affected: the insert is in the transaction.
 */
async function cleanUpStandalone(holder, docs, attempt, beforeWrite) {
  try {
    beforeWrite();
    const current = await PayrollRun.findOne({ _id: holder._id }).select('status lockAttempt').lean();
    if (current && LOCKED_RUN_STATUSES.includes(current.status) && current.lockAttempt === attempt) return;
    beforeWrite(); // the read above may have outlasted the deadline (review S1)
    await Payslip.deleteMany({ organizationId: holder.organizationId, _id: { $in: docs.map((doc) => doc._id) } });
  } catch (error) { /* past the deadline: leave it; the run is still waiting and the 503 says so */ }
}

// ---------------------------------------------------------------------------
// Cancel, retract
// ---------------------------------------------------------------------------

/** POST /:id/cancel { expectedRevision, comment? }: a draft or calculated run. */
async function cancelRun(organizationId, runId, body = {}, actor = {}, { deadline = writeDeadline() } = {}) {
  deadline.kind = deadline.kind || 'payRun';
  const expectedRevision = requireRevision(body);
  const comment = readComment(body);
  return inTransaction(deadline, 'payRun', async (session, beforeWrite) => {
    const run = await loadRun(organizationId, runId, session);
    assertRevision(run, expectedRevision);
    if (!EDITABLE_STATUSES.includes(run.status)) throw wrongStatus(run);
    beforeWrite();
    const updated = await transition(run, {
      $set: { status: 'cancelled' },
      $unset: { templatePeriodKeys: '' },
      $push: { approvals: { action: 'cancelled', actionBy: actor.userId, actionByName: actor.name || '', actionByRole: actor.orgRole || 'hr_manager', comments: comment || 'Cancelled', level: 0, submission: run.submission || 0 } },
    }, session);
    return serializeRun(updated, actor);
  });
}

/**
 * POST /:id/retract { comment }: an approved or exported run that is not
 * paid, by an organization owner or admin. Keeps the existing
 * PayrollRetractionService semantics (payslips removed, run cancelled, the
 * revision moved on). Unlike the other writes it has no write deadline, and it
 * needs a replica set: the retraction is one `withTransaction` (review N-h).
 * Corrections then go into the next run's arrears / one-off deduction.
 */
async function retractRun(organizationId, runId, body = {}, actor = {}) {
  const comment = readComment(body, { required: true });
  const run = await loadRun(organizationId, runId, null, { fields: 'engine status revision organizationId bankExports' });
  if (run.status === 'paid') {
    throw new PayRunError(409, 'PAY_RUN_PAID', 'A paid run cannot be retracted. Put corrections in next month’s arrears or one-off deduction.');
  }
  if (!RETRACTABLE_STATUSES.includes(run.status) && run.status !== 'cancelled') throw wrongStatus(run);
  // Phase 5 review S2: once a bank file has left the system the run may be
  // paid already; retracting and re-running would pay twice. The person
  // retracting must say the file was not uploaded, and that is recorded.
  const exportIds = (run.bankExports || []).map((entry) => entry.exportId);
  let recorded = comment;
  if (exportIds.length > 0 && run.status !== 'cancelled') {
    if (body.bankFileNotUploaded !== true) {
      throw new PayRunError(409, 'PAY_RUN_RETRACT_EXPORTED', `A bank file was made for this run (${exportIds.join(', ')}). Retract only if it was not uploaded to the bank; confirm that to go on.`, {
        currentRevision: run.revision || 0, status: run.status, exports: exportIds,
      });
    }
    recorded = `${comment} [Bank file ${exportIds.join(', ')} confirmed not uploaded by ${actor.name || actor.userId}]`;
  }
  const result = await retractionService.retractRun({ runId: run._id, organizationId, adminId: actor.userId, adminName: actor.name || '', comments: recorded, allowTemplateRuns: true, bankExportsSeen: exportIds.length });
  const fresh = await loadRun(organizationId, runId);
  // session.withTransaction does not always hand back the callback's value
  // (MongoDB driver 6): read the outcome from the run's retraction summary.
  return {
    ...serializeRun(fresh, actor),
    retraction: {
      deletedPayslips: Number(result?.deletedPayslips ?? fresh.retractionSummary?.deletedPayslips ?? 0),
      alreadyRetracted: Boolean(result?.alreadyRetracted ?? run.status === 'cancelled'),
    },
  };
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

const DELTA_REASON_LABELS = Object.freeze({
  new_starter: 'New starter',
  leaver: 'Leaver',
  input_changed: 'Input changed',
  one_off_line: 'One-off line',
  template_changed: 'Template changed',
  no_previous_run: 'No earlier run',
});

function serializeLevelState(run, actor) {
  const snapshot = run.approvalPolicySnapshot;
  if (!snapshot) return null;
  const current = run.currentApprovalLevel || 0;
  return {
    name: snapshot.name,
    preset: snapshot.preset,
    requireSeparationOfDuties: snapshot.requireSeparationOfDuties,
    currentLevel: run.status === 'pending_approval' ? current : null,
    levels: snapshot.levels.map((level, index) => ({
      name: level.name,
      roles: level.roles,
      roleLabels: level.roles.map((role) => policyService.ROLE_LABELS[role] || role),
      minimumApprovals: level.minimumApprovals,
      approvals: approvalsOf(run, index + 1).map((entry) => ({ by: entry.actionBy, name: entry.actionByName, at: entry.actionAt, comment: entry.comments || '' })),
      state: run.status === 'approved' || LOCKED_RUN_STATUSES.includes(run.status) || index < current
        ? 'approved' : (run.status === 'pending_approval' && index === current ? 'current' : 'waiting'),
    })),
  };
}

const OUTPUT_STATUSES = Object.freeze(['approved', 'exported', 'paid']);
const PAYABLE_STATUSES = Object.freeze(['approved', 'exported']);

/**
 * Phase 5 (spec 7.5): who may mark a run paid. Run-execute permission
 * (payrollrun:execute, an HR administrator), or an approver of the run's
 * final approval level (the "Payroll finance approver" in "HR reviews,
 * Finance approves").
 */
/** Who may mark this run paid, whatever its status: run-execute, or a role in its final approval level. */
function mayMarkPaid(run, actor) {
  if (!actor.canView) return false;
  if (actor.isHRAdmin && actor.canExecute) return true;
  const levels = run.approvalPolicySnapshot?.levels || [];
  const last = levels[levels.length - 1];
  if (!last || !actor.canApprove) return false;
  const roles = new Set(actor.roles || []);
  return (last.roles || []).some((role) => roles.has(role));
}

function canMarkPaid(run, actor) {
  return PAYABLE_STATUSES.includes(run.status) && mayMarkPaid(run, actor);
}

function actionsFor(run, actor) {
  const approve = run.status === 'pending_approval' ? decisionFor(run, actor) : null;
  const reject = run.status === 'pending_approval' ? decisionFor(run, actor, { forReject: true }) : null;
  const outputs = OUTPUT_STATUSES.includes(run.status);
  return {
    // Phase 5 outputs: finance may download (spec 8), never write pay.
    canDownload: outputs && Boolean(actor.canExport),
    canExportBankFile: PAYABLE_STATUSES.includes(run.status) && Boolean(actor.canExport),
    canMarkPaid: canMarkPaid(run, actor),
    // Delta review S-b: may finish a paid run's payslips (outputs.payslips.unpaid says whether any are left).
    canFinishMarkPaid: run.status === 'paid' && mayMarkPaid(run, actor),
    canEmailPayslips: outputs && Boolean(actor.isHRAdmin),
    canEdit: actor.isHRAdmin && EDITABLE_STATUSES.includes(run.status),
    canSubmit: actor.isHRAdmin && run.status === 'calculated',
    canCancel: actor.isHRAdmin && EDITABLE_STATUSES.includes(run.status),
    canApprove: Boolean(approve?.allowed),
    canReject: Boolean(reject?.allowed),
    approveBlockedReason: approve && !approve.allowed ? approve.message : null,
    canRetract: Boolean(actor.isOrganizationAdmin) && RETRACTABLE_STATUSES.includes(run.status),
  };
}

function serializeSummary(run) {
  const summary = run.summary || {};
  const toMoney = (value) => (value === undefined || value === null ? '0.00' : money(toMinor(value)));
  return {
    currency: summary.currency || run.payTemplateRefs?.[0]?.currency || 'NGN',
    employees: summary.totalEmployees || 0,
    included: summary.processedCount || 0,
    excluded: summary.skippedCount || 0,
    blocked: summary.errorCount || 0,
    gross: toMoney(summary.totalGrossPayroll),
    deductions: toMoney(summary.totalDeductions),
    // Deductions other than tax, in minor units (review N5: no float maths in the page).
    deductionsExTax: money(toMinor(summary.totalDeductions || 0) - toMinor(summary.totalTaxWithheld || 0)),
    tax: toMoney(summary.totalTaxWithheld),
    net: toMoney(summary.totalNetPayroll),
    employerCost: toMoney(summary.totalEmployerCost),
  };
}

function serializeRunHeader(run, actor) {
  return {
    id: String(run._id),
    runNumber: run.runNumber,
    status: run.status,
    revision: run.revision || 0,
    period: {
      type: payPeriods.frequencyOf(run.payPeriod),
      year: run.payPeriod.year,
      month: run.payPeriod.month,
      label: periodLabel(run.payPeriod),
      startDate: run.payPeriod.startDate,
      endDate: run.payPeriod.endDate,
      paymentDate: run.payPeriod.paymentDate,
    },
    company: run.employerEntityId ? {
      id: String(run.employerEntityId), name: run.employerEntitySnapshot?.legalName || '', countryCode: run.employerEntitySnapshot?.countryCode || null,
    } : null,
    templates: (run.payTemplateRefs || []).map((ref) => ({ id: String(ref.templateId), name: ref.name, version: ref.version, currency: ref.currency })),
    totals: serializeSummary(run),
    createdBy: run.createdByName || run.createdBy,
    createdAt: run.createdAt,
    calculatedAt: run.calculatedAt || null,
    submittedBy: run.submittedBy || null,
    submittedByName: run.submittedByName || null,
    submittedAt: run.submittedAt || null,
    approvedAt: run.approvedAt || null,
    exportedAt: run.exportedAt || null,
    payment: run.status === 'paid' ? {
      paidAt: run.paidAt || null,
      paidBy: run.paidBy || null,
      paidByName: run.paidByName || null,
      reference: run.paymentReference || '',
    } : null,
    bankExports: (run.bankExports || []).map((entry) => ({
      exportId: entry.exportId,
      format: entry.format,
      fileType: entry.fileType || null,
      fileSha256: entry.fileSha256,
      rowCount: entry.rowCount,
      total: entry.totalMinor !== undefined && entry.totalMinor !== null ? money(entry.totalMinor) : money(toMinor(entry.total)),
      createdBy: entry.createdBy,
      createdByName: entry.createdByName || '',
      createdAt: entry.createdAt,
    })).reverse(),
    approval: serializeLevelState(run, actor),
    actions: actionsFor(run, actor),
  };
}

function serializeRun(run, actor, { inputDefs = null } = {}) {
  const excluded = new Set(run.excludedUserIds || []);
  // One column per component shown on payslips, in template order.
  const columns = [];
  const seen = new Set();
  const rows = run.templateResults || [];
  for (const row of rows) {
    for (const line of [...(row.lines || [])].sort((left, right) => (left.sortOrder ?? 0) - (right.sortOrder ?? 0))) {
      if (line.showOnPayslip === false || line.kind === 'info' || seen.has(line.code)) continue;
      seen.add(line.code);
      columns.push({ code: line.code, name: line.name, kind: line.kind });
    }
  }
  return {
    ...serializeRunHeader(run, actor),
    columns,
    runInputDefs: inputDefs || [],
    rows: rows.map((row) => ({
      userId: row.userId,
      name: row.employeeName,
      employeeId: row.employeeId || '',
      templateId: row.templateId ? String(row.templateId) : null,
      templateVersion: row.templateVersion ?? null,
      status: row.status,
      excluded: excluded.has(row.userId),
      blockers: row.blockers || [],
      warnings: row.warnings || [],
      amounts: Object.fromEntries((row.lines || []).map((line) => [line.code, money(line.amountMinor)])),
      totals: row.totalsMinor ? {
        gross: money(row.totalsMinor.gross + (row.totalsMinor.refunds || 0)),
        deductions: money(row.totalsMinor.deductions),
        tax: money(row.totalsMinor.tax),
        net: money(row.totalsMinor.net),
        employerCost: money(row.totalsMinor.employerCost),
      } : null,
      runInputs: row.runInputs || {},
      delta: row.delta ? {
        previousNet: money(row.delta.previousNetMinor),
        netChange: money(row.delta.netDeltaMinor),
        reasons: (row.delta.reasons || []).map((reason) => ({ code: reason, label: DELTA_REASON_LABELS[reason] || reason })),
      } : null,
    })),
    history: (run.approvals || []).map((entry) => ({
      action: entry.action,
      by: entry.actionBy,
      name: entry.actionByName || '',
      role: entry.actionByRole || '',
      level: entry.level || 0,
      levelName: entry.levelName || '',
      comment: entry.comments || '',
      at: entry.actionAt,
      submission: entry.submission ?? null,
    })),
  };
}

/** The run inputs each of the run's templates asks for (the grid's toggles). */
async function inputDefsFor(organizationId, templateIds) {
  const templates = await PayTemplate.find({ _id: { $in: templateIds }, organizationId }).select('inputs name').lean();
  return templates.map((template) => ({
    templateId: String(template._id),
    templateName: template.name,
    inputs: runInputDefs(template).map((def) => ({ key: def.key, label: def.label || def.key, type: def.type, required: Boolean(def.required) })),
  }));
}

/** GET /:id: the run with its grid. */
async function getRun(organizationId, runId, actor = {}) {
  const run = await loadRun(organizationId, runId);
  const templateIds = (run.payTemplateRefs || []).map((ref) => ref.templateId);
  const inputDefs = await inputDefsFor(organizationId, templateIds);
  const result = serializeRun(run, actor, { inputDefs });
  // A draft has no figures yet, so say how many people it will pay.
  if (run.status === 'draft') result.assignedEmployees = await PayrollProfile.countDocuments(assignedTo(organizationId, templateIds));
  return result;
}

/** How long the post-write read may take when no write deadline is running (retract). */
const INPUT_DEFS_READ_CAP_MS = 2000;
/** Left over for serialising and sending, so the answer still beats the 503 timer. */
const INPUT_DEFS_ANSWER_MARGIN_MS = 250;

/**
 * QA r1 #2: every write answers with the same run shape as GET, run input
 * definitions included, so the grid keeps its toggles after calculate,
 * recalculate and the approval steps. The read comes after the write has
 * committed and is best effort: a failed or slow read must not turn a saved
 * write into an error or into a 503 "could not be confirmed" (review S-1). So
 * it is raced against what is left of the write deadline (a fixed cap when
 * there is none), and loses quietly: the list stays empty, the next GET fills it.
 */
function answeringWithInputDefs(write) {
  return async function withInputDefs(organizationId, ...rest) {
    const result = await write(organizationId, ...rest);
    if (!result || !Array.isArray(result.runInputDefs) || !Array.isArray(result.templates)) return result;
    const options = rest[rest.length - 1];
    const deadline = options && typeof options === 'object' ? options.deadline : null;
    const budget = deadline ? deadline.remaining() - INPUT_DEFS_ANSWER_MARGIN_MS : INPUT_DEFS_READ_CAP_MS;
    if (budget <= 0) return result;
    let timer = null;
    try {
      const inputDefs = await Promise.race([
        inputDefsFor(organizationId, result.templates.map((template) => template.id)),
        new Promise((resolve) => { timer = setTimeout(() => resolve(null), budget); }),
      ]);
      return inputDefs ? { ...result, runInputDefs: inputDefs } : result;
    } catch (error) {
      return result;
    } finally {
      clearTimeout(timer);
    }
  };
}

/**
 * GET /: pay template runs, newest first. `awaitingYou` marks the runs whose
 * current approval level this actor can approve (the approvals queue).
 */
async function listRuns(organizationId, actor = {}, { status = null, limit = 50, scope = null } = {}) {
  const query = { organizationId, engine: 'templates', ...(scope ? scope.runs : {}) };
  if (status) query.status = { $in: String(status).split(',').map((item) => item.trim()).filter(Boolean) };
  const size = Math.min(Math.max(Number.parseInt(limit, 10) || 50, 1), 200);
  const runs = await PayrollRun.find(query)
    .select('-templateResults -runInputs -employees')
    .sort({ 'payPeriod.year': -1, 'payPeriod.month': -1, 'payPeriod.endDate': -1, createdAt: -1 })
    .limit(size)
    .lean();
  return runs.map((run) => {
    const header = serializeRunHeader(run, actor);
    return { ...header, awaitingYou: header.actions.canApprove };
  });
}

module.exports = {
  createRun: answeringWithInputDefs(createRun),
  calculateRun: answeringWithInputDefs(calculateRun),
  submitRun: answeringWithInputDefs(submitRun),
  approveRun: answeringWithInputDefs(approveRun),
  rejectRun: answeringWithInputDefs(rejectRun),
  cancelRun: answeringWithInputDefs(cancelRun),
  retractRun: answeringWithInputDefs(retractRun),
  getRun,
  listRuns,
  PayRunError,
  _internal: {
    // Phase 5 (PayRunOutputService) shares the run contract.
    loadRun, transition, wrongStatus, assertRevision, requireRevision, serializeRun, payoutHashOf, payoutChanged, PAYOUT_HASH_VERSION, money, toMinor, sha256, mayMarkPaid,
    canMarkPaid, OUTPUT_STATUSES, PAYABLE_STATUSES, periodLabel, invalid,
    INPUT_DEFS_ANSWER_MARGIN_MS, decisionFor, computeRun, ytdFrom, payslipFor, summaryOf, readPeriod, preTaxCodes, DELTA_REASON_LABELS, readBefore },
};

'use strict';

/**
 * Outputs of an approved pay template run (SS-16 phase 5, spec 7.2-7.5):
 *
 * - bank upload file (CSV/XLSX, standard_ng or the Kuda placeholder): a
 *   write. Every export is logged on the run (bankExports) with the file's
 *   SHA-256, and the first one moves the run approved -> exported;
 * - remittance schedules, payroll register, payslips ZIP: reads;
 * - mark paid: a write. Run and payslips become paid; a paid run is read-only;
 * - payslip email: one claim per payslip, the mail API's idempotency key, so a
 *   double click or two senders never send twice.
 *
 * Writes follow the phase 2-4 contract (PaySetupService.inTransaction): one
 * deadline per request, beforeWrite() right before each write, conditional
 * transitions on { status, revision }, and nothing awaited without a bound
 * after the commit (the file bytes are built before the write, review S-1).
 * Every read is scoped to the caller's organization: another organization's
 * run is a 404, never a file.
 */

const crypto = require('crypto');
const PayrollRun = require('../models/PayrollRun');
const Payslip = require('../models/Payslip');
const PayrollProfile = require('../models/PayrollProfile');
const PayTemplateVersion = require('../models/PayTemplateVersion');
const PayrollOutputSettings = require('../models/PayrollOutputSettings');
const payRunService = require('./PayRunService');
const paySetupService = require('./PaySetupService');
const outputs = require('./payRunOutputs');
const { ZipWriter, downloadName, CONTENT_TYPES } = require('./payOutputFiles');
const { createPayslipPdf } = require('./payslipPdfService');
const { pdfViewOf, pdfBuffer } = require('./payslipView');
const mailClient = require('./mailClient');

const { PayRunError } = payRunService;
const {
  loadRun, transition, wrongStatus, assertRevision, requireRevision, serializeRun, payoutChanged, money, sha256,
  mayMarkPaid, OUTPUT_STATUSES, PAYABLE_STATUSES, invalid,
} = payRunService._internal;
const { inTransaction, writeDeadline } = paySetupService._internal;

const { periodKey } = require('./payPeriods');
/** The country of a run's templates; older runs did not record it and are Nigerian. */
const countryOf = (run) => run.payTemplateRefs?.[0]?.countryCode || outputs.HOME_COUNTRY;

const MAX_REFERENCE = 100;
const SLIP_STATUSES = Object.freeze(['approved', 'exported', 'processing', 'paid']);

// ---------------------------------------------------------------------------
// Settings (narration prefix, default bank layout)
// ---------------------------------------------------------------------------

function serializeSettings(doc, countryCode = outputs.HOME_COUNTRY) {
  const international = outputs.bankCountryOf(countryCode) !== outputs.HOME_COUNTRY;
  return {
    bankNarrationPrefix: doc?.bankNarrationPrefix || outputs.DEFAULT_NARRATION_PREFIX,
    // A stored default that is not (or no longer) verified falls back to the standard layout (review B1).
    // Outside Nigeria there is one layout, whatever the saved (Nigerian) default is.
    defaultBankFormat: international ? outputs.INTERNATIONAL_BANK_FORMAT : outputs.BANK_FORMATS[doc?.defaultBankFormat]?.verified ? doc.defaultBankFormat : outputs.DEFAULT_BANK_FORMAT,
    revision: doc?.revision || 0,
    narrationExample: outputs.narrationFor({ year: 2026, month: 1 }, doc?.bankNarrationPrefix),
    narrationPrefixMax: outputs.NARRATION_PREFIX_MAX,
    formats: outputs.bankFormatsFor(countryCode).map((format) => ({
      key: format.key, label: format.label, verified: format.verified, columns: format.columns.map((column) => column.header), note: format.note || null,
    })),
    updatedAt: doc?.updatedAt || null,
  };
}

async function getSettings(organizationId, session = null, countryCode = outputs.HOME_COUNTRY) {
  const doc = await PayrollOutputSettings.findOne({ organizationId }).session(session).lean();
  return serializeSettings(doc, countryCode);
}

/** PUT /output-settings { bankNarrationPrefix?, defaultBankFormat?, expectedRevision }: owner or admin. */
async function saveSettings(organizationId, body = {}, actor = {}, { deadline = writeDeadline() } = {}) {
  deadline.kind = deadline.kind || 'payRun';
  const expectedRevision = requireRevision(body);
  const errors = [];
  const set = {};
  if (body.bankNarrationPrefix !== undefined) {
    if (!outputs.validNarrationPrefix(body.bankNarrationPrefix)) {
      errors.push({ path: 'bankNarrationPrefix', field: 'bankNarrationPrefix', code: 'INVALID', message: `Use 1 to ${outputs.NARRATION_PREFIX_MAX} characters, starting with a letter: letters, digits, spaces and & . / ( ) -.` });
    } else set.bankNarrationPrefix = body.bankNarrationPrefix.trim();
  }
  if (body.defaultBankFormat !== undefined) {
    const chosen = outputs.bankFormatsFor(outputs.HOME_COUNTRY).find((format) => format.key === body.defaultBankFormat);
    if (!chosen) errors.push({ path: 'defaultBankFormat', field: 'defaultBankFormat', code: 'INVALID', message: 'Choose a bank file layout.' });
    // Review B1: a layout not yet checked against the bank's template cannot be the default.
    else if (!chosen.verified) errors.push({ path: 'defaultBankFormat', field: 'defaultBankFormat', code: 'FORMAT_UNVERIFIED', message: `${chosen.label} is pending verification against the bank’s own template, so it cannot be the default yet.` });
    else set.defaultBankFormat = body.defaultBankFormat;
  }
  if (errors.length > 0) throw invalid(errors);
  return inTransaction(deadline, 'payRun', async (session, beforeWrite) => {
    const current = await PayrollOutputSettings.findOne({ organizationId }).session(session).lean();
    if ((current?.revision || 0) !== expectedRevision) {
      throw new PayRunError(409, 'PAY_RUN_SETTINGS_CONFLICT', 'These settings were changed by someone else. Reload and try again.', { currentRevision: current?.revision || 0 });
    }
    beforeWrite();
    let saved;
    try {
      saved = await PayrollOutputSettings.findOneAndUpdate(
        current ? { organizationId, revision: current.revision } : { organizationId },
        { $set: { ...set, updatedBy: actor.userId }, $inc: { revision: 1 } },
        { new: true, upsert: !current, session, setDefaultsOnInsert: true },
      ).lean();
    } catch (error) {
      if (error?.code === 11000) throw new PayRunError(409, 'PAY_RUN_SETTINGS_CONFLICT', 'These settings were changed by someone else. Reload and try again.');
      throw error;
    }
    if (!saved) throw new PayRunError(409, 'PAY_RUN_SETTINGS_CONFLICT', 'These settings were changed by someone else. Reload and try again.');
    return serializeSettings(saved);
  });
}

// ---------------------------------------------------------------------------
// Reading what a run produces
// ---------------------------------------------------------------------------

function assertOutputs(run) {
  if (!OUTPUT_STATUSES.includes(run.status)) {
    throw new PayRunError(409, 'PAY_RUN_NOT_APPROVED', 'Files are ready once the run is approved.', { currentRevision: run.revision || 0, status: run.status });
  }
}

async function runPayslips(run, session = null) {
  return Payslip.find({ organizationId: run.organizationId, payrollRunId: run._id, status: { $in: SLIP_STATUSES } })
    .sort({ 'employeeSnapshot.name': 1, userId: 1 }).session(session).lean();
}

async function profilesOf(organizationId, userIds, session = null) {
  if (userIds.length === 0) return new Map();
  const profiles = await PayrollProfile.find({ organizationId, userId: { $in: userIds } })
    .select('userId employeeInfo bankAccounts').session(session).lean();
  return new Map(profiles.map((profile) => [profile.userId, profile]));
}

/**
 * The bank file rows plus every reason it cannot be exported:
 * - no approved account, not 10 digits, or a bank without a CBN code;
 * - the approved account (or joining date) changed after the run was
 *   calculated: the approvers approved paying another account, so HR must
 *   retract and recalculate (the phase 4 payout hash).
 */
async function bankPlan(run, session = null) {
  // One after the other: a transaction session takes one operation at a time (review N2).
  const payslips = await runPayslips(run, session);
  const countryCode = countryOf(run);
  const settings = await getSettings(run.organizationId, session, countryCode);
  const profileOf = await profilesOf(run.organizationId, payslips.map((slip) => slip.userId), session);
  const plan = outputs.bankFileRows({ payslips, profileOf, payPeriod: run.payPeriod, narrationPrefix: settings.bankNarrationPrefix, countryCode });
  const rowOf = new Map((run.templateResults || []).map((row) => [row.userId, row]));
  const blocked = new Set(plan.problems.map((problem) => problem.userId));
  // Paid by file or another way: either way the approvers approved paying
  // the account they saw (review B2, N5).
  for (const row of [...plan.rows, ...plan.manual]) {
    const result = rowOf.get(row.userId);
    if (result?.payoutHash && payoutChanged(result, profileOf.get(row.userId)) && !blocked.has(row.userId)) {
      plan.problems.push({
        userId: row.userId,
        name: row.beneficiaryName || row.name,
        code: 'ACCOUNT_CHANGED_SINCE_APPROVAL',
        message: 'The approved bank account changed after this run was calculated. Retract the run and recalculate it, so approvers see the new account.',
      });
    }
  }
  return { ...plan, payslips, settings };
}

/** The pinned template versions' remitted component codes. */
async function remittedCodesOf(run, session = null) {
  const refs = run.payTemplateRefs || [];
  if (refs.length === 0) return new Set();
  const versions = await PayTemplateVersion.find({ organizationId: run.organizationId, $or: refs.map((ref) => ({ templateId: ref.templateId, version: ref.version })) })
    .select('snapshot.components.code snapshot.components.remittance').session(session).lean();
  const codes = new Set();
  for (const version of versions) {
    for (const component of version.snapshot?.components || []) if (component.remittance?.payee) codes.add(component.code);
  }
  return codes;
}

async function schedulesOf(run, payslips) {
  const remittedCodes = await remittedCodesOf(run);
  const schedules = outputs.remittanceSchedules({ payslips, payPeriod: run.payPeriod, remittedCodes });
  const taxMinor = payslips.reduce((sum, slip) => sum + (slip.lines || []).filter((line) => line.kind === 'tax').reduce((total, line) => total + outputs.lineMinor(line), 0), 0);
  const runTaxMinor = run.summary?.totalTaxWithheld === undefined ? null : outputs.toMinor(run.summary.totalTaxWithheld);
  // The rows the payslips were locked from: included and not blocked (approval refuses blocked rows).
  const excluded = new Set(run.excludedUserIds || []);
  const runRows = (run.templateResults || []).filter((row) => !excluded.has(row.userId) && row.status !== 'blocked');
  const reconciliation = outputs.reconcile(schedules, payslips, runTaxMinor, runRows);
  reconciliation.payslipTax = outputs.minorText(taxMinor);
  return { schedules, reconciliation };
}

function emailCounts(payslips) {
  const counts = { total: payslips.length, sent: 0, sending: 0, failed: 0, noEmail: 0, notSent: 0 };
  for (const slip of payslips) {
    const status = slip.emailDelivery?.status;
    if (status === 'sent') counts.sent += 1;
    else if (status === 'sending') counts.sending += 1;
    else if (status === 'failed') counts.failed += 1;
    else if (status === 'no_email') counts.noEmail += 1;
    else counts.notSent += 1;
  }
  return counts;
}

/** GET /:id/outputs: what the run detail page needs to offer the downloads. */
async function getOutputs(organizationId, runId, actor = {}) {
  const run = await loadRun(organizationId, runId);
  assertOutputs(run);
  const plan = await bankPlan(run);
  const { schedules, reconciliation } = await schedulesOf(run, plan.payslips);
  return {
    runId: String(run._id),
    status: run.status,
    revision: run.revision || 0,
    settings: plan.settings,
    bankFile: {
      rowCount: plan.rows.length,
      total: outputs.minorText(plan.totalMinor),
      narration: plan.narration,
      problems: plan.problems,
      skipped: plan.skipped,
      manual: plan.manual.map(({ userId, name, code, message, amount }) => ({ userId, name, code, message, amount })),
      manualTotal: outputs.minorText(plan.manualMinor),
      ready: plan.problems.length === 0 && plan.rows.length > 0,
      lastExport: exportSummary((run.bankExports || [])[(run.bankExports || []).length - 1]),
    },
    remittance: {
      payees: schedules.payees.map((group) => ({ payee: group.payee, unassigned: group.unassigned, rowCount: group.rowCount, total: group.total, components: group.components.map(({ code, total }) => ({ code, total })) })),
      components: schedules.components.map(({ code, name, kind, total }) => ({ code, name, kind, total })),
      total: outputs.minorText(schedules.totalMinor),
      reconciliation,
    },
    payslips: {
      count: plan.payslips.length,
      // Delta review S-b: a paid run whose payslips were not all moved (a
      // standalone deadline between the two writes) shows how many are left,
      // and the page offers "Finish marking paid" (the idempotent repair).
      unpaid: run.status === 'paid' ? plan.payslips.filter((slip) => slip.status !== 'paid').length : 0,
      email: emailCounts(plan.payslips),
      mailConfigured: mailClient.isConfigured(),
    },
    exports: serializeRun(run, actor).bankExports,
  };
}

function fileStem(run) {
  return `${run.runNumber}-${periodKey(run.payPeriod)}`;
}

function readFileType(value) {
  const type = typeof value === 'string' ? value.trim().toLowerCase() : 'csv';
  if (!outputs.FILE_TYPES.includes(type)) {
    throw invalid([{ path: 'fileType', field: 'fileType', code: 'INVALID', message: 'Choose CSV or XLSX.' }]);
  }
  return type;
}

/** GET /:id/remittance?fileType=&payee=: one payee's schedule, or all of them with the summary. */
async function remittanceFile(organizationId, runId, query = {}) {
  const run = await loadRun(organizationId, runId);
  assertOutputs(run);
  const fileType = readFileType(query.fileType || 'csv');
  const payee = typeof query.payee === 'string' && query.payee.trim() ? query.payee.trim() : null;
  const payslips = await runPayslips(run);
  const { schedules } = await schedulesOf(run, payslips);
  const built = await outputs.remittanceBytes(schedules, { fileType, payee, baseName: `remittance-${fileStem(run)}`, created: run.approvedAt || undefined });
  if (!built) throw new PayRunError(404, 'PAY_RUN_PAYEE_NOT_FOUND', 'This run has no remittance for that payee.');
  return {
    bytes: built.bytes,
    contentType: CONTENT_TYPES[built.extension],
    fileName: downloadName(`remittance-${fileStem(run)}${payee ? `-${payee}` : ''}.${built.extension}`),
  };
}

/** GET /:id/register?fileType=: every payslip, one column per line. */
async function registerFile(organizationId, runId, query = {}) {
  const run = await loadRun(organizationId, runId);
  assertOutputs(run);
  const fileType = readFileType(query.fileType || 'csv');
  const payslips = await runPayslips(run);
  const bytes = await outputs.registerBytes(payslips, { fileType, created: run.approvedAt || undefined });
  return { bytes, contentType: CONTENT_TYPES[fileType], fileName: downloadName(`payroll-register-${fileStem(run)}.${fileType}`) };
}

/** GET /:id/payslips.zip: every payslip PDF of the run, as the employee sees it. */
/**
 * The run's payslip PDFs as one ZIP, streamed (review N6): checks and reads
 * happen first (an error is still a normal JSON answer); then `write(out)`
 * renders one PDF at a time and writes it, so memory holds one PDF and the
 * ZIP's small directory, not every payslip of the run.
 */
async function payslipsZip(organizationId, runId, { organization = {} } = {}) {
  const run = await loadRun(organizationId, runId);
  assertOutputs(run);
  const payslips = await runPayslips(run);
  return {
    contentType: CONTENT_TYPES.zip,
    fileName: downloadName(`payslips-${fileStem(run)}.zip`),
    async write(out) {
      const writer = new ZipWriter({ date: run.approvedAt || new Date() });
      for (const slip of payslips) {
        const data = await pdfBuffer(createPayslipPdf({ payslip: pdfViewOf(slip), organization }));
        await out(writer.add(`${slip.payslipNumber || slip._id}-${slip.employeeSnapshot?.name || slip.userId}.pdf`, data));
      }
      await out(writer.end());
    },
  };
}

// ---------------------------------------------------------------------------
// Bank file export (a write)
// ---------------------------------------------------------------------------

function readFormat(value, fallback, countryCode) {
  const format = typeof value === 'string' && value.trim() ? value.trim() : fallback;
  if (!outputs.bankFormatsFor(countryCode).some((item) => item.key === format)) {
    throw invalid([{ path: 'format', field: 'format', code: 'INVALID', message: 'Choose a bank file layout.' }]);
  }
  return format;
}

/** The last export, as the re-export warning names it. */
function exportSummary(entry) {
  if (!entry) return null;
  return {
    exportId: entry.exportId,
    createdAt: entry.createdAt,
    createdByName: entry.createdByName || entry.createdBy || '',
    rowCount: entry.rowCount,
    total: outputs.minorText(entry.totalMinor ?? Math.round(Number(entry.total || 0) * 100)),
  };
}

/**
 * POST /:id/bank-file { format?, fileType, expectedRevision, confirmReexport?,
 * acknowledgeManualPayments? }: the file, and a log entry on the run.
 * Approved or exported runs only (a paid run is read-only). Refused:
 * - with the employees named, when anyone included lacks a valid approved
 *   account, or their account changed since approval;
 * - in a layout that is not verified against the bank's own template (review
 *   B1: the Kuda placeholder stays unusable until the user's template and
 *   test upload are in);
 * - a second file for the run, unless confirmReexport is true (review S2:
 *   uploading both pays everyone twice), with the earlier export named;
 * - when some payments cannot be in the file (bank without a CBN code),
 *   unless acknowledgeManualPayments is true (review N5).
 * The revision makes a double click or two people exporting at once safe:
 * one export is logged, the other is told to reload.
 */
async function exportBankFile(organizationId, runId, body = {}, actor = {}, { deadline = writeDeadline() } = {}) {
  deadline.kind = deadline.kind || 'payRun';
  const expectedRevision = requireRevision(body);
  const fileType = readFileType(body.fileType || 'csv');
  return inTransaction(deadline, 'payRun', async (session, beforeWrite) => {
    const run = await loadRun(organizationId, runId, session);
    assertRevision(run, expectedRevision);
    const where = { currentRevision: run.revision || 0, status: run.status };
    if (run.status === 'paid') throw new PayRunError(409, 'PAY_RUN_PAID', 'This run is paid, so it is read-only. Download the files you need from the export log.', where);
    if (!PAYABLE_STATUSES.includes(run.status)) throw wrongStatus(run);
    const plan = await bankPlan(run, session);
    const format = readFormat(body.format, plan.settings.defaultBankFormat, countryOf(run));
    if (!outputs.BANK_FORMATS[format].verified) {
      throw new PayRunError(409, 'PAY_RUN_FORMAT_UNVERIFIED', `The ${outputs.BANK_FORMATS[format].label} layout has not been checked against the bank’s own template yet, so it cannot be used. Use the Standard layout.`, { ...where, format });
    }
    if (plan.problems.length > 0) {
      throw new PayRunError(409, 'PAY_RUN_BANK_ACCOUNTS', `${plan.problems.length} ${plan.problems.length === 1 ? 'employee needs' : 'employees need'} a valid approved bank account before the bank file can be made.`, {
        ...where, employees: plan.problems,
      });
    }
    if (plan.rows.length === 0) throw new PayRunError(409, 'PAY_RUN_NOTHING_TO_PAY', 'Nobody in this run can be paid by bank file (no net pay, or no bank with a CBN code).', where);
    const previous = (run.bankExports || [])[(run.bankExports || []).length - 1];
    if (previous && body.confirmReexport !== true) {
      throw new PayRunError(409, 'PAY_RUN_REEXPORT_CONFIRM', `A bank file was already made for this run (${previous.exportId}). If it was uploaded, uploading another pays everyone twice. Confirm that the earlier file was not uploaded, or will not be.`, {
        ...where, lastExport: exportSummary(previous),
      });
    }
    if (plan.manual.length > 0 && body.acknowledgeManualPayments !== true) {
      throw new PayRunError(409, 'PAY_RUN_MANUAL_PAYMENTS', `${plan.manual.length} ${plan.manual.length === 1 ? 'payment is' : 'payments are'} not in the bank file because the bank has no CBN code. Confirm you will pay ${plan.manual.length === 1 ? 'it' : 'them'} another way.`, {
        ...where, employees: plan.manual.map(({ userId, name, code, message, amount }) => ({ userId, name, code, message, amount })),
      });
    }
    // The bytes before the write: nothing slow is left once it commits (review S-1).
    const created = run.approvedAt ? new Date(run.approvedAt) : new Date();
    const bytes = await outputs.bankFileBytes(plan.rows, { format, fileType, created });
    const now = new Date();
    const entry = {
      exportId: `${run.runNumber}-B${String((run.bankExports || []).length + 1).padStart(2, '0')}`,
      format,
      fileType,
      fileSha256: crypto.createHash('sha256').update(bytes).digest('hex'),
      rowCount: plan.rows.length,
      total: Number(outputs.minorText(plan.totalMinor)),
      totalMinor: plan.totalMinor,
      createdBy: actor.userId,
      createdByName: actor.name || '',
      createdAt: now,
      reexportConfirmed: Boolean(previous),
      manualCount: plan.manual.length,
      manualTotalMinor: plan.manualMinor,
      manualUserIds: plan.manual.map((item) => item.userId),
      payees: plan.rows.map((row) => ({ userId: row.userId, bankCode: row.bankCode, bankName: row.bankName, accountLast4: row.accountNumber.slice(-4), amountMinor: row.amountMinor })),
    };
    const note = [
      `Bank file ${entry.exportId} (${format}, ${fileType}): ${entry.rowCount} payments, ${outputs.minorText(entry.totalMinor)}`,
      previous ? `re-export confirmed after ${previous.exportId}` : '',
      plan.manual.length ? `${plan.manual.length} paid another way (no CBN code)` : '',
    ].filter(Boolean).join('; ');
    beforeWrite();
    const updated = await transition(run, {
      $push: {
        bankExports: entry,
        // Review N9: every export is in the run's history, with who and what.
        approvals: { action: 'exported', actionBy: actor.userId, actionByName: actor.name || '', actionByRole: (actor.roles || []).join(','), comments: note, level: 0, submission: run.submission || 0, actionAt: now },
      },
      $set: { status: 'exported', ...(run.exportedAt ? {} : { exportedAt: now }) },
    }, session);
    return {
      run: serializeRun(updated, actor),
      entry,
      bytes,
      contentType: CONTENT_TYPES[fileType],
      fileName: downloadName(`bank-${format}-${fileStem(run)}-${entry.exportId}.${fileType}`),
    };
  });
}

// ---------------------------------------------------------------------------
// Mark paid (a write)
// ---------------------------------------------------------------------------

/** The payroll's calendar day, YYYY-MM-DD, in Africa/Lagos (UTC+1, no daylight saving). */
const PAYROLL_TIME_ZONE = 'Africa/Lagos';
function payrollToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: PAYROLL_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

function readPaidAt(body, run, now = new Date()) {
  const raw = typeof body?.paidAt === 'string' ? body.paidAt.trim() : '';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T00:00:00.000Z`) : null;
  const errors = [];
  if (!date || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== raw) {
    errors.push({ path: 'paidAt', field: 'paidAt', code: 'INVALID', message: 'Enter the date the bank paid, as YYYY-MM-DD.' });
  } else {
    // Review N3, delta review N-d: "today" is today in Lagos (where these
    // runs are paid; the page offers the same date). Not UTC, which runs an
    // hour behind and would refuse today just after midnight; not "today
    // anywhere", which accepts tomorrow from 11:00 in Lagos.
    const latestToday = payrollToday(now);
    if (raw > latestToday) errors.push({ path: 'paidAt', field: 'paidAt', code: 'IN_FUTURE', message: 'The paid date cannot be in the future.' });
    if (run?.payPeriod?.startDate && date < new Date(run.payPeriod.startDate)) {
      errors.push({ path: 'paidAt', field: 'paidAt', code: 'BEFORE_PERIOD', message: 'The paid date cannot be before the pay period starts.' });
    }
  }
  return { date, errors };
}

function readReference(body) {
  const reference = typeof body?.paymentReference === 'string' ? body.paymentReference.trim() : '';
  if (reference.length > MAX_REFERENCE) {
    return { reference, error: { path: 'paymentReference', field: 'paymentReference', code: 'TOO_LONG', message: `Keep the bank reference to ${MAX_REFERENCE} characters or fewer.` } };
  }
  if (reference && !/^[A-Za-z0-9][A-Za-z0-9 ._:/#-]*$/.test(reference)) {
    return { reference, error: { path: 'paymentReference', field: 'paymentReference', code: 'INVALID', message: 'Use letters, digits, spaces and . _ : / # - in the bank reference.' } };
  }
  return { reference, error: null };
}

/**
 * POST /:id/mark-paid { expectedRevision, paidAt, paymentReference? }: an
 * approved or exported run, by a user with run-execute permission or an
 * approver of the run's final level. The run, its included employees and
 * its payslips become paid; from then on every run write refuses.
 */
async function markPaid(organizationId, runId, body = {}, actor = {}, { deadline = writeDeadline() } = {}) {
  deadline.kind = deadline.kind || 'payRun';
  const expectedRevision = requireRevision(body);
  const { reference, error: referenceError } = readReference(body);
  return inTransaction(deadline, 'payRun', async (session, beforeWrite) => {
    const run = await loadRun(organizationId, runId, session);
    if (!mayMarkPaid(run, actor)) {
      throw new PayRunError(403, 'PAY_RUN_MARK_PAID_REQUIRED', 'Marking a run paid needs payroll run permission, or the run’s final approval level.', { currentRevision: run.revision || 0, status: run.status });
    }
    if (run.status === 'paid') {
      // Review S1: already paid (a retry after a lost answer, or a deadline
      // that passed between the run and its payslips on a standalone
      // server). Finish the payslips with the run's own paid date and
      // reference, and answer as a success: marking paid is idempotent.
      beforeWrite();
      await Payslip.updateMany(
        { organizationId, payrollRunId: run._id, status: { $in: ['approved', 'exported', 'processing'] } },
        { $set: { status: 'paid', 'paymentDetails.method': 'bank_transfer', 'paymentDetails.paymentDate': run.paidAt, 'paymentDetails.bankReference': run.paymentReference || '', lastModifiedBy: actor.userId } },
        { session },
      );
      return { ...serializeRun(run, actor), alreadyPaid: true };
    }
    assertRevision(run, expectedRevision);
    if (!PAYABLE_STATUSES.includes(run.status)) throw wrongStatus(run);
    const { date, errors } = readPaidAt(body, run);
    if (referenceError) errors.push(referenceError);
    if (errors.length > 0) throw invalid(errors);
    const employees = (run.employees || []).map((row) => (row.status === 'processed' ? { ...row, status: 'paid' } : row));
    // The run first: on a standalone server (no transaction) the conditional
    // transition is the claim, so a second marker loses before touching payslips.
    beforeWrite();
    const updated = await transition(run, {
      $set: { status: 'paid', paidAt: date, paidBy: actor.userId, paidByName: actor.name || '', paymentReference: reference, employees },
      $push: { approvals: { action: 'paid', actionBy: actor.userId, actionByName: actor.name || '', actionByRole: (actor.roles || []).join(','), comments: `Marked paid${reference ? ` (${reference})` : ''}`, level: 0, submission: run.submission || 0, actionAt: new Date() } },
    }, session);
    beforeWrite();
    await Payslip.updateMany(
      { organizationId, payrollRunId: run._id, status: { $in: ['approved', 'exported', 'processing'] } },
      { $set: { status: 'paid', 'paymentDetails.method': 'bank_transfer', 'paymentDetails.paymentDate': date, 'paymentDetails.bankReference': reference, lastModifiedBy: actor.userId } },
      { session },
    );
    return serializeRun(updated, actor);
  });
}

// ---------------------------------------------------------------------------
// Payslip email (writes the delivery log; sends through the mail client)
// ---------------------------------------------------------------------------

/** A stale claim (the sender died) may be taken again after this long. */
const EMAIL_CLAIM_STALE_MS = 2 * 60 * 1000;
/** Keep this much of the write deadline for answering. */
const EMAIL_ANSWER_MARGIN_MS = 250;
const MAX_EMAILS_PER_CALL = 50;

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

/**
 * The payslip email: a link to My payslips, no amounts (review N12). Email is
 * often forwarded, synced to phones and kept by mail providers; the pay
 * itself stays behind the employee's sign-in.
 */
function payslipEmail(slip, payrollUrl) {
  const name = slip.employeeSnapshot?.name || 'there';
  const period = outputs.periodLabel(slip.payPeriod);
  const link = `${String(payrollUrl || '').replace(/\/+$/, '')}/payslips`;
  return {
    subject: `Your payslip for ${period}`,
    html: `<html><body style="font-family: Arial, sans-serif; line-height: 1.5;"><h2>Payslip available</h2><p>Hi ${escapeHtml(name)},</p><p>Your payslip for <strong>${escapeHtml(period)}</strong> is ready.</p><p><a href="${escapeHtml(link)}">View your payslip</a></p></body></html>`,
    text: `Hi ${name}, your payslip for ${period} is ready. View it at ${link}`,
  };
}

function boundedSend(send, message, budget) {
  let timer = null;
  return Promise.race([
    Promise.resolve().then(() => send(message)).then((result) => ({ result }), (error) => ({ error })),
    new Promise((resolve) => { timer = setTimeout(() => resolve({ timedOut: true }), Math.max(0, budget)); }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * POST /:id/payslips/email: email each payslip of an approved run once.
 *
 * Per payslip: claim it (a conditional update to 'sending' that only a
 * payslip not sent and not freshly claimed passes), send with the key
 * `payslip-email:<payslip id>` (the mail API answers a repeat of a key as a
 * replay, so a retry after a lost answer never sends twice), then record
 * 'sent'. A concurrent second call skips what the first has claimed.
 * Bounded by the request's write deadline: it stops starting new sends when
 * little time is left and answers with what remains, so the page calls again.
 * A send whose answer does not come back in time stays 'sending' and is
 * retried later with the same key.
 */
async function emailPayslips(organizationId, runId, actor = {}, {
  deadline = writeDeadline(), send = (message) => mailClient.sendMail(message), configured = mailClient.isConfigured(), payrollUrl = process.env.PAYROLL_URL || 'http://localhost:3000', now = () => new Date(),
} = {}) {
  deadline.kind = deadline.kind || 'payRun';
  // The run first: another organization's run is a 404 whatever the mail set-up.
  const run = await paySetupService._internal.readBefore(deadline, loadRun(organizationId, runId), 'payRun');
  assertOutputs(run);
  if (!configured) throw new PayRunError(409, 'MAIL_NOT_CONFIGURED', 'Email is not set up for payroll yet, so payslips cannot be emailed. Employees still see them under Payslips.');
  const payslips = await paySetupService._internal.readBefore(deadline, runPayslips(run), 'payRun');
  const result = { sent: 0, alreadySent: 0, inProgress: 0, noEmail: 0, failed: 0, remaining: 0 };
  let stopped = false;
  let processed = 0;
  for (const slip of payslips) {
    if (slip.emailDelivery?.status === 'sent') { result.alreadySent += 1; continue; }
    if (stopped || processed >= MAX_EMAILS_PER_CALL || deadline.remaining() < EMAIL_ANSWER_MARGIN_MS * 2) { stopped = true; result.remaining += 1; continue; }
    const to = String(slip.employeeSnapshot?.email || '').trim();
    const key = `payslip-email:${slip._id}`;
    const started = now();
    if (deadline.expired()) throw deadline.timeoutError();
    deadline.phase = 'unconfirmed';
    const claimed = await paySetupService._internal.readBefore(deadline, Payslip.findOneAndUpdate(
      {
        _id: slip._id,
        organizationId,
        payrollRunId: run._id,
        'emailDelivery.status': { $ne: 'sent' },
        $or: [{ 'emailDelivery.status': { $ne: 'sending' } }, { 'emailDelivery.claimedAt': { $lt: new Date(started.getTime() - EMAIL_CLAIM_STALE_MS) } }],
      },
      {
        $set: { 'emailDelivery.status': to ? 'sending' : 'no_email', 'emailDelivery.idempotencyKey': key, 'emailDelivery.to': to, 'emailDelivery.claimedAt': started, 'emailDelivery.claimedBy': actor.userId },
        $inc: { 'emailDelivery.attempts': to ? 1 : 0 },
      },
      { new: true },
    ).lean(), 'payRun');
    if (!claimed) { result.inProgress += 1; continue; }
    if (!to) { result.noEmail += 1; continue; }
    processed += 1;
    const message = { to, ...payslipEmail(slip, payrollUrl), idempotencyKey: key, tag: 'payroll_payslip' };
    const outcome = await boundedSend(send, message, deadline.remaining() - EMAIL_ANSWER_MARGIN_MS * 2);
    if (outcome.timedOut) { stopped = true; result.remaining += 1; continue; }
    if (deadline.expired()) throw deadline.timeoutError();
    if (outcome.error) {
      await paySetupService._internal.readBefore(deadline, Payslip.updateOne(
        { _id: slip._id, organizationId, 'emailDelivery.status': 'sending', 'emailDelivery.claimedAt': started },
        { $set: { 'emailDelivery.status': 'failed', 'emailDelivery.lastError': String(outcome.error?.code || 'mail_error').slice(0, 60) } },
      ), 'payRun');
      result.failed += 1;
      continue;
    }
    await paySetupService._internal.readBefore(deadline, Payslip.updateOne(
      { _id: slip._id, organizationId, 'emailDelivery.status': 'sending', 'emailDelivery.claimedAt': started },
      { $set: { 'emailDelivery.status': 'sent', 'emailDelivery.sentAt': now(), 'emailDelivery.messageId': outcome.result?.messageId || null }, $unset: { 'emailDelivery.lastError': '' } },
    ), 'payRun');
    result.sent += 1;
  }
  deadline.phase = 'done';
  return { ...result, total: payslips.length };
}

module.exports = {
  getSettings,
  saveSettings,
  getOutputs,
  exportBankFile,
  remittanceFile,
  registerFile,
  payslipsZip,
  markPaid,
  emailPayslips,
  _internal: { bankPlan, schedulesOf, payslipEmail, escapeHtml, readPaidAt, payrollToday, readReference, EMAIL_CLAIM_STALE_MS },
};

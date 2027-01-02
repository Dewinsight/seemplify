'use strict';

/**
 * Template-aware payroll reports (SS-16 phase 5, spec 9): Payments,
 * Component totals, Employee pay history, Annual tax summary and Run
 * comparison. Each report is one table ({ columns, rows }) so the page, CSV
 * and XLSX all show the same thing.
 *
 * Payslips from both engines count. A pay template payslip is read from its
 * frozen `lines`; a legacy payslip from its `earnings` / `deductions` /
 * `employerContributions` arrays, unchanged, so old runs appear in history
 * and totals as they always did. Only locked payslips (approved, exported,
 * paid) are reported. Every query is scoped to the caller's organization.
 * Money is added up in kobo.
 */

const mongoose = require('mongoose');
const PayrollRun = require('../models/PayrollRun');
const Payslip = require('../models/Payslip');
const PayrollProfile = require('../models/PayrollProfile');
const payPeriods = require('./payPeriods');
const { toCsv, toXlsx, downloadName, CONTENT_TYPES } = require('./payOutputFiles');
const { minorText, toMinor, approvedAccountOf, payeeName } = require('./payRunOutputs');

/** QA M3: a payee as people read it (a tax line's state code is its IRS); the filter keeps the stored value. */
const shownPayee = (kind, payee) => (payee ? payeeName({ kind, remittancePayee: payee }) : '');

/**
 * Payslips and runs that count in reports (review S3, spec 9: legacy runs
 * appear unchanged). Besides approved, exported and paid, the legacy engine
 * leaves payslips `processing` (payment under way) or `disputed` (the
 * employee raised a query; the money was still paid), and runs
 * `processing_payment` or `partially_paid`. `revised` counts too (delta
 * review N-e), as in the legacy analytics (routes/payroll.js): nothing in
 * this codebase writes a replacement payslip for a revised one, so leaving it
 * out would drop real pay. Draft, pending and cancelled never count.
 */
const LOCKED = Object.freeze(['approved', 'exported', 'processing', 'paid', 'disputed', 'revised']);
const RUN_STATUSES = Object.freeze(['approved', 'exported', 'processing_payment', 'paid', 'partially_paid']);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MAX_PAYSLIPS = 20000;
const PAGE_ROWS = 2000;

class ReportError extends Error {
  constructor(statusCode, code, message, fieldErrors) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    if (fieldErrors) this.fieldErrors = fieldErrors;
  }
}

const bad = (field, message) => new ReportError(400, 'PAY_REPORT_INVALID', message, [{ path: field, field, code: 'INVALID', message }]);

// ---------------------------------------------------------------------------
// Reading filters
// ---------------------------------------------------------------------------

function readMonth(value, field) {
  if (value === undefined || value === null || value === '') return null;
  const match = /^(\d{4})-(\d{2})$/.exec(String(value).trim());
  const year = match ? Number(match[1]) : NaN;
  const month = match ? Number(match[2]) : NaN;
  if (!match || year < 2000 || year > 2200 || month < 1 || month > 12) throw bad(field, 'Use a month as YYYY-MM.');
  return { year, month, index: year * 12 + month - 1 };
}

function readRange(query) {
  const now = new Date();
  const from = readMonth(query.from, 'from') || { year: now.getUTCFullYear(), month: 1, index: now.getUTCFullYear() * 12 };
  const to = readMonth(query.to, 'to') || { year: now.getUTCFullYear(), month: 12, index: now.getUTCFullYear() * 12 + 11 };
  if (to.index < from.index) throw bad('to', 'The end month is before the start month.');
  if (to.index - from.index > 59) throw bad('to', 'Choose at most five years.');
  return { from, to };
}

function readYear(value, field = 'year') {
  const year = value === undefined || value === '' ? new Date().getUTCFullYear() : Number(value);
  if (!Number.isInteger(year) || year < 2000 || year > 2200) throw bad(field, 'Choose a year.');
  return year;
}

function readStatuses(value) {
  if (!value) return [...RUN_STATUSES];
  const list = String(value).split(',').map((item) => item.trim()).filter(Boolean);
  if (list.length === 0 || list.some((item) => !RUN_STATUSES.includes(item))) throw bad('status', `Status is one of ${RUN_STATUSES.join(', ')}.`);
  return list;
}

function readId(value, field) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!/^[a-f0-9]{24}$/i.test(text)) throw bad(field, 'Choose a payroll run.');
  return new mongoose.Types.ObjectId(text);
}

const inRange = (period, range) => {
  const index = period.year * 12 + period.month - 1;
  return index >= range.from.index && index <= range.to.index;
};

function periodFilter(range) {
  return { 'payPeriod.year': { $gte: range.from.year, $lte: range.to.year } };
}

const label = (period) => (payPeriods.isWeekBased(period) ? payPeriods.periodLabel(period) : `${MONTHS[period.month - 1]} ${period.year}`);
const longLabel = (period) => payPeriods.periodLabel(period);
const { periodKey } = payPeriods;

// ---------------------------------------------------------------------------
// One shape for both engines' payslips
// ---------------------------------------------------------------------------

/**
 * Lines of a payslip: { code, name, kind, amountMinor, baseMinor, payee, employeeRef }.
 * Template payslips: their own lines (info lines too; reports skip them where
 * they are not money paid). Legacy payslips: the arrays, as they were stored.
 */
function linesOf(slip) {
  if (Array.isArray(slip.lines) && slip.templateRef) {
    return slip.lines.map((line) => ({
      code: line.code,
      name: line.name || line.code,
      kind: line.kind,
      amountMinor: line.amountMinor !== undefined && line.amountMinor !== null ? Math.round(line.amountMinor) : toMinor(line.amount),
      baseMinor: line.baseMinor ?? (line.base === null || line.base === undefined ? null : toMinor(line.base)),
      payee: line.remittancePayee || '',
      employeeRef: line.remittanceEmployeeId || '',
    }));
  }
  const lines = [];
  for (const item of slip.earnings || []) {
    lines.push({ code: item.metadata?.code || item.type || 'earning', name: item.name || item.type || 'Earning', kind: 'earning', amountMinor: toMinor(item.amount), baseMinor: null, payee: '', employeeRef: '' });
  }
  for (const item of slip.deductions || []) {
    const tax = ['income_tax', 'payroll_tax'].includes(item.type);
    lines.push({
      code: item.metadata?.code || item.metadata?.liabilityCode || item.type || 'deduction',
      name: item.name || item.type || 'Deduction',
      kind: tax ? 'tax' : 'deduction',
      amountMinor: toMinor(item.amount),
      baseMinor: tax && slip.taxBreakdown?.netTaxableIncome !== undefined ? toMinor(slip.taxBreakdown.netTaxableIncome) : null,
      payee: item.metadata?.remittanceAuthority || '',
      employeeRef: '',
    });
  }
  for (const item of slip.employerContributions || []) {
    lines.push({ code: item.liabilityCode || item.type || 'employer', name: item.name || item.type || 'Employer contribution', kind: 'employer_cost', amountMinor: toMinor(item.amount), baseMinor: null, payee: item.remittanceAuthority || '', employeeRef: '' });
  }
  return lines;
}

function totalsOf(slip) {
  const sums = { earning: 0, deduction: 0, tax: 0, employer_cost: 0 };
  for (const line of linesOf(slip)) if (sums[line.kind] !== undefined) sums[line.kind] += line.amountMinor;
  // Legacy payslips keep their stored summaries (what their reports always showed).
  const gross = slip.templateRef ? sums.earning : toMinor(slip.earningsSummary?.grossPay ?? sums.earning / 100);
  return { gross, deductions: sums.deduction, tax: sums.tax, employer: sums.employer_cost, net: toMinor(slip.netPay) };
}

const engineOf = (slip) => (slip.templateRef ? 'Pay template' : 'Legacy');

// HR of some countries: only those countries (services/payCountryScope.js).
const payslipsIn = (scope) => (scope ? { $and: [scope.payslips] } : {});
const runsIn = (scope) => (scope ? { $and: [scope.runs] } : {});

/**
 * Companies in several countries pay in several currencies, and amounts in
 * different currencies are never added together: one total per currency.
 */
function moneyTotals(name, byCurrency) {
  const entries = [...byCurrency.entries()].sort(([left], [right]) => left.localeCompare(right));
  if (entries.length <= 1) return [{ label: name, value: minorText(entries[0]?.[1] || 0), money: true }];
  return entries.map(([currency, minor]) => ({ label: `${name} (${currency || 'no currency'})`, value: minorText(minor), money: true }));
}
const addTo = (map, key, minor) => map.set(key, (map.get(key) || 0) + minor);
const CURRENCY_COLUMN = Object.freeze({ header: 'Currency', key: 'currency', type: 'text' });

async function lockedPayslips(organizationId, filter, fields, scope) {
  let query = Payslip.find({ organizationId, status: { $in: LOCKED }, ...filter, ...payslipsIn(scope) }).sort({ 'payPeriod.year': 1, 'payPeriod.month': 1, 'employeeSnapshot.name': 1 }).limit(MAX_PAYSLIPS + 1);
  if (fields) query = query.select(fields);
  const slips = await query.lean();
  if (slips.length > MAX_PAYSLIPS) throw new ReportError(413, 'PAY_REPORT_TOO_LARGE', 'This report covers too many payslips. Choose a shorter period.');
  return slips;
}

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

const REPORTS = {};

/** Payments: per run, employee, account, net, bank file, paid date and reference. */
REPORTS.payments = {
  title: 'Payments',
  async build(organizationId, query, scope = null) {
    const range = readRange(query);
    const statuses = readStatuses(query.status);
    const runs = (await PayrollRun.find({ organizationId, status: { $in: statuses }, ...periodFilter(range), ...runsIn(scope) })
      .select('runNumber engine status payPeriod paidAt paymentReference paymentBatch bankExports exportedAt').lean())
      .filter((run) => inRange(run.payPeriod, range));
    const runById = new Map(runs.map((run) => [String(run._id), run]));
    const payslips = runs.length === 0 ? [] : await lockedPayslips(organizationId, { payrollRunId: { $in: runs.map((run) => run._id) } },
      'userId payrollRunId payPeriod netPay currency employeeSnapshot paymentDetails templateRef status', scope);
    const profiles = await PayrollProfile.find({ organizationId, userId: { $in: [...new Set(payslips.map((slip) => slip.userId))] } }).select('userId bankAccounts').lean();
    const accountOf = new Map(profiles.map((profile) => [profile.userId, approvedAccountOf(profile)]));
    const totals = new Map();
    const rows = payslips.map((slip) => {
      const run = runById.get(String(slip.payrollRunId));
      const last = (run.bankExports || [])[run.bankExports?.length - 1];
      // Review S4: the account the bank file paid, frozen at export. Only
      // where there is none (legacy runs, a run not exported yet, or someone
      // paid another way) the current approved account, and the row says so.
      const paidTo = (last?.payees || []).find((payee) => payee.userId === slip.userId);
      // Delta review N-b: left out of the file to be paid another way; the
      // file did not pay them, so it is not named on their row.
      const paidElsewhere = !paidTo && (last?.manualUserIds || []).includes(slip.userId);
      const current = paidTo ? null : accountOf.get(slip.userId);
      const number = String(current?.accountNumber || '');
      const bank = paidTo ? paidTo.bankName : current?.bankName || '';
      const account = paidTo ? `****${paidTo.accountLast4}` : number ? `****${number.slice(-4)}` : '';
      const accountSource = paidTo ? `Bank file ${last.exportId}` : paidElsewhere ? 'Paid another way (current account)' : account ? 'Current account' : '';
      const net = toMinor(slip.netPay);
      addTo(totals, slip.currency || '', net);
      return {
        period: label(run.payPeriod),
        run: run.runNumber,
        engine: run.engine === 'templates' ? 'Pay template' : 'Legacy',
        runStatus: run.status,
        employee: slip.employeeSnapshot?.name || slip.userId,
        employeeId: slip.employeeSnapshot?.employeeId || '',
        bank,
        account,
        accountSource,
        net: minorText(net),
        currency: slip.currency || '',
        bankFile: last && !paidElsewhere ? `${last.exportId} (${last.format}${last.fileType ? `, ${last.fileType}` : ''})` : '',
        paidAt: run.paidAt ? new Date(run.paidAt).toISOString().slice(0, 10) : '',
        reference: run.paymentReference || run.paymentBatch?.bankReference || slip.paymentDetails?.bankReference || '',
      };
    });
    return {
      columns: [
        { header: 'Period', key: 'period', type: 'text' },
        { header: 'Run', key: 'run', type: 'text' },
        { header: 'Engine', key: 'engine', type: 'text' },
        { header: 'Run status', key: 'runStatus', type: 'text' },
        { header: 'Employee', key: 'employee', type: 'text' },
        { header: 'Employee ID', key: 'employeeId', type: 'text' },
        { header: 'Bank', key: 'bank', type: 'text' },
        { header: 'Account', key: 'account', type: 'text' },
        { header: 'Account source', key: 'accountSource', type: 'text' },
        { header: 'Net pay', key: 'net', type: 'money' },
        { header: 'Currency', key: 'currency', type: 'text' },
        { header: 'Bank file', key: 'bankFile', type: 'text' },
        { header: 'Paid date', key: 'paidAt', type: 'text' },
        { header: 'Payment reference', key: 'reference', type: 'text' },
      ],
      rows,
      summary: [{ label: 'Payslips', value: String(rows.length) }, ...moneyTotals('Net pay', totals), { label: 'Runs', value: String(runs.length) }],
    };
  },
};

/** Component totals by month (PAYE by state, pension by PFA, NHF, NSITF, ITF ...). */
REPORTS['component-totals'] = {
  title: 'Component totals',
  async build(organizationId, query, scope = null) {
    const range = readRange(query);
    const component = typeof query.component === 'string' && query.component.trim() ? query.component.trim() : null;
    const payee = typeof query.payee === 'string' && query.payee.trim() ? query.payee.trim() : null;
    const payslips = (await lockedPayslips(organizationId, periodFilter(range), 'userId payPeriod currency lines templateRef earnings deductions employerContributions taxBreakdown', scope))
      .filter((slip) => inRange(slip.payPeriod, range));
    const groups = new Map();
    const components = new Map();
    const payees = new Set();
    const byPayee = new Map(); // payee value -> the kind of line it was met on (a tax line's state code reads as its IRS)
    for (const slip of payslips) {
      for (const line of linesOf(slip)) {
        if (line.kind === 'info') continue;
        components.set(line.code, line.name);
        if (line.payee) { payees.add(line.payee); if (!byPayee.has(line.payee)) byPayee.set(line.payee, line.kind); }
        if (component && line.code !== component) continue;
        if (payee && line.payee !== payee) continue;
        const key = `${periodKey(slip.payPeriod)}|${line.code}|${line.payee}|${slip.currency || ''}`;
        const group = groups.get(key) || { sort: key, period: label(slip.payPeriod), component: line.name, code: line.code, kind: line.kind, payee: line.payee, currency: slip.currency || '', employees: new Set(), minor: 0 };
        group.employees.add(slip.userId);
        group.minor += line.amountMinor;
        groups.set(key, group);
      }
    }
    const totals = new Map();
    const rows = [...groups.values()].sort((left, right) => left.sort.localeCompare(right.sort)).map((group) => {
      addTo(totals, group.currency, group.minor);
      return { period: group.period, component: group.component, code: group.code, kind: group.kind, payee: shownPayee(group.kind, group.payee), employees: group.employees.size, amount: minorText(group.minor), currency: group.currency };
    });
    return {
      columns: [
        { header: 'Month', key: 'period', type: 'text' },
        { header: 'Component', key: 'component', type: 'text' },
        { header: 'Code', key: 'code', type: 'text' },
        { header: 'Kind', key: 'kind', type: 'text' },
        { header: 'Payee', key: 'payee', type: 'text' },
        { header: 'Employees', key: 'employees', type: 'number' },
        { header: 'Amount', key: 'amount', type: 'money' },
        CURRENCY_COLUMN,
      ],
      rows,
      summary: moneyTotals('Total', totals),
      options: {
        components: [...components.entries()].map(([code, name]) => ({ value: code, label: `${name} (${code})` })).sort((l, r) => l.label.localeCompare(r.label)),
        payees: [...payees].sort().map((value) => ({ value, label: shownPayee(byPayee.get(value), value) })),
      },
    };
  },
};

/** One employee month by month, every line. */
REPORTS['employee-history'] = {
  title: 'Employee pay history',
  async build(organizationId, query, scope = null) {
    const userId = typeof query.employee === 'string' ? query.employee.trim() : '';
    if (!userId || userId.length > 200) throw bad('employee', 'Choose an employee.');
    const year = readYear(query.year);
    const payslips = await lockedPayslips(organizationId, { userId, 'payPeriod.year': year },
      'userId payslipNumber payPeriod netPay currency lines templateRef earnings deductions employerContributions taxBreakdown earningsSummary employeeSnapshot', scope);
    const rows = [];
    const months = [];
    for (const slip of payslips) {
      const totals = totalsOf(slip);
      months.push({ period: label(slip.payPeriod), gross: minorText(totals.gross), net: minorText(totals.net), tax: minorText(totals.tax) });
      for (const line of linesOf(slip)) {
        rows.push({
          period: label(slip.payPeriod), payslip: slip.payslipNumber || '', engine: engineOf(slip), component: line.name, kind: line.kind,
          base: line.baseMinor === null || line.baseMinor === undefined ? '' : minorText(line.baseMinor), amount: minorText(line.amountMinor), currency: slip.currency || '',
        });
      }
      rows.push({ period: label(slip.payPeriod), payslip: slip.payslipNumber || '', engine: engineOf(slip), component: 'Net pay', kind: 'net', base: '', amount: minorText(totals.net), currency: slip.currency || '' });
    }
    return {
      columns: [
        { header: 'Month', key: 'period', type: 'text' },
        { header: 'Payslip', key: 'payslip', type: 'text' },
        { header: 'Engine', key: 'engine', type: 'text' },
        { header: 'Component', key: 'component', type: 'text' },
        { header: 'Kind', key: 'kind', type: 'text' },
        { header: 'Base', key: 'base', type: 'money' },
        { header: 'Amount', key: 'amount', type: 'money' },
        CURRENCY_COLUMN,
      ],
      rows,
      summary: [{ label: 'Months', value: String(payslips.length) }, { label: 'Employee', value: payslips[0]?.employeeSnapshot?.name || userId }],
      months,
    };
  },
};

/** Per employee: gross, reliefs, taxable, tax by month and total, for year-end returns. */
REPORTS['annual-tax'] = {
  title: 'Annual tax summary',
  async build(organizationId, query, scope = null) {
    const year = readYear(query.taxYear, 'taxYear');
    const payslips = await lockedPayslips(organizationId, { 'payPeriod.year': year },
      'userId payPeriod netPay currency lines templateRef earnings deductions employerContributions taxBreakdown earningsSummary employeeSnapshot', scope);
    const people = new Map();
    for (const slip of payslips) {
      // Someone who moved between countries in the year has a row for each currency.
      const key = `${slip.userId}|${slip.currency || ''}`;
      const person = people.get(key) || { employee: slip.employeeSnapshot?.name || slip.userId, employeeId: slip.employeeSnapshot?.employeeId || '', taxId: '', currency: slip.currency || '', gross: 0, taxable: 0, tax: 0, untaxedMonths: 0, months: Array(12).fill(0) };
      const totals = totalsOf(slip);
      let taxable;
      if (slip.templateRef) {
        const taxLine = (slip.lines || []).find((line) => line.kind === 'tax');
        taxable = taxLine ? (taxLine.baseMinor ?? toMinor(taxLine.base)) : 0;
        // Review N8: no tax line means no taxable figure, not "all relief".
        if (!taxLine) person.untaxedMonths += 1;
        if (taxLine?.remittanceEmployeeId) person.taxId = taxLine.remittanceEmployeeId;
      } else {
        taxable = toMinor(slip.taxBreakdown?.netTaxableIncome ?? 0);
      }
      person.gross += totals.gross;
      person.taxable += taxable;
      person.tax += totals.tax;
      person.months[slip.payPeriod.month - 1] += totals.tax;
      people.set(key, person);
    }
    const monthColumns = MONTHS.map((month, index) => ({ header: `Tax ${month}`, key: `m${index + 1}`, type: 'money' }));
    const taxTotals = new Map();
    const rows = [...people.values()].sort((left, right) => left.employee.localeCompare(right.employee)).map((person) => {
      addTo(taxTotals, person.currency, person.tax);
      return {
        employee: person.employee, employeeId: person.employeeId, taxId: person.taxId,
        gross: minorText(person.gross), reliefs: person.untaxedMonths > 0 ? '' : minorText(person.gross - person.taxable), taxable: person.untaxedMonths > 0 && person.taxable === 0 ? '' : minorText(person.taxable),
        ...Object.fromEntries(person.months.map((minor, index) => [`m${index + 1}`, minorText(minor)])),
        total: minorText(person.tax), currency: person.currency,
      };
    });
    return {
      columns: [
        { header: 'Employee', key: 'employee', type: 'text' },
        { header: 'Employee ID', key: 'employeeId', type: 'text' },
        { header: 'Tax ID', key: 'taxId', type: 'text' },
        { header: 'Gross', key: 'gross', type: 'money' },
        { header: 'Reliefs', key: 'reliefs', type: 'money' },
        { header: 'Taxable', key: 'taxable', type: 'money' },
        ...monthColumns,
        { header: 'Total tax', key: 'total', type: 'money' },
        CURRENCY_COLUMN,
      ],
      rows,
      summary: [{ label: 'Employees', value: String(new Set([...people.keys()].map((key) => key.slice(0, key.lastIndexOf('|')))).size) }, ...moneyTotals('Tax', taxTotals)],
      note: 'Reliefs are gross pay minus the taxable amount the tax was worked out on (pension, NHF, rent relief and other pre-tax items). Calendar tax year. Reliefs are blank for anyone with a month whose pay template has no tax line.',
    };
  },
};

const REASON_LABELS = {
  new_starter: 'New starter', leaver: 'Leaver', input_changed: 'Input changed', one_off_line: 'One-off line', template_changed: 'Template changed', no_previous_run: 'No earlier run',
};

/** Change by employee and component between two runs, with the reason. */
REPORTS['run-comparison'] = {
  title: 'Run comparison',
  async build(organizationId, query, scope = null) {
    const runAId = readId(query.runA, 'runA');
    const runBId = readId(query.runB, 'runB');
    if (String(runAId) === String(runBId)) throw bad('runB', 'Choose two different runs.');
    // Review N7: locked runs only; a draft would show everyone as a starter or leaver.
    const runs = await PayrollRun.find({ organizationId, _id: { $in: [runAId, runBId] }, status: { $in: RUN_STATUSES }, ...runsIn(scope) }).select('runNumber engine status payPeriod templateResults.userId templateResults.delta').lean();
    const runA = runs.find((run) => String(run._id) === String(runAId));
    const runB = runs.find((run) => String(run._id) === String(runBId));
    if (!runA || !runB) throw new ReportError(404, 'PAY_RUN_NOT_FOUND', 'One of the runs does not exist, is not approved yet, or belongs to another organization.');
    const fields = 'userId payrollRunId netPay currency lines templateRef templateInputsHash earnings deductions employerContributions taxBreakdown earningsSummary employeeSnapshot payPeriod';
    const slipsA = await lockedPayslips(organizationId, { payrollRunId: runA._id }, fields, scope);
    const slipsB = await lockedPayslips(organizationId, { payrollRunId: runB._id }, fields, scope);
    const byUserA = new Map(slipsA.map((slip) => [slip.userId, slip]));
    const byUserB = new Map(slipsB.map((slip) => [slip.userId, slip]));
    const deltaOf = new Map((runB.templateResults || []).map((row) => [row.userId, row.delta]));
    const rows = [];
    const userIds = [...new Set([...byUserA.keys(), ...byUserB.keys()])];
    const nameOf = (userId) => (byUserB.get(userId) || byUserA.get(userId))?.employeeSnapshot?.name || userId;
    userIds.sort((left, right) => nameOf(left).localeCompare(nameOf(right)));
    const netChanges = new Map();
    for (const userId of userIds) {
      const a = byUserA.get(userId);
      const b = byUserB.get(userId);
      let reasons;
      const stored = deltaOf.get(userId);
      if (!a) reasons = ['new_starter'];
      else if (!b) reasons = ['leaver'];
      else if (stored && String(stored.previousRunId) === String(runA._id)) reasons = stored.reasons || [];
      else {
        reasons = [];
        if (a.templateInputsHash && b.templateInputsHash && a.templateInputsHash !== b.templateInputsHash) reasons.push('input_changed');
        if (a.templateRef && b.templateRef && (String(a.templateRef.templateId) !== String(b.templateRef.templateId) || a.templateRef.version !== b.templateRef.version)) reasons.push('template_changed');
      }
      const reason = reasons.map((code) => REASON_LABELS[code] || code).join(', ');
      const lines = new Map();
      for (const [side, slip] of [['a', a], ['b', b]]) {
        for (const line of slip ? linesOf(slip) : []) {
          if (line.kind === 'info') continue;
          const entry = lines.get(line.code) || { name: line.name, kind: line.kind, a: 0, b: 0 };
          entry[side] += line.amountMinor;
          lines.set(line.code, entry);
        }
      }
      for (const [code, entry] of lines) {
        if (entry.a === entry.b) continue;
        rows.push({ employee: nameOf(userId), component: entry.name, code, runA: minorText(entry.a), runB: minorText(entry.b), change: minorText(entry.b - entry.a), reason: reason || 'Amount changed' });
      }
      const netA = a ? toMinor(a.netPay) : 0;
      const netB = b ? toMinor(b.netPay) : 0;
      if (a) addTo(netChanges, a.currency || '', -netA);
      if (b) addTo(netChanges, b.currency || '', netB);
      if (netA !== netB) rows.push({ employee: nameOf(userId), component: 'Net pay', code: 'net', runA: minorText(netA), runB: minorText(netB), change: minorText(netB - netA), reason: reason || 'Amount changed' });
    }
    return {
      columns: [
        { header: 'Employee', key: 'employee', type: 'text' },
        { header: 'Component', key: 'component', type: 'text' },
        { header: 'Code', key: 'code', type: 'text' },
        { header: `Run A (${runA.runNumber})`, key: 'runA', type: 'money' },
        { header: `Run B (${runB.runNumber})`, key: 'runB', type: 'money' },
        { header: 'Change', key: 'change', type: 'money' },
        { header: 'Reason', key: 'reason', type: 'text' },
      ],
      rows,
      summary: [
        { label: 'Run A', value: `${runA.runNumber} · ${longLabel(runA.payPeriod)}` },
        { label: 'Run B', value: `${runB.runNumber} · ${longLabel(runB.payPeriod)}` },
        ...moneyTotals('Net change', netChanges),
      ],
    };
  },
};

const REPORT_KEYS = Object.freeze(Object.keys(REPORTS));

async function runReport(organizationId, key, query = {}, scope = null) {
  const report = REPORTS[key];
  if (!report) throw new ReportError(404, 'PAY_REPORT_NOT_FOUND', 'That report does not exist.');
  const result = await report.build(organizationId, query, scope);
  return { key, title: report.title, ...result };
}

/** JSON for the page (rows capped), or the whole table as CSV / XLSX. */
async function reportResponse(organizationId, key, query = {}, scope = null) {
  const format = typeof query.format === 'string' ? query.format.toLowerCase() : 'json';
  if (!['json', 'csv', 'xlsx'].includes(format)) throw bad('format', 'Format is json, csv or xlsx.');
  const report = await runReport(organizationId, key, query, scope);
  if (format === 'json') {
    return { json: { ...report, rows: report.rows.slice(0, PAGE_ROWS), rowCount: report.rows.length, truncated: report.rows.length > PAGE_ROWS } };
  }
  const stamp = new Date().toISOString().slice(0, 10);
  const bytes = format === 'csv' ? toCsv(report.columns, report.rows, { bom: true }) : await toXlsx([{ name: report.title, columns: report.columns, rows: report.rows }]);
  return { file: { bytes, contentType: CONTENT_TYPES[format], fileName: downloadName(`${key}-${stamp}.${format}`) } };
}

/** Pickers: locked runs (both engines) and employees with locked payslips. */
async function reportOptions(organizationId, scope = null) {
  const runs = await PayrollRun.find({ organizationId, status: { $in: RUN_STATUSES }, ...runsIn(scope) })
    .select('runNumber engine status payPeriod').sort({ 'payPeriod.year': -1, 'payPeriod.month': -1, createdAt: -1 }).limit(240).lean();
  const people = await Payslip.aggregate([
    { $match: { organizationId, status: { $in: LOCKED }, ...payslipsIn(scope) } },
    { $sort: { 'payPeriod.year': -1, 'payPeriod.month': -1 } },
    { $group: { _id: '$userId', name: { $first: '$employeeSnapshot.name' }, employeeId: { $first: '$employeeSnapshot.employeeId' } } },
    { $sort: { name: 1 } },
    { $limit: 5000 },
  ]);
  return {
    reports: REPORT_KEYS.map((key) => ({ key, title: REPORTS[key].title })),
    runs: runs.map((run) => ({ id: String(run._id), runNumber: run.runNumber, engine: run.engine === 'templates' ? 'templates' : 'legacy', status: run.status, label: `${run.runNumber} · ${longLabel(run.payPeriod)}` })),
    employees: people.map((person) => ({ userId: person._id, name: person.name || person._id, employeeId: person.employeeId || '' })),
  };
}

module.exports = { reportResponse, runReport, reportOptions, REPORT_KEYS, ReportError, _internal: { linesOf, totalsOf, readRange } };

'use strict';

/**
 * What an approved pay template run produces (SS-16 phase 5, spec 7.2-7.3):
 * the bank upload file, the remittance schedules and the payroll register.
 * Pure: the caller loads the run, its payslips and the payee profiles; these
 * functions only shape rows. Money is added up in kobo (integers), never in
 * floating point, so the files reconcile to the run to the kobo.
 */

const { toCsv, toXlsx, toZip } = require('./payOutputFiles');
const { NIGERIA_STATES } = require('./payTemplateStarters');
const payPeriods = require('./payPeriods');

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// ---------------------------------------------------------------------------
// Money
// ---------------------------------------------------------------------------

/** A stored amount (major units, a Number with at most 2 decimals) in kobo. */
function toMinor(amount) {
  const value = Number(amount);
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100);
}

/** Kobo as "765250.00": no thousands separator, no symbol, 2 decimals. */
function minorText(minor) {
  const value = BigInt(Math.round(Number(minor)));
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(3, '0');
  return `${negative ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

function lineMinor(line) {
  if (line.amountMinor !== undefined && line.amountMinor !== null) return Math.round(Number(line.amountMinor));
  return toMinor(line.amount);
}

function baseMinorOf(line) {
  if (line.baseMinor !== undefined && line.baseMinor !== null) return Math.round(Number(line.baseMinor));
  if (line.base !== undefined && line.base !== null) return toMinor(line.base);
  return null;
}

const { periodLabel } = payPeriods;

// ---------------------------------------------------------------------------
// Nigerian banks (CBN codes)
// ---------------------------------------------------------------------------

/**
 * The CBN institution codes payroll already offers when an employee or HR
 * enters a Nigerian account (frontend/lib/payrollBankJurisdictions.mjs,
 * NIGERIAN_BANK_OPTIONS). Kept identical: payOutputs.test.js reads that file
 * and fails if the two lists drift.
 *
 * Changing this list changes payouts already approved (delta review N-c):
 * the v2 payout hash (PayRunService.payoutHashOf) includes the bank a code
 * routes to, so adding a bank (the NIP-coded fintech follow-up) moves that
 * from null to a code, and every open approved run holding such an employee
 * goes stale ("account changed since approval") at once. Ship a list change
 * with a release note: export or retract open approved runs first.
 */
const NIGERIAN_BANKS = Object.freeze([
  { code: '044', name: 'Access Bank' },
  { code: '023', name: 'Citibank' },
  { code: '050', name: 'Ecobank' },
  { code: '070', name: 'Fidelity Bank' },
  { code: '011', name: 'First Bank of Nigeria' },
  { code: '058', name: 'GT Bank' },
  { code: '030', name: 'Heritage Bank' },
  { code: '082', name: 'Keystone Bank' },
  { code: '076', name: 'Polaris Bank' },
  { code: '101', name: 'Providus Bank' },
  { code: '221', name: 'Stanbic IBTC Bank' },
  { code: '068', name: 'Standard Chartered' },
  { code: '232', name: 'Sterling Bank' },
  { code: '032', name: 'Union Bank' },
  { code: '033', name: 'United Bank for Africa - UBA' },
  { code: '215', name: 'Unity Bank' },
  { code: '035', name: 'Wema Bank' },
  { code: '057', name: 'Zenith Bank' },
]);

const BANK_BY_CODE = new Map(NIGERIAN_BANKS.map((bank) => [bank.code, bank]));
const normalName = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const BANK_BY_NAME = new Map(NIGERIAN_BANKS.map((bank) => [normalName(bank.name), bank]));

/**
 * Delta review N-f: a bank name with no code that looks like a listed bank
 * ("GTBank PLC", "Guaranty Trust", "Zenith Bnk") is a data typo to fix, not
 * a bank to pay by hand. Compared on the name's core: lower case, letters and
 * digits, without plc / ltd / limited / nigeria / ng and a trailing "bank";
 * a match is the same core, one a prefix of the other (4+ letters), one typo
 * away (5+ letters), or a common alias. Names that resemble nothing stay
 * "paid another way" (review N5).
 */
const NAME_NOISE = new Set(['plc', 'ltd', 'limited', 'nigeria', 'ng', 'the', 'of', 'for']);
function nameCore(name) {
  const words = String(name || '').toLowerCase().split(/[^a-z0-9]+/).filter((word) => word && !NAME_NOISE.has(word));
  return words.join('').replace(/bank$/, '');
}
const BANK_ALIASES = Object.freeze({
  '058': ['gtb', 'guarantytrust', 'gtco', 'guarantytrustholding'],
  '033': ['uba', 'unitedafrica'],
  '011': ['first', 'firstbn'],
  '221': ['stanbic'],
  '068': ['scb'],
});
const BANK_CORES = NIGERIAN_BANKS.map((bank) => ({ bank, cores: [nameCore(bank.name), ...(BANK_ALIASES[bank.code] || [])] }));
function oneEditApart(left, right) {
  if (Math.abs(left.length - right.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) { i += 1; j += 1; continue; }
    edits += 1;
    if (edits > 1) return false;
    if (left.length > right.length) i += 1;
    else if (right.length > left.length) j += 1;
    else { i += 1; j += 1; }
  }
  return edits + (left.length - i) + (right.length - j) <= 1;
}
function lookalikeBank(name) {
  const core = nameCore(name);
  if (core.length < 2) return null;
  for (const { bank, cores } of BANK_CORES) {
    for (const candidate of cores) {
      if (core === candidate) return bank;
      if (Math.min(core.length, candidate.length) >= 4 && (core.startsWith(candidate) || candidate.startsWith(core))) return bank;
      if (Math.min(core.length, candidate.length) >= 5 && oneEditApart(core, candidate)) return bank;
    }
  }
  return null;
}

/**
 * The bank of a stored account. Nigerian accounts keep the CBN code in
 * `branchCode` (the bank form's "Bank Code" field); older records may only
 * have the bank's name, which is matched against the same list.
 */
function bankOf(account) {
  const code = String(account?.branchCode || account?.bankCode || '').trim();
  if (BANK_BY_CODE.has(code)) return BANK_BY_CODE.get(code);
  return BANK_BY_NAME.get(normalName(account?.bankName)) || null;
}

/**
 * The Nigerian bank rules (10-digit NUBAN, CBN codes) are only for people paid
 * on a Nigerian pay template. A template with no country is an older Nigerian one.
 */
const HOME_COUNTRY = 'NG';
const bankCountryOf = (countryCode) => String(countryCode || HOME_COUNTRY).trim().toUpperCase();

/**
 * What makes an approved account unusable in a bank file, or null. Shared by
 * export and by calculate (QA M1), so a bad account blocks the run before
 * approval instead of surfacing only at export:
 * - INVALID_ACCOUNT_NUMBER: not a 10-digit NUBAN;
 * - BANK_CODE_NAME_MISMATCH (review B2): the code routes to one bank while
 *   the name says another, a typo or a tampered record; the file would pay
 *   the code's bank.
 * A bank with no CBN code is not a problem here: export lists it as paid
 * another way (review N5).
 */
function accountProblem(account, countryCode = HOME_COUNTRY) {
  if (!account) return null;
  if (bankCountryOf(countryCode) !== HOME_COUNTRY) {
    if (String(account.bankName || '').trim()) return null;
    return { code: 'BANK_NAME_MISSING', message: 'The approved bank account has no bank name. Add it under Banking, approve it, then recalculate.' };
  }
  const number = String(account.accountNumber || '').trim();
  if (!/^\d{10}$/.test(number)) {
    return { code: 'INVALID_ACCOUNT_NUMBER', message: 'The approved account number is not 10 digits (NUBAN). Correct it under Banking, approve it, then recalculate.' };
  }
  const bank = bankOf(account);
  if (!bank) {
    const looksLike = lookalikeBank(account.bankName);
    if (looksLike) {
      return { code: 'UNKNOWN_BANK_CODE', message: `“${account.bankName}” has no bank code and looks like ${looksLike.name}. Pick the bank from the list under Banking (it sets the code), approve it, then recalculate.` };
    }
    return null;
  }
  const named = BANK_BY_NAME.get(normalName(account.bankName));
  if (named && named.code !== bank.code) {
    return { code: 'BANK_CODE_NAME_MISMATCH', message: `The bank code ${bank.code} is ${bank.name}, but the account says “${account.bankName}”. Correct the bank details, approve them, then recalculate.` };
  }
  return null;
}

/** The employee's approved primary account, as phase 4 picks it (PayRunService.approvedAccountOf). */
function approvedAccountOf(profile) {
  const accounts = profile?.bankAccounts || [];
  const account = accounts.find((item) => item.isPrimary) || accounts[0];
  return account && account.isVerified && String(account.accountNumber || '').trim() ? account : null;
}

// ---------------------------------------------------------------------------
// Bank upload file (spec 7.2)
// ---------------------------------------------------------------------------

const NARRATION_MAX = 30;
const NARRATION_PREFIX_MAX = NARRATION_MAX - ' Mon YYYY'.length; // 21
const DEFAULT_NARRATION_PREFIX = 'Salary';

/** "Salary Jan 2026": the prefix is the organization's (PayrollOutputSettings). */
function narrationFor(payPeriod, prefix = DEFAULT_NARRATION_PREFIX) {
  const text = String(prefix || DEFAULT_NARRATION_PREFIX).trim();
  if (payPeriods.isWeekBased(payPeriod)) {
    // The last day, so two weeks of one month never share a narration.
    const end = payPeriods.toDate(payPeriod.endDate);
    const day = ` ${String(end.getUTCDate()).padStart(2, '0')} ${MONTH_SHORT[end.getUTCMonth()]} ${end.getUTCFullYear()}`;
    return `${text.slice(0, NARRATION_MAX - day.length).trim() || DEFAULT_NARRATION_PREFIX}${day}`;
  }
  const head = text.slice(0, NARRATION_PREFIX_MAX) || DEFAULT_NARRATION_PREFIX;
  return `${head} ${MONTH_SHORT[payPeriod.month - 1]} ${payPeriod.year}`.slice(0, NARRATION_MAX);
}

/** Letters first, then letters, digits, spaces and & . / - ( ). Up to 21 characters. */
function validNarrationPrefix(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  return text.length >= 1 && text.length <= NARRATION_PREFIX_MAX && /^[A-Za-z][A-Za-z0-9 &./()-]*$/.test(text);
}

const STANDARD_COLUMNS = Object.freeze([
  { header: 'S/N', key: 'serial', type: 'number' },
  { header: 'Beneficiary Name', key: 'beneficiaryName', type: 'text' },
  { header: 'Account Number', key: 'accountNumber', type: 'string' },
  { header: 'Bank Code', key: 'bankCode', type: 'string' },
  { header: 'Bank Name', key: 'bankName', type: 'text' },
  { header: 'Amount', key: 'amount', type: 'money' },
  { header: 'Narration', key: 'narration', type: 'text' },
]);

/**
 * ===================== PLACEHOLDER: Kuda Business =====================
 * NOT VERIFIED against Kuda's real bulk-transfer template. Spec 7.2 says to
 * download it (Kuda Business web -> Payments -> "Upload a CSV or Excel file"
 * -> "Download Template", and "Download Bank Codes") and match its headers,
 * order and bank codes exactly. Nobody building phase 5 could sign in to
 * Kuda, so this mapping only uses the four fields spec D2 says Kuda accepts
 * (account number, bank code, amount, narration), in that order, plus the
 * beneficiary name. Kuda may also expect its own (NIP) bank codes rather than
 * the 3-digit CBN codes used here.
 *
 * To finish it: put Kuda's downloaded template at
 * services/__tests__/fixtures/kuda-bulk-template.csv (or .xlsx), change the
 * columns below to match it exactly, set `verified: true`, and do the 2-row
 * test upload in Kuda Business (the spec 12 "done when" for phase 5).
 * payOutputs.test.js compares this mapping with the fixture once it exists.
 * ======================================================================
 */
const KUDA_BUSINESS_PLACEHOLDER = Object.freeze({
  verified: false,
  columns: Object.freeze([
    { header: 'Account Number', key: 'accountNumber', type: 'string' },
    { header: 'Bank Code', key: 'bankCode', type: 'string' },
    { header: 'Amount', key: 'amount', type: 'money' },
    { header: 'Narration', key: 'narration', type: 'text' },
    { header: 'Beneficiary Name', key: 'beneficiaryName', type: 'text' },
  ]),
});

/** Spec 4.5: built-in formats as code constants. `standard_ng` is the default. */
const INTERNATIONAL_COLUMNS = Object.freeze([
  { header: 'S/N', key: 'serial', type: 'number' },
  { header: 'Beneficiary Name', key: 'beneficiaryName', type: 'text' },
  { header: 'Account Number', key: 'accountNumber', type: 'string' },
  { header: 'IBAN', key: 'iban', type: 'string' },
  { header: 'SWIFT/BIC', key: 'swiftCode', type: 'string' },
  { header: 'Bank or Branch Code', key: 'bankCode', type: 'string' },
  { header: 'Bank Name', key: 'bankName', type: 'text' },
  { header: 'Currency', key: 'currency', type: 'text' },
  { header: 'Amount', key: 'amount', type: 'money' },
  { header: 'Narration', key: 'narration', type: 'text' },
]);

const BANK_FORMATS = Object.freeze({
  standard_any: Object.freeze({ key: 'standard_any', label: 'Standard', verified: true, international: true, columns: INTERNATIONAL_COLUMNS }),
  standard_ng: Object.freeze({ key: 'standard_ng', label: 'Standard (Nigeria)', verified: true, columns: STANDARD_COLUMNS }),
  kuda_business: Object.freeze({
    key: 'kuda_business',
    label: 'Kuda Business (pending verification)',
    verified: KUDA_BUSINESS_PLACEHOLDER.verified,
    columns: KUDA_BUSINESS_PLACEHOLDER.columns,
    note: 'Pending verification: this layout has not been checked against Kuda’s own template, so it cannot be used yet. It becomes available once the template is checked in and a 2-row test upload is accepted in Kuda Business.',
  }),
});
const DEFAULT_BANK_FORMAT = 'standard_ng';
const INTERNATIONAL_BANK_FORMAT = 'standard_any';
/** The layouts a run in this country can use. */
const bankFormatsFor = (countryCode) => Object.values(BANK_FORMATS)
  .filter((format) => Boolean(format.international) === (bankCountryOf(countryCode) !== HOME_COUNTRY));
const FILE_TYPES = Object.freeze(['csv', 'xlsx']);

/**
 * Rows of the bank file: one per payslip with net > 0, in name order. Every
 * included employee must have an approved primary account with exactly 10
 * digits and a bank on the CBN list, else `problems` lists them and the
 * caller refuses the export.
 *
 * payslips: [{ _id, userId, netPay, employeeSnapshot }]
 * profileOf: Map(userId -> profile with bankAccounts)
 */
function bankFileRows({ payslips, profileOf, payPeriod, narrationPrefix, countryCode = HOME_COUNTRY }) {
  const international = bankCountryOf(countryCode) !== HOME_COUNTRY;
  const narration = narrationFor(payPeriod, narrationPrefix);
  const rows = [];
  const problems = [];
  const skipped = [];
  const manual = [];
  const ordered = [...payslips].sort((left, right) => String(left.employeeSnapshot?.name || left.userId).localeCompare(String(right.employeeSnapshot?.name || right.userId)) || String(left.userId).localeCompare(String(right.userId)));
  let totalMinor = 0;
  for (const slip of ordered) {
    const netMinor = toMinor(slip.netPay);
    const name = slip.employeeSnapshot?.name || slip.userId;
    if (netMinor <= 0) { skipped.push({ userId: slip.userId, name, reason: 'NET_ZERO' }); continue; }
    const account = approvedAccountOf(profileOf.get(slip.userId));
    if (!account) {
      problems.push({ userId: slip.userId, name, code: 'NO_APPROVED_BANK_ACCOUNT', message: 'No approved primary bank account.' });
      continue;
    }
    const number = String(account.accountNumber || '').trim();
    const invalid = accountProblem(account, countryCode);
    if (invalid) {
      problems.push({ userId: slip.userId, name, ...invalid });
      continue;
    }
    const bank = international
      ? { code: String(account.branchCode || account.routingNumber || '').trim(), name: String(account.bankName).trim() }
      : bankOf(account);
    if (!bank) {
      // Review N5: banks without a CBN code (most fintech and microfinance
      // banks use NIP codes only) cannot go in this file. They are left out
      // and named, and the export needs HR to say they will pay them another
      // way, instead of one such employee blocking everyone's pay.
      manual.push({ userId: slip.userId, name, code: 'UNKNOWN_BANK_CODE', amount: minorText(netMinor), amountMinor: netMinor, message: `“${account.bankName || 'The bank'}” has no CBN bank code on the Nigerian bank list, so this payment is not in the file. Pay it another way.` });
      continue;
    }
    const beneficiary = String(account.accountName || name).trim();
    totalMinor += netMinor;
    rows.push({
      serial: rows.length + 1,
      userId: slip.userId,
      payslipId: String(slip._id),
      beneficiaryName: beneficiary,
      accountNumber: number,
      bankCode: bank.code,
      bankName: bank.name,
      ...(international ? {
        iban: String(account.iban || '').trim(), swiftCode: String(account.swiftCode || '').trim(), currency: slip.currency || '',
      } : {}),
      amountMinor: netMinor,
      amount: minorText(netMinor),
      narration,
    });
  }
  const manualMinor = manual.reduce((sum, item) => sum + item.amountMinor, 0);
  return { rows, problems, skipped, manual, manualMinor, totalMinor, narration };
}

async function bankFileBytes(rows, { format = DEFAULT_BANK_FORMAT, fileType = 'csv', created } = {}) {
  const spec = BANK_FORMATS[format];
  if (!spec) throw new Error(`Unknown bank format ${format}`);
  if (fileType === 'csv') return toCsv(spec.columns, rows);
  return toXlsx([{ name: 'Payments', columns: spec.columns, rows }], { created });
}

// ---------------------------------------------------------------------------
// Remittance schedules (spec 7.3)
// ---------------------------------------------------------------------------

const SCHEDULE_COLUMNS = Object.freeze([
  { header: 'Period', key: 'period', type: 'text' },
  { header: 'Payee', key: 'payee', type: 'text' },
  { header: 'Component', key: 'component', type: 'text' },
  { header: 'Employee', key: 'employee', type: 'text' },
  { header: 'Employee ID', key: 'employeeRef', type: 'text' },
  { header: 'Base', key: 'base', type: 'money' },
  { header: 'Amount', key: 'amount', type: 'money' },
]);

const UNASSIGNED = 'No payee recorded';

/**
 * QA M3: payees as people read them. A tax line's payee is the employee's
 * state code (LA): show the state's internal revenue service. Exact board
 * names vary by state, so this says "<State> State IRS" rather than guess
 * 37 official names. Other payees are free text (PFA names): grouped
 * ignoring case, spaces and punctuation so "ARM Pension" and "arm  pension."
 * are one schedule, shown with the first spelling met.
 */
const STATE_IRS = new Map(NIGERIA_STATES.map((state) => [state.value, state.value === 'FC' ? 'FCT IRS' : `${state.label} State IRS`]));
const payeeKey = (name) => String(name).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
function payeeName(line) {
  const raw = String(line.remittancePayee).trim();
  if (line.kind === 'tax' && STATE_IRS.has(raw.toUpperCase())) return STATE_IRS.get(raw.toUpperCase());
  return raw;
}

/**
 * Every payslip line whose component has a remittance payee, grouped by
 * payee: a fixed name (NSITF) or the employee's input (PAYE by state of
 * residence, pension by PFA). Employee and employer pension name the same
 * PFA, so they land in one schedule. A line whose component has remittance
 * but whose employee input was blank (no PFA) goes to "No payee recorded"
 * for that component, so nothing silently drops out of the reconciliation.
 *
 * remittedCodes: Set of component codes that have remittance in the pinned
 * template version (so an unassigned line is still found).
 */
function remittanceSchedules({ payslips, payPeriod, remittedCodes = null }) {
  const period = periodLabel(payPeriod);
  const payees = new Map();
  const componentTotals = new Map();
  const ordered = [...payslips].sort((left, right) => String(left.employeeSnapshot?.name || left.userId).localeCompare(String(right.employeeSnapshot?.name || right.userId)));
  for (const slip of ordered) {
    for (const line of slip.lines || []) {
      const remitted = line.remittancePayee || (remittedCodes && remittedCodes.has(line.code));
      if (!remitted || line.kind === 'info' || line.kind === 'earning') continue;
      const amountMinor = lineMinor(line);
      const shown = line.remittancePayee ? payeeName(line) : `${UNASSIGNED} (${line.name || line.code})`;
      const key = payeeKey(shown) || shown;
      if (!payees.has(key)) payees.set(key, { payee: shown, unassigned: !line.remittancePayee, rows: [], totalMinor: 0, components: new Map() });
      const group = payees.get(key);
      const payee = group.payee;
      const base = baseMinorOf(line);
      group.rows.push({
        period,
        payee,
        component: line.name || line.code,
        componentCode: line.code,
        kind: line.kind,
        employee: slip.employeeSnapshot?.name || slip.userId,
        employeeId: slip.employeeSnapshot?.employeeId || '',
        userId: slip.userId,
        employeeRef: line.remittanceEmployeeId || '',
        baseMinor: base,
        base: base === null ? '' : minorText(base),
        amountMinor,
        amount: minorText(amountMinor),
      });
      group.totalMinor += amountMinor;
      group.components.set(line.code, (group.components.get(line.code) || 0) + amountMinor);
      const total = componentTotals.get(line.code) || { code: line.code, name: line.name || line.code, kind: line.kind, totalMinor: 0 };
      total.totalMinor += amountMinor;
      componentTotals.set(line.code, total);
    }
  }
  const groups = [...payees.values()].sort((left, right) => left.payee.localeCompare(right.payee));
  return {
    period,
    payees: groups.map((group) => ({
      payee: group.payee,
      unassigned: group.unassigned,
      rows: group.rows,
      rowCount: group.rows.length,
      totalMinor: group.totalMinor,
      total: minorText(group.totalMinor),
      components: [...group.components.entries()].map(([code, minor]) => ({ code, totalMinor: minor, total: minorText(minor) })),
    })),
    components: [...componentTotals.values()].map((item) => ({ ...item, total: minorText(item.totalMinor) })),
    summaryRows: groups.flatMap((group) => group.rows),
    totalMinor: groups.reduce((sum, group) => sum + group.totalMinor, 0),
  };
}

/**
 * The reconciliation (spec 12 "done when"): for every remitted component,
 * the schedules' total equals the sum of that component over the run's
 * payslips, and the remitted tax equals the run's tax total. In kobo.
 */
/**
 * Do the schedules add up to the run? Each remitted component is checked
 * against two independent sources (review N1): the locked payslips' lines and
 * the run's own calculated rows (`templateResults`, the figures approvers
 * saw), and the tax total against the run summary. `runRows` may be omitted
 * (then only the payslips are compared).
 */
function reconcile(schedules, payslips, runSummaryTaxMinor, runRows = null) {
  const fromPayslips = new Map();
  for (const slip of payslips) {
    for (const line of slip.lines || []) fromPayslips.set(line.code, (fromPayslips.get(line.code) || 0) + lineMinor(line));
  }
  let fromRun = null;
  if (Array.isArray(runRows)) {
    fromRun = new Map();
    for (const row of runRows) {
      for (const line of row.lines || []) fromRun.set(line.code, (fromRun.get(line.code) || 0) + lineMinor(line));
    }
  }
  const components = schedules.components.map((component) => {
    const slips = fromPayslips.get(component.code) || 0;
    const calculated = fromRun ? (fromRun.get(component.code) || 0) : slips;
    return {
      code: component.code,
      name: component.name,
      scheduled: component.total,
      payslips: minorText(slips),
      run: minorText(calculated),
      matches: component.totalMinor === slips && component.totalMinor === calculated,
    };
  });
  const taxScheduled = schedules.components.filter((component) => component.kind === 'tax').reduce((sum, component) => sum + component.totalMinor, 0);
  const taxMatches = runSummaryTaxMinor === null || runSummaryTaxMinor === undefined ? true : taxScheduled === runSummaryTaxMinor;
  return { components, tax: { scheduled: minorText(taxScheduled), run: runSummaryTaxMinor === null || runSummaryTaxMinor === undefined ? null : minorText(runSummaryTaxMinor), matches: taxMatches }, matches: taxMatches && components.every((item) => item.matches) };
}

function scheduleFileName(base, payee, extension) {
  return `${base}-${payee}.${extension}`;
}

/** One file per payee plus the summary: a ZIP of CSVs, or one XLSX with a sheet each. */
async function remittanceBytes(schedules, { fileType = 'csv', payee = null, baseName = 'remittance', created } = {}) {
  const groups = payee ? schedules.payees.filter((group) => group.payee === payee) : schedules.payees;
  if (payee && groups.length === 0) return null;
  if (fileType === 'csv') {
    if (payee) return { bytes: toCsv(SCHEDULE_COLUMNS, groups[0].rows), extension: 'csv' };
    const entries = [{ name: `${baseName}-summary.csv`, data: toCsv(SCHEDULE_COLUMNS, schedules.summaryRows) }];
    for (const group of groups) entries.push({ name: scheduleFileName(baseName, group.payee, 'csv'), data: toCsv(SCHEDULE_COLUMNS, group.rows) });
    return { bytes: toZip(entries, { date: created }), extension: 'zip' };
  }
  const sheets = payee ? [] : [{ name: 'Summary', columns: SCHEDULE_COLUMNS, rows: schedules.summaryRows }];
  for (const group of groups) sheets.push({ name: group.payee, columns: SCHEDULE_COLUMNS, rows: group.rows });
  return { bytes: await toXlsx(sheets, { created }), extension: 'xlsx' };
}

// ---------------------------------------------------------------------------
// Payroll register (spec 10 item 5)
// ---------------------------------------------------------------------------

/** One row per payslip, one column per payslip line, then the totals. */
function registerTable(payslips) {
  const columns = [
    { header: 'Employee', key: 'employee', type: 'text' },
    { header: 'Employee ID', key: 'employeeId', type: 'text' },
    { header: 'Payslip', key: 'payslip', type: 'text' },
  ];
  const seen = new Map();
  for (const slip of payslips) {
    for (const line of [...(slip.lines || [])]) {
      if (!seen.has(line.code)) seen.set(line.code, { code: line.code, name: line.name || line.code, kind: line.kind });
    }
  }
  const kindOrder = { earning: 0, deduction: 1, tax: 2, employer_cost: 3, info: 4 };
  const lineColumns = [...seen.values()].sort((left, right) => (kindOrder[left.kind] ?? 9) - (kindOrder[right.kind] ?? 9));
  for (const line of lineColumns) columns.push({ header: line.kind === 'info' ? `${line.name} (info)` : line.name, key: `line:${line.code}`, type: 'money' });
  columns.push(
    { header: 'Gross', key: 'gross', type: 'money' },
    { header: 'Deductions', key: 'deductions', type: 'money' },
    { header: 'Tax', key: 'tax', type: 'money' },
    { header: 'Net pay', key: 'net', type: 'money' },
    { header: 'Employer cost', key: 'employerCost', type: 'money' },
  );
  const rows = [...payslips]
    .sort((left, right) => String(left.employeeSnapshot?.name || left.userId).localeCompare(String(right.employeeSnapshot?.name || right.userId)))
    .map((slip) => {
      const row = { employee: slip.employeeSnapshot?.name || slip.userId, employeeId: slip.employeeSnapshot?.employeeId || '', payslip: slip.payslipNumber || '' };
      const sums = { earning: 0, deduction: 0, tax: 0, employer_cost: 0 };
      for (const line of slip.lines || []) {
        const minor = lineMinor(line);
        row[`line:${line.code}`] = minorText(minor);
        if (sums[line.kind] !== undefined) sums[line.kind] += minor;
      }
      row.gross = minorText(sums.earning);
      row.deductions = minorText(sums.deduction);
      row.tax = minorText(sums.tax);
      row.net = minorText(toMinor(slip.netPay));
      row.employerCost = minorText(sums.earning + sums.employer_cost);
      return row;
    });
  return { columns, rows };
}

async function registerBytes(payslips, { fileType = 'csv', created } = {}) {
  const { columns, rows } = registerTable(payslips);
  if (fileType === 'csv') return toCsv(columns, rows, { bom: true });
  return toXlsx([{ name: 'Payroll register', columns, rows }], { created });
}

module.exports = {
  NIGERIAN_BANKS,
  BANK_FORMATS,
  DEFAULT_BANK_FORMAT,
  INTERNATIONAL_BANK_FORMAT,
  HOME_COUNTRY,
  bankCountryOf,
  bankFormatsFor,
  FILE_TYPES,
  KUDA_BUSINESS_PLACEHOLDER,
  STANDARD_COLUMNS,
  SCHEDULE_COLUMNS,
  NARRATION_MAX,
  NARRATION_PREFIX_MAX,
  DEFAULT_NARRATION_PREFIX,
  UNASSIGNED,
  bankOf,
  approvedAccountOf,
  accountProblem,
  payeeName,
  lookalikeBank,
  narrationFor,
  validNarrationPrefix,
  bankFileRows,
  bankFileBytes,
  remittanceSchedules,
  reconcile,
  remittanceBytes,
  registerTable,
  registerBytes,
  toMinor,
  minorText,
  lineMinor,
  periodLabel,
};

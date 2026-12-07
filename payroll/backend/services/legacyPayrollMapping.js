'use strict';

/**
 * Legacy salary-profile payroll -> Pay Templates (SS-16 phase 6, build spec
 * section 11). Pure: no database access, so every rule here is unit-tested.
 *
 * Three jobs:
 * 1. templateFromLegacy(): one PayTemplate per group of employees who share a
 *    legacy tax rule version (pack) and currency. The pack's PAYE bands become
 *    a tax component, its flat-percent statutory rules become deduction or
 *    employer-cost components, and every recurring deduction type in use
 *    becomes a deduction fed by an employee input.
 * 2. inputsFromProfile(): one employee's legacy setup (basic salary,
 *    allowances by type, recurring deductions, tax fields) as that template's
 *    pay inputs, for the assignment.
 * 3. runInputsFromPayslip() + compareToLegacy(): the reconciliation. The
 *    template runs on the inputs the migration stored for the employee, plus
 *    the one-off pay on their last legacy payslip as run inputs; its net pay,
 *    PAYE and employer cost are compared with that payslip's, in kobo.
 *
 * The tax component uses the legacy engine's own method: 'annualized'
 * (this period x 12 through the annual bands, / 12). Changing it to
 * 'cumulative' mid-year needs opening year-to-date figures; the report says so.
 *
 * Anything that cannot be carried over exactly is listed as `unmapped` with a
 * plain reason instead of guessed. Reconciliation then shows whether it
 * mattered for the last run. Source data is never changed here.
 *
 * Never put a bank account number in anything this returns: nothing here
 * reads bank accounts.
 */

const crypto = require('crypto');
const { _internal: engineInternal, RESERVED_NAMES, PAY_SETUP_COLUMN_NAMES, CODE_PATTERN } = require('./PayTemplateEngine');
const { NIGERIA_STATES } = require('./payTemplateStarters');

const { parseAmountToMinor, minorToString } = engineInternal;

const ROUND_KOBO = Object.freeze({ unit: 0.01, mode: 'half_up' });
const LOCKED_LEGACY_RUN_STATUSES = Object.freeze(['approved', 'exported', 'processing_payment', 'partially_paid', 'paid']);
const LOCKED_LEGACY_PAYSLIP_STATUSES = Object.freeze(['approved', 'exported', 'processing', 'paid', 'disputed']);
// Legacy runs that are not finished. Any of these blocks the switch (spec 11):
// finalize or retract them first. A legacy run ends at 'exported' (finalize).
// No legacy path moves a run to 'paid', 'processing_payment' or
// 'partially_paid' (process-payment is finalize under another name), so a
// run in any of those is finished too.
const IN_FLIGHT_LEGACY_RUN_STATUSES = Object.freeze([
  'draft', 'calculating', 'calculated', 'pending_review', 'pending_approval', 'approved',
  'finalizing', 'retracting',
]);
const IN_FLIGHT_CYCLE_STATUSES = Object.freeze([
  'calculating', 'needs_attention', 'calculated', 'pending_approval', 'releasing', 'release_failed', 'partially_failed',
]);

// Earnings on a legacy profile or payslip, by type, and the template input they become.
const EARNING_INPUT = Object.freeze({ basic: 'basic', hra: 'housing', transport: 'transport' });
// One-off earnings on a payslip (approved compensation requests, arrears) become the run-scope `bonus`.
const ONE_OFF_EARNINGS = new Set(['bonus', 'commission', 'incentive', 'overtime', 'arrears', 'gratuity']);
// Earnings that are never plain taxable cash.
const NOT_PLAIN_CASH_EARNINGS = new Set(['benefit_in_kind', 'reimbursement']);

// Legacy statutory base formulas and the template expression for each.
const BASE_FORMULAS = Object.freeze({
  grossPay: 'gross',
  basicSalary: 'basic',
  'statutoryBases.pensionablePay': '(basic + housing + transport)',
  'statutoryBases.socialSecurityPay': 'gross_taxable',
  'statutoryBases.insurablePay': 'gross_taxable',
  taxableIncome: 'gross_taxable',
});
// Rule fields that change the amount in ways a plain "base x rate" cannot.
const UNSUPPORTED_RULE_FIELDS = Object.freeze([
  'rateFormula', 'capFormula', 'floorFormula', 'minimumContributionFormula', 'maximumContributionFormula',
  'whenFormula', 'applyWhenFormula', 'thresholdFormula',
]);
// Known statutory liabilities and the codes the starter template uses for them.
const LIABILITY_CODES = Object.freeze({
  NG_PENSION_EMPLOYEE: 'pension_ee',
  NG_PENSION_EMPLOYER: 'pension_er',
});

// The Nigeria Tax Act 2025 rules as the legacy pack writes them (TaxJurisdictionService, NG-2026-NTA).
const NG_RENT_RELIEF_FORMULA = 'min(500000, employeeFields.annualRentPaid * 0.20)';
const NG_TAXABLE_WITH_RENT_RELIEF = 'max(0, annualizedTaxableIncome - rentRelief)';
const PLAIN_TAXABLE_FORMULAS = new Set(['', 'annualizedTaxableIncome', 'max(0, annualizedTaxableIncome)']);
const PLAIN_TAX_AFTER_FORMULAS = new Set(['', 'annualTaxBeforeAdjustments']);
const EXEMPT_AFTER_PATTERN = /^if\(\s*annualizedGrossPay\s*<=\s*(\d+(?:\.\d+)?)\s*,\s*0\s*,\s*annualTaxBeforeAdjustments\s*\)$/;
const TAX_YEAR_START = Object.freeze({ calendar: 1, south_africa_mar_1: 3 });

function compact(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function toMinor(value) {
  const number = Number(value || 0);
  if (!Number.isFinite(number)) return 0n;
  return parseAmountToMinor(String(number), 'amount').minor;
}

function moneyString(minor) {
  return minorToString(BigInt(minor));
}

/** A legacy amount as a pay input value ("250000.00"), or null when it has more than 2 decimal places. */
function moneyInput(value) {
  const number = Number(value || 0);
  if (!Number.isFinite(number) || number < 0) return null;
  const { minor, lostPrecision } = parseAmountToMinor(String(number), 'amount');
  return lostPrecision ? null : moneyString(minor);
}

function usableCode(code) {
  return CODE_PATTERN.test(code) && !RESERVED_NAMES.has(code) && !PAY_SETUP_COLUMN_NAMES.has(code) && code.length <= 40;
}

/** `ded_<type>` for a recurring deduction type ("Loan Repayment" -> ded_loan_repayment). */
function deductionKey(type) {
  const slug = String(type || 'other').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30) || 'other';
  const key = `ded_${slug}`;
  return usableCode(key) ? key : 'ded_other';
}

function deductionLabel(type) {
  const words = String(type || 'other').replace(/[_-]+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Other deduction';
}

function isActiveOn(item, date) {
  if (!item || item.isActive === false) return false;
  const at = date instanceof Date ? date : new Date(date || Date.now());
  const from = item.effectiveFrom || item.startDate;
  const to = item.effectiveTo || item.endDate;
  if (from && new Date(from) > at) return false;
  if (to && new Date(to) < at) return false;
  return true;
}

function sourceKeyOf(organizationId, attempt, group) {
  const digest = crypto.createHash('sha256')
    .update(`${organizationId}|${attempt}|${group.configId || '-'}|${group.versionId || '-'}|${group.currency}`)
    .digest('hex')
    .slice(0, 24);
  return `legacy-${attempt}-${digest}`;
}

// ---------------------------------------------------------------------------
// The tax rules of a legacy pack version
// ---------------------------------------------------------------------------

/** Annual bands from legacy brackets { min, max, rate }, or an error when they are not contiguous from 0. */
function bandsFrom(brackets) {
  if (!Array.isArray(brackets) || brackets.length === 0) return { error: 'The tax rule has no bands.' };
  const sorted = [...brackets].sort((left, right) => Number(left.min || 0) - Number(right.min || 0));
  const bands = [];
  let expectedMin = 0;
  for (let index = 0; index < sorted.length; index += 1) {
    const band = sorted[index];
    if (band.minFormula || band.maxFormula) return { error: 'The tax bands are worked out by formulas.' };
    if (Number(band.min || 0) !== expectedMin) return { error: 'The tax bands have a gap or an overlap.' };
    const last = index === sorted.length - 1;
    const max = band.max === null || band.max === undefined ? null : Number(band.max);
    if (max === null && !last) return { error: 'An open-ended tax band is not the last one.' };
    const rate = Number(band.rate);
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) return { error: 'A tax band rate is not a percentage.' };
    bands.push({ upTo: max, rate });
    if (max !== null) expectedMin = max;
  }
  if (bands[bands.length - 1].upTo !== null) bands.push({ upTo: null, rate: bands[bands.length - 1].rate });
  return { bands };
}

/**
 * How the pack's income tax maps to a template tax component, or the reason it
 * cannot. `rentRelief` says the NTA 2025 rent relief is part of it.
 */
function mapIncomeTax(incomeTax = {}) {
  const strategy = incomeTax.strategy || 'none';
  if (strategy === 'none') return { none: true };
  if (strategy !== 'progressive_bands') {
    return { error: `The legacy tax rule uses the "${strategy}" method, which has no Pay Template equivalent yet. Add the tax line to the template by hand.` };
  }
  if (incomeTax.bracketSetFormula || incomeTax.bracketSets) return { error: 'The legacy tax rule picks different bands per employee.' };
  if (incomeTax.minimumTax) return { error: 'The legacy tax rule has a minimum tax.' };
  const derived = incomeTax.derivedFormulas || {};
  const derivedKeys = Object.keys(derived);
  const taxableFormula = compact(incomeTax.taxableAnnualFormula);
  let rentRelief = false;
  if (derivedKeys.length === 1 && compact(derived.rentRelief) === NG_RENT_RELIEF_FORMULA && taxableFormula === NG_TAXABLE_WITH_RENT_RELIEF) {
    rentRelief = true;
  } else if (derivedKeys.length > 0 || !PLAIN_TAXABLE_FORMULAS.has(taxableFormula)) {
    return { error: `The legacy taxable-income formula "${taxableFormula || '(derived)'}" could not be converted.` };
  }
  const afterFormula = compact(incomeTax.annualTaxAfterFormula);
  let exemptWhen = null;
  if (!PLAIN_TAX_AFTER_FORMULAS.has(afterFormula)) {
    const match = EXEMPT_AFTER_PATTERN.exec(afterFormula);
    if (!match) return { error: `The legacy tax adjustment "${afterFormula}" could not be converted.` };
    exemptWhen = `gross * 12 <= ${match[1]}`;
  }
  const additional = compact(incomeTax.additionalWithholdingFormula);
  if (additional && additional !== '0' && additional !== 'employeeFields.additionalWithholding') {
    return { error: `The legacy additional-withholding formula "${additional}" could not be converted.` };
  }
  const { bands, error } = bandsFrom(incomeTax.brackets);
  if (error) return { error };
  return { bands, rentRelief, exemptWhen, additionalWithholding: additional === 'employeeFields.additionalWithholding' };
}

/** One flat-percent statutory rule as a component, or the reason it cannot be one. */
function mapStatutoryRule(rule = {}, { nigeria }) {
  const name = rule.name || rule.liabilityCode || 'Statutory contribution';
  if (rule.strategy !== 'flat_percent') return { error: `"${name}" uses the "${rule.strategy || 'unknown'}" method, which has no Pay Template equivalent yet.` };
  const unsupported = UNSUPPORTED_RULE_FIELDS.filter((field) => rule[field]);
  if (unsupported.length > 0) return { error: `"${name}" has a cap, floor or condition, which is not carried over.` };
  const rate = Number(rule.rate);
  if (!Number.isFinite(rate) || rate < 0) return { error: `"${name}" has no fixed rate.` };
  const base = BASE_FORMULAS[compact(rule.baseFormula || 'grossPay')];
  if (!base) return { error: `"${name}" is worked out on "${rule.baseFormula}", which could not be converted.` };
  const employer = rule.payer === 'employer';
  const liability = String(rule.liabilityCode || '').toUpperCase();
  let code = LIABILITY_CODES[liability] || `${employer ? 'er' : 'ee'}_${String(liability || name).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')}`.slice(0, 40);
  if (!usableCode(code)) code = employer ? 'er_statutory' : 'ee_statutory';
  const pension = String(rule.type || '').toLowerCase() === 'pension';
  const remittance = nigeria && pension
    ? { payee: 'employee_input', value: 'pfa', employeeIdInput: 'rsa_pin' }
    : (rule.remittanceAuthority ? { payee: 'fixed', value: String(rule.remittanceAuthority).slice(0, 120) } : undefined);
  return {
    component: {
      code,
      name: employer ? `${rule.name || 'Employer contribution'}` : `${rule.name || 'Employee contribution'}`,
      kind: employer ? 'employer_cost' : 'deduction',
      formula: `${base} * ${String(rate / 100)}`,
      showOnPayslip: true,
      rounding: ROUND_KOBO,
      ...(remittance ? { remittance } : {}),
      active: true,
    },
    reducesTaxable: !employer && Boolean(rule.reducesTaxableIncome),
    optInField: rule.applyOptInField || null,
  };
}

// ---------------------------------------------------------------------------
// The template for a group of employees
// ---------------------------------------------------------------------------

function moneyDef(key, label, scope = 'employee', required = false) {
  return { key, label, type: 'money', scope, required, sensitive: false };
}

function earning(code, name, sortOrder) {
  return { code, name, kind: 'earning', formula: code, taxable: true, showOnPayslip: true, rounding: ROUND_KOBO, sortOrder, active: true };
}

/** Recurring deduction types in use by these profiles: { key: { label, rate: Boolean } }. */
function deductionTypesOf(profiles, asOf) {
  const types = new Map();
  for (const profile of profiles) {
    for (const deduction of profile.recurringDeductions || []) {
      if (!isActiveOn(deduction, asOf) || deduction.isPreTax) continue;
      const key = deductionKey(deduction.type);
      const entry = types.get(key) || { label: deductionLabel(deduction.type), rate: false };
      if (deduction.isPercentage) entry.rate = true;
      types.set(key, entry);
    }
  }
  return types;
}

/**
 * The PayTemplate content for one group: { content, unmapped, notes, reconcile }.
 * `group` is { name, countryCode, currency, version (the legacy rule version or null), profiles, sourceKey }.
 * `reconcile.taxCodes` are the template lines that make up legacy "income tax"
 * (the tax line, plus additional withholding, which the legacy engine adds to it).
 */
function templateFromLegacy(group, { asOf = new Date() } = {}) {
  const unmapped = [];
  const notes = [];
  const version = group.version || null;
  const countryCode = /^[A-Z]{2}$/.test(String(group.countryCode || '')) ? group.countryCode : null;
  const nigeria = countryCode === 'NG';
  const profiles = group.profiles || [];

  const inputs = [
    moneyDef('basic', 'Basic salary', 'employee', true),
    moneyDef('housing', 'Housing allowance'),
    moneyDef('transport', 'Transport allowance'),
    moneyDef('other_allowance', 'Other allowances'),
    moneyDef('bonus', 'Bonus and other one-off pay', 'run'),
  ];
  const components = [
    earning('basic', 'Basic salary', 10),
    earning('housing', 'Housing allowance', 20),
    earning('transport', 'Transport allowance', 30),
    earning('other_allowance', 'Other allowances', 40),
    earning('bonus', 'Bonus and other one-off pay', 50),
  ];
  let sortOrder = 60;
  const reducingCodes = [];
  const taxCodes = [];
  let tax = null;

  if (!version) {
    unmapped.push({ code: 'NO_TAX_RULES', message: 'These employees have no legacy tax rule version, so the template has no tax line. Add one before switching.' });
  } else {
    const incomeTax = mapIncomeTax(version.incomeTax || {});
    if (incomeTax.error) unmapped.push({ code: 'TAX_NOT_CONVERTED', message: incomeTax.error });
    else if (incomeTax.none) notes.push('The legacy rules withhold no income tax, so the template has no tax line.');
    else tax = incomeTax;

    for (const rule of version.statutoryRules || []) {
      const mapped = mapStatutoryRule(rule, { nigeria });
      if (mapped.error) {
        unmapped.push({ code: 'STATUTORY_NOT_CONVERTED', message: mapped.error });
        continue;
      }
      if (components.some((component) => component.code === mapped.component.code)) {
        unmapped.push({ code: 'STATUTORY_DUPLICATE', message: `"${mapped.component.name}" appears twice in the legacy rules; only the first was kept.` });
        continue;
      }
      components.push({ ...mapped.component, sortOrder });
      sortOrder += 10;
      if (mapped.reducesTaxable) reducingCodes.push(mapped.component.code);
      if (mapped.optInField === 'pensionOptIn') {
        const optedOut = profiles.filter((profile) => profile.statutoryContributions?.pensionOptIn === false).length;
        if (optedOut > 0) {
          unmapped.push({ code: 'PENSION_OPT_OUT', message: `${optedOut} ${optedOut === 1 ? 'employee has' : 'employees have'} opted out of "${mapped.component.name}". The template charges it to everyone; change those employees' setup by hand.` });
        }
      }
    }
  }

  if (tax?.rentRelief) {
    inputs.push(moneyDef('annual_rent', 'Annual rent paid'));
    components.push({
      code: 'rent_relief', name: 'Rent relief', kind: 'info', formula: 'min(500000, annual_rent * 0.20) / 12',
      showOnPayslip: false, rounding: ROUND_KOBO, sortOrder, active: true,
    });
    sortOrder += 10;
  }

  if (tax) {
    const reductions = [...reducingCodes, ...(tax.rentRelief ? ['min(500000, annual_rent * 0.20) / 12'] : [])];
    const taxableFormula = reductions.length > 0 ? `max(0, gross_taxable - ${reductions.join(' - ')})` : 'max(0, gross_taxable)';
    components.push({
      code: 'paye',
      name: nigeria ? 'PAYE tax' : 'Income tax',
      kind: 'tax',
      tax: {
        taxableFormula,
        bands: tax.bands,
        method: 'annualized',
        ...(tax.exemptWhen ? { exemptWhenFormula: tax.exemptWhen } : {}),
        allowRefund: false,
      },
      showOnPayslip: true,
      rounding: ROUND_KOBO,
      ...(nigeria ? { remittance: { payee: 'employee_input', value: 'state_of_residence', employeeIdInput: 'tax_id' } } : {}),
      sortOrder,
      active: true,
    });
    sortOrder += 10;
    taxCodes.push('paye');
    notes.push('Tax is worked out the way the legacy engine did it ("annualized": this month x 12 through the annual bands, then / 12). Changing to "cumulative" mid-year needs each employee\'s opening year-to-date figures.');
    if (tax.additionalWithholding && profiles.some((profile) => Number(profile.taxConfig?.employeeTaxInputs?.additionalWithholding || 0) > 0)) {
      inputs.push(moneyDef('additional_withholding', 'Additional tax withheld'));
      components.push({
        code: 'additional_withholding', name: 'Additional tax withheld', kind: 'deduction', formula: 'additional_withholding',
        showOnPayslip: true, rounding: ROUND_KOBO, sortOrder, active: true,
      });
      sortOrder += 10;
      taxCodes.push('additional_withholding');
    }
  }

  for (const [key, entry] of deductionTypesOf(profiles, asOf)) {
    inputs.push(moneyDef(key, entry.label));
    if (entry.rate) inputs.push({ key: `${key}_rate`, label: `${entry.label} (% of gross)`, type: 'number', scope: 'employee', required: false, sensitive: false });
    components.push({
      code: key,
      name: entry.label,
      kind: 'deduction',
      formula: entry.rate ? `${key} + gross * ${key}_rate / 100` : key,
      showOnPayslip: true,
      rounding: ROUND_KOBO,
      sortOrder,
      active: true,
    });
    sortOrder += 10;
  }

  if (nigeria) {
    inputs.push({
      key: 'state_of_residence', label: 'State of residence', type: 'select', scope: 'employee',
      required: false, sensitive: false, options: NIGERIA_STATES.map((state) => ({ value: state.value, label: state.label })),
    });
    inputs.push({ key: 'pfa', label: 'Pension fund administrator (PFA)', type: 'text', scope: 'employee', required: false, sensitive: true });
    notes.push('State of residence and PFA were not recorded by the legacy setup. Fill them in on each employee so PAYE and pension schedules group by payee.');
  }
  inputs.push({ key: 'tax_id', label: 'Tax ID', type: 'text', scope: 'employee', required: false, sensitive: true });
  if (nigeria) inputs.push({ key: 'rsa_pin', label: 'RSA PIN', type: 'text', scope: 'employee', required: false, sensitive: true });

  const startMonth = TAX_YEAR_START[version?.taxYear?.mode || 'calendar'];
  if (!startMonth) {
    unmapped.push({ code: 'TAX_YEAR', message: `The legacy tax year (${version.taxYear.mode}) does not start on the 1st of a month, so the template uses January. Check the tax year before switching.` });
  }

  const content = {
    name: String(group.name || 'Migrated pay template').slice(0, 120),
    countryCode,
    currency: group.currency,
    payFrequency: 'monthly',
    taxYear: { startMonth: startMonth || 1 },
    inputs,
    components,
  };
  return { content, unmapped, notes, reconcile: { taxCodes } };
}

// ---------------------------------------------------------------------------
// An employee's legacy setup as pay inputs
// ---------------------------------------------------------------------------

/** As a template: one with every input inputsFromProfile can set (for payView). */
const ALL_INPUTS = Object.freeze({ allInputs: true });

function inputKeys(content) {
  if (content?.allInputs) return { has: () => true };
  return new Set((content.inputs || []).map((def) => def.key));
}

function addMinor(values, key, minor) {
  values.set(key, (values.get(key) || 0n) + minor);
}

/**
 * The employee's legacy profile as pay inputs of the template:
 * { values, unmapped }. Only what the template has an input for is set.
 * Sensitive values (tax ID, RSA PIN) are carried over as they are: the pay
 * setup screen masks them.
 */
function inputsFromProfile(profile, content, { asOf = new Date() } = {}) {
  const keys = inputKeys(content);
  const unmapped = [];
  const money = new Map();
  const payBasis = profile.workTerms?.payBasis || (profile.compensationBasis === 'hourly' ? 'hourly' : 'salary');
  if (payBasis !== 'salary') {
    unmapped.push({ code: 'PAY_BASIS', message: `Paid ${payBasis === 'fixed_contract' ? 'by contract' : `by the ${payBasis === 'hourly' ? 'hour' : 'day'}`}; Pay Templates pay a monthly salary, so basic salary was left at 0.` });
    addMinor(money, 'basic', 0n);
  } else {
    addMinor(money, 'basic', toMinor(profile.basicSalary));
  }
  if (profile.payFrequency && profile.payFrequency !== 'monthly') {
    unmapped.push({ code: 'PAY_FREQUENCY', message: `Paid ${profile.payFrequency}; Pay Templates pay monthly.` });
  }
  for (const allowance of profile.allowances || []) {
    if (!isActiveOn(allowance, asOf)) continue;
    const label = allowance.name || allowance.type;
    const plainCash = allowance.paymentKind !== 'non_cash' && allowance.isTaxable !== false
      && ['jurisdiction_default', 'taxable', undefined, null, ''].includes(allowance.taxTreatment);
    if (!plainCash) {
      unmapped.push({ code: 'ALLOWANCE_TAX_TREATMENT', message: `Allowance "${label}" is non-cash, non-taxable or partly taxable. It was added to other allowances as fully taxable; check it.` });
    }
    addMinor(money, EARNING_INPUT[allowance.type] || 'other_allowance', toMinor(allowance.amount));
  }
  for (const benefit of profile.benefitItems || []) {
    if (!isActiveOn(benefit, asOf)) continue;
    unmapped.push({ code: 'BENEFIT', message: `Benefit "${benefit.name}" is not carried over. Add it to the template if it should be paid or taxed.` });
  }
  for (const deduction of profile.recurringDeductions || []) {
    if (!isActiveOn(deduction, asOf) || deduction.isPreTax) continue;
    const key = deductionKey(deduction.type);
    if (deduction.isPercentage) {
      const rateKey = `${key}_rate`;
      if (keys.has(rateKey)) {
        // Rates add up when one employee has two of the same type.
        money.set(rateKey, (money.get(rateKey) || 0) + Number(deduction.percentage || 0));
      }
    } else {
      addMinor(money, key, toMinor(deduction.amount));
    }
    if (deduction.type === 'loan_repayment' && Number(deduction.remainingAmount || 0) > 0) {
      unmapped.push({ code: 'LOAN_BALANCE', message: `Loan "${deduction.name}" stops at its balance in the legacy engine. The template deducts the monthly amount until HR removes it.` });
    }
  }
  const taxInputs = profile.taxConfig?.employeeTaxInputs || {};
  if (keys.has('annual_rent')) addMinor(money, 'annual_rent', toMinor(taxInputs.annualRentPaid));
  if (keys.has('additional_withholding')) addMinor(money, 'additional_withholding', toMinor(taxInputs.additionalWithholding));
  if (profile.taxConfig?.withholdingMode === 'employee_responsible') {
    unmapped.push({ code: 'EMPLOYEE_RESPONSIBLE_TAX', message: 'This employee pays their own tax in the legacy setup. The template withholds PAYE; change their setup by hand.' });
  }
  if ((profile.statutoryContributions?.exemptions || []).length > 0) {
    unmapped.push({ code: 'STATUTORY_EXEMPTION', message: 'This employee has an approved statutory exemption, which is not carried over.' });
  }

  const values = {};
  for (const [key, value] of money) {
    if (!keys.has(key)) continue;
    if (typeof value === 'bigint') {
      if (value > 0n || key === 'basic') values[key] = moneyString(value);
    } else if (value > 0) {
      values[key] = value;
    }
  }
  if (keys.has('tax_id') && profile.taxConfig?.taxId) values.tax_id = String(profile.taxConfig.taxId).trim().slice(0, 200);
  if (keys.has('rsa_pin') && profile.statutoryContributions?.pensionAccountNumber) {
    values.rsa_pin = String(profile.statutoryContributions.pensionAccountNumber).trim().slice(0, 200);
  }
  return { values, unmapped };
}

const PENSION_OPT_OUT = { code: 'PENSION_OPT_OUT', message: 'Opted out of pension in the salary profile. The template charges pension to everyone on it.' };

/**
 * What a salary profile pays, as the migration sees it (SS-16 phase 6 delta
 * reviews S-1, S-2, S-A): the inputs it maps to for `content` (every input by
 * default), and what it has that a template cannot carry, as code counts
 * ("BENEFIT#1", "BENEFIT#2"). Codes, not messages: renaming an allowance or a
 * benefit is not a pay change (N-f). `messages` (per code) is for display only.
 * Bookkeeping such as tax validation metadata, subdocument ids or legacy-only
 * tax knobs does not appear, so saving the same pay is not a change.
 */
function payView(profile, content = ALL_INPUTS) {
  const plain = typeof profile?.toObject === 'function' ? profile.toObject({ depopulate: true }) : (profile || {});
  const { values, unmapped } = inputsFromProfile(plain, content);
  const items = [...unmapped];
  if (plain.statutoryContributions?.pensionOptIn === false) items.push(PENSION_OPT_OUT);
  const messages = {};
  for (const item of items) (messages[item.code] = messages[item.code] || []).push(item.message);
  const notes = Object.keys(messages).sort().flatMap((code) => messages[code].map((_, index) => `${code}#${index + 1}`));
  const sortedValues = Object.fromEntries(Object.keys(values).sort().map((key) => [key, values[key]]));
  return { values: sortedValues, notes, messages };
}

// ---------------------------------------------------------------------------
// Reconciliation: the last legacy payslip against the template
// ---------------------------------------------------------------------------

function isStatutoryDeduction(deduction) {
  const meta = deduction.metadata || {};
  if (meta.source === 'time-attendance') return false;
  return Boolean(meta.liabilityCode || meta.source || meta.remittanceAuthority);
}

/**
 * What the reconciliation takes from a legacy payslip: { runInputs, notes }.
 * Only one-off pay (approved compensation requests, arrears) becomes a run
 * input (`bonus`). Everything recurring comes from the inputs the migration
 * stored for the employee, never from the payslip: rebuilding them from the
 * payslip would make a wrong stored input (a basic of 0, a wrong deduction
 * rate) reconcile anyway. `notes` name pay on the payslip the template
 * cannot reproduce; the comparison shows whether it mattered.
 */
function runInputsFromPayslip(payslip, content) {
  const keys = inputKeys(content);
  const notes = [];
  let oneOff = 0n;
  for (const item of payslip.earnings || []) {
    const amount = toMinor(item.amount);
    const taxableAmount = item.taxableAmount === null || item.taxableAmount === undefined ? amount : toMinor(item.taxableAmount);
    if (item.taxable === false || taxableAmount !== amount || item.cashPayable === false || NOT_PLAIN_CASH_EARNINGS.has(item.type)) {
      notes.push({ code: 'EARNING_NOT_PLAIN', message: `"${item.name || item.type}" on the legacy payslip is non-taxable, partly taxable or non-cash.` });
    }
    if (ONE_OFF_EARNINGS.has(item.type)) oneOff += amount;
  }
  for (const item of payslip.deductions || []) {
    if (item.type === 'income_tax' || isStatutoryDeduction(item)) continue;
    if (!keys.has(deductionKey(item.metadata?.originalType || item.type))) {
      notes.push({ code: 'DEDUCTION_NOT_IN_TEMPLATE', message: `"${item.name || item.type}" on the legacy payslip has no matching line in the template.` });
    }
  }
  const runScope = new Set((content.inputs || []).filter((def) => def.scope === 'run').map((def) => def.key));
  const runInputs = {};
  if (oneOff > 0n) {
    if (runScope.has('bonus')) runInputs.bonus = moneyString(oneOff);
    else notes.push({ code: 'ONE_OFF_NOT_IN_TEMPLATE', message: 'One-off pay on the legacy payslip has no bonus run input in the template.' });
  }
  return { runInputs, notes };
}

/** Net pay, income tax and employer cost on a legacy payslip, in kobo. */
function legacyFigures(payslip) {
  const grossMinor = toMinor(payslip.earningsSummary?.grossPay);
  const payeMinor = (payslip.deductions || [])
    .filter((item) => item.type === 'income_tax')
    .reduce((sum, item) => sum + toMinor(item.amount), 0n);
  const employerMinor = (payslip.employerContributions || []).reduce((sum, item) => sum + toMinor(item.amount), 0n);
  return { gross: grossMinor, net: toMinor(payslip.netPay), paye: payeMinor, employerCost: grossMinor + employerMinor };
}

/** The same figures from a PayTemplateEngine result. */
function templateFigures(result, taxCodes = ['paye']) {
  const minor = result?.totals?.minor || {};
  const taxSet = new Set(taxCodes);
  const paye = (result?.lines || [])
    .filter((line) => line.kind === 'tax' || taxSet.has(line.code))
    .reduce((sum, line) => sum + BigInt(line.amountMinor || 0), 0n);
  return { gross: BigInt(minor.gross || 0), net: BigInt(minor.net || 0), paye, employerCost: BigInt(minor.employerCost || 0) };
}

const COMPARED = Object.freeze([
  ['net', 'Net pay'],
  ['paye', 'PAYE / income tax'],
  ['employerCost', 'Employer cost'],
]);

/**
 * { ok, legacy, template, differences } with amounts as "0.00" strings.
 * ok only when net pay, PAYE and employer cost agree to the kobo and the
 * engine reported no blocking error. Gross is shown, not compared: a gross
 * difference always shows up in net pay too.
 */
function compareToLegacy(payslip, result, taxCodes) {
  const legacy = legacyFigures(payslip);
  const template = templateFigures(result, taxCodes);
  const differences = [];
  if ((result?.errors || []).length > 0) {
    differences.push({ field: 'errors', label: 'Template errors', message: result.errors.map((error) => error.message).join('; ') });
  }
  for (const [field, label] of COMPARED) {
    if (legacy[field] !== template[field]) {
      differences.push({ field, label, legacy: moneyString(legacy[field]), template: moneyString(template[field]), difference: moneyString(template[field] - legacy[field]) });
    }
  }
  const asStrings = (figures) => Object.fromEntries(Object.entries(figures).map(([key, value]) => [key, moneyString(value)]));
  return { ok: differences.length === 0, legacy: asStrings(legacy), template: asStrings(template), differences };
}

module.exports = {
  templateFromLegacy,
  inputsFromProfile,
  payView,
  ALL_INPUTS,
  runInputsFromPayslip,
  compareToLegacy,
  legacyFigures,
  templateFigures,
  mapIncomeTax,
  mapStatutoryRule,
  deductionKey,
  sourceKeyOf,
  toMinor,
  moneyString,
  moneyInput,
  LOCKED_LEGACY_RUN_STATUSES,
  LOCKED_LEGACY_PAYSLIP_STATUSES,
  IN_FLIGHT_LEGACY_RUN_STATUSES,
  IN_FLIGHT_CYCLE_STATUSES,
};

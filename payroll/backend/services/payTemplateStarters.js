'use strict';

/**
 * Starter Pay Templates (SS-16, build spec section 6).
 *
 * Code constants only: nothing here reads or writes the database. The template
 * API (phase 2) copies a starter into an organisation's own PayTemplate, which
 * HR can then edit or delete.
 */

const NIGERIA_STARTER_DISCLAIMER = 'Starter template based on the Nigeria Tax Act 2025 and common statutory rates. '
  + 'Your organisation is responsible for confirming rates with its tax adviser.';

const NIGERIA_CONTRACT_DISCLAIMER = 'Starter template for contract staff, with no PAYE, pension or NHF. '
  + 'Your organisation is responsible for confirming rates, and who counts as a contractor, with its tax adviser.';

/** The 36 states of Nigeria plus the Federal Capital Territory. */
const NIGERIA_STATES = Object.freeze([
  { value: 'AB', label: 'Abia' },
  { value: 'AD', label: 'Adamawa' },
  { value: 'AK', label: 'Akwa Ibom' },
  { value: 'AN', label: 'Anambra' },
  { value: 'BA', label: 'Bauchi' },
  { value: 'BY', label: 'Bayelsa' },
  { value: 'BE', label: 'Benue' },
  { value: 'BO', label: 'Borno' },
  { value: 'CR', label: 'Cross River' },
  { value: 'DE', label: 'Delta' },
  { value: 'EB', label: 'Ebonyi' },
  { value: 'ED', label: 'Edo' },
  { value: 'EK', label: 'Ekiti' },
  { value: 'EN', label: 'Enugu' },
  { value: 'FC', label: 'Federal Capital Territory' },
  { value: 'GO', label: 'Gombe' },
  { value: 'IM', label: 'Imo' },
  { value: 'JI', label: 'Jigawa' },
  { value: 'KD', label: 'Kaduna' },
  { value: 'KN', label: 'Kano' },
  { value: 'KT', label: 'Katsina' },
  { value: 'KE', label: 'Kebbi' },
  { value: 'KO', label: 'Kogi' },
  { value: 'KW', label: 'Kwara' },
  { value: 'LA', label: 'Lagos' },
  { value: 'NA', label: 'Nasarawa' },
  { value: 'NI', label: 'Niger' },
  { value: 'OG', label: 'Ogun' },
  { value: 'ON', label: 'Ondo' },
  { value: 'OS', label: 'Osun' },
  { value: 'OY', label: 'Oyo' },
  { value: 'PL', label: 'Plateau' },
  { value: 'RI', label: 'Rivers' },
  { value: 'SO', label: 'Sokoto' },
  { value: 'TA', label: 'Taraba' },
  { value: 'YO', label: 'Yobe' },
  { value: 'ZA', label: 'Zamfara' },
].map(Object.freeze));

const money = (key, label, scope, required = false) => ({ key, label, type: 'money', scope, required, sensitive: false });
const sensitiveText = (key, label) => ({ key, label, type: 'text', scope: 'employee', required: false, sensitive: true });

const ROUND_KOBO = { unit: 0.01, mode: 'half_up' };

function earning(code, name, sortOrder) {
  return {
    code, name, kind: 'earning', formula: code, taxable: true, showOnPayslip: true,
    rounding: ROUND_KOBO, sortOrder, active: true,
  };
}

const NIGERIA_STARTER_TEMPLATE = {
  key: 'ng-standard',
  name: 'Nigeria – Standard staff',
  countryCode: 'NG',
  currency: 'NGN',
  payFrequency: 'monthly',
  taxYear: { startMonth: 1 },
  disclaimer: NIGERIA_STARTER_DISCLAIMER,
  inputs: [
    money('basic', 'Basic salary', 'employee', true),
    money('housing', 'Housing allowance', 'employee', true),
    money('transport', 'Transport allowance', 'employee', true),
    money('other_allowance', 'Other allowance', 'employee'),
    money('bonus', 'Bonus', 'run'),
    money('arrears', 'Arrears', 'run'),
    money('other_deduction', 'Other deduction', 'run'),
    money('annual_rent', 'Annual rent paid', 'employee'),
    {
      key: 'state_of_residence', label: 'State of residence', type: 'select', scope: 'employee',
      required: true, sensitive: false, options: NIGERIA_STATES.map((state) => ({ ...state })),
    },
    sensitiveText('tax_id', 'Tax ID'),
    sensitiveText('pfa', 'Pension fund administrator (PFA)'),
    sensitiveText('rsa_pin', 'RSA PIN'),
    sensitiveText('nhf_number', 'NHF number'),
  ],
  components: [
    earning('basic', 'Basic salary', 10),
    earning('housing', 'Housing allowance', 20),
    earning('transport', 'Transport allowance', 30),
    earning('other_allowance', 'Other allowance', 40),
    earning('bonus', 'Bonus', 50),
    earning('arrears', 'Arrears', 60),
    {
      code: 'pension_ee', name: 'Pension (employee)', kind: 'deduction',
      formula: '(basic + housing + transport) * 0.08', showOnPayslip: true, rounding: ROUND_KOBO,
      remittance: { payee: 'employee_input', value: 'pfa', employeeIdInput: 'rsa_pin' },
      sortOrder: 70, active: true,
    },
    {
      code: 'nhf', name: 'National Housing Fund', kind: 'deduction',
      formula: 'basic * 0.025', showOnPayslip: true, rounding: ROUND_KOBO,
      remittance: { payee: 'fixed', value: 'Federal Mortgage Bank (NHF)', employeeIdInput: 'nhf_number' },
      sortOrder: 80, active: true,
    },
    {
      code: 'rent_relief', name: 'Rent relief', kind: 'info',
      formula: 'min(500000, annual_rent * 0.20) / 12', showOnPayslip: false, rounding: ROUND_KOBO,
      sortOrder: 90, active: true,
    },
    {
      code: 'paye', name: 'PAYE tax', kind: 'tax',
      tax: {
        taxableFormula: 'gross - pension_ee - nhf - rent_relief',
        bands: [
          { upTo: 800000, rate: 0 },
          { upTo: 3000000, rate: 15 },
          { upTo: 12000000, rate: 18 },
          { upTo: 25000000, rate: 21 },
          { upTo: 50000000, rate: 23 },
          { upTo: null, rate: 25 },
        ],
        method: 'cumulative',
        exemptWhenFormula: 'gross * 12 <= 840000',
        allowRefund: false,
      },
      showOnPayslip: true, rounding: ROUND_KOBO,
      remittance: { payee: 'employee_input', value: 'state_of_residence', employeeIdInput: 'tax_id' },
      sortOrder: 100, active: true,
    },
    {
      code: 'other_deduction', name: 'Other deduction', kind: 'deduction',
      formula: 'other_deduction', showOnPayslip: true, rounding: ROUND_KOBO, sortOrder: 110, active: true,
    },
    {
      code: 'pension_er', name: 'Pension (employer)', kind: 'employer_cost',
      formula: '(basic + housing + transport) * 0.10', showOnPayslip: true, rounding: ROUND_KOBO,
      remittance: { payee: 'employee_input', value: 'pfa', employeeIdInput: 'rsa_pin' },
      sortOrder: 120, active: true,
    },
    {
      code: 'nsitf', name: 'NSITF', kind: 'employer_cost',
      formula: 'gross * 0.01', showOnPayslip: true, rounding: ROUND_KOBO,
      remittance: { payee: 'fixed', value: 'NSITF' },
      sortOrder: 130, active: true,
    },
    {
      code: 'itf', name: 'ITF', kind: 'employer_cost',
      formula: 'gross * 0.01', showOnPayslip: true, rounding: ROUND_KOBO,
      remittance: { payee: 'fixed', value: 'ITF' },
      sortOrder: 140, active: true,
    },
  ],
};

/**
 * Contract staff: a fee with no PAYE, pension or NHF. Withholding tax is a rate
 * HR must enter for each person (0 when none applies), because the right rate
 * depends on the contract. Someone who is really an employee belongs on the
 * standard template.
 */
const NIGERIA_CONTRACT_TEMPLATE = {
  key: 'ng-contract',
  name: 'Nigeria – Contract staff',
  countryCode: 'NG',
  currency: 'NGN',
  payFrequency: 'monthly',
  taxYear: { startMonth: 1 },
  disclaimer: NIGERIA_CONTRACT_DISCLAIMER,
  inputs: [
    money('contract_fee', 'Contract fee', 'employee', true),
    money('extra_pay', 'Extra pay', 'run'),
    { key: 'wht_rate', label: 'Withholding tax % (0 for none)', type: 'number', scope: 'employee', required: true, sensitive: false },
    money('other_deduction', 'Other deduction', 'run'),
    {
      key: 'state_of_residence', label: 'State of residence', type: 'select', scope: 'employee',
      required: true, sensitive: false, options: NIGERIA_STATES.map((state) => ({ ...state })),
    },
    sensitiveText('tax_id', 'Tax ID'),
  ],
  components: [
    earning('contract_fee', 'Contract fee', 10),
    earning('extra_pay', 'Extra pay', 20),
    {
      code: 'wht', name: 'Withholding tax', kind: 'deduction',
      formula: 'gross * wht_rate / 100', showOnPayslip: true, rounding: ROUND_KOBO,
      remittance: { payee: 'employee_input', value: 'state_of_residence', employeeIdInput: 'tax_id' },
      sortOrder: 30, active: true,
    },
    {
      code: 'other_deduction', name: 'Other deduction', kind: 'deduction',
      formula: 'other_deduction', showOnPayslip: true, rounding: ROUND_KOBO, sortOrder: 40, active: true,
    },
  ],
};

/**
 * A starting point for any country: basic pay, an allowance, a bonus and one
 * tax line with no rates. The organisation enters its own country's tax bands
 * and contributions; Seemplify does not supply them.
 */
const SIMPLE_TEMPLATE = {
  key: 'simple',
  name: 'New pay template',
  countryCode: null,
  currency: 'NGN',
  payFrequency: 'monthly',
  taxYear: { startMonth: 1 },
  disclaimer: 'You enter your country’s tax bands and contributions. Your organisation is responsible for keeping them correct.',
  inputs: [
    money('basic', 'Basic salary', 'employee', true),
    money('other_allowance', 'Other allowance', 'employee'),
    money('bonus', 'Bonus', 'run'),
    money('other_deduction', 'Other deduction', 'run'),
    sensitiveText('tax_id', 'Tax ID'),
  ],
  components: [
    earning('basic', 'Basic salary', 10),
    earning('other_allowance', 'Other allowance', 20),
    earning('bonus', 'Bonus', 30),
    {
      code: 'income_tax', name: 'Income tax', kind: 'tax',
      tax: { taxableFormula: 'gross_taxable', bands: [{ upTo: null, rate: 0 }], method: 'annualized', exemptWhenFormula: '', allowRefund: false },
      showOnPayslip: true, rounding: ROUND_KOBO,
      remittance: { payee: 'fixed', value: 'Tax authority', employeeIdInput: 'tax_id' },
      sortOrder: 40, active: true,
    },
    {
      code: 'other_deduction', name: 'Other deduction', kind: 'deduction',
      formula: 'other_deduction', showOnPayslip: true, rounding: ROUND_KOBO, sortOrder: 50, active: true,
    },
  ],
};

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}
deepFreeze(NIGERIA_STARTER_TEMPLATE);
deepFreeze(NIGERIA_CONTRACT_TEMPLATE);
deepFreeze(SIMPLE_TEMPLATE);

/**
 * A fresh, mutable copy of the Nigeria starter, ready to be saved as an
 * organisation's PayTemplate. `overrides` (organizationId, createdBy, ...)
 * are applied on top. Nothing is written to the database.
 */
function buildFrom(starter, overrides) {
  const { key, disclaimer, ...template } = JSON.parse(JSON.stringify(starter));
  return { ...template, status: 'active', ...overrides };
}

function buildNigeriaStarterTemplate(overrides = {}) {
  return buildFrom(NIGERIA_STARTER_TEMPLATE, overrides);
}

function buildNigeriaContractTemplate(overrides = {}) {
  return buildFrom(NIGERIA_CONTRACT_TEMPLATE, overrides);
}

const STARTER_TEMPLATES = Object.freeze({
  [NIGERIA_STARTER_TEMPLATE.key]: Object.freeze({
    key: NIGERIA_STARTER_TEMPLATE.key,
    countryCode: 'NG',
    name: NIGERIA_STARTER_TEMPLATE.name,
    disclaimer: NIGERIA_STARTER_DISCLAIMER,
    build: buildNigeriaStarterTemplate,
  }),
  [NIGERIA_CONTRACT_TEMPLATE.key]: Object.freeze({
    key: NIGERIA_CONTRACT_TEMPLATE.key,
    countryCode: 'NG',
    name: NIGERIA_CONTRACT_TEMPLATE.name,
    disclaimer: NIGERIA_CONTRACT_DISCLAIMER,
    build: buildNigeriaContractTemplate,
  }),
  [SIMPLE_TEMPLATE.key]: Object.freeze({
    key: SIMPLE_TEMPLATE.key,
    countryCode: null,
    name: SIMPLE_TEMPLATE.name,
    disclaimer: SIMPLE_TEMPLATE.disclaimer,
    build: (overrides = {}) => buildFrom(SIMPLE_TEMPLATE, overrides),
  }),
});

module.exports = {
  NIGERIA_STARTER_TEMPLATE,
  NIGERIA_STARTER_DISCLAIMER,
  NIGERIA_STATES,
  STARTER_TEMPLATES,
  buildNigeriaStarterTemplate,
};

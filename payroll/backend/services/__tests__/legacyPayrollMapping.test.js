/**
 * SS-16 phase 6: legacy salary-profile payroll -> Pay Templates mapping
 * (services/legacyPayrollMapping.js). Pure: no database.
 *
 * The central check: for the Nigeria pack the legacy engine runs
 * (NG-2026-NTA), the migrated template's PAYE, net pay and employer cost
 * equal the legacy tax engine's own result to the kobo, across ordinary
 * salaries, the minimum-wage exemption, rent relief at and above its cap,
 * additional withholding and the top band. The legacy numbers come from
 * TaxJurisdictionService.calculate itself, not from hand-written constants.
 *
 * Synthetic data only.
 */
const taxJurisdictionService = require('../TaxJurisdictionService');
const { calculate, validateTemplate } = require('../PayTemplateEngine');
const mapping = require('../legacyPayrollMapping');

const NG = taxJurisdictionService.seedDefinitions.find((seed) => seed.countryCode === 'NG');

function ngProfile({ basic, housing = 0, transport = 0, rent = 0, extra = 0, other = [], deductions = [], ...rest } = {}) {
  return {
    userId: 'syn-user',
    basicSalary: basic,
    currency: 'NGN',
    allowances: [
      ...(housing ? [{ type: 'hra', name: 'Housing', amount: housing, isActive: true }] : []),
      ...(transport ? [{ type: 'transport', name: 'Transport', amount: transport, isActive: true }] : []),
      ...other,
    ],
    recurringDeductions: deductions,
    taxConfig: { jurisdictionCode: 'NG', taxId: 'TEST-TIN-0001', employeeTaxInputs: { annualRentPaid: rent, additionalWithholding: extra } },
    statutoryContributions: { pensionOptIn: true, pensionAccountNumber: 'PEN000000000001' },
    ...rest,
  };
}

/** What the legacy engine withholds for this employee in a month, from TaxJurisdictionService itself. */
async function legacyNigeria(profile) {
  const pensionable = Number(profile.basicSalary) + profile.allowances
    .filter((item) => ['hra', 'transport'].includes(item.type)).reduce((sum, item) => sum + item.amount, 0);
  const gross = Number(profile.basicSalary) + profile.allowances.reduce((sum, item) => sum + item.amount, 0);
  const result = await taxJurisdictionService.calculate({
    taxConfig: profile.taxConfig,
    versionDefinition: NG.version,
    configDefinition: NG,
    grossPay: gross,
    taxableIncome: gross,
    basicSalary: profile.basicSalary,
    payFrequency: 'monthly',
    paymentDate: '2026-03-27',
    statutoryContributions: profile.statutoryContributions,
    statutoryBases: { pensionablePay: pensionable, socialSecurityPay: gross, insurablePay: gross },
  });
  const employee = result.statutoryContributions.components.filter((item) => item.payer !== 'employer').reduce((sum, item) => sum + item.amount, 0);
  const employer = result.statutoryContributions.components.filter((item) => item.payer === 'employer').reduce((sum, item) => sum + item.amount, 0);
  const paye = result.incomeTax.taxAmount;
  const round = (value) => Math.round(value * 100);
  return { paye: round(paye), net: round(gross - employee - paye), employerCost: round(gross + employer) };
}

function migrate(profile) {
  const built = mapping.templateFromLegacy({ name: 'Nigeria PAYE (migrated)', countryCode: 'NG', currency: 'NGN', version: NG.version, profiles: [profile] });
  const { values, unmapped } = mapping.inputsFromProfile(profile, built.content);
  const result = calculate({ template: built.content, employeeInputs: values, runInputs: {}, period: { year: 2026, month: 3 } });
  return { built, values, unmapped, result, figures: mapping.templateFigures(result, built.reconcile.taxCodes) };
}

describe('Nigeria NG-2026-NTA pack -> template', () => {
  test('the migrated template is valid and keeps the legacy method', () => {
    const { built } = migrate(ngProfile({ basic: 500000, housing: 300000, transport: 200000, rent: 1200000 }));
    expect(validateTemplate(built.content).errors).toEqual([]);
    expect(built.unmapped).toEqual([]);
    const paye = built.content.components.find((component) => component.code === 'paye');
    expect(paye.tax).toMatchObject({ method: 'annualized', exemptWhenFormula: 'gross * 12 <= 840000' });
    expect(paye.tax.taxableFormula).toBe('max(0, gross_taxable - pension_ee - min(500000, annual_rent * 0.20) / 12)');
    expect(paye.tax.bands).toEqual([
      { upTo: 800000, rate: 0 }, { upTo: 3000000, rate: 15 }, { upTo: 12000000, rate: 18 },
      { upTo: 25000000, rate: 21 }, { upTo: 50000000, rate: 23 }, { upTo: null, rate: 25 },
    ]);
    expect(built.content.components.map((component) => component.code)).toEqual(expect.arrayContaining(['pension_ee', 'pension_er', 'rent_relief']));
    // The legacy pack has no NHF, NSITF or ITF, so the migrated template must not add them.
    expect(built.content.components.map((component) => component.code)).not.toEqual(expect.arrayContaining(['nhf']));
    expect(built.content.components.some((component) => ['nhf', 'nsitf', 'itf'].includes(component.code))).toBe(false);
  });

  test('legacy fixture: basic 500k, housing 300k, transport 200k, rent 1.2m -> PAYE 144,500.00, net 775,500.00, cost 1,100,000.00', async () => {
    const profile = ngProfile({ basic: 500000, housing: 300000, transport: 200000, rent: 1200000 });
    const { figures } = migrate(profile);
    expect(figures).toMatchObject({ paye: 14450000n, net: 77550000n, employerCost: 110000000n });
    expect(await legacyNigeria(profile)).toEqual({ paye: 14450000, net: 77550000, employerCost: 110000000 });
  });

  const CASES = [
    ['minimum-wage exemption', { basic: 70000 }],
    ['exemption boundary (gross 70,000.00 exactly)', { basic: 40000, housing: 20000, transport: 10000 }],
    ['just above the exemption', { basic: 70000.01 }],
    ['low earner', { basic: 100000 }],
    ['rent relief below its cap', { basic: 250000, housing: 120000, transport: 80000, rent: 600000 }],
    ['rent relief capped at 500,000', { basic: 900000, housing: 400000, transport: 200000, rent: 4000000 }],
    ['rent that does not divide by 12', { basic: 333333.33, housing: 111111.11, transport: 55555.55, rent: 1234567.89 }],
    ['additional withholding', { basic: 400000, housing: 200000, transport: 100000, extra: 15000 }],
    ['top band', { basic: 6000000, housing: 2000000, transport: 500000, rent: 3000000 }],
    ['other allowances (meal, phone)', { basic: 300000, housing: 100000, other: [{ type: 'meal', name: 'Meal', amount: 25000, isActive: true }, { type: 'phone', name: 'Phone', amount: 12345.67, isActive: true }] }],
  ];

  test.each(CASES)('%s: template equals the legacy engine to the kobo', async (_label, fields) => {
    const profile = ngProfile(fields);
    const { figures, result } = migrate(profile);
    expect(result.errors).toEqual([]);
    const legacy = await legacyNigeria(profile);
    expect({ paye: Number(figures.paye), net: Number(figures.net), employerCost: Number(figures.employerCost) }).toEqual(legacy);
  });

  test('profile inputs: allowances by type, tax fields, sensitive values carried over', () => {
    const profile = ngProfile({
      basic: 500000, housing: 300000, transport: 200000, rent: 1200000,
      other: [{ type: 'meal', name: 'Meal', amount: 20000, isActive: true }, { type: 'special', name: 'Special', amount: 5000, isActive: true }],
    });
    const { values, unmapped } = migrate(profile);
    expect(values).toEqual({
      basic: '500000.00', housing: '300000.00', transport: '200000.00', other_allowance: '25000.00',
      annual_rent: '1200000.00', tax_id: 'TEST-TIN-0001', rsa_pin: 'PEN000000000001',
    });
    expect(unmapped).toEqual([]);
  });
});

describe('profiles that do not map cleanly are reported, not guessed', () => {
  const base = () => mapping.templateFromLegacy({ name: 'x', countryCode: 'NG', currency: 'NGN', version: NG.version, profiles: [] }).content;

  test('inactive and future items are ignored', () => {
    const profile = ngProfile({
      basic: 100000,
      other: [
        { type: 'meal', name: 'Old meal', amount: 9999, isActive: false },
        { type: 'phone', name: 'Future phone', amount: 8888, isActive: true, effectiveFrom: '2999-01-01' },
      ],
    });
    expect(mapping.inputsFromProfile(profile, base()).values.other_allowance).toBeUndefined();
  });

  test('non-taxable allowance, benefit, hourly pay, own-tax employee and statutory exemption are flagged', () => {
    const profile = ngProfile({
      basic: 100000,
      other: [{ type: 'medical', name: 'Medical', amount: 1000, isActive: true, taxTreatment: 'non_taxable' }],
      benefitItems: [{ name: 'Car', classificationCode: 'car', fairValue: 5000, isActive: true }],
      workTerms: { payBasis: 'hourly', rate: 2000 },
    });
    profile.taxConfig.withholdingMode = 'employee_responsible';
    profile.statutoryContributions.exemptions = [{ liabilityCode: 'NG_PENSION_EMPLOYEE' }];
    const codes = mapping.inputsFromProfile(profile, base()).unmapped.map((item) => item.code);
    expect(codes).toEqual(expect.arrayContaining(['ALLOWANCE_TAX_TREATMENT', 'BENEFIT', 'PAY_BASIS', 'EMPLOYEE_RESPONSIBLE_TAX', 'STATUTORY_EXEMPTION']));
    expect(mapping.inputsFromProfile(profile, base()).values.basic).toBe('0.00');
  });

  test('pension opt-outs are named on the template', () => {
    const optedOut = ngProfile({ basic: 100000 });
    optedOut.statutoryContributions.pensionOptIn = false;
    const built = mapping.templateFromLegacy({ name: 'x', countryCode: 'NG', currency: 'NGN', version: NG.version, profiles: [optedOut] });
    expect(built.unmapped.map((item) => item.code)).toContain('PENSION_OPT_OUT');
  });

  test('recurring deductions: fixed and percentage types become inputs and lines; loans note their balance', () => {
    const profiles = [
      ngProfile({ basic: 200000, deductions: [{ type: 'loan_repayment', name: 'Car loan', amount: 15000, isActive: true, remainingAmount: 60000 }] }),
      ngProfile({ basic: 300000, deductions: [{ type: 'union_dues', name: 'Union', isPercentage: true, percentage: 1.5, isActive: true }] }),
    ];
    const built = mapping.templateFromLegacy({ name: 'x', countryCode: 'NG', currency: 'NGN', version: NG.version, profiles });
    expect(validateTemplate(built.content).errors).toEqual([]);
    const union = built.content.components.find((component) => component.code === 'ded_union_dues');
    expect(union.formula).toBe('ded_union_dues + gross * ded_union_dues_rate / 100');
    const loan = mapping.inputsFromProfile(profiles[0], built.content);
    expect(loan.values.ded_loan_repayment).toBe('15000.00');
    expect(loan.unmapped.map((item) => item.code)).toContain('LOAN_BALANCE');
    expect(mapping.inputsFromProfile(profiles[1], built.content).values.ded_union_dues_rate).toBe(1.5);
    const result = calculate({ template: built.content, employeeInputs: mapping.inputsFromProfile(profiles[1], built.content).values, period: { year: 2026, month: 3 } });
    expect(result.lines.find((line) => line.code === 'ded_union_dues').amountMinor).toBe(450000);
  });

  test('deduction keys are safe codes', () => {
    expect(mapping.deductionKey('Loan Repayment')).toBe('ded_loan_repayment');
    expect(mapping.deductionKey('')).toBe('ded_other');
    expect(mapping.deductionKey('$$$')).toBe('ded_other');
  });
});

describe('other legacy packs', () => {
  const plain = {
    taxYear: { mode: 'calendar' },
    incomeTax: {
      strategy: 'progressive_bands',
      taxableAnnualFormula: 'annualizedTaxableIncome',
      brackets: [{ min: 0, max: 100000, rate: 0 }, { min: 100000, max: null, rate: 10 }],
    },
    statutoryRules: [
      { strategy: 'flat_percent', name: 'Social security', payer: 'employee', rate: 5, baseFormula: 'grossPay', reducesTaxableIncome: true, liabilityCode: 'XX_SS', remittanceAuthority: 'Example Fund' },
      { strategy: 'flat_percent', name: 'Employer levy', payer: 'employer', rate: 2, baseFormula: 'basicSalary', liabilityCode: 'XX_LEVY' },
    ],
  };

  test('plain bands and flat-percent rules convert, with the right taxable base', async () => {
    const built = mapping.templateFromLegacy({ name: 'X', countryCode: 'XX', currency: 'USD', version: plain, profiles: [] });
    expect(built.unmapped).toEqual([]);
    expect(validateTemplate(built.content).errors).toEqual([]);
    const tax = built.content.components.find((component) => component.kind === 'tax');
    expect(tax.tax.taxableFormula).toBe('max(0, gross_taxable - ee_xx_ss)');
    expect(built.content.components.find((component) => component.code === 'er_xx_levy').formula).toBe('basic * 0.02');
    const result = calculate({ template: built.content, employeeInputs: { basic: '20000.00' }, period: { year: 2026, month: 1 } });
    const legacy = await taxJurisdictionService.calculate({
      taxConfig: {}, versionDefinition: plain, configDefinition: { countryCode: 'XX', displayName: 'X' }, grossPay: 20000, taxableIncome: 20000, basicSalary: 20000,
      payFrequency: 'monthly', paymentDate: '2026-01-31', statutoryContributions: {}, statutoryBases: { pensionablePay: 20000, socialSecurityPay: 20000, insurablePay: 20000 },
    });
    expect(Number(mapping.templateFigures(result).paye)).toBe(Math.round(legacy.incomeTax.taxAmount * 100));
  });

  test('a method with no template equivalent, a capped rule and gappy bands are listed as not carried over', () => {
    const odd = {
      incomeTax: { strategy: 'base_plus_rate' },
      statutoryRules: [{ strategy: 'flat_percent', name: 'Capped', rate: 4, capFormula: '1000', baseFormula: 'grossPay' }],
    };
    const built = mapping.templateFromLegacy({ name: 'Odd', countryCode: 'ZZ', currency: 'USD', version: odd, profiles: [] });
    expect(built.unmapped.map((item) => item.code)).toEqual(['TAX_NOT_CONVERTED', 'STATUTORY_NOT_CONVERTED']);
    expect(built.content.components.some((component) => component.kind === 'tax')).toBe(false);
    expect(mapping.mapIncomeTax({ strategy: 'progressive_bands', brackets: [{ min: 0, max: 10, rate: 0 }, { min: 20, max: null, rate: 5 }] }).error).toMatch(/gap/);
  });

  test('no legacy rules at all: a template without tax and a NO_TAX_RULES item', () => {
    const built = mapping.templateFromLegacy({ name: 'None', currency: 'USD', version: null, profiles: [] });
    expect(built.unmapped.map((item) => item.code)).toEqual(['NO_TAX_RULES']);
    expect(validateTemplate(built.content).errors).toEqual([]);
  });
});

describe('reconciliation against a legacy payslip', () => {
  const profile = ngProfile({ basic: 500000, housing: 300000, transport: 200000, rent: 1200000 });
  const built = mapping.templateFromLegacy({ name: 'x', countryCode: 'NG', currency: 'NGN', version: NG.version, profiles: [profile] });
  const values = mapping.inputsFromProfile(profile, built.content).values;
  // The shape the legacy engine really writes (see the replica-set suite's lifecycle fixture).
  const payslip = (overrides = {}) => ({
    payPeriod: { year: 2026, month: 3 },
    earnings: [
      { type: 'basic', name: 'Basic Salary', amount: 500000, taxable: true, taxableAmount: 500000, cashPayable: true },
      { type: 'hra', name: 'Housing', amount: 300000, taxable: true, taxableAmount: 300000, cashPayable: true },
      { type: 'transport', name: 'Transport', amount: 200000, taxable: true, taxableAmount: 200000, cashPayable: true },
      ...(overrides.earnings || []),
    ],
    deductions: [
      { type: 'pension', name: 'Employee Pension Contribution', amount: 80000, isPreTax: false, metadata: { source: 'seeded_rule', liabilityCode: 'NG_PENSION_EMPLOYEE', reducesTaxableIncome: true } },
      { type: 'income_tax', name: 'Income Tax', amount: overrides.paye ?? 144500, isPreTax: false },
      ...(overrides.deductions || []),
    ],
    employerContributions: [{ type: 'pension_match', name: 'Employer Pension Contribution', amount: 100000, liabilityCode: 'NG_PENSION_EMPLOYER', metadata: { source: 'seeded_rule' } }],
    earningsSummary: { grossPay: 1000000 + (overrides.extraGross || 0) },
    netPay: overrides.net ?? 775500,
  });
  // The reconciliation runs the inputs stored for the employee, plus the payslip's one-off pay.
  const check = (slip, stored = values, template = built) => {
    const { runInputs, notes } = mapping.runInputsFromPayslip(slip, template.content);
    const result = calculate({ template: template.content, employeeInputs: { ...stored }, runInputs, period: slip.payPeriod });
    return { ...mapping.compareToLegacy(slip, result, template.reconcile.taxCodes), notes };
  };

  test('the same pay reconciles to the kobo', () => {
    const outcome = check(payslip());
    expect(outcome).toMatchObject({ ok: true, differences: [], legacy: { net: '775500.00', paye: '144500.00', employerCost: '1100000.00' } });
  });

  test('a one-kobo difference in PAYE is a mismatch that names both amounts', () => {
    const outcome = check(payslip({ paye: 144500.01, net: 775499.99 }));
    expect(outcome.ok).toBe(false);
    expect(outcome.differences).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: 'paye', legacy: '144500.01', template: '144500.00', difference: '-0.01' }),
      expect.objectContaining({ field: 'net', legacy: '775499.99', template: '775500.00', difference: '0.01' }),
    ]));
  });

  test('review B3: a wrong stored input fails even though the payslip shows the right pay', () => {
    // Paid by the hour in legacy: the stored basic is 0, the payslip shows the hours' pay as basic.
    expect(check(payslip(), { ...values, basic: '0.00' }).ok).toBe(false);
    // A stored deduction rate that is not what legacy deducted.
    const coopProfile = ngProfile({ basic: 500000, housing: 300000, transport: 200000, rent: 1200000, deductions: [{ type: 'cooperative', name: 'Cooperative', isPercentage: true, percentage: 2, isActive: true }] });
    const coop = mapping.templateFromLegacy({ name: 'x', countryCode: 'NG', currency: 'NGN', version: NG.version, profiles: [coopProfile] });
    const coopValues = mapping.inputsFromProfile(coopProfile, coop.content).values;
    expect(coopValues).toMatchObject({ ded_cooperative_rate: 2 });
    const slip = payslip({ deductions: [{ type: 'cooperative', name: 'Cooperative', amount: 20000 }], net: 755500 });
    expect(check(slip, coopValues, coop).ok).toBe(true);
    expect(check(slip, { ...coopValues, ded_cooperative_rate: 3 }, coop).ok).toBe(false);
  });

  test('only one-off pay on the payslip becomes a run input; recurring pay never comes from the payslip', () => {
    const slip = payslip({ earnings: [{ type: 'bonus', name: 'Bonus', amount: 50000, taxable: true }], deductions: [{ type: 'loan_repayment', name: 'Loan', amount: 1000 }] });
    const loanTemplate = mapping.templateFromLegacy({
      name: 'x', countryCode: 'NG', currency: 'NGN', version: NG.version,
      profiles: [ngProfile({ basic: 1, deductions: [{ type: 'loan_repayment', name: 'Loan', amount: 1000, isActive: true }] })],
    });
    const { runInputs, notes } = mapping.runInputsFromPayslip(slip, loanTemplate.content);
    expect(runInputs).toEqual({ bonus: '50000.00' });
    expect(notes).toEqual([]);
  });

  test('pay the template cannot reproduce is noted, and shows up as a difference', () => {
    const outcome = check(payslip({ earnings: [{ type: 'reimbursement', name: 'Taxi', amount: 5000, taxable: false }], extraGross: 5000, net: 780500 }));
    expect(outcome.notes.map((item) => item.code)).toContain('EARNING_NOT_PLAIN');
    expect(outcome.ok).toBe(false);
  });

  test('a deduction the template has no line for is noted', () => {
    const outcome = check(payslip({ deductions: [{ type: 'parking', name: 'Parking', amount: 2000 }], net: 773500 }));
    expect(outcome.notes.map((item) => item.code)).toContain('DEDUCTION_NOT_IN_TEMPLATE');
    expect(outcome.ok).toBe(false);
  });
});

test('review B1: a finalized (exported) legacy run is finished; only runs before finalize block the switch', () => {
  expect(mapping.IN_FLIGHT_LEGACY_RUN_STATUSES).toEqual(['draft', 'calculating', 'calculated', 'pending_review', 'pending_approval', 'approved', 'finalizing', 'retracting']);
  for (const finished of ['exported', 'paid', 'processing_payment', 'partially_paid', 'cancelled']) {
    expect(mapping.IN_FLIGHT_LEGACY_RUN_STATUSES).not.toContain(finished);
  }
});

test('source keys depend on the organization, the attempt and the group', () => {
  const group = { configId: 'c1', versionId: 'v1', currency: 'NGN' };
  const key = mapping.sourceKeyOf('org-a', 1, group);
  expect(key).toMatch(/^legacy-1-[a-f0-9]{24}$/);
  expect(mapping.sourceKeyOf('org-a', 1, group)).toBe(key);
  expect(mapping.sourceKeyOf('org-a', 2, group)).not.toBe(key);
  expect(mapping.sourceKeyOf('org-b', 1, group)).not.toBe(key);
  expect(mapping.sourceKeyOf('org-a', 1, { ...group, currency: 'USD' })).not.toBe(key);
});

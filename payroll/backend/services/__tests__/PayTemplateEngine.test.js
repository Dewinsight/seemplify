const { calculate, validateTemplate, _internal } = require('../PayTemplateEngine');
const {
  buildNigeriaStarterTemplate,
  NIGERIA_STARTER_TEMPLATE,
  NIGERIA_STARTER_DISCLAIMER,
  NIGERIA_STATES,
} = require('../payTemplateStarters');

// Synthetic employee data only.
const FIXTURE_A_INPUTS = Object.freeze({
  basic: 500000,
  housing: 300000,
  transport: 200000,
  annual_rent: 1200000,
  state_of_residence: 'LA',
  tax_id: 'TEST-TIN-0001',
  pfa: 'Example PFA',
  rsa_pin: 'PEN000000000001',
});

const kobo = (naira) => Math.round(naira * 100);

function starter(mutate) {
  const template = buildNigeriaStarterTemplate({ organizationId: 'org-test' });
  if (mutate) mutate(template);
  return template;
}

function withPayeMethod(method) {
  return starter((template) => {
    template.components.find((component) => component.code === 'paye').tax.method = method;
  });
}

function line(result, code) {
  const found = result.lines.find((item) => item.code === code);
  if (!found) throw new Error(`No line ${code}`);
  return found;
}

function expectAmount(result, code, naira) {
  expect(line(result, code).amountMinor).toBe(kobo(naira));
}

function run({ template = starter(), employeeInputs = FIXTURE_A_INPUTS, runInputs, ytd, period, employment, openingYtd } = {}) {
  return calculate({ template, employeeInputs, runInputs, ytd, period, employment, openingYtd });
}

describe('Nigeria starter template (spec section 6)', () => {
  test('ships the 36 states plus FCT and the disclaimer text', () => {
    expect(NIGERIA_STATES).toHaveLength(37);
    expect(NIGERIA_STATES.map((state) => state.value)).toEqual(expect.arrayContaining(['FC', 'LA', 'KN', 'RI']));
    expect(new Set(NIGERIA_STATES.map((state) => state.value)).size).toBe(37);
    const stateInput = NIGERIA_STARTER_TEMPLATE.inputs.find((input) => input.key === 'state_of_residence');
    expect(stateInput).toMatchObject({ type: 'select', required: true, scope: 'employee' });
    expect(stateInput.options).toHaveLength(37);
    expect(NIGERIA_STARTER_DISCLAIMER).toBe(
      'Starter template based on the Nigeria Tax Act 2025 and common statutory rates. '
      + 'Your organisation is responsible for confirming rates with its tax adviser.'
    );
  });

  test('declares the inputs and components of the spec, and validates', () => {
    const template = starter();
    expect(template.inputs.map((input) => input.key)).toEqual([
      'basic', 'housing', 'transport', 'other_allowance', 'bonus', 'arrears', 'other_deduction',
      'annual_rent', 'state_of_residence', 'tax_id', 'pfa', 'rsa_pin', 'nhf_number',
    ]);
    expect(template.inputs.filter((input) => input.sensitive).map((input) => input.key))
      .toEqual(['tax_id', 'pfa', 'rsa_pin', 'nhf_number']);
    expect(template.inputs.filter((input) => input.scope === 'run').map((input) => input.key))
      .toEqual(['bonus', 'arrears', 'other_deduction']);
    expect(template.components.map((component) => [component.code, component.kind])).toEqual([
      ['basic', 'earning'], ['housing', 'earning'], ['transport', 'earning'], ['other_allowance', 'earning'],
      ['bonus', 'earning'], ['arrears', 'earning'], ['pension_ee', 'deduction'], ['nhf', 'deduction'],
      ['rent_relief', 'info'], ['paye', 'tax'], ['other_deduction', 'deduction'],
      ['pension_er', 'employer_cost'], ['nsitf', 'employer_cost'], ['itf', 'employer_cost'],
    ]);
    const paye = template.components.find((component) => component.code === 'paye');
    expect(paye.tax).toEqual({
      taxableFormula: 'gross - pension_ee - nhf - rent_relief',
      bands: [
        { upTo: 800000, rate: 0 }, { upTo: 3000000, rate: 15 }, { upTo: 12000000, rate: 18 },
        { upTo: 25000000, rate: 21 }, { upTo: 50000000, rate: 23 }, { upTo: null, rate: 25 },
      ],
      method: 'cumulative',
      exemptWhenFormula: 'gross * 12 <= 840000',
      allowRefund: false,
    });
    expect(validateTemplate(template)).toMatchObject({ valid: true, errors: [] });
  });

  test('the constant is frozen and build returns an independent copy', () => {
    expect(Object.isFrozen(NIGERIA_STARTER_TEMPLATE.components[0])).toBe(true);
    const copy = buildNigeriaStarterTemplate({ organizationId: 'org-x' });
    copy.components[0].formula = 'basic * 2';
    expect(NIGERIA_STARTER_TEMPLATE.components[0].formula).toBe('basic');
    expect(copy).toMatchObject({ organizationId: 'org-x', status: 'active', currency: 'NGN' });
    expect(copy).not.toHaveProperty('disclaimer');
  });
});

describe('Acceptance fixtures A-F (spec section 6.1, exact to the kobo)', () => {
  test('A. ordinary month', () => {
    const result = run({ period: { year: 2026, month: 1 } });
    expect(result.errors).toEqual([]);
    expect(result.totals.minor.gross).toBe(kobo(1000000));
    expectAmount(result, 'pension_ee', 80000);
    expectAmount(result, 'nhf', 12500);
    expectAmount(result, 'rent_relief', 20000);
    expect(line(result, 'paye').baseMinor).toBe(kobo(887500));
    expectAmount(result, 'paye', 142250);
    expect(result.totals.minor.net).toBe(kobo(765250));
    expectAmount(result, 'pension_er', 100000);
    expectAmount(result, 'nsitf', 10000);
    expectAmount(result, 'itf', 10000);
    expect(result.totals.minor.employerCost).toBe(kobo(1120000));
    expect(result.totals).toMatchObject({ gross: 1000000, net: 765250, tax: 142250, employerCost: 1120000 });
  });

  test('A. "base times rate" lines record their base for the remittance schedules (QA M2)', () => {
    const result = run({ period: { year: 2026, month: 1 } });
    expect(line(result, 'pension_ee').baseMinor).toBe(kobo(1000000)); // basic + housing + transport
    expect(line(result, 'pension_er').baseMinor).toBe(kobo(1000000));
    expect(line(result, 'nhf').baseMinor).toBe(kobo(500000)); // basic
    expect(line(result, 'nsitf').baseMinor).toBe(kobo(1000000)); // gross
    expect(line(result, 'itf').base).toBe(1000000);
    // Other shapes have no single base.
    expect(line(result, 'rent_relief').baseMinor).toBeNull();
    expect(line(result, 'basic').baseMinor).toBeNull();
  });

  test('A. the annual check holds under both methods', () => {
    const annualized = run({ template: withPayeMethod('annualized'), period: { year: 2026, month: 1 } });
    expectAmount(annualized, 'paye', 142250);
    expect(line(annualized, 'paye').trace.annualTax).toBe('1707000.00');
  });

  const fixtureBYtd = { components: { paye: 1564750 }, taxable: { paye: 9762500 } };

  test('B. December bonus, cumulative: 322,250.00', () => {
    const result = run({ runInputs: { bonus: 1000000 }, ytd: fixtureBYtd, period: { year: 2026, month: 12 } });
    expect(result.errors).toEqual([]);
    const paye = line(result, 'paye');
    expect(paye.baseMinor).toBe(kobo(1887500));
    expect(paye.trace).toMatchObject({ n: 12, cumulativeTaxable: '11650000.00', taxDueToDate: '1887000.00' });
    expect(paye.amountMinor).toBe(kobo(322250));
  });

  test('B. the same December under annualized: 348,875.00', () => {
    const result = run({
      template: withPayeMethod('annualized'), runInputs: { bonus: 1000000 }, ytd: fixtureBYtd, period: { year: 2026, month: 12 },
    });
    expect(result.errors).toEqual([]);
    expectAmount(result, 'paye', 348875);
  });

  test('B. paying A for Jan-Nov through the engine produces that YTD, then 322,250.00', () => {
    const ytd = { components: {}, taxable: {} };
    for (let month = 1; month <= 11; month += 1) {
      const result = run({ ytd, period: { year: 2026, month } });
      expectAmount(result, 'paye', 142250);
      const paye = line(result, 'paye');
      ytd.components.paye = (ytd.components.paye || 0) + paye.ytd.tax;
      ytd.taxable.paye = (ytd.taxable.paye || 0) + paye.ytd.taxable;
    }
    expect(ytd).toEqual(fixtureBYtd);
    const december = run({ runInputs: { bonus: 1000000 }, ytd, period: { year: 2026, month: 12 } });
    expectAmount(december, 'paye', 322250);
  });

  test('C. low earner: PAYE 3,425.00, net 86,075.00', () => {
    const result = run({
      employeeInputs: { basic: 100000, housing: 0, transport: 0, state_of_residence: 'LA' },
      period: { year: 2026, month: 1 },
    });
    expect(result.errors).toEqual([]);
    expectAmount(result, 'pension_ee', 8000);
    expectAmount(result, 'nhf', 2500);
    expect(line(result, 'paye').baseMinor).toBe(kobo(89500));
    expectAmount(result, 'paye', 3425);
    expect(result.totals.minor.net).toBe(kobo(86075));
  });

  test('D. minimum-wage exemption: PAYE 0.00, net 62,650.00', () => {
    const result = run({
      employeeInputs: { basic: 70000, housing: 0, transport: 0, state_of_residence: 'LA' },
      period: { year: 2026, month: 1 },
    });
    expect(result.errors).toEqual([]);
    expectAmount(result, 'paye', 0);
    expect(line(result, 'paye').trace.exempt).toBe(true);
    expectAmount(result, 'pension_ee', 5600);
    expectAmount(result, 'nhf', 1750);
    expect(result.totals.minor.net).toBe(kobo(62650));
  });

  test('E. mid-year joiner without opening YTD: July n = 1, PAYE 142,250.00', () => {
    const result = run({ period: { year: 2026, month: 7 }, employment: { startDate: '2026-07-01' } });
    expect(result.errors).toEqual([]);
    const paye = line(result, 'paye');
    expect(paye.trace).toMatchObject({ n: 1, bandScale: '1/12' });
    expect(paye.trace.bands[0]).toMatchObject({ from: '0.00', upTo: '66666.67' });
    expect(paye.amountMinor).toBe(kobo(142250));
  });

  test('E. mid-year joiner with opening YTD: July n = 7, PAYE 142,250.00', () => {
    const result = run({
      period: { year: 2026, month: 7 },
      employment: { startDate: '2026-07-01' },
      openingYtd: { taxYear: 2026, periods: 6, taxable: 5325000, tax: 853500 },
    });
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    const paye = line(result, 'paye');
    expect(paye.trace).toMatchObject({ n: 7, cumulativeTaxable: '6212500.00', priorTax: '853500.00', taxDueToDate: '995750.00' });
    expect(paye.trace.bands[0]).toMatchObject({ upTo: '466666.67' });
    expect(paye.amountMinor).toBe(kobo(142250));
  });

  test('F. negative net is a blocking error', () => {
    const result = run({ runInputs: { other_deduction: 800000 }, period: { year: 2026, month: 1 } });
    expect(result.totals.minor.net).toBe(kobo(765250 - 800000));
    expect(result.errors).toEqual([expect.objectContaining({ code: 'NEGATIVE_NET' })]);
  });
});

describe('Money and rounding', () => {
  test('formula results round half-up to the kobo with no float drift', () => {
    // 100.20 * 0.025 = 2.505 exactly, but 2.5049999... in binary floating point.
    const result = run({
      employeeInputs: { basic: 100.2, housing: 0, transport: 0, state_of_residence: 'LA' },
      period: { year: 2026, month: 1 },
    });
    expect(line(result, 'nhf').amountMinor).toBe(251);
    expect(_internal.floatToMinor(1.005, 1n)).toBe(101n);
    expect(_internal.floatToMinor(0.1 + 0.2, 1n)).toBe(30n);
    expect(_internal.floatToMinor(-2.505, 1n)).toBe(-251n);
  });

  test('a rounding unit of 1 rounds to whole naira half-up', () => {
    const template = starter((draft) => {
      draft.components.push(
        { code: 'meal', name: 'Meal', kind: 'earning', formula: 'basic * 0.0024691', taxable: false, rounding: { unit: 1, mode: 'half_up' } },
        { code: 'half', name: 'Half', kind: 'info', formula: '1234.5', rounding: { unit: 1, mode: 'half_up' } },
        { code: 'under_half', name: 'Under half', kind: 'info', formula: '1234.49', rounding: { unit: 1, mode: 'half_up' } },
      );
    });
    const result = run({ template, period: { year: 2026, month: 1 } });
    expect(result.errors).toEqual([]);
    expectAmount(result, 'meal', 1235); // 1234.55 -> 1235
    expectAmount(result, 'half', 1235);
    expectAmount(result, 'under_half', 1234);
    expect(line(result, 'meal').taxable).toBe(false);
    expect(result.totals.minor.gross).toBe(kobo(1001235));
    expect(result.totals.minor.grossTaxable).toBe(kobo(1000000));
  });

  test('band thresholds scaled by n/P stay exact (800,000 x 7/12 is never rounded)', () => {
    const paye = NIGERIA_STARTER_TEMPLATE.components.find((component) => component.code === 'paye');
    const template = {
      name: 'Bands only', currency: 'NGN', payFrequency: 'monthly', taxYear: { startMonth: 1 },
      inputs: [{ key: 'pay', type: 'money', scope: 'employee', required: true }],
      components: [
        { code: 'salary', name: 'Salary', kind: 'earning', formula: 'pay', taxable: true },
        { code: 'paye', name: 'PAYE', kind: 'tax', tax: { ...paye.tax, taxableFormula: 'gross', bands: paye.tax.bands.map((band) => ({ ...band })), exemptWhenFormula: '' } },
      ],
    };
    // n = 7: thresholds 466,666.666..., 1,750,000. Tax = (1,000,000 - 466,666.666...) x 15% = 80,000.00 exactly.
    const result = calculate({
      template, employeeInputs: { pay: 1000000 }, period: { year: 2026, month: 7 },
      openingYtd: { taxYear: 2026, periods: 6, taxable: 0, tax: 0 },
    });
    expect(result.errors).toEqual([]);
    expect(line(result, 'paye').trace).toMatchObject({ n: 7, taxDueToDate: '80000.00' });
    expectAmount(result, 'paye', 80000);
    // The same amount through the raw helper leaves no remainder: thresholds are compared as U x n against C x P.
    const { numerator } = _internal.bandTaxNumerator(100000000n * 12n, {
      rateScale: 0,
      bands: paye.tax.bands.map((band) => ({ upToMinor: band.upTo === null ? null : BigInt(band.upTo) * 100n, rateScaled: BigInt(band.rate), rate: band.rate })),
    }, 7n);
    expect(numerator % (100n * 12n)).toBe(0n);
    expect(numerator / (100n * 12n)).toBe(8000000n);
    expect(_internal.divRoundHalfUp(5n, 2n)).toBe(3n);
    expect(_internal.divRoundHalfUp(-5n, 2n)).toBe(-3n);
  });
});

describe('Dependency ordering', () => {
  test('evaluates by dependency, not display order, and returns lines in display order', () => {
    const template = {
      name: 'Ordering', currency: 'NGN', payFrequency: 'monthly', taxYear: { startMonth: 1 },
      inputs: [{ key: 'salary', type: 'money', scope: 'employee', required: true }],
      components: [
        { code: 'levy', name: 'Levy', kind: 'deduction', formula: 'allowance * 0.5', sortOrder: 1 },
        { code: 'allowance', name: 'Allowance', kind: 'earning', formula: 'base_pay * 0.1', taxable: true, sortOrder: 2 },
        { code: 'base_pay', name: 'Base pay', kind: 'earning', formula: 'salary', taxable: true, sortOrder: 3 },
      ],
    };
    const result = calculate({ template, employeeInputs: { salary: 1000 }, period: { year: 2026, month: 3 } });
    expect(result.errors).toEqual([]);
    expect(result.lines.map((item) => [item.code, item.amount])).toEqual([['levy', 50], ['allowance', 100], ['base_pay', 1000]]);
    expect(validateTemplate(template).plan.order.filter((node) => !node.startsWith('$')))
      .toEqual(['base_pay', 'allowance', 'levy']);
    expect(result.totals.net).toBe(1050);
  });

  test('each line carries a trace of formula, resolved values and result', () => {
    const result = run({ period: { year: 2026, month: 1 } });
    expect(line(result, 'pension_ee').trace).toMatchObject({
      formula: '(basic + housing + transport) * 0.08',
      values: { basic: 500000, housing: 300000, transport: 200000 },
      result: '80000.00',
    });
    expect(line(result, 'paye').trace.taxableValues).toEqual({ gross: 1000000, pension_ee: 80000, nhf: 12500, rent_relief: 20000 });
    expect(line(result, 'paye')).toMatchObject({ remittancePayee: 'LA', remittanceEmployeeId: 'TEST-TIN-0001' });
    expect(line(result, 'pension_er')).toMatchObject({ remittancePayee: 'Example PFA', remittanceEmployeeId: 'PEN000000000001' });
    expect(line(result, 'nsitf')).toMatchObject({ remittancePayee: 'NSITF', remittanceEmployeeId: null });
  });
});

describe('Save-time validation', () => {
  const codesOf = (template) => validateTemplate(template).errors.map((error) => [error.code, error.component]);

  test('rejects a dependency cycle and names the component', () => {
    const template = starter((draft) => {
      draft.components.push(
        { code: 'loop_a', name: 'A', kind: 'info', formula: 'loop_b + 1' },
        { code: 'loop_b', name: 'B', kind: 'info', formula: 'loop_a * 2' },
      );
    });
    const { valid, errors } = validateTemplate(template);
    expect(valid).toBe(false);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ code: 'CYCLE' });
    expect(['loop_a', 'loop_b']).toContain(errors[0].component);
    expect(errors[0].message).toMatch(/loop_a → loop_b → loop_a|loop_b → loop_a → loop_b/);
    const result = run({ template, period: { year: 2026, month: 1 } });
    expect(result.lines).toEqual([]);
    expect(result.errors[0].code).toBe('CYCLE');
  });

  test('rejects a cycle through gross and a self-reference', () => {
    const throughGross = starter((draft) => {
      draft.components.find((component) => component.code === 'bonus').formula = 'gross * 0.1';
    });
    const [error] = validateTemplate(throughGross).errors;
    expect(error).toMatchObject({ code: 'CYCLE', component: 'bonus' });
    expect(error.message).toContain('gross');

    const selfReference = starter((draft) => {
      draft.components.push({ code: 'loop', name: 'Loop', kind: 'info', formula: 'loop + 1' });
    });
    expect(codesOf(selfReference)).toEqual([['CYCLE', 'loop']]);
  });

  test('rejects unknown identifiers, unknown functions and bad ytd/period paths', () => {
    const template = starter((draft) => {
      draft.components.push(
        { code: 'mystery', name: 'Mystery', kind: 'info', formula: 'basic + housing_allowance' },
        { code: 'fn', name: 'Fn', kind: 'info', formula: 'sqrt(basic)' },
        { code: 'paths', name: 'Paths', kind: 'info', formula: 'ytd.nothing + period.week' },
      );
    });
    const { errors } = validateTemplate(template);
    expect(errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'UNKNOWN_IDENTIFIER', component: 'mystery', identifier: 'housing_allowance' }),
      expect.objectContaining({ code: 'UNKNOWN_FUNCTION', component: 'fn' }),
      expect.objectContaining({ code: 'UNKNOWN_IDENTIFIER', component: 'paths', identifier: 'ytd.nothing' }),
      expect.objectContaining({ code: 'UNKNOWN_IDENTIFIER', component: 'paths', identifier: 'period.week' }),
    ]));
    expect(errors.find((error) => error.component === 'mystery').message)
      .toBe('Component "mystery" formula references unknown name "housing_allowance"');
  });

  test('rejects parse errors, duplicate and invalid codes', () => {
    const template = starter((draft) => {
      draft.components.push(
        { code: 'broken', name: 'Broken', kind: 'info', formula: '(basic * 2' },
        { code: 'nhf', name: 'Second NHF', kind: 'deduction', formula: 'basic * 0.01' },
        { code: 'Bad-Code', name: 'Bad', kind: 'info', formula: '1' },
        { code: 'gross', name: 'Reserved', kind: 'info', formula: '1' },
      );
      draft.components.find((component) => component.code === 'paye').tax.exemptWhenFormula = 'gross * 12 <= ';
    });
    expect(codesOf(template)).toEqual(expect.arrayContaining([
      ['PARSE_ERROR', 'broken'],
      ['PARSE_ERROR', 'paye'],
      ['DUPLICATE_CODE', 'nhf'],
      ['INVALID_CODE', 'Bad-Code'],
      ['RESERVED_NAME', 'gross'],
    ]));
  });

  test('rejects invalid tax bands and remittance references', () => {
    const template = starter((draft) => {
      const paye = draft.components.find((component) => component.code === 'paye');
      paye.tax.bands = [{ upTo: 800000, rate: 0 }, { upTo: 500000, rate: 15 }, { upTo: null, rate: 25 }];
      draft.components.find((component) => component.code === 'nsitf').remittance = { payee: 'employee_input', value: 'no_such_input' };
    });
    expect(codesOf(template)).toEqual(expect.arrayContaining([
      ['INVALID_TAX_CONFIG', 'paye'],
      ['INVALID_REMITTANCE', 'nsitf'],
    ]));
  });
});

describe('Blocking errors and inputs', () => {
  test('a missing required input is a blocking error naming the input', () => {
    const result = run({ employeeInputs: { basic: 500000, housing: 0, transport: 0 }, period: { year: 2026, month: 1 } });
    expect(result.errors).toEqual([expect.objectContaining({ code: 'MISSING_REQUIRED_INPUT', input: 'state_of_residence' })]);
  });

  test('a select value outside its options is rejected', () => {
    const result = run({ employeeInputs: { ...FIXTURE_A_INPUTS, state_of_residence: 'XX' }, period: { year: 2026, month: 1 } });
    expect(result.errors).toEqual([expect.objectContaining({ code: 'INVALID_INPUT', input: 'state_of_residence' })]);
  });

  test('run-scope inputs are read from runInputs only', () => {
    const result = run({ employeeInputs: { ...FIXTURE_A_INPUTS, bonus: 1000000 }, period: { year: 2026, month: 1 } });
    expectAmount(result, 'bonus', 0);
    expect(result.warnings).toEqual([expect.objectContaining({ code: 'INPUT_SCOPE_IGNORED', input: 'bonus' })]);
  });
});

describe('Cumulative refunds', () => {
  // February: January was taxed at A's salary, February pay drops to basic 100,000.
  // n = 2, cumulative taxable 977,000; tax due 140,860.00; already withheld 142,250.00.
  const februaryDrop = (allowRefund) => run({
    template: starter((draft) => {
      draft.components.find((component) => component.code === 'paye').tax.allowRefund = allowRefund;
    }),
    employeeInputs: { basic: 100000, housing: 0, transport: 0, state_of_residence: 'LA' },
    ytd: { components: { paye: 142250 }, taxable: { paye: 887500 } },
    period: { year: 2026, month: 2 },
  });

  test('refund off: tax is clamped to 0.00 with a warning', () => {
    const result = februaryDrop(false);
    expect(result.errors).toEqual([]);
    const paye = line(result, 'paye');
    expect(paye.trace).toMatchObject({ taxDueToDate: '140860.00', clampedFrom: '-1390.00' });
    expect(paye.amountMinor).toBe(0);
    expect(paye.ytd.tax).toBe(0);
    expect(result.lines.some((item) => item.code === 'paye_refund')).toBe(false);
    expect(result.warnings).toEqual([expect.objectContaining({ code: 'TAX_CLAMPED', component: 'paye' })]);
    expect(result.totals.minor.net).toBe(kobo(89500));
  });

  test('refund on: a refund earning line is paid and net rises by it', () => {
    const result = februaryDrop(true);
    expect(result.errors).toEqual([]);
    expectAmount(result, 'paye', 0);
    const refund = line(result, 'paye_refund');
    expect(refund).toMatchObject({ kind: 'earning', refundOf: 'paye', amountMinor: kobo(1390), taxable: false });
    expect(line(result, 'paye').ytd.tax).toBe(-1390);
    expect(result.totals.minor.refunds).toBe(kobo(1390));
    expect(result.totals.minor.gross).toBe(kobo(100000));
    expect(result.totals.minor.net).toBe(kobo(90890));
    const payeIndex = result.lines.findIndex((item) => item.code === 'paye');
    expect(result.lines[payeIndex + 1].code).toBe('paye_refund');
  });
});

describe('Exemption threshold', () => {
  test('exempt at exactly 840,000 a year; one kobo more is not exempt', () => {
    const at = run({ employeeInputs: { basic: 70000, housing: 0, transport: 0, state_of_residence: 'LA' }, period: { year: 2026, month: 1 } });
    expect(line(at, 'paye').trace.exempt).toBe(true);
    expect(line(at, 'paye').ytd.taxable).toBe(62650); // taxable is still recorded for YTD

    const above = run({ employeeInputs: { basic: 70000.01, housing: 0, transport: 0, state_of_residence: 'LA' }, period: { year: 2026, month: 1 } });
    expect(line(above, 'paye').trace.exempt).toBe(false);
  });

  test('an exemption forces tax to zero even when bands would charge tax', () => {
    const template = starter((draft) => {
      draft.components.find((component) => component.code === 'paye').tax.exemptWhenFormula = 'gross * 12 <= 1200000';
    });
    const inputs = { basic: 100000, housing: 0, transport: 0, state_of_residence: 'LA' };
    expectAmount(run({ employeeInputs: inputs, period: { year: 2026, month: 1 } }), 'paye', 3425);
    expectAmount(run({ template, employeeInputs: inputs, period: { year: 2026, month: 1 } }), 'paye', 0);
  });
});

describe('Review fixes (PR #180)', () => {
  test('finding 1: an all-zero opening YTD is treated as absent (fixture E stays 142,250.00)', () => {
    const result = run({
      period: { year: 2026, month: 7 },
      employment: { startDate: '2026-07-01' },
      openingYtd: { taxYear: 2026, periods: 0, taxable: 0, tax: 0 },
    });
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(line(result, 'paye').trace).toMatchObject({ n: 1, openingTaxable: null });
    expectAmount(result, 'paye', 142250);
  });

  test('finding 1: a non-zero opening YTD whose periods do not match the start date still warns', () => {
    const result = run({
      period: { year: 2026, month: 7 },
      employment: { startDate: '2026-07-01' },
      openingYtd: { taxYear: 2026, periods: 4, taxable: 3550000, tax: 569000 },
    });
    expect(result.warnings).toEqual([expect.objectContaining({ code: 'OPENING_YTD_PERIODS_MISMATCH' })]);
  });

  test('finding 2: an inactive component counts as 0 even when an input shares its name', () => {
    const template = starter((draft) => {
      draft.components.find((component) => component.code === 'housing').active = false;
    });
    const result = run({ template, period: { year: 2026, month: 1 } });
    expect(result.errors).toEqual([]);
    expect(result.lines.some((item) => item.code === 'housing')).toBe(false);
    expect(result.totals.minor.gross).toBe(kobo(700000));
    expectAmount(result, 'pension_ee', 56000);
    expectAmount(result, 'pension_er', 70000);
    expect(line(result, 'pension_ee').trace.values.housing).toBe(0);
    expect(result.warnings).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'INACTIVE_REFERENCE', component: 'pension_ee' }),
    ]));
  });

  test('finding 6: division by zero warns on the affected line', () => {
    const template = starter((draft) => {
      draft.inputs.push({ key: 'days', label: 'Days worked', type: 'number', scope: 'run', required: false });
      draft.components.push({ code: 'prorated', name: 'Prorated', kind: 'info', formula: 'basic * days / days' });
    });
    const result = run({ template, period: { year: 2026, month: 1 } });
    expect(result.errors).toEqual([]);
    expectAmount(result, 'prorated', 0);
    expect(line(result, 'prorated').warnings).toEqual([expect.objectContaining({ code: 'DIVISION_BY_ZERO' })]);
    expect(result.warnings).toEqual([expect.objectContaining({ code: 'DIVISION_BY_ZERO', component: 'prorated' })]);
    expect(line(result, 'basic').warnings).toBeUndefined();
  });

  test('finding 6: FormulaEngine keeps returning 0 for x / 0 for existing callers', () => {
    const formulaEngine = require('../FormulaEngine');
    expect(formulaEngine.evaluate('a / b', { a: 5, b: 0 })).toBe(0);
    expect(formulaEngine.evaluate('a % b', { a: 5, b: 0 })).toBe(0);
  });

  test('finding 7: prototype names such as constructor are reserved', () => {
    const template = starter((draft) => {
      draft.components.push({ code: 'constructor', name: 'Odd', kind: 'earning', formula: '1', active: false });
    });
    expect(validateTemplate(template).errors).toEqual([
      expect.objectContaining({ code: 'RESERVED_NAME', component: 'constructor' }),
    ]);
  });
});

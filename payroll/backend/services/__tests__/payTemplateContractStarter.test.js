const { calculate, validateTemplate } = require('../PayTemplateEngine');
const { STARTER_TEMPLATES } = require('../payTemplateStarters');

const template = STARTER_TEMPLATES['ng-contract'].build();
const pay = (employeeInputs, runInputs = {}) => calculate({
  template, runInputs, period: { year: 2026, month: 1 },
  employeeInputs: { contract_fee: 200000, state_of_residence: 'LA', ...employeeInputs },
});

describe('contract staff starter', () => {
  test('is valid and has no PAYE, pension or NHF', () => {
    expect(validateTemplate(template)).toMatchObject({ valid: true, errors: [] });
    expect(template.components.map((component) => component.code)).toEqual(['contract_fee', 'extra_pay', 'wht', 'other_deduction']);
  });

  test('a 0 rate pays the whole fee', () => {
    const result = pay({ wht_rate: 0 });
    expect(result.errors).toEqual([]);
    expect(result.totals.net).toBe(200000);
  });

  test('withholding tax comes off the fee and any extra pay', () => {
    const result = pay({ wht_rate: 5 }, { extra_pay: 50000 });
    expect(result.lines.find((line) => line.code === 'wht').amountMinor).toBe(1250000);
  });

  test('HR has to choose a rate', () => {
    expect(pay({}).errors).toEqual([expect.objectContaining({ code: 'MISSING_REQUIRED_INPUT', input: 'wht_rate' })]);
  });
});

/** Pay periods and tax years (services/payPeriods.js), and the engine on them. */
const p = require('../payPeriods');
const { calculate, validateTemplate } = require('../PayTemplateEngine');

const UK = { startMonth: 4, startDay: 6 };
const day = (text) => new Date(`${text}T00:00:00.000Z`);
const week = (start, type = 'weekly', paymentDate = null) => {
  const startDate = day(start);
  const endDate = new Date(startDate.getTime() + (type === 'weekly' ? 7 : 14) * p.DAY_MS - 1);
  const paid = paymentDate ? day(paymentDate) : endDate;
  return { type, startDate, endDate, paymentDate: paid, year: paid.getUTCFullYear(), month: paid.getUTCMonth() + 1 };
};

describe('tax year position', () => {
  test.each([
    ['January year', { year: 2026, month: 1 }, { startMonth: 1 }, 2026, 1],
    ['January year, December', { year: 2026, month: 12 }, { startMonth: 1 }, 2026, 12],
    ['July year, June', { year: 2026, month: 6 }, { startMonth: 7 }, 2025, 12],
    ['6 April, paid on the 5th', { year: 2026, month: 4, paymentDate: day('2026-04-05') }, UK, 2025, 12],
    ['6 April, paid on the 6th', { year: 2026, month: 4, paymentDate: day('2026-04-06') }, UK, 2026, 1],
    ['6 April, end of March', { year: 2026, month: 3, paymentDate: day('2026-03-31') }, UK, 2025, 12],
    ['6 April, 30 April', { year: 2026, month: 4, paymentDate: day('2026-04-30') }, UK, 2026, 1],
  ])('%s', (_name, period, taxYear, year, index) => {
    expect(p.taxPosition(period, { taxYear })).toEqual({ taxYear: year, index });
  });

  test('monthly with a year from the 1st ignores the payment date (December paid in January stays in December)', () => {
    expect(p.taxPosition({ year: 2026, month: 12, paymentDate: day('2027-01-05') }, { taxYear: { startMonth: 1 } })).toEqual({ taxYear: 2026, index: 12 });
  });

  test('weeks count from the first day of the tax year, and a 53rd can happen', () => {
    const at = (date, payFrequency = 'weekly') => p.taxPosition({ paymentDate: day(date) }, { payFrequency, taxYear: UK });
    expect(at('2026-04-06')).toEqual({ taxYear: 2026, index: 1 });
    expect(at('2026-04-12')).toEqual({ taxYear: 2026, index: 1 });
    expect(at('2026-04-13')).toEqual({ taxYear: 2026, index: 2 });
    expect(at('2027-04-05')).toEqual({ taxYear: 2026, index: 53 });
    expect(at('2027-04-05', 'bi-weekly')).toEqual({ taxYear: 2026, index: 27 });
  });
});

describe('labels, keys and overlap', () => {
  test('labels name the week', () => {
    expect(p.periodLabel({ year: 2026, month: 1 })).toBe('January 2026');
    expect(p.periodLabel(week('2026-01-05'))).toBe('Week ending 11 January 2026');
    expect(p.periodLabel(week('2026-01-05', 'bi-weekly'))).toBe('Two weeks ending 18 January 2026');
  });
  test('overlapping weeks share a claim key; neighbours do not', () => {
    const shared = (left, right) => p.claimKeys('t', left).some((key) => p.claimKeys('t', right).includes(key));
    expect(p.claimKeys('t', week('2026-01-05'))).toHaveLength(7);
    expect(shared(week('2026-01-05'), week('2026-01-12'))).toBe(false);
    expect(shared(week('2026-01-05'), week('2026-01-11'))).toBe(true);
    expect(p.claimKeys('t', { year: 2026, month: 1 })).toEqual(['t:2026-01']);
  });
  test('periods sort by when they end', () => {
    expect(p.comparePeriods(week('2025-12-29', 'weekly', '2026-01-09'), week('2026-01-05'))).toBeLessThan(0);
    expect(p.comparePeriods({ year: 2026, month: 2 }, { year: 2025, month: 12 })).toBeGreaterThan(0);
  });
  test('days that do not exist are refused', () => {
    expect(p.parseDay('2026-02-30')).toBeNull();
    expect(p.parseDay('2026-2-3')).toBeNull();
    expect(p.parseDay('2026-02-28')).toEqual(day('2026-02-28'));
  });
});

describe('the engine on weekly pay', () => {
  const template = (over = {}) => ({
    name: 'Weekly', currency: 'GBP', payFrequency: 'weekly', taxYear: UK,
    inputs: [{ key: 'basic', label: 'Basic', type: 'money', scope: 'employee', required: true }],
    components: [
      { code: 'basic', name: 'Basic', kind: 'earning', formula: 'basic', taxable: true, sortOrder: 10 },
      { code: 'tax', name: 'Tax', kind: 'tax', sortOrder: 20, tax: { taxableFormula: 'gross_taxable', method: 'annualized', bands: [{ upTo: 5200, rate: 0 }, { upTo: null, rate: 20 }] } },
    ],
    ...over,
  });
  const run = (over, period = week('2026-04-06')) => calculate({ template: template(over), employeeInputs: { basic: '300.00' }, period });
  const taxOf = (result) => result.lines.find((line) => line.code === 'tax').amountMinor;

  test('a yearly limit is spread over 52 weeks or 26 fortnights', () => {
    expect(validateTemplate(template()).errors).toEqual([]);
    expect(taxOf(run({}))).toBe(4000); // (300 - 100) x 20%
    expect(taxOf(run({ payFrequency: 'bi-weekly' }, week('2026-04-06', 'bi-weekly')))).toBe(2000); // (300 - 200) x 20%
  });
  test('a start day past the 28th or an unknown frequency is refused', () => {
    expect(validateTemplate(template({ taxYear: { startMonth: 4, startDay: 31 } })).errors.length).toBeGreaterThan(0);
    expect(validateTemplate(template({ payFrequency: 'daily' })).errors.length).toBeGreaterThan(0);
  });
});

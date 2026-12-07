/**
 * SS-16 phase 6: the migration command line (scripts/migrateTaxPacksToPayTemplates.js).
 * Argument guards and the Markdown report. No database.
 */
const { parseArgs, renderMarkdown, needsAttention } = require('../migrateTaxPacksToPayTemplates');

describe('parseArgs', () => {
  test('a dry run is the default', () => {
    expect(parseArgs(['--org', 'org-a'])).toMatchObject({ orgs: ['org-a'], step: 'dry-run', all: false, timeoutMs: 60000 });
  });

  test('one step at a time, one organisation for writes', () => {
    expect(parseArgs(['--org', 'a', '--apply', '--limit', '50'])).toMatchObject({ step: 'apply', limit: 50 });
    expect(() => parseArgs(['--org', 'a', '--apply', '--abort'])).toThrow(/Choose one step/);
    expect(() => parseArgs(['--all', '--apply'])).toThrow(/dry runs only/);
    expect(parseArgs(['--all'])).toMatchObject({ all: true, step: 'dry-run' });
  });

  test('there is no --switch: the owner switches in the app', () => {
    expect(() => parseArgs(['--org', 'a', '--switch'])).toThrow(/organisation owner in the app/);
  });

  test('bad input is refused', () => {
    expect(() => parseArgs([])).toThrow(/at least one --org/);
    expect(() => parseArgs(['--org'])).toThrow(/needs an organization id/);
    expect(() => parseArgs(['--org', 'a', '--timeout-ms', '10'])).toThrow(/at least 1000/);
    expect(() => parseArgs(['--org', 'a', '--bogus'])).toThrow(/Unknown option/);
  });
});

test('the Markdown report names every difference and says the organisation cannot switch', () => {
  const markdown = renderMarkdown({
    organizationId: 'org-a',
    generatedAt: '2026-03-01T00:00:00.000Z',
    generatedBy: 'Migration script (command line)',
    reconciliation: {
      period: { year: 2026, month: 2 }, sampled: 2, matched: 1, mismatched: 1, ok: false, unverifiedTemplates: [],
      results: [{ ok: false, name: 'Ada Fixture', differences: [{ label: 'PAYE', legacy: '144500.01', template: '144500.00', difference: '-0.01' }] }],
    },
  }, 'reconcile');
  expect(markdown).toContain('Does NOT reconcile');
  expect(markdown).toContain('| Ada Fixture | PAYE | 144500.01 | 144500.00 | -0.01 |');
});

test('needsAttention flags mismatches, unassignable employees and unfinished runs', () => {
  const summary = { reconciliationOk: true, cannotAssign: 0, inFlightRuns: 0, inFlightCycles: 0 };
  expect(needsAttention('dry-run', { summary })).toBe(false);
  expect(needsAttention('dry-run', { summary: { ...summary, inFlightRuns: 1 } })).toBe(true);
  expect(needsAttention('apply', { cannotAssign: [], remaining: 3 })).toBe(true);
  expect(needsAttention('reconcile', { ok: false })).toBe(true);
});

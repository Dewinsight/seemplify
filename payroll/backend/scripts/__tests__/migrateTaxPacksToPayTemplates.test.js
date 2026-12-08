/**
 * SS-16 phase 6: the migration command line (scripts/migrateTaxPacksToPayTemplates.js).
 * Argument guards and the Markdown report. No database.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  parseArgs, renderMarkdown, needsAttention, writeReport, gitCheckoutOf, DEFAULT_REPORT_DIR,
} = require('../migrateTaxPacksToPayTemplates');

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

  test('review N4: a step may not outlive its 60 s lease', () => {
    expect(parseArgs(['--org', 'a', '--timeout-ms', '60000']).timeoutMs).toBe(60000);
    expect(() => parseArgs(['--org', 'a', '--timeout-ms', '60001'])).toThrow(/at most 60000/);
  });
});

describe('review S6: reports hold salary data and never land in the repository', () => {
  test('the default report directory is outside any git checkout', () => {
    expect(parseArgs(['--org', 'a']).reportDir).toBe(DEFAULT_REPORT_DIR);
    expect(DEFAULT_REPORT_DIR.startsWith(os.tmpdir())).toBe(true);
    expect(gitCheckoutOf(DEFAULT_REPORT_DIR)).toBeNull();
  });

  test('a report directory inside the checkout is refused', () => {
    expect(gitCheckoutOf(__dirname)).not.toBeNull();
    expect(() => parseArgs(['--org', 'a', '--report-dir', path.join(__dirname, 'migration-reports')])).toThrow(/inside the git checkout/);
    expect(() => writeReport(path.join(__dirname, 'migration-reports'), 'org-a', 'dry-run', { organizationId: 'org-a', summary: {} })).toThrow(/inside the git checkout/);
    expect(fs.existsSync(path.join(__dirname, 'migration-reports'))).toBe(false);
  });

  test('reports are written owner-only and never overwrite one another', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss16-report-test-'));
    try {
      const base = writeReport(path.join(dir, 'reports'), 'org/a', 'reconcile', {
        organizationId: 'org/a', generatedAt: '2026-03-01T00:00:00.000Z',
        reconciliation: { period: null, employees: 0, checked: 0, matched: 0, mismatched: 0, ok: true, unverifiedTemplates: [], results: [] },
      });
      expect(path.basename(base)).toMatch(/^org_a-reconcile-/);
      for (const file of [`${base}.json`, `${base}.md`]) {
        expect(fs.existsSync(file)).toBe(true);
        // Windows has no POSIX modes; everywhere else group and others get nothing.
        if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o077).toBe(0);
      }
      if (process.platform !== 'win32') expect(fs.statSync(path.join(dir, 'reports')).mode & 0o077).toBe(0);
      expect(() => fs.writeFileSync(`${base}.json`, '{}', { flag: 'wx' })).toThrow(/EEXIST/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

test('the Markdown report names every difference and says the organisation cannot switch', () => {
  const markdown = renderMarkdown({
    organizationId: 'org-a',
    generatedAt: '2026-03-01T00:00:00.000Z',
    generatedBy: 'Migration script (command line)',
    reconciliation: {
      period: { year: 2026, month: 2 }, employees: 2, checked: 2, matched: 1, mismatched: 1, ok: false, unverifiedTemplates: [],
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

/**
 * Legacy salary-profile payroll -> Pay Templates, from the command line
 * (SS-16 phase 6, build spec section 11). The same service the owner's
 * "Move to Pay templates" page uses (services/PayrollMigrationService.js).
 *
 *   node scripts/migrateTaxPacksToPayTemplates.js --org <organizationId> [--org <id> ...]
 *   node scripts/migrateTaxPacksToPayTemplates.js --all
 *       Dry run (the default). Strictly read-only: no Mongoose index or
 *       collection is created, nothing is written to the database. Writes one
 *       JSON and one Markdown report per organization to --report-dir.
 *
 *   node scripts/migrateTaxPacksToPayTemplates.js --org <id> --apply [--limit 200]
 *       Makes the templates and assigns the employees (at most --limit per run;
 *       run again to continue). Safe to rerun.
 *   node scripts/migrateTaxPacksToPayTemplates.js --org <id> --reconcile
 *       Compares the templates with the last locked legacy run, to the kobo.
 *   node scripts/migrateTaxPacksToPayTemplates.js --org <id> --abort
 *       Undoes an applied migration that has not been switched.
 *
 * There is no --switch: switching an organization's engine is the owner's
 * action in the app (Settings -> Move to Pay templates), so it is tied to a
 * Seemplify Identity owner and audited with their name.
 *
 * Reads MONGODB_URI. Options:
 *   --report-dir <dir>: where reports go. Default: <system temp>/seemplify-
 *       migration-reports. Reports hold salary data, so a directory inside a
 *       git checkout is refused, and files are written readable by their
 *       owner only (0600; the directory 0700).
 *   --timeout-ms <ms>: per step, 1000 to 60000 (default 60000). A step never
 *       runs longer than its 60 s lease, so another step cannot start while it
 *       still writes.
 * Writes need a replica set in production (each batch is one transaction).
 *
 * Exit codes: 0 done and reconciles; 1 done but needs attention (a mismatch,
 * an employee who cannot be assigned, unfinished legacy runs); 2 could not run.
 * Never prints or writes a bank account number; sensitive inputs are "Set".
 * Never changes or deletes a legacy run, payslip, salary field or tax pack.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_REPORT_DIR = path.join(os.tmpdir(), 'seemplify-migration-reports');
// The migration step lease (PayrollMigrationService LEASE_MS): a step may not outlive it.
const MAX_TIMEOUT_MS = 60 * 1000;

const ACTOR = Object.freeze({ userId: 'migration-script', name: 'Migration script (command line)' });

function parseArgs(argv) {
  const args = { orgs: [], all: false, step: 'dry-run', reportDir: DEFAULT_REPORT_DIR, limit: undefined, timeoutMs: 60000 };
  const steps = { '--apply': 'apply', '--reconcile': 'reconcile', '--abort': 'abort', '--dry-run': 'dry-run' };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--org') args.orgs.push(String(argv[++index] || '').trim());
    else if (arg === '--all') args.all = true;
    else if (steps[arg]) {
      if (args.step !== 'dry-run' && steps[arg] !== args.step) throw new Error('Choose one step: --apply, --reconcile or --abort.');
      args.step = steps[arg];
    } else if (arg === '--report-dir') args.reportDir = path.resolve(String(argv[++index] || ''));
    else if (arg === '--limit') args.limit = Number(argv[++index]);
    else if (arg === '--timeout-ms') args.timeoutMs = Number(argv[++index]);
    else if (arg === '--switch') throw new Error('Switching is done by the organisation owner in the app, not by this script.');
    else throw new Error(`Unknown option ${arg}`);
  }
  if (args.orgs.some((org) => !org)) throw new Error('--org needs an organization id.');
  if (!args.all && args.orgs.length === 0) throw new Error('Name at least one --org, or --all for a dry run of every organization.');
  if (args.all && args.step !== 'dry-run') throw new Error('--all is for dry runs only: apply, reconcile and abort go one organization at a time.');
  if (!Number.isFinite(args.timeoutMs) || args.timeoutMs < 1000) throw new Error('--timeout-ms must be at least 1000.');
  if (args.timeoutMs > MAX_TIMEOUT_MS) throw new Error(`--timeout-ms can be at most ${MAX_TIMEOUT_MS} (a step may not outlive its lease).`);
  const checkout = gitCheckoutOf(args.reportDir);
  if (checkout) throw new Error(`--report-dir is inside the git checkout ${checkout}. Reports hold salary data: write them outside any repository.`);
  return args;
}

/** The git checkout that contains `dir` (a .git file or folder above it), or null. */
function gitCheckoutOf(dir) {
  let current = path.resolve(dir);
  for (;;) {
    if (fs.existsSync(path.join(current, '.git'))) return current;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

const money = (value) => (value === undefined || value === null ? '' : String(value));

/** The report as Markdown, for people (the JSON next to it is complete). */
function renderMarkdown(report, step) {
  const lines = [];
  const summary = report.summary || {};
  lines.push(`# Pay Templates migration (${step}) for ${report.organizationId}`, '');
  lines.push(`Generated ${report.generatedAt} by ${report.generatedBy || 'unknown'}.`, '');
  if (step === 'dry-run') {
    lines.push('Dry run: nothing was written.', '');
    lines.push('| Profiles | Templates | To assign | Cannot assign | Already on a template | Skipped | Unmapped items | Unfinished legacy runs |');
    lines.push('|---|---|---|---|---|---|---|---|');
    lines.push(`| ${summary.profiles} | ${summary.templates} | ${summary.toAssign} | ${summary.cannotAssign} | ${summary.alreadyOnTemplate} | ${summary.skipped} | ${summary.unmappedItems} | ${summary.inFlightRuns + summary.inFlightCycles} |`, '');
    for (const template of report.templates || []) {
      lines.push(`## ${template.name} (${template.currency}${template.countryCode ? `, ${template.countryCode}` : ''})`, '');
      lines.push(`From legacy rules: ${template.source?.label || 'none'}${template.source?.versionLabel ? `, ${template.source.versionLabel}` : ''}. Employees: ${template.employees}.${template.templateId ? ` Already made (version ${template.templateVersion}).` : ''}`, '');
      lines.push('| Code | Line | Kind | Formula |', '|---|---|---|---|');
      for (const component of template.components || []) {
        const formula = component.tax ? `tax on ${component.tax.taxableFormula} (${component.tax.method})` : component.formula;
        lines.push(`| ${component.code} | ${component.name} | ${component.kind} | \`${formula}\` |`);
      }
      lines.push('');
      for (const item of template.unmapped || []) lines.push(`- Not carried over: ${item.message}`);
      for (const note of template.notes || []) lines.push(`- Note: ${note}`);
      lines.push('');
    }
    const problems = (report.employees || []).filter((row) => row.action === 'invalid' || (row.unmapped || []).length > 0);
    if (problems.length > 0) {
      lines.push('## Employees that need a look', '');
      for (const row of problems) {
        const reasons = [...(row.errors || []).map((error) => error.message), ...(row.unmapped || []).map((item) => item.message)];
        lines.push(`- ${row.name} (${row.employeeId || row.userId}): ${reasons.join(' ')}`);
      }
      lines.push('');
    }
  }
  const reconciliation = report.reconciliation;
  if (reconciliation) {
    lines.push('## Reconciliation against the last locked legacy run', '');
    if (reconciliation.reason) lines.push(reconciliation.reason, '');
    lines.push(`Period: ${reconciliation.period ? `${reconciliation.period.year}-${String(reconciliation.period.month).padStart(2, '0')}` : 'none'}. Checked ${reconciliation.checked} of ${reconciliation.employees}, matched ${reconciliation.matched}, different ${reconciliation.mismatched}. ${reconciliation.ok ? 'Reconciles to the kobo.' : 'Does NOT reconcile: the organisation cannot be switched.'}`, '');
    for (const template of reconciliation.unverifiedTemplates || []) lines.push(`- Not verified: ${template.name}. ${template.reason}`);
    if (reconciliation.notCheckedCount > 0) {
      lines.push(`- Not checked (no payslip in that run, the owner confirms them at the switch): ${reconciliation.notCheckedCount} employee(s)${(reconciliation.notChecked || []).length > 0 ? `: ${reconciliation.notChecked.map((row) => row.name).join(', ')}` : ''}.`);
    }
    const different = (reconciliation.results || []).filter((row) => !row.ok);
    if (different.length > 0) {
      lines.push('', '| Employee | What | Legacy | Template | Difference |', '|---|---|---|---|---|');
      for (const row of different) {
        for (const diff of row.differences) {
          lines.push(`| ${row.name} | ${diff.label} | ${money(diff.legacy)} | ${money(diff.template)} | ${money(diff.difference || diff.message)} |`);
        }
      }
    }
    lines.push('');
  }
  if (report.inFlight && (report.inFlight.runs.length + report.inFlight.cycles.length) > 0) {
    lines.push('## Unfinished legacy payroll (blocks the switch)', '');
    for (const run of report.inFlight.runs) lines.push(`- Run ${run.runNumber || run.runId}: ${run.period.year}-${String(run.period.month).padStart(2, '0')}, ${run.status}`);
    for (const cycle of report.inFlight.cycles) lines.push(`- Cycle ${cycle.cycleId}: ${cycle.status}`);
    lines.push('');
  }
  return `${lines.join('\n')}\n`;
}

/** Owner-only files (0600) in an owner-only directory (0700). Never overwrites a report. */
function writeReport(dir, organizationId, step, report) {
  const checkout = gitCheckoutOf(dir);
  if (checkout) throw new Error(`Refusing to write a salary report inside the git checkout ${checkout}.`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const safeOrg = String(organizationId).replace(/[^A-Za-z0-9_-]/g, '_');
  const base = path.join(dir, `${safeOrg}-${step}-${stamp}`);
  fs.writeFileSync(`${base}.json`, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  fs.writeFileSync(`${base}.md`, renderMarkdown(report, step), { mode: 0o600, flag: 'wx' });
  return base;
}

function needsAttention(step, result) {
  if (step === 'dry-run') {
    return !result.summary.reconciliationOk || result.summary.cannotAssign > 0 || result.summary.inFlightRuns + result.summary.inFlightCycles > 0;
  }
  if (step === 'apply') return (result.cannotAssign || []).length > 0 || result.remaining > 0;
  if (step === 'reconcile') return !result.ok;
  return false;
}

async function runStep(organizationId, step, args) {
  const PayTemplate = require('../models/PayTemplate');
  const service = require('../services/PayrollMigrationService');
  const deadline = PayTemplate.createWriteDeadline(PayTemplate.db, args.timeoutMs);
  if (step === 'dry-run') {
    // The same dry run as the app's: it writes nothing at all.
    try {
      return await service.dryRun(organizationId, ACTOR, { deadline });
    } catch (error) {
      if (error?.code === 'PAYROLL_ENGINE_ALREADY_TEMPLATES') return { organizationId, skipped: 'Already on Pay templates.' };
      throw error;
    }
  }
  if (step === 'apply') return service.apply(organizationId, ACTOR, { deadline, limit: args.limit });
  if (step === 'reconcile') return service.reconcile(organizationId, ACTOR, { deadline });
  return service.abort(organizationId, ACTOR, { deadline });
}

async function main(argv = process.argv.slice(2)) {
  require('dotenv').config();
  const args = parseArgs(argv);
  if (!process.env.MONGODB_URI) throw new Error('Set MONGODB_URI to the payroll database.');
  const mongoose = require('mongoose');
  if (args.step === 'dry-run') {
    // A dry run must not create collections or indexes either.
    mongoose.set('autoIndex', false);
    mongoose.set('autoCreate', false);
  }
  await mongoose.connect(process.env.MONGODB_URI);
  let attention = false;
  try {
    const orgs = args.all
      ? (await require('../models/PayrollProfile').distinct('organizationId')).filter(Boolean).sort()
      : args.orgs;
    for (const organizationId of orgs) {
      try {
        const result = await runStep(organizationId, args.step, args);
        if (result.skipped) {
          console.log(`${organizationId}: ${result.skipped}`);
          continue;
        }
        const report = args.step === 'dry-run' ? result : { organizationId, generatedAt: new Date().toISOString(), generatedBy: ACTOR.name, ...(args.step === 'reconcile' ? { reconciliation: result } : { result }) };
        const file = writeReport(args.reportDir, organizationId, args.step, report);
        const flag = needsAttention(args.step, result);
        attention = attention || flag;
        console.log(`${organizationId}: ${args.step} ${flag ? 'needs attention' : 'ok'} -> ${file}.md`);
      } catch (error) {
        attention = true;
        console.error(`${organizationId}: ${args.step} failed: ${error.code ? `${error.code} ` : ''}${error.message}`);
      }
    }
  } finally {
    await mongoose.disconnect();
  }
  return attention ? 1 : 0;
}

if (require.main === module) {
  main().then((code) => { process.exitCode = code; }).catch((error) => {
    console.error('[migrate-tax-packs]', error.message);
    process.exit(2);
  });
}

module.exports = { parseArgs, renderMarkdown, needsAttention, writeReport, gitCheckoutOf, main, DEFAULT_REPORT_DIR };

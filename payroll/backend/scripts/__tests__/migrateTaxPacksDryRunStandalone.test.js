/**
 * SS-16 phase 6, review nit: the command-line dry run writes nothing at all.
 *
 * A standalone mongod with a real legacy history (e2e/legacyLifecycle.js:
 * a February run finalized through the legacy routes, on a throwaway replica
 * set because finalize needs transactions, then copied unchanged). The script runs as
 * its own process, exactly as an operator runs it, for one organization and
 * for --all. Before and after, every collection's documents and indexes are
 * hashed, and the list of collections compared: nothing may differ. The
 * reports go to a temporary directory outside the repository.
 *
 * Synthetic data only. Binary version follows MONGOMS_VERSION (default 8.0.28).
 */
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const taxJurisdictionService = require('../../services/TaxJurisdictionService');
const legacy = require('../../e2e/legacyLifecycle');

jest.setTimeout(300000);

const ORG = 'org-cli-dry-run';
const SCRIPT = path.join(__dirname, '..', 'migrateTaxPacksToPayTemplates.js');

let mongod;
let uri;
let reportDir;

beforeAll(async () => {
  // The legacy finalize needs transactions: the history is made through the
  // real routes on a throwaway replica set, then copied here unchanged.
  const history = await legacy.replicaSetHistory(async () => {
    await taxJurisdictionService.seedGlobalDefaults();
    await legacy.seedProfiles(ORG, [
      { userId: 'syn-cli-01', name: 'Ada Fixture', basic: 500000, housing: 300000, transport: 200000, rent: 1200000 },
      { userId: 'syn-cli-02', name: 'Bayo Sample', basic: 250000, housing: 120000, transport: 80000, rent: 600000 },
    ]);
    expect((await legacy.legacyRun(ORG, { year: 2026, month: 2, paymentDate: '2026-02-25' })).status).toBe('exported');
  });
  mongod = await MongoMemoryServer.create({ binary: { version: process.env.MONGOMS_VERSION || '8.0.28' }, instance: { launchTimeout: 60000 } });
  uri = mongod.getUri('payroll_cli_dry_run_test');
  await mongoose.connect(uri);
  await legacy.restoreHistory(history);
  reportDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss16-cli-dry-run-'));
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
  if (reportDir) fs.rmSync(reportDir, { recursive: true, force: true });
});

/** Every collection's documents and indexes, hashed; and how many documents each holds. */
async function fingerprint() {
  const { db } = mongoose.connection;
  const out = {};
  for (const { name } of (await db.listCollections().toArray()).sort((a, b) => a.name.localeCompare(b.name))) {
    const docs = await db.collection(name).find({}).sort({ _id: 1 }).toArray();
    const indexes = await db.collection(name).indexes();
    out[name] = { count: docs.length, hash: crypto.createHash('sha256').update(JSON.stringify({ docs, indexes })).digest('hex') };
  }
  return out;
}

function runScript(args) {
  return spawnSync(process.execPath, [SCRIPT, ...args, '--report-dir', reportDir], {
    cwd: path.join(__dirname, '..', '..'),
    env: { ...process.env, MONGODB_URI: uri },
    encoding: 'utf8',
    timeout: 120000,
  });
}

test('the command-line dry run, for one organization and for --all, writes nothing', async () => {
  const before = await fingerprint();
  expect(before.payrollruns.count).toBe(1);
  expect(before.payslips.count).toBe(2);

  for (const args of [['--org', ORG], ['--all']]) {
    const result = runScript(args);
    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: expect.not.stringContaining('failed') });
    expect(result.stdout).toContain(`${ORG}: dry-run ok`);
  }

  expect(await fingerprint()).toEqual(before);

  // The reports are where they were asked to go, outside the repository, and hold no bank or pension numbers.
  const files = fs.readdirSync(reportDir);
  expect(files.filter((file) => file.endsWith('.json'))).toHaveLength(2);
  expect(files.filter((file) => file.endsWith('.md'))).toHaveLength(2);
  for (const file of files) {
    const text = fs.readFileSync(path.join(reportDir, file), 'utf8');
    expect(text).not.toContain('0000000001');
    expect(text).not.toContain('PEN000000000001');
  }
  const report = JSON.parse(fs.readFileSync(path.join(reportDir, files.find((file) => file.endsWith('.json'))), 'utf8'));
  expect(report.summary).toMatchObject({ toAssign: 2, reconciliationOk: true });
  expect(report.reconciliation).toMatchObject({ checked: 2, matched: 2, ok: true });
});

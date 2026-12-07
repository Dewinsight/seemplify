/**
 * Which payroll engine every organization is on (SS-16 phase 6).
 *
 *   node scripts/checkPayrollEngines.js    (reads MONGODB_URI)
 *
 * Build spec section 11 removes the legacy calculation code (tax packs,
 * country adapters, the candidate registry) only once every organization is
 * on Pay Templates. Run this before that removal: it must report 0 on legacy.
 *
 * Strictly read-only, like checkReservedPayTemplateInputKeys.js: the MongoDB
 * driver directly, no Mongoose models, so nothing creates a collection or an
 * index. An organization with no engine setting is decided as the app
 * decides it (services/payrollEngine.js defaultEngine). Prints organization
 * ids, engines and migration states only. Exit code 1 when any organization
 * is still on legacy, 2 when the check could not run.
 */
const { MongoClient } = require('mongoose').mongo;
// The same default rule as the app (no models: plain filters).
const { legacyRunFilter, legacyProfileFilter, engineFrom } = require('../services/payrollEngineRule');

async function enginesOf(db) {
  const settings = await db.collection('payrollenginesettings')
    .find({}, { projection: { organizationId: 1, engine: 1, 'migration.status': 1, switchedAt: 1 } }).toArray();
  const byOrg = new Map(settings.map((setting) => [setting.organizationId, setting]));
  const orgs = new Set([
    ...settings.map((setting) => setting.organizationId),
    ...(await db.collection('payrollprofiles').distinct('organizationId')),
    ...(await db.collection('payrollruns').distinct('organizationId')),
  ].filter(Boolean));
  const rows = [];
  for (const organizationId of [...orgs].sort()) {
    const setting = byOrg.get(organizationId);
    if (setting) {
      rows.push({ organizationId, engine: setting.engine, source: 'setting', migration: setting.migration?.status || 'not_started', switchedAt: setting.switchedAt || null });
      continue;
    }
    const legacyRun = await db.collection('payrollruns').findOne(legacyRunFilter(organizationId), { projection: { _id: 1 } });
    const legacyProfile = legacyRun ? null : await db.collection('payrollprofiles').findOne(legacyProfileFilter(organizationId), { projection: { _id: 1 } });
    const engine = engineFrom({ hasLegacyRun: Boolean(legacyRun), hasLegacyProfile: Boolean(legacyProfile) });
    rows.push({ organizationId, engine, source: 'default', migration: 'not_started', switchedAt: null });
  }
  return rows;
}

async function main() {
  require('dotenv').config();
  if (!process.env.MONGODB_URI) {
    console.error('Set MONGODB_URI to the database to check.');
    process.exit(2);
  }
  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  try {
    const rows = await enginesOf(client.db());
    const legacy = rows.filter((row) => row.engine === 'legacy');
    console.log(JSON.stringify({ check: 'payroll-engines', organizations: rows.length, onLegacy: legacy.length, rows }, null, 2));
    process.exitCode = legacy.length > 0 ? 1 : 0;
  } finally {
    await client.close();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error('[payroll-engines]', error.message);
    process.exit(2);
  });
}

module.exports = { enginesOf };

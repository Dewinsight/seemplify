/**
 * Pre-deploy check for SS-16 phase 3 (delta review N-d).
 *
 * Phase 3 reserves the pay setup CSV column names (employee_id, email,
 * template, template_id, opening_ytd_*, ...) as pay template input keys. A
 * template already stored with such a key would stop calculating and could no
 * longer be saved. Run before deploying phase 3; it must report 0.
 *
 *   node scripts/checkReservedPayTemplateInputKeys.js    (reads MONGODB_URI)
 *
 * Strictly read-only (delta review S1): it uses the MongoDB driver directly,
 * with no Mongoose models, so nothing can create a collection or an index
 * (Mongoose's autoCreate/autoIndex would, on model load). It runs one find on
 * the paytemplates collection. Prints template ids, organization ids and the
 * clashing keys, never input values. Exit code 1 when any template needs a
 * key renamed, 2 when the check could not run.
 */
// The driver Mongoose ships (no Mongoose connection, no models are used).
const { MongoClient } = require('mongoose').mongo;
const { PAY_SETUP_COLUMN_NAMES } = require('../services/PayTemplateEngine');

const COLLECTION = 'paytemplates';

/** Templates (any status, every organization) with an input key that is now reserved. `collection` is a driver collection. */
async function findReservedInputKeys(collection) {
  const templates = await collection
    .find({ 'inputs.key': { $in: [...PAY_SETUP_COLUMN_NAMES] } }, { projection: { _id: 1, organizationId: 1, status: 1, 'inputs.key': 1 } })
    .toArray();
  return templates.map((template) => ({
    templateId: String(template._id),
    organizationId: String(template.organizationId),
    status: template.status,
    keys: (template.inputs || []).map((input) => input.key).filter((key) => PAY_SETUP_COLUMN_NAMES.has(key)),
  }));
}

/** Connect, check, disconnect. `uri` names the database (as MONGODB_URI does). */
async function checkDatabase(uri) {
  const client = new MongoClient(uri);
  await client.connect();
  try {
    return await findReservedInputKeys(client.db().collection(COLLECTION));
  } finally {
    await client.close();
  }
}

async function main() {
  require('dotenv').config();
  if (!process.env.MONGODB_URI) {
    console.error('Set MONGODB_URI to the database to check.');
    process.exit(2);
  }
  const found = await checkDatabase(process.env.MONGODB_URI);
  console.log(JSON.stringify({ check: 'reserved-pay-template-input-keys', count: found.length, templates: found }, null, 2));
  process.exitCode = found.length > 0 ? 1 : 0;
}

if (require.main === module) {
  main().catch((error) => {
    console.error('[reserved-input-keys]', error.message);
    process.exit(2);
  });
}

module.exports = { findReservedInputKeys, checkDatabase, COLLECTION };

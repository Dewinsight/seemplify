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
 * Read-only. Prints template ids, organization ids and the clashing keys,
 * never input values. Exit code 1 when any template needs a key renamed.
 */
const { PAY_SETUP_COLUMN_NAMES } = require('../services/PayTemplateEngine');

/** Templates (any status, every organization) with an input key that is now reserved. */
async function findReservedInputKeys(PayTemplate) {
  const reserved = [...PAY_SETUP_COLUMN_NAMES];
  const templates = await PayTemplate.find({ 'inputs.key': { $in: reserved } })
    .select('_id organizationId status inputs.key')
    .lean();
  return templates.map((template) => ({
    templateId: String(template._id),
    organizationId: String(template.organizationId),
    status: template.status,
    keys: (template.inputs || []).map((input) => input.key).filter((key) => PAY_SETUP_COLUMN_NAMES.has(key)),
  }));
}

async function main() {
  require('dotenv').config();
  const mongoose = require('mongoose');
  const PayTemplate = require('../models/PayTemplate');
  if (!process.env.MONGODB_URI) {
    console.error('Set MONGODB_URI to the database to check.');
    process.exit(2);
  }
  await mongoose.connect(process.env.MONGODB_URI);
  try {
    const found = await findReservedInputKeys(PayTemplate);
    console.log(JSON.stringify({ check: 'reserved-pay-template-input-keys', count: found.length, templates: found }, null, 2));
    process.exitCode = found.length > 0 ? 1 : 0;
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error('[reserved-input-keys]', error.message);
    process.exit(2);
  });
}

module.exports = { findReservedInputKeys };

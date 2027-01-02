/**
 * Lets Pay Templates pay people weekly or every two weeks on a database made
 * before that existed. Those databases have an index that allows one payslip
 * per person per month (template_payslip_period_unique).
 *
 *   node scripts/enableWeeklyPay.js            Says what it would do. Writes nothing.
 *   node scripts/enableWeeklyPay.js --apply    Builds the new index, then drops the old one.
 *
 * The new index (template_payslip_period_unique_v2) is always in place before
 * the old one goes, so the same month can never be paid twice in between. No
 * payslip is read, changed or deleted. Safe to run again. Until it has run,
 * monthly pay works as before and a weekly run is refused with
 * WEEKLY_PAY_NOT_READY. Reads MONGODB_URI.
 */
const mongoose = require('mongoose');
const Payslip = require('../models/Payslip');

const OLD_INDEX = 'template_payslip_period_unique';
const NEW_INDEX = 'template_payslip_period_unique_v2';

async function enableWeeklyPay({ apply = false } = {}) {
  const read = async () => {
    const indexes = await Payslip.collection.indexes().catch((error) => {
      if (error?.codeName === 'NamespaceNotFound') return [];
      throw error;
    });
    return new Set(indexes.map((index) => index.name));
  };
  const before = await read();
  const plan = { create: !before.has(NEW_INDEX), drop: before.has(OLD_INDEX) };
  if (!apply) return { applied: false, ...plan };
  if (plan.create) {
    const [keys, options] = Payslip.schema.indexes().find(([, settings]) => settings.name === NEW_INDEX);
    const { background: _background, ...settings } = options;
    await Payslip.collection.createIndex(keys, settings);
  }
  if (plan.drop) {
    if (!(await read()).has(NEW_INDEX)) throw new Error('The new index is not there, so the old one was kept.');
    await Payslip.collection.dropIndex(OLD_INDEX);
  }
  return { applied: true, ...plan };
}

async function main() {
  require('dotenv').config();
  if (!process.env.MONGODB_URI) throw new Error('Set MONGODB_URI.');
  const apply = process.argv.includes('--apply');
  await mongoose.connect(process.env.MONGODB_URI, { autoIndex: false, autoCreate: false });
  try {
    const result = await enableWeeklyPay({ apply });
    console.log(JSON.stringify(result, null, 2));
    if (!apply) console.log('Nothing was changed. Run again with --apply to do it.');
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) main().catch((error) => { console.error(error.message); process.exitCode = 2; });

module.exports = { enableWeeklyPay };

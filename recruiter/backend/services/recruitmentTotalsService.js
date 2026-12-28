const mongoose = require('mongoose');
const Candidate = require('../models/Candidate');
const Department = require('../models/Department');
const Job = require('../models/Job');
const { visibleCandidates } = require('./candidateSearchService');

function companyId(organizationId) {
  if (!mongoose.isObjectIdOrHexString(organizationId)) throw new Error('Organization context is required');
  return new mongoose.Types.ObjectId(String(organizationId));
}

const sum = (counts) => Object.values(counts).reduce((total, count) => total + count, 0);

/** { value: how many }, most common first. */
async function countBy(Model, match, field, missing) {
  const rows = await Model.aggregate([
    { $match: match },
    { $group: { _id: { $ifNull: [`$${field}`, ''] }, count: { $sum: 1 } } },
    { $sort: { count: -1, _id: 1 } }
  ]);
  const counts = {};
  for (const row of rows) counts[row._id || missing] = (counts[row._id || missing] || 0) + row.count;
  return counts;
}

/** One company's candidates, counted in the database. */
async function candidateTotals(organizationId, { since } = {}) {
  const match = visibleCandidates(companyId(organizationId));
  const [byStatus, byPosition, recent] = await Promise.all([
    countBy(Candidate, match, 'status', 'New'),
    countBy(Candidate, match, 'position', 'Not Specified'),
    since ? Candidate.countDocuments({ ...match, createdAt: { $gt: since } }) : 0
  ]);
  return { total: sum(byStatus), byStatus, byPosition, recent };
}

/** One company's jobs, counted in the database. */
async function jobTotals(organizationId, { since } = {}) {
  const match = { organization: companyId(organizationId) };
  const [byStatus, byType, rows, recent, [filled]] = await Promise.all([
    countBy(Job, match, 'status', 'Unknown'),
    countBy(Job, match, 'type', 'Unspecified'),
    Job.aggregate([
      { $match: match },
      { $group: { _id: '$department', total: { $sum: 1 }, open: { $sum: { $cond: [{ $eq: ['$status', 'active'] }, 1, 0] } } } }
    ]),
    since ? Job.countDocuments({ ...match, createdAt: { $gt: since } }) : 0,
    Job.aggregate([
      { $match: { ...match, status: 'closed', createdAt: { $type: 'date' }, updatedAt: { $type: 'date' } } },
      { $group: { _id: null, days: { $avg: { $floor: { $divide: [{ $subtract: ['$updatedAt', '$createdAt'] }, 86400000] } } } } }
    ])
  ]);
  const ids = rows.map((row) => row._id).filter(mongoose.isObjectIdOrHexString);
  const names = new Map((await Department.find({ _id: { $in: ids } }).select('name').lean()).map((item) => [String(item._id), item.name]));
  const byDepartment = {};
  for (const row of rows) {
    const name = names.get(String(row._id)) || 'Unassigned';
    const entry = byDepartment[name] || (byDepartment[name] = { total: 0, open: 0 });
    entry.total += row.total;
    entry.open += row.open;
  }
  return { total: sum(byStatus), active: byStatus.active || 0, byStatus, byType, byDepartment, recent, averageDaysToFill: filled?.days || 0 };
}

module.exports = { candidateTotals, jobTotals };

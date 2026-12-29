const mongoose = require('mongoose');

const DAY_MS = 24 * 60 * 60 * 1000;

/** The deadline is a date without a time, and people may apply until that day ends. */
function deadlinePassed(job, now = new Date()) {
  if (!job?.applicationDeadline) return false;
  const deadline = new Date(job.applicationDeadline);
  if (Number.isNaN(deadline.getTime())) return false;
  return now.getTime() >= deadline.getTime() + DAY_MS;
}

/** The same rule as deadlinePassed, for a database query. */
function beforeDeadline(now = new Date()) {
  return {
    $or: [
      { applicationDeadline: null },
      { applicationDeadline: { $gt: new Date(now.getTime() - DAY_MS) } }
    ]
  };
}

function applicationState(job, now = new Date()) {
  const full = Number(job.publicApplicationCount || 0) >= Number(job.candidateApplyLimit || 0);
  const closed = deadlinePassed(job, now);
  return {
    acceptsApplications: !full && !closed,
    applicationStatus: closed ? 'closed' : full ? 'full' : 'accepting'
  };
}

/**
 * `location[]=Lagos, Nigeria` is one exact value. `location=Lagos,Abuja` is the
 * older form, where commas separate values; a value that has a comma in it is
 * also tried whole.
 */
function filterValues(value) {
  if (value === undefined || value === null || value === '') return [];
  if (Array.isArray(value)) {
    return value.filter((item) => typeof item === 'string').map((item) => item.trim()).filter(Boolean);
  }
  if (typeof value !== 'string') return [];
  return [...new Set([value, ...value.split(',')].map((item) => item.trim()).filter(Boolean))];
}

const idValues = (value) => filterValues(value).filter((id) => mongoose.isObjectIdOrHexString(id));

/** What people type is text to look for, not a pattern. */
function containsText(value) {
  const text = typeof value === 'string' ? value.trim().slice(0, 200) : '';
  return text ? { $regex: text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } : null;
}

module.exports = { deadlinePassed, beforeDeadline, applicationState, filterValues, idValues, containsText };

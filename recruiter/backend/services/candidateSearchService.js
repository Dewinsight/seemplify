const Candidate = require('../models/Candidate');

const MAX_LIST_SIZE = 5000;
const NO_TEXT_INDEX = 27;
const SHORT_FIELDS = ['firstName', 'lastName', 'email', 'phone', 'position', 'skills', 'experience', 'education', 'location', 'source', 'status'];
const LONG_FIELDS = ['resumeText', 'coverLetter'];

// Left out of lists: a CV and what was read from it can be a hundred times the size of the rest.
const LIST_FIELDS = [
  ...LONG_FIELDS, 'parsedData', 'fullCVData', 'aiAnalysis', 'workExperience', 'educationHistory', 'certifications',
  'languages', 'awards', 'projects', 'publications', 'volunteerWork', 'professionalMemberships', 'additionalSections',
  'notes', 'interviews'
].map((field) => `-${field}`).join(' ');

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The candidates a company can see: not half-finished applications, not people being deleted,
 * and not the records earlier versions made for employees who never applied.
 */
const visibleCandidates = (organizationId) => ({
  organization: organizationId,
  publicApplicationCommitState: { $nin: ['provisional', 'committing'] },
  deletionState: { $ne: 'tombstoned' },
  source: { $nin: ['People Transition', 'Payroll People Transition'] }
});

/**
 * Matches any of the words, as `$or` conditions to add to a query. Names, skills and other
 * short fields match part of a word. CVs and cover letters match whole words through the
 * text index, because reading every CV on each search gets slower with every candidate.
 */
async function candidateSearchConditions(organizationId, search) {
  const words = [...new Set(String(search || '').trim().split(/\s+/).filter(Boolean))];
  if (!words.length) return null;
  const pattern = new RegExp(words.map(escapeRegex).join('|'), 'i');
  const matches = (fields) => fields.map((field) => ({ [field]: pattern }));

  // "C++" or "node.js" are split up by the index, so each is looked up as an exact phrase.
  const plain = words.filter((word) => /^[\p{L}\p{N}]+$/u.test(word));
  const phrases = words.filter((word) => !plain.includes(word)).map((word) => `"${word.replace(/["\\]/g, '')}"`);
  const lookups = [...(plain.length ? [plain.join(' ')] : []), ...phrases.filter((phrase) => phrase.length > 2)];
  try {
    const found = await Promise.all(lookups.map(($search) => (
      Candidate.find({ organization: organizationId, $text: { $search } }).select('_id').lean()
    )));
    return [...matches(SHORT_FIELDS), { _id: { $in: found.flat().map((candidate) => candidate._id) } }];
  } catch (error) {
    // The index is still being built, for example just after an update.
    if (error.code !== NO_TEXT_INDEX) throw error;
    return matches([...SHORT_FIELDS, ...LONG_FIELDS]);
  }
}

async function candidateQuery(organizationId, { search, status } = {}) {
  const query = visibleCandidates(organizationId);
  if (status) query.status = String(status);
  const conditions = await candidateSearchConditions(organizationId, search);
  if (conditions) query.$or = conditions;
  return query;
}

/** One page of candidates, newest first, without CVs. */
async function listCandidates(organizationId, { page, limit, search, status } = {}) {
  const size = Math.min(MAX_LIST_SIZE, Math.max(1, parseInt(limit, 10) || 10));
  const number = Math.max(1, parseInt(page, 10) || 1);
  const skip = (number - 1) * size;
  const query = await candidateQuery(organizationId, { search, status });
  const newestFirst = { createdAt: -1 };
  const load = (filter) => Candidate.find(filter).select(LIST_FIELDS).populate('createdBy', 'profile.firstName profile.lastName').sort(newestFirst).lean();

  let candidates;
  let total;
  if (query.$or) {
    // One pass finds the matches and counts them; only the page asked for is then loaded.
    const matches = await Candidate.find(query).select('_id').sort(newestFirst).lean();
    total = matches.length;
    candidates = await load({ _id: { $in: matches.slice(skip, skip + size).map((match) => match._id) }, organization: organizationId });
  } else {
    [candidates, total] = await Promise.all([load(query).skip(skip).limit(size), Candidate.countDocuments(query)]);
  }
  return { candidates, total, totalPages: Math.ceil(total / size) };
}

module.exports = { MAX_LIST_SIZE, candidateQuery, candidateSearchConditions, listCandidates, visibleCandidates };

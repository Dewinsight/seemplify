'use strict';

function appendInterviewSystemNote(interview, note, at = new Date()) {
  // Interview.notes is a String, shared with author-entered notes. Assigning
  // [] to that Mongoose path casts to undefined; .push() then aborts jobs.
  const existing = typeof interview.notes === 'string' ? interview.notes : '';
  interview.notes = [existing, `[System ${at.toISOString()}] ${note}`].filter(Boolean).join('\n');
}

module.exports = { appendInterviewSystemNote };

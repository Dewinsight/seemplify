'use strict';

// SS-7: appraisal cycle date errors must all be reported at once, in plain
// language with the dates involved, and the default dates must pass.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const rules = require('../services/appraisalCycleDateRules');

const { validateCycleDates, deriveDefaultCycleDates, deriveDefaultPeriod, suggestStepDates, addDays, toDay } = rules;

const FRONTEND_MIRROR = path.resolve(__dirname, '../../frontend/lib/appraisal-cycle-dates.ts');

function customerCycle() {
  // The customer's report: whole-year review period, steps in December.
  return {
    periodStart: '2026-01-01',
    periodEnd: '2026-12-31',
    phases: {
      selfAssessment: { startDate: '2026-12-15', endDate: '2026-12-31' },
      managerReview: { startDate: '2026-12-20', endDate: '2027-01-10' },
      calibration: { startDate: '2027-01-20', endDate: '2027-01-15' },
      finalReview: { startDate: '', endDate: '' }
    }
  };
}

function setPath(target, field, value) {
  const keys = field.split('.');
  let node = target;
  for (const key of keys.slice(0, -1)) node = node[key] = node[key] || {};
  node[keys[keys.length - 1]] = value;
}

test('every date problem is returned at once, each keyed to its own field', () => {
  const errors = validateCycleDates(customerCycle());
  assert.deepEqual(errors.map((error) => [error.field, error.code]), [
    ['phases.managerReview.startDate', 'STEP_OVERLAP'],
    ['phases.calibration.endDate', 'STEP_END_BEFORE_START'],
    ['phases.selfAssessment.startDate', 'SELF_ASSESSMENT_BEFORE_PERIOD_END']
  ]);
});

test('the ticket example message names both dates and the fix', () => {
  const error = validateCycleDates(customerCycle()).find((item) => item.code === 'SELF_ASSESSMENT_BEFORE_PERIOD_END');
  assert.equal(error.message, 'Self-assessment starts 15 Dec 2026, but the review period ends 31 Dec 2026. Start self-assessment on or after 1 Jan 2027.');
  assert.deepEqual(error.dates, { startDate: '2026-12-15', periodEnd: '2026-12-31', suggested: '2027-01-01' });
});

test('messages use user-facing step names, never internal keys', () => {
  const messages = validateCycleDates(customerCycle()).map((error) => error.message).join('\n');
  assert.match(messages, /Manager review starts 20 Dec 2026, but self-assessment runs until 31 Dec 2026\. Steps cannot overlap\. Start manager review on or after 1 Jan 2027\./);
  assert.match(messages, /Calibration ends 15 Jan 2027, before it starts on 20 Jan 2027\. End calibration on or after 20 Jan 2027\./);
  assert.doesNotMatch(messages, /selfAssessment|managerReview|goalSetting|finalReview|evaluation period|phase/);
});

test('period, missing and impossible dates are all reported together', () => {
  const errors = validateCycleDates({
    periodStart: '2026-06-01',
    periodEnd: '2026-05-01',
    phases: {
      goalSetting: { startDate: '2026-02-30', endDate: '2026-03-10' },
      selfAssessment: { startDate: '2026-07-01', endDate: '' },
      managerReview: { startDate: '', endDate: '2026-07-20' }
    },
    responseDeadlines: { selfAssessmentDue: '2026-07-10', managerReviewDue: '2026-07-10' }
  });
  assert.deepEqual(errors.map((error) => error.code), [
    'RESPONSE_DEADLINE_ORDER',
    'PERIOD_END_BEFORE_START',
    'STEP_DATE_INVALID',
    'STEP_END_REQUIRED',
    'STEP_START_REQUIRED'
  ]);
  assert.equal(errors[1].message, 'The review period ends 1 May 2026, before it starts on 1 Jun 2026. End the review period on or after 1 Jun 2026.');
  assert.equal(errors[3].message, 'Self-assessment starts 1 Jul 2026 but has no end date. Add an end date on or after 1 Jul 2026, or clear the start date to leave self-assessment unscheduled.');
  assert.equal(errors[0].message, 'The manager response deadline is 10 Jul 2026, but employees respond until 10 Jul 2026. Set the manager deadline on or after 11 Jul 2026.');
});

test('missing review period dates are reported without hiding step errors', () => {
  const errors = validateCycleDates({ periodStart: '', periodEnd: null, phases: { calibration: { startDate: '2027-01-10', endDate: '2027-01-01' } } });
  assert.deepEqual(errors.map((error) => [error.field, error.code]), [
    ['periodStart', 'PERIOD_START_REQUIRED'],
    ['periodEnd', 'PERIOD_END_REQUIRED'],
    ['phases.calibration.endDate', 'STEP_END_BEFORE_START']
  ]);
});

test('adjacent boundaries keep the existing rules: same-day hand-over passes, one day earlier fails', () => {
  const base = { periodStart: '2026-01-01', periodEnd: '2026-12-31' };
  // Rule (unchanged): the period must not end after self-assessment opens.
  assert.deepEqual(validateCycleDates({ ...base, phases: { selfAssessment: { startDate: '2026-12-31', endDate: '2027-01-14' } } }), []);
  assert.deepEqual(validateCycleDates({ ...base, phases: { selfAssessment: { startDate: '2027-01-01', endDate: '2027-01-14' } } }), []);
  assert.equal(validateCycleDates({ ...base, phases: { selfAssessment: { startDate: '2026-12-30', endDate: '2027-01-14' } } })[0].code, 'SELF_ASSESSMENT_BEFORE_PERIOD_END');
  // Rule (unchanged): a step may start the day the previous one ends, not earlier.
  const steps = (managerStart) => ({ ...base, phases: {
    selfAssessment: { startDate: '2027-01-01', endDate: '2027-01-14' },
    managerReview: { startDate: managerStart, endDate: '2027-01-31' }
  } });
  assert.deepEqual(validateCycleDates(steps('2027-01-14')), []);
  assert.deepEqual(validateCycleDates(steps('2027-01-15')), []);
  assert.equal(validateCycleDates(steps('2027-01-13'))[0].code, 'STEP_OVERLAP');
  // Single-day steps are allowed.
  assert.deepEqual(validateCycleDates({ ...base, phases: { calibration: { startDate: '2027-02-01', endDate: '2027-02-01' } } }), []);
});

test('manager review may run alongside self-assessment only with explicit response deadlines', () => {
  const input = {
    periodStart: '2026-01-01',
    periodEnd: '2026-12-31',
    phases: {
      selfAssessment: { startDate: '2027-01-01', endDate: '2027-01-14' },
      managerReview: { startDate: '2027-01-05', endDate: '2027-01-31' }
    }
  };
  assert.equal(validateCycleDates(input)[0].code, 'STEP_OVERLAP');
  assert.deepEqual(validateCycleDates({ ...input, responseDeadlines: { selfAssessmentDue: '2027-01-14', managerReviewDue: '2027-01-31' } }), []);
});

test('stored Date objects, ISO strings and date-only strings compare as calendar days in any timezone', () => {
  const originalTz = process.env.TZ;
  const stored = {
    periodStart: new Date('2026-01-01T00:00:00.000Z'),
    periodEnd: new Date('2026-12-31T00:00:00.000Z'),
    phases: {
      selfAssessment: { startDate: new Date('2026-12-31T00:00:00.000Z'), endDate: '2027-01-14T00:00:00.000Z' },
      managerReview: { startDate: '2027-01-14', endDate: '2027-01-31' }
    }
  };
  try {
    for (const tz of ['UTC', 'America/Los_Angeles', 'Pacific/Kiritimati', 'Asia/Kolkata', 'Africa/Lagos']) {
      process.env.TZ = tz;
      assert.deepEqual(validateCycleDates(stored), [], tz);
      assert.equal(toDay(new Date('2026-12-31T00:00:00.000Z')), '2026-12-31', tz);
      assert.equal(toDay('2026-12-31'), '2026-12-31', tz);
      const failing = validateCycleDates({ ...stored, periodEnd: '2027-01-01' });
      assert.equal(failing[0].message, 'Self-assessment starts 31 Dec 2026, but the review period ends 1 Jan 2027. Start self-assessment on or after 2 Jan 2027.', tz);
    }
  } finally {
    if (originalTz === undefined) delete process.env.TZ; else process.env.TZ = originalTz;
  }
});

test('default dates for a new cycle validate cleanly for every day and cycle type', () => {
  const cycleTypes = ['annual', 'semi-annual', 'quarterly', 'probation', 'project', 'adhoc', 'unknown'];
  for (let day = '2026-01-01'; day <= '2028-12-31'; day = addDays(day, 1)) {
    for (const cycleType of cycleTypes) {
      const defaults = deriveDefaultCycleDates(day, cycleType);
      assert.deepEqual(validateCycleDates(defaults), [], `${day} ${cycleType}`);
      // The period-only default (what a new form starts with) passes on its own too.
      assert.deepEqual(validateCycleDates(deriveDefaultPeriod(day, cycleType)), [], `${day} ${cycleType} period only`);
      assert.equal(defaults.periodEnd, addDays(day, -1));
      assert.equal(defaults.phases.selfAssessment.startDate, day, 'self-assessment can open today');
    }
  }
  assert.deepEqual(deriveDefaultCycleDates('2026-11-20', 'annual'), {
    periodStart: '2025-11-20',
    periodEnd: '2026-11-19',
    phases: {
      goalSetting: { startDate: '2025-11-20', endDate: '2025-12-03' },
      selfAssessment: { startDate: '2026-11-20', endDate: '2026-12-03' },
      managerReview: { startDate: '2026-12-04', endDate: '2026-12-17' },
      calibration: { startDate: '2026-12-18', endDate: '2026-12-24' },
      finalReview: { startDate: '2026-12-25', endDate: '2026-12-31' }
    }
  });
  assert.deepEqual(deriveDefaultPeriod('2028-03-31', 'quarterly'), { periodStart: '2027-12-31', periodEnd: '2028-03-30' });
  assert.deepEqual(deriveDefaultPeriod('2028-05-31', 'quarterly'), { periodStart: '2028-02-29', periodEnd: '2028-05-30' });
});

test('suggested steps fit any valid period, including future and very short ones', () => {
  const cases = [
    { periodStart: '2026-01-01', periodEnd: '2026-12-31' },
    { periodStart: '2027-01-01', periodEnd: '2027-03-31' },
    { periodStart: '2026-11-20', periodEnd: '2026-11-20' },
    { periodStart: '2020-02-29', periodEnd: '2020-03-05' }
  ];
  for (const period of cases) {
    const phases = suggestStepDates(period, '2026-11-20');
    assert.deepEqual(validateCycleDates({ ...period, phases }), [], JSON.stringify(period));
    assert.ok(phases.selfAssessment.startDate > period.periodEnd);
    assert.ok(phases.selfAssessment.startDate >= '2026-11-20', 'never schedules self-assessment in the past');
  }
});

test('following the suggested fixes resolves the customer dates', () => {
  const draft = customerCycle();
  let errors = validateCycleDates(draft);
  let rounds = 0;
  while (errors.length && rounds < 5) {
    for (const error of errors) {
      assert.ok(error.dates.suggested, `${error.code} suggests a date`);
      setPath(draft, error.field, error.dates.suggested);
    }
    errors = validateCycleDates(draft);
    rounds += 1;
  }
  assert.deepEqual(errors, []);
  assert.ok(rounds <= 3, `resolved in ${rounds} rounds`);
});

test('the browser mirror returns identical results to the server rules', { skip: !fs.existsSync(FRONTEND_MIRROR) && 'frontend not present' }, () => {
  const mirror = require(FRONTEND_MIRROR);
  const inputs = [
    customerCycle(),
    { periodStart: '2026-06-01', periodEnd: '2026-05-01', phases: { goalSetting: { startDate: '2026-02-30', endDate: '2026-03-10' }, selfAssessment: { startDate: '2026-07-01', endDate: '' }, managerReview: { startDate: '', endDate: '2026-07-20' } }, responseDeadlines: { selfAssessmentDue: '2026-07-10', managerReviewDue: '2026-07-10' } },
    { periodStart: '', periodEnd: '', phases: {} },
    { periodStart: '2026-01-01', periodEnd: '2026-12-31', phases: { selfAssessment: { startDate: '2027-01-01', endDate: '2027-01-14' }, managerReview: { startDate: '2027-01-05', endDate: '2027-01-31' } }, responseDeadlines: { selfAssessmentDue: '2027-01-14', managerReviewDue: '2027-01-31' } },
    { periodStart: 'not a date', periodEnd: '2026-12-31', phases: { finalReview: { startDate: '2027-03-01', endDate: '2027-02-01' } } }
  ];
  for (const input of inputs) assert.deepEqual(mirror.validateCycleDates(input), validateCycleDates(input));
  for (let day = '2027-12-25'; day <= '2028-03-05'; day = addDays(day, 1)) {
    for (const cycleType of ['annual', 'semi-annual', 'quarterly', 'adhoc']) {
      assert.deepEqual(mirror.deriveDefaultCycleDates(day, cycleType), deriveDefaultCycleDates(day, cycleType));
    }
  }
  assert.deepEqual(mirror.STEP_ORDER, rules.STEP_ORDER);
  assert.deepEqual(mirror.STEP_LABELS, rules.STEP_LABELS);
});

// SS-7 browser date rules. Run with: node --test test/*.test.cjs
/* eslint-disable @typescript-eslint/no-require-imports -- node:test file loads the TS module directly, like presence-session.test.cjs */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validateCycleDates, deriveDefaultPeriod, deriveDefaultCycleDates, suggestStepDates, addDays } = require('../lib/appraisal-cycle-dates.ts');

test('the customer dates produce every error at once with plain-language messages', () => {
    const errors = validateCycleDates({
        periodStart: '2026-01-01',
        periodEnd: '2026-12-31',
        phases: {
            selfAssessment: { startDate: '2026-12-15', endDate: '2026-12-31' },
            managerReview: { startDate: '2026-12-20', endDate: '2027-01-10' },
            calibration: { startDate: '2027-01-20', endDate: '2027-01-15' }
        }
    });
    assert.deepEqual(errors.map((error) => error.field), [
        'phases.managerReview.startDate',
        'phases.calibration.endDate',
        'phases.selfAssessment.startDate'
    ]);
    assert.equal(errors[2].message, 'Self-assessment starts 15 Dec 2026, but the review period ends 31 Dec 2026. Start self-assessment on or after 1 Jan 2027.');
});

test('the new-cycle form defaults and suggested step dates pass', () => {
    for (let day = '2027-01-01'; day <= '2028-12-31'; day = addDays(day, 1)) {
        for (const cycleType of ['annual', 'semi-annual', 'quarterly', 'probation']) {
            const period = deriveDefaultPeriod(day, cycleType);
            assert.deepEqual(validateCycleDates(period), [], `${day} ${cycleType}`);
            assert.deepEqual(validateCycleDates({ ...period, phases: suggestStepDates(period, day) }), [], `${day} ${cycleType} with steps`);
        }
    }
    assert.equal(deriveDefaultCycleDates('2026-11-20').phases.selfAssessment.startDate, '2026-11-20');
});

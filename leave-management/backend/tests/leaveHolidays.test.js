const {
  calculateLeaveDays,
  calculateLeaveDayBreakdown,
  validateLeaveDates,
  getHolidaysInRange,
  createHolidayMatcher,
} = require('../services/leaveCalculations');

// Holidays are stored as calendar dates at UTC midnight.
const christmas = { name: 'Christmas Day', date: new Date('2025-12-25T00:00:00Z'), isRecurring: true };
const newYear = { name: "New Year's Day", date: new Date('2025-01-01T00:00:00Z'), isRecurring: true };
const oneOff = { name: 'Special Holiday', date: new Date('2025-10-01T00:00:00Z'), isRecurring: false };
const leapDay = { name: 'Leap Day', date: new Date('2024-02-29T00:00:00Z'), isRecurring: true };

const policy = (holidays, timezone = 'Africa/Lagos') => ({ timezone, holidays });

describe('SS-3: public holidays are not counted as leave days', () => {
  test('excludes a yearly holiday in the year it was entered', () => {
    // Mon 22 - Fri 26 Dec 2025
    expect(calculateLeaveDays('2025-12-22', '2025-12-26', policy([christmas]))).toBe(4);
  });

  test('excludes a yearly holiday in later years', () => {
    // Mon 21 - Fri 25 Dec 2026, and Mon 25 Dec 2028
    expect(calculateLeaveDays('2026-12-21', '2026-12-25', policy([christmas]))).toBe(4);
    expect(calculateLeaveDays('2028-12-25', '2028-12-25', policy([christmas]))).toBe(0);
  });

  test('the leave request check uses the same rule', () => {
    expect(validateLeaveDates('2099-12-21', '2099-12-25', policy([christmas])).numberOfDays)
      .toBe(calculateLeaveDays('2099-12-21', '2099-12-25', policy([christmas])));
    // Mon 21 - Fri 25 Dec 2026 through the request check
    expect(validateLeaveDates('2026-12-21', '2026-12-25', policy([christmas])).numberOfDays).toBe(4);
  });

  test('does not repeat a one-off holiday in other years', () => {
    // Mon 28 Sep - Fri 2 Oct 2026 contains 1 Oct, but the holiday was 2025 only
    expect(calculateLeaveDays('2026-09-28', '2026-10-02', policy([oneOff]))).toBe(5);
    // Mon 29 Sep - Fri 3 Oct 2025 contains the one-off holiday
    expect(calculateLeaveDays('2025-09-29', '2025-10-03', policy([oneOff]))).toBe(4);
  });

  test('a holiday on a weekend does not change the count', () => {
    // Mon 20 - Mon 27 Dec 2027: 25 Dec 2027 is a Saturday
    expect(calculateLeaveDays('2027-12-20', '2027-12-27', policy([christmas]))).toBe(6);
  });

  test('handles leave that spans the new year', () => {
    // Mon 28 Dec 2026 - Fri 1 Jan 2027
    expect(calculateLeaveDays('2026-12-28', '2027-01-01', policy([christmas, newYear]))).toBe(4);
  });

  test('a yearly 29 February holiday only applies in leap years', () => {
    // Mon 28 Feb - Wed 1 Mar 2028 (leap year)
    expect(calculateLeaveDays('2028-02-28', '2028-03-01', policy([leapDay]))).toBe(2);
    // Mon 1 - Fri 5 Mar 2027 (no 29 Feb)
    expect(calculateLeaveDays('2027-03-01', '2027-03-05', policy([leapDay]))).toBe(5);
  });

  test('uses the organization working days from the policy', () => {
    const sundayToThursday = { timezone: 'Africa/Lagos', holidays: [christmas], workingDays: [0, 1, 2, 3, 4] };
    // Sun 20 - Sat 26 Dec 2026, Sun-Thu working week: Fri 25 Dec is not a working day
    expect(calculateLeaveDays('2026-12-20', '2026-12-26', sundayToThursday)).toBe(5);
    // Sun 23 - Sat 29 Dec 2029, Sun-Thu working week: Tue 25 Dec is a holiday
    expect(calculateLeaveDays('2029-12-23', '2029-12-29', sundayToThursday)).toBe(4);
  });

  test('ignores holidays with an invalid date', () => {
    const broken = { name: 'Broken', date: 'not-a-date', isRecurring: true };
    expect(calculateLeaveDays('2026-12-21', '2026-12-25', policy([broken, christmas]))).toBe(4);
  });
});

describe('calculateLeaveDayBreakdown', () => {
  test('returns the count and the holidays left out on working days only', () => {
    const boxingDay = { name: 'Boxing Day', date: new Date('2025-12-26T00:00:00Z'), isRecurring: true };
    // Mon 21 - Sun 27 Dec 2026: Christmas is Friday, Boxing Day is Saturday
    expect(calculateLeaveDayBreakdown('2026-12-21', '2026-12-27', policy([christmas, boxingDay]))).toEqual({
      numberOfDays: 4,
      excludedHolidays: [{ name: 'Christmas Day', date: '2026-12-25' }],
    });
  });

  test('matches calculateLeaveDays', () => {
    expect(calculateLeaveDayBreakdown('2026-12-28', '2027-01-01', policy([christmas, newYear])).numberOfDays)
      .toBe(calculateLeaveDays('2026-12-28', '2027-01-01', policy([christmas, newYear])));
  });
});

describe('getHolidaysInRange', () => {
  test('lists yearly holidays on their date in the requested year', () => {
    expect(getHolidaysInRange('2026-12-21', '2027-01-01', [christmas, newYear, oneOff])).toEqual([
      { name: 'Christmas Day', date: '2026-12-25', isRecurring: true },
      { name: "New Year's Day", date: '2027-01-01', isRecurring: true },
    ]);
  });

  test('returns nothing when no holiday falls in the range', () => {
    expect(getHolidaysInRange('2026-11-02', '2026-11-06', [christmas, oneOff])).toEqual([]);
  });
});

describe('createHolidayMatcher', () => {
  test('matches yearly holidays by month and day, one-off holidays by full date', () => {
    const find = createHolidayMatcher([christmas, oneOff]);
    expect(find('2031-12-25')).toBe(christmas);
    expect(find('2025-10-01')).toBe(oneOff);
    expect(find('2026-10-01')).toBeNull();
  });
});

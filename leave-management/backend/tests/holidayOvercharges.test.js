const { findHolidayOvercharges } = require('../services/holidayOverchargeService');

const christmas = { name: 'Christmas Day', date: new Date('2025-12-25T00:00:00Z'), isRecurring: true };
const policy = { timezone: 'Africa/Lagos', holidays: [christmas] };

// Mon 21 - Fri 25 Dec 2026 was charged 5 days before the fix; it should be 4.
const request = (overrides = {}) => ({
  _id: 'req-1',
  userId: 'user-1',
  userName: 'Employee A',
  userEmail: 'a@example.com',
  leaveType: 'annual',
  leaveTypeName: 'Annual Leave',
  startDate: new Date('2026-12-21T00:00:00Z'),
  endDate: new Date('2026-12-25T00:00:00Z'),
  numberOfDays: 5,
  status: 'approved',
  ...overrides,
});

describe('SS-3: finding requests charged for a public holiday', () => {
  test('lists an approved request that was charged for a holiday', () => {
    expect(findHolidayOvercharges([request()], policy)).toEqual([{
      requestId: 'req-1',
      userId: 'user-1',
      userName: 'Employee A',
      userEmail: 'a@example.com',
      leaveType: 'annual',
      leaveTypeName: 'Annual Leave',
      startDate: new Date('2026-12-21T00:00:00Z'),
      endDate: new Date('2026-12-25T00:00:00Z'),
      status: 'approved',
      chargedDays: 5,
      correctDays: 4,
      overchargedDays: 1,
      excludedHolidays: [{ name: 'Christmas Day', date: '2026-12-25' }],
    }]);
  });

  test('includes pending requests, skips rejected and cancelled ones', () => {
    const results = findHolidayOvercharges([
      request({ _id: 'pending', status: 'pending' }),
      request({ _id: 'rejected', status: 'rejected' }),
      request({ _id: 'cancelled', status: 'cancelled' }),
    ], policy);
    expect(results.map((item) => item.requestId)).toEqual(['pending']);
  });

  test('skips requests that were charged correctly', () => {
    expect(findHolidayOvercharges([request({ numberOfDays: 4 })], policy)).toEqual([]);
  });

  test('skips requests with no holiday in them, even if the count differs', () => {
    // Mon 7 - Fri 11 Dec 2026: no holiday; a different count has another cause
    const noHoliday = request({ startDate: new Date('2026-12-07T00:00:00Z'), endDate: new Date('2026-12-11T00:00:00Z'), numberOfDays: 6 });
    expect(findHolidayOvercharges([noHoliday], policy)).toEqual([]);
  });

  test('uses the organization working days', () => {
    // Sun-Thu working week: Fri 25 Dec is not a working day, so nothing was overcharged
    const sundayToThursday = { ...policy, workingDays: [0, 1, 2, 3, 4] };
    expect(findHolidayOvercharges([request({ numberOfDays: 4 })], sundayToThursday)).toEqual([]);
  });

  test('returns nothing when the organization has no holidays', () => {
    expect(findHolidayOvercharges([request()], { timezone: 'Africa/Lagos' })).toEqual([]);
  });
});

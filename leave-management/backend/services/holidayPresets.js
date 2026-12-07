// Public holiday presets that HR can load into an organization's leave policy.
//
// Dates are UTC calendar dates (YYYY-MM-DD), matching how leave day counts
// compare holidays (see createHolidayMatcher in leaveCalculations.js).

const MIN_PRESET_YEAR = 2000;
const MAX_PRESET_YEAR = 2100;

const pad = (value) => String(value).padStart(2, '0');

/**
 * Easter Sunday in the Gregorian calendar (anonymous Gregorian algorithm,
 * also known as the Meeus/Jones/Butcher algorithm). Returns YYYY-MM-DD.
 */
function easterSunday(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${pad(month)}-${pad(day)}`;
}

function shiftDays(dateKey, days) {
  const date = new Date(`${dateKey}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

// Fixed-date federal public holidays. Added once, as yearly holidays.
const NG_FIXED_HOLIDAYS = [
  { name: "New Year's Day", monthDay: '01-01' },
  { name: "Workers' Day", monthDay: '05-01' },
  { name: 'Democracy Day', monthDay: '06-12' },
  { name: 'Independence Day', monthDay: '10-01' },
  { name: 'Christmas Day', monthDay: '12-25' },
  { name: 'Boxing Day', monthDay: '12-26' },
];

// Islamic holidays depend on moon sighting. The Federal Government (Ministry
// of Interior) declares the actual dates each year, often only days ahead and
// sometimes as two consecutive days. The preset marks every Eid date as
// needing HR confirmation.
//   2026: Eid-el-Fitr and Eid-el-Kabir follow the Ministry of Interior
//         declarations of two days each: 19-20 Mar and 27-28 May 2026. The
//         main day is in NG_EID_DATES and the other declared day in
//         NG_EID_EXTRA_DAYS. Eid-el-Maulud is the expected date
//         (12 Rabi' al-Awwal 1448), one day.
//   2027-2028: one expected main day each, from the Umm al-Qura calendar as
//         published by public holiday calendars (timeanddate.com,
//         officeholidays.com). Nothing has been declared yet, so there are no
//         extra days; HR adds any second day once it is announced.
//
// Every Eid date must differ from the fixed holidays, Easter days and other Eid
// days. The preset skips a date that is already taken and reports it as already
// there, so an Eid on Workers' Day or Democracy Day would be dropped quietly. The table test
// "no <year> preset date falls on another preset holiday" fails if that happens;
// then add the Eid as an extra day or report the clash in the preset summary.
const NG_EID_DATES = {
  2026: { fitr: '2026-03-20', kabir: '2026-05-27', maulud: '2026-08-26' },
  2027: { fitr: '2027-03-10', kabir: '2027-05-17', maulud: '2027-08-15' },
  2028: { fitr: '2028-02-27', kabir: '2028-05-05', maulud: '2028-08-04' },
};

// Second declared days, named "<Eid> holiday" so they read apart from the main day.
const NG_EID_EXTRA_DAYS = {
  2026: [
    { key: 'fitr', date: '2026-03-19' },
    { key: 'kabir', date: '2026-05-28' },
  ],
};

const NG_EID_NAMES = {
  fitr: 'Eid-el-Fitr',
  kabir: 'Eid-el-Kabir',
  maulud: 'Eid-el-Maulud',
};

function isSupportedPresetYear(year) {
  return Number.isInteger(year) && year >= MIN_PRESET_YEAR && year <= MAX_PRESET_YEAR;
}

/**
 * Builds the Nigeria federal public holidays for one year.
 * Returns { holidays, missingEid } where each holiday is
 * { name, date: 'YYYY-MM-DD', isRecurring, needsConfirmation }.
 */
function buildNigeriaHolidays(year) {
  if (!isSupportedPresetYear(year)) {
    throw new RangeError(`Year must be between ${MIN_PRESET_YEAR} and ${MAX_PRESET_YEAR}`);
  }

  const holidays = NG_FIXED_HOLIDAYS.map(({ name, monthDay }) => ({
    name,
    date: `${year}-${monthDay}`,
    isRecurring: true,
    needsConfirmation: false,
  }));

  const easter = easterSunday(year);
  holidays.push(
    { name: 'Good Friday', date: shiftDays(easter, -2), isRecurring: false, needsConfirmation: false },
    { name: 'Easter Monday', date: shiftDays(easter, 1), isRecurring: false, needsConfirmation: false },
  );

  const eid = NG_EID_DATES[year];
  if (eid) {
    for (const [key, name] of Object.entries(NG_EID_NAMES)) {
      holidays.push({ name, date: eid[key], isRecurring: false, needsConfirmation: true });
    }
    for (const { key, date } of NG_EID_EXTRA_DAYS[year] || []) {
      holidays.push({ name: `${NG_EID_NAMES[key]} holiday`, date, isRecurring: false, needsConfirmation: true });
    }
  }

  holidays.sort((a, b) => a.date.localeCompare(b.date));
  return {
    holidays,
    missingEid: eid ? [] : Object.values(NG_EID_NAMES),
  };
}

module.exports = {
  MIN_PRESET_YEAR,
  MAX_PRESET_YEAR,
  NG_EID_DATES,
  NG_EID_EXTRA_DAYS,
  NG_EID_NAMES,
  easterSunday,
  buildNigeriaHolidays,
  isSupportedPresetYear,
};

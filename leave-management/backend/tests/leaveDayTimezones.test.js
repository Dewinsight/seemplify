const { execFileSync } = require('child_process');
const path = require('path');

const service = path.join(__dirname, '..', 'services', 'leaveCalculations');
const zones = ['UTC', 'Africa/Lagos', 'America/New_York', 'Asia/Tokyo'];

// The server's own timezone is fixed when Node starts, so each one needs its own process.
const run = (serverZone, script) => JSON.parse(execFileSync(process.execPath, ['-e', `
  const leave = require(${JSON.stringify(service)});
  const zones = ${JSON.stringify(zones)};
  ${script}`], { env: { ...process.env, TZ: serverZone }, encoding: 'utf8' }).trim().split('\n').pop());

test.each(['UTC', 'Africa/Lagos', 'America/New_York'])('Monday to Friday is five days for every company, on a server in %s', (serverZone) => {
  const counts = run(serverZone, `
    const range = ['2026-12-21', '2026-12-25'];
    console.log(JSON.stringify(zones.flatMap((timezone) => [
      leave.calculateLeaveDays(...range, { timezone }),
      leave.calculateLeaveDays(...range.map((day) => new Date(day)), { timezone }),
      leave.validateLeaveDates('2099-12-21', '2099-12-25', { timezone }).numberOfDays,
    ])));`);
  expect(counts).toEqual(counts.map(() => 5));
});

test('a real moment still counts on the day it falls on for the company', () => {
  const [days] = run('UTC', `console.log(JSON.stringify([
    leave.calculateLeaveDays('2026-12-20T23:00:00.000Z', '2026-12-24T23:00:00.000Z', { timezone: 'Africa/Lagos' })]));`);
  expect(days).toBe(5);
});

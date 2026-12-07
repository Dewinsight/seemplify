import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

// SS-1: Time & Attendance refuses to close a session left open from an earlier
// day (409 MISSED_CLOCK_OUT_END_TIME_REQUIRED / MISSED_CLOCK_OUT_PENDING). The
// hub clock strip must explain that and link to the T&A end-time prompt.
test('hub clock strip turns the missed clock-out 409 into a link to Time & Attendance', async () => {
  const home = await readFile(new URL('../src/views/home.ejs', import.meta.url), 'utf8')
  const fetchStart = home.indexOf('async function attendanceFetch')
  const fetchBody = home.slice(fetchStart, home.indexOf('async function refreshStatus', fetchStart))
  const actStart = home.indexOf('async function act(')
  const actBody = home.slice(actStart, home.indexOf('async function connectStream', actStart))

  assert.match(fetchBody, /failure\.code = payload\.code/)
  assert.match(home, /MISSED_CLOCK_OUT_CODES = \['MISSED_CLOCK_OUT_END_TIME_REQUIRED', 'MISSED_CLOCK_OUT_PENDING'\]/)
  assert.match(actBody, /MISSED_CLOCK_OUT_CODES\.includes\(error\.code\)/)
  assert.match(actBody, /link\.href = '\/launch\/time-attendance'/)
  assert.match(actBody, /hint\.appendChild\(link\)/)
  // Generic errors are still shown as plain text.
  assert.match(actBody, /hint\.textContent = error\.message/)
})

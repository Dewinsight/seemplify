/**
 * Review N1: the write deadline's timer is the authority. libuv schedules
 * timers from its cached loop time, so a timer can run a few ms before
 * Date.now() reaches the deadline. Once the timer has fired (and the client is
 * being told "not saved"), expired() must be true, or a write checking it in
 * that gap would commit. Fake timers, with Date.now() held 1 ms short of the
 * deadline, reproduce that gap exactly.
 */
const PayTemplate = require('../../models/PayTemplate');
const payTemplateWriteDeadline = require('../../middleware/payTemplateWriteDeadline');

const LIMIT_MS = 100;

/** Date.now() stops 1 ms short of the deadline; the timers still fire on time. */
function holdClockShortOf(deadline) {
  const fakeNow = Date.now.bind(Date);
  return jest.spyOn(Date, 'now').mockImplementation(() => Math.min(fakeNow(), deadline.at - 1));
}

function fakeResponse() {
  const res = {
    statusCode: 200,
    headersSent: false,
    headers: {},
    body: null,
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    once: jest.fn(),
    end(body) { this.headersSent = true; this.body = body ? JSON.parse(body) : null; },
  };
  return res;
}

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('createWriteDeadline: expiry latches', () => {
  test('once past the deadline it stays past, even if the wall clock steps back', () => {
    const deadline = PayTemplate.createWriteDeadline(null, LIMIT_MS);
    const now = jest.spyOn(Date, 'now');
    now.mockReturnValue(deadline.at - 1);
    expect(deadline.expired()).toBe(false);
    expect(deadline.remaining()).toBe(1);
    now.mockReturnValue(deadline.at); // the clock reaches the deadline
    expect(deadline.expired()).toBe(true);
    now.mockReturnValue(deadline.at - 5000); // NTP step or VM resume
    expect(deadline.expired()).toBe(true);
    expect(deadline.remaining()).toBe(0);
    expect(deadline.timedOut).toBe(true);
  });
});

describe('raceDeadline: the timer marks the deadline before it rejects', () => {
  test('a write still running when the timer fires sees expired(), and the rejection says "not saved"', async () => {
    const deadline = PayTemplate.createWriteDeadline(null, LIMIT_MS);
    deadline.phase = 'in-transaction';
    holdClockShortOf(deadline);
    const neverSettles = new Promise(() => {});
    const raced = PayTemplate.raceDeadline(neverSettles, deadline);
    let seenAtRejection = null;
    const outcome = raced.catch((error) => { seenAtRejection = deadline.expired(); return error; });

    jest.advanceTimersByTime(LIMIT_MS);
    const error = await outcome;
    expect(Date.now()).toBeLessThan(deadline.at);
    expect(deadline.timedOut).toBe(true);
    expect(seenAtRejection).toBe(true);
    expect(error).toMatchObject({ code: 'PAY_TEMPLATE_UNAVAILABLE', outcome: 'not_saved' });
  });

  test('a write that finishes in time leaves the deadline untouched', async () => {
    const deadline = PayTemplate.createWriteDeadline(null, LIMIT_MS);
    await expect(PayTemplate.raceDeadline(Promise.resolve('saved'), deadline)).resolves.toBe('saved');
    jest.advanceTimersByTime(LIMIT_MS * 2);
    expect(deadline.timedOut).toBe(false);
  });
});

describe('payTemplateWriteDeadline middleware: the 503 timer marks the deadline first', () => {
  const run = (method, phase) => {
    const create = PayTemplate.createWriteDeadline;
    let deadline = null;
    jest.spyOn(PayTemplate, 'createWriteDeadline').mockImplementationOnce(() => {
      deadline = create(null, LIMIT_MS);
      return deadline;
    });
    const req = { method, path: '/abc', originalUrl: `/api/payroll/pay-templates/abc` };
    const res = fakeResponse();
    let expiredWhenAnswered = null;
    const end = res.end;
    res.end = function endAndRecord(body) { expiredWhenAnswered = deadline.expired(); return end.call(this, body); };
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    payTemplateWriteDeadline(req, res, () => {});
    expect(req.payTemplateWriteDeadline).toBe(deadline); // the 503 and expired() share one deadline
    holdClockShortOf(deadline);
    if (phase) deadline.phase = phase;
    jest.advanceTimersByTime(LIMIT_MS);
    return { deadline, res, expiredWhenAnswered };
  };

  test('save: "not saved", and expired() is already true when the 503 goes out', () => {
    const { deadline, res, expiredWhenAnswered } = run('PUT', 'in-transaction');
    expect(Date.now()).toBeLessThan(deadline.at);
    expect(res.statusCode).toBe(503);
    expect(res.body).toMatchObject({ code: 'PAY_TEMPLATE_UNAVAILABLE' });
    expect(res.body.error).toMatch(/not saved/);
    expect(expiredWhenAnswered).toBe(true);
  });

  test('delete/archive: "nothing was deleted", and expired() is already true when the 503 goes out', () => {
    const { res, expiredWhenAnswered } = run('DELETE', 'in-transaction');
    expect(res.statusCode).toBe(503);
    expect(res.body.error).toMatch(/nothing was deleted/);
    expect(expiredWhenAnswered).toBe(true);
  });

  test('"could not confirm" only once the commit was sent', () => {
    for (const phase of ['before-write', 'in-transaction']) {
      expect(run('PUT', phase).res.body.error).not.toMatch(/could not confirm/);
      jest.restoreAllMocks();
    }
    for (const phase of ['committing', 'unconfirmed', 'done']) {
      expect(run('PUT', phase).res.body.error).toMatch(/could not confirm/);
      jest.restoreAllMocks();
    }
  });

  test('a handler that already answered: the deadline is still marked, and nothing is sent twice', () => {
    const create = PayTemplate.createWriteDeadline;
    let deadline = null;
    jest.spyOn(PayTemplate, 'createWriteDeadline').mockImplementationOnce(() => { deadline = create(null, LIMIT_MS); return deadline; });
    const res = fakeResponse();
    const endSpy = jest.spyOn(res, 'end');
    payTemplateWriteDeadline({ method: 'PUT', path: '/abc', originalUrl: '/x' }, res, () => {});
    res.headersSent = true; // e.g. a fast 400 whose body is still waiting on the session store
    holdClockShortOf(deadline);
    jest.advanceTimersByTime(LIMIT_MS);
    expect(deadline.timedOut).toBe(true);
    expect(endSpy).not.toHaveBeenCalled();
  });
});

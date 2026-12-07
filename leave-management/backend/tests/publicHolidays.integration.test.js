const express = require('express');
const mongoose = require('mongoose');
const request = require('supertest');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

const leavePolicyRoutes = require('../routes/leavePolicies');
const leaveRequestRoutes = require('../routes/leaveRequests');
const { errorHandler } = require('../middleware/errorHandler');
const {
  easterSunday, buildNigeriaHolidays, NG_EID_DATES, NG_EID_EXTRA_DAYS, NG_EID_NAMES,
} = require('../services/holidayPresets');
const {
  AuditLog,
  IntegrationDelivery,
  LeaveBalance,
  LeavePolicy,
  LeaveRequest,
} = require('../models');

jest.setTimeout(120_000);

// Every date in this file is explicit, so results do not depend on today.
describe('public holidays administration API', () => {
  let replSet;
  let app;
  const originalFetch = global.fetch;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.LEAVE_IDP_SERVICE_SECRET = 'integration-secret';
    process.env.IDP_INTERNAL_API_URL = 'http://idp.test';
    replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
    await mongoose.connect(replSet.getUri());
    await Promise.all([AuditLog.init(), LeaveBalance.init(), LeavePolicy.init(), LeaveRequest.init()]);

    global.fetch = jest.fn(async (_url, options) => {
      const { organizationId } = JSON.parse(options.body);
      return {
        ok: true,
        json: async () => ({
          schemaVersion: '1.0',
          organizationId,
          memberships: [{ userId: 'account-e', idpSubject: 'employee-e', name: 'Employee E', email: 'e@example.com', role: 'staff', status: 'active', teamIds: [] }],
        }),
      };
    });

    app = express();
    app.use(express.json());
    // x-test-user: admin (wildcard), policy-manager (manage_policies only), employee (request_leave only)
    app.use((req, _res, next) => {
      const organizationId = String(req.get('x-test-organization') || 'org-a');
      const kind = req.get('x-test-user') || 'admin';
      const permissions = { admin: ['*'], 'policy-manager': ['manage_policies'], employee: ['request_leave'] }[kind];
      const testUser = {
        id: kind === 'employee' ? 'employee-e' : `${kind}-${organizationId}`,
        name: `Test ${kind}`,
        email: `${kind}@example.com`,
        organizations: [{
          id: organizationId,
          name: organizationId,
          role: kind === 'admin' ? 'admin' : 'staff',
          appPermissions: { 'leave-management': permissions },
        }],
        teams: [],
        currentOrganization: { id: organizationId, name: organizationId },
      };
      req.session = { currentOrganizationId: organizationId, user: testUser };
      req.user = testUser;
      next();
    });
    app.use('/api/leave-policies', leavePolicyRoutes);
    app.use('/api/leave-requests', leaveRequestRoutes);
    app.use(errorHandler);
  });

  afterAll(async () => {
    global.fetch = originalFetch;
    await mongoose.disconnect();
    const consoleWarn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    await replSet.stop();
    consoleWarn.mockRestore();
  });

  beforeEach(async () => {
    await Promise.all(Object.values(mongoose.connection.collections).map((collection) => collection.deleteMany({})));
    await Promise.all([
      LeavePolicy.findOrCreate('org-a', 'Organization A'),
      LeavePolicy.findOrCreate('org-b', 'Organization B'),
    ]);
  });

  const api = (method, path, { org = 'org-a', user = 'admin' } = {}) =>
    request(app)[method](`/api/leave-policies${path}`).set('x-test-organization', org).set('x-test-user', user);

  const addHoliday = (body, options) => api('post', '/holidays', options).send(body);
  const storedHolidays = async (organizationId = 'org-a') =>
    (await LeavePolicy.findOne({ organizationId }).lean()).holidays;

  describe('add, edit and delete', () => {
    test('adds a holiday stored at UTC midnight from a YYYY-MM-DD date', async () => {
      const response = await addHoliday({ date: '2026-06-12', name: 'Democracy Day' });

      expect(response.status).toBe(201);
      expect(response.body.holiday).toMatchObject({
        name: 'Democracy Day', date: '2026-06-12', isRecurring: false, needsConfirmation: false,
      });
      const [stored] = await storedHolidays();
      expect(stored.date.toISOString()).toBe('2026-06-12T00:00:00.000Z');
    });

    test('keeps the UTC calendar day of a full timestamp and rejects impossible dates', async () => {
      const timestamp = await addHoliday({ date: '2026-10-01T23:30:00.000Z', name: 'Independence Day' });
      expect(timestamp.status).toBe(201);
      expect((await storedHolidays())[0].date.toISOString()).toBe('2026-10-01T00:00:00.000Z');

      const impossible = await addHoliday({ date: '2026-02-30', name: 'Not a day' });
      expect(impossible.status).toBe(400);
      const garbage = await addHoliday({ date: 'next friday', name: 'Not a day' });
      expect(garbage.status).toBe(400);
      expect(await storedHolidays()).toHaveLength(1);
    });

    test('edits name, date and the yearly setting by id', async () => {
      const created = await addHoliday({ date: '2026-08-20', name: 'Founders Day' });
      const { id } = created.body.holiday;

      const response = await api('put', `/holidays/${id}`).send({ name: 'Founders\' Day', date: '2026-08-21', isRecurring: true });

      expect(response.status).toBe(200);
      expect(response.body.holiday).toEqual({
        id, name: 'Founders\' Day', date: '2026-08-21', isRecurring: true, needsConfirmation: false,
      });
      const [stored] = await storedHolidays();
      expect(stored.date.toISOString()).toBe('2026-08-21T00:00:00.000Z');
      expect(stored.isRecurring).toBe(true);
    });

    test('rejects an empty name, a bad date and an unknown id on edit', async () => {
      const { id } = (await addHoliday({ date: '2026-08-20', name: 'Founders Day' })).body.holiday;

      expect((await api('put', `/holidays/${id}`).send({ name: '   ' })).status).toBe(400);
      expect((await api('put', `/holidays/${id}`).send({ date: '2026-13-01' })).status).toBe(400);
      expect((await api('put', `/holidays/${id}`).send({ isRecurring: 'yes' })).status).toBe(400);
      expect((await api('put', `/holidays/${new mongoose.Types.ObjectId()}`).send({ name: 'X' })).status).toBe(404);
      expect((await api('put', '/holidays/not-an-id').send({ name: 'X' })).status).toBe(404);
    });

    test('deletes by id, leaving other holidays alone', async () => {
      const first = (await addHoliday({ date: '2026-05-01', name: 'Workers\' Day' })).body.holiday;
      await addHoliday({ date: '2026-06-12', name: 'Democracy Day' });

      const response = await api('delete', `/holidays/${first.id}`);

      expect(response.status).toBe(200);
      const remaining = await storedHolidays();
      expect(remaining.map((holiday) => holiday.name)).toEqual(['Democracy Day']);
      expect((await api('delete', `/holidays/${first.id}`)).status).toBe(404);
    });

    test('still deletes by date for older clients', async () => {
      await addHoliday({ date: '2026-05-01', name: 'Workers\' Day' });
      const response = await api('delete', '/holidays').send({ date: '2026-05-01' });
      expect(response.status).toBe(200);
      expect(await storedHolidays()).toHaveLength(0);
    });

    test('lists a year with ids and the confirmation flag, yearly holidays moved into that year', async () => {
      await addHoliday({ date: '2025-12-25', name: 'Christmas Day', isRecurring: true });
      await addHoliday({ date: '2027-01-04', name: 'One-off 2027' });

      const response = await api('get', '/holidays?year=2026');

      expect(response.status).toBe(200);
      expect(response.body.holidays).toEqual([
        expect.objectContaining({ name: 'Christmas Day', date: '2026-12-25T00:00:00.000Z', isRecurring: true, needsConfirmation: false, id: expect.any(String) }),
      ]);
    });
  });

  describe('CSV import', () => {
    const csv = 'date,name\r\n2026-06-12,"Founders, Alumni and Staff"\r\n2026-10-02,Company Holiday';
    const preview = (csvText, options) => api('post', '/holidays/import/preview', options).send({ year: 2026, csv: csvText });
    const save = (csvText, options) => api('post', '/holidays/import', options).send({ year: 2026, csv: csvText });

    test('previews quoted rows without writing, then saves the batch and queues attendance updates', async () => {
      const result = await preview('\uFEFF' + csv, { user: 'policy-manager' });
      expect(result.status).toBe(200);
      expect(result.body.rows).toEqual([
        { line: 2, date: '2026-06-12', name: 'Founders, Alumni and Staff', errors: [] },
        { line: 3, date: '2026-10-02', name: 'Company Holiday', errors: [] },
      ]);
      expect(await storedHolidays()).toEqual([]);

      const saved = await save(csv, { user: 'policy-manager' });
      expect(saved.status).toBe(201);
      expect(saved.body.added).toHaveLength(2);
      const holidays = await api('get', '/holidays?year=2026');
      expect(holidays.body.holidays.map(holiday => holiday.name)).toEqual(['Founders, Alumni and Staff', 'Company Holiday']);
      expect(await storedHolidays('org-b')).toHaveLength(0);
      expect(await IntegrationDelivery.countDocuments({ event: 'holiday.updated', target: 'time_attendance' })).toBe(2);
      expect(await AuditLog.countDocuments({ action: 'public_holidays_imported' })).toBe(1);
    });

    test('reports bad lines, revalidates a stale preview, and never saves part of the batch', async () => {
      const bad = csv + '\n2026-02-30,Impossible\n2027-01-01,Wrong year\n2026-10-02,Repeated';
      const result = await preview(bad);
      expect(result.status).toBe(200);
      expect(result.body.rows.slice(-3).map(row => row.errors)).toEqual([
        ['Enter a real calendar date'], ['Enter a date in 2026'], ['This date already appears in the CSV'],
      ]);
      expect((await save(bad)).status).toBe(422);
      expect(await storedHolidays()).toHaveLength(0);

      expect((await preview(csv)).body.rows.every(row => row.errors.length === 0)).toBe(true);
      await addHoliday({ date: '2025-10-02', name: 'Existing yearly holiday', isRecurring: true });
      const stale = await save(csv);
      expect(stale.status).toBe(422);
      expect(stale.body.rows[1].errors[0]).toContain('Existing yearly holiday');
      expect(await storedHolidays()).toHaveLength(1);
    });

    test('rejects writes from staff and concurrent duplicate imports', async () => {
      expect((await preview(csv, { user: 'employee' })).status).toBe(403);
      expect((await save(csv, { user: 'employee' })).status).toBe(403);
      const results = await Promise.all([save(csv), save(csv)]);
      expect(results.filter(result => result.status === 201)).toHaveLength(1);
      expect([409, 422]).toContain(results.find(result => result.status !== 201).status);
      expect(await storedHolidays()).toHaveLength(2);
    });
  });

  describe('duplicate dates', () => {
    test('rejects a second one-off holiday on the same date', async () => {
      await addHoliday({ date: '2026-06-12', name: 'Democracy Day' });
      const response = await addHoliday({ date: '2026-06-12', name: 'Again' });
      expect(response.status).toBe(400);
      expect(response.body.code).toBe('DUPLICATE_HOLIDAY');
    });

    test('allows one-off holidays on the same month and day in different years', async () => {
      await addHoliday({ date: '2026-06-15', name: 'Special 2026' });
      expect((await addHoliday({ date: '2027-06-15', name: 'Special 2027' })).status).toBe(201);
    });

    test('a yearly holiday clashes with a one-off holiday on the same month and day, either way round', async () => {
      await addHoliday({ date: '2026-10-01', name: 'Independence Day', isRecurring: true });
      const oneOffLater = await addHoliday({ date: '2030-10-01', name: 'One-off' });
      expect(oneOffLater.status).toBe(400);
      expect(oneOffLater.body.code).toBe('DUPLICATE_HOLIDAY');

      // A yearly holiday over one-off holidays is not a plain duplicate: HR
      // is offered to replace them (see the one-off conflict tests below).
      await addHoliday({ date: '2027-03-26', name: 'Good Friday' });
      const yearly = await addHoliday({ date: '2026-03-26', name: 'Yearly', isRecurring: true });
      expect(yearly.status).toBe(409);
      expect(yearly.body.code).toBe('ONE_OFF_CONFLICT');
    });

    test('two yearly holidays on the same month and day are duplicates', async () => {
      await addHoliday({ date: '2026-10-01', name: 'Independence Day', isRecurring: true });
      const again = await addHoliday({ date: '2031-10-01', name: 'National Day', isRecurring: true });
      expect(again.status).toBe(400);
      expect(again.body.code).toBe('DUPLICATE_HOLIDAY');
      expect(again.body.error).toBe('Independence Day is already a holiday on 1 October every year');
    });

    test('an edit cannot move a holiday onto another one, but can keep its own date', async () => {
      await addHoliday({ date: '2026-12-25', name: 'Christmas Day', isRecurring: true });
      const other = (await addHoliday({ date: '2026-12-24', name: 'Christmas Eve' })).body.holiday;

      const clash = await api('put', `/holidays/${other.id}`).send({ date: '2028-12-25' });
      expect(clash.status).toBe(400);
      expect(clash.body.code).toBe('DUPLICATE_HOLIDAY');

      const rename = await api('put', `/holidays/${other.id}`).send({ name: 'Christmas Eve (half day)', date: '2026-12-24' });
      expect(rename.status).toBe(200);

      // Turning a one-off into a yearly holiday checks other years' one-offs too
      await addHoliday({ date: '2027-12-24', name: 'Christmas Eve 2027' });
      const toYearly = await api('put', `/holidays/${other.id}`).send({ isRecurring: true });
      expect(toYearly.status).toBe(409);
      expect(toYearly.body.code).toBe('ONE_OFF_CONFLICT');
    });
  });

  describe('a yearly holiday over one-off holidays (QA round 1)', () => {
    test('is refused with the one-offs it overlaps, then replaces them when asked', async () => {
      const oneOff2025 = (await addHoliday({ date: '2025-12-25', name: 'Christmas Day' })).body.holiday;
      const oneOff2024 = (await addHoliday({ date: '2024-12-25', name: 'Xmas' })).body.holiday;

      const refused = await addHoliday({ date: '2026-12-25', name: 'Christmas Day', isRecurring: true });
      expect(refused.status).toBe(409);
      expect(refused.body.code).toBe('ONE_OFF_CONFLICT');
      expect(refused.body.error).toBe('Christmas Day (25 December 2025), Xmas (25 December 2024) are already set for their years only. Replace them with a holiday that repeats every year?');
      expect(refused.body.conflicts.map((holiday) => holiday.id).sort()).toEqual([oneOff2024.id, oneOff2025.id].sort());
      expect(await storedHolidays()).toHaveLength(2);

      const replaced = await addHoliday({ date: '2026-12-25', name: 'Christmas Day', isRecurring: true, replaceOneOffs: true });
      expect(replaced.status).toBe(201);
      expect(replaced.body.holiday).toMatchObject({ name: 'Christmas Day', date: '2026-12-25', isRecurring: true });
      expect(replaced.body.replaced).toHaveLength(2);

      const stored = await storedHolidays();
      expect(stored).toHaveLength(1);
      expect(stored[0].isRecurring).toBe(true);

      // Time & Attendance hears the one-offs go and the yearly one arrive
      const events = await IntegrationDelivery.find({ event: /^holiday\./ }).lean();
      const cancelledIds = events.filter((event) => event.event === 'holiday.cancelled').map((event) => event.payload.data.holidayId).sort();
      expect(cancelledIds).toEqual([oneOff2024.id, oneOff2025.id].sort());

      // The replaced years are still holidays, through the yearly holiday
      for (const year of [2024, 2025, 2026]) {
        const listed = (await api('get', `/holidays?year=${year}`)).body.holidays;
        expect(listed.map((holiday) => holiday.date)).toEqual([`${year}-12-25T00:00:00.000Z`]);
      }
    });

    test('an edit to yearly can replace one-offs the same way', async () => {
      await addHoliday({ date: '2025-10-01', name: 'Independence Day' });
      const { id } = (await addHoliday({ date: '2026-10-01', name: 'Independence Day' })).body.holiday;

      expect((await api('put', `/holidays/${id}`).send({ isRecurring: true })).status).toBe(409);
      const response = await api('put', `/holidays/${id}`).send({ isRecurring: true, replaceOneOffs: true });

      expect(response.status).toBe(200);
      expect(response.body.replaced.map((holiday) => holiday.date)).toEqual(['2025-10-01']);
      const stored = await storedHolidays();
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({ isRecurring: true, name: 'Independence Day' });
    });

    test('replaceOneOffs never removes a yearly holiday: that stays a plain duplicate', async () => {
      await addHoliday({ date: '2025-12-25', name: 'Christmas Day', isRecurring: true });
      const response = await addHoliday({ date: '2026-12-25', name: 'Christmas', isRecurring: true, replaceOneOffs: true });
      expect(response.status).toBe(400);
      expect(response.body.code).toBe('DUPLICATE_HOLIDAY');
      expect(await storedHolidays()).toHaveLength(1);
    });
  });

  describe('29 February', () => {
    test('cannot repeat every year, on add or edit', async () => {
      const yearly = await addHoliday({ date: '2028-02-29', name: 'Leap Day', isRecurring: true });
      expect(yearly.status).toBe(400);
      expect(yearly.body.code).toBe('LEAP_DAY_NOT_YEARLY');

      const oneOff = await addHoliday({ date: '2028-02-29', name: 'Leap Day' });
      expect(oneOff.status).toBe(201);
      const toYearly = await api('put', `/holidays/${oneOff.body.holiday.id}`).send({ isRecurring: true });
      expect(toYearly.status).toBe(400);
      expect(toYearly.body.code).toBe('LEAP_DAY_NOT_YEARLY');
    });

    test('an older yearly 29 February lists only in leap years, never as 1 March', async () => {
      await LeavePolicy.updateOne({ organizationId: 'org-a' }, {
        $set: { holidays: [{ name: 'Leap Day', date: new Date('2024-02-29T00:00:00Z'), isRecurring: true }] },
      });

      expect((await api('get', '/holidays?year=2027')).body.holidays).toEqual([]);
      expect((await api('get', '/holidays?year=2028')).body.holidays.map((holiday) => holiday.date))
        .toEqual(['2028-02-29T00:00:00.000Z']);
    });
  });

  describe('permissions and organization isolation', () => {
    test('requires manage_policies to add, edit, delete or load a preset', async () => {
      const { id } = (await addHoliday({ date: '2026-06-12', name: 'Democracy Day' })).body.holiday;
      const employee = { user: 'employee' };

      expect((await addHoliday({ date: '2026-06-13', name: 'X' }, employee)).status).toBe(403);
      expect((await api('put', `/holidays/${id}`, employee).send({ name: 'X' })).status).toBe(403);
      expect((await api('delete', `/holidays/${id}`, employee)).status).toBe(403);
      expect((await api('post', '/holidays/presets/ng', employee).send({ year: 2026 })).status).toBe(403);

      const [stored] = await storedHolidays();
      expect(stored.name).toBe('Democracy Day');
      // Reading the calendar stays open to employees
      expect((await api('get', '/holidays?year=2026', employee)).status).toBe(200);
    });

    test('a member holding only manage_policies can manage holidays', async () => {
      const response = await addHoliday({ date: '2026-06-12', name: 'Democracy Day' }, { user: 'policy-manager' });
      expect(response.status).toBe(201);
    });

    test('cannot edit or delete another organization\'s holiday', async () => {
      const { id } = (await addHoliday({ date: '2026-06-12', name: 'Org B holiday' }, { org: 'org-b' })).body.holiday;

      expect((await api('put', `/holidays/${id}`).send({ name: 'Hijacked' })).status).toBe(404);
      expect((await api('delete', `/holidays/${id}`)).status).toBe(404);

      const [stored] = await storedHolidays('org-b');
      expect(stored.name).toBe('Org B holiday');
      expect(await storedHolidays('org-a')).toHaveLength(0);
    });

    test('a holiday in one organization does not clash with another organization', async () => {
      await addHoliday({ date: '2026-06-12', name: 'Democracy Day' }, { org: 'org-b' });
      expect((await addHoliday({ date: '2026-06-12', name: 'Democracy Day' })).status).toBe(201);
    });
  });

  describe('Time & Attendance events and audit', () => {
    test('emits holiday.updated on add and edit, holiday.cancelled on delete, and audits each', async () => {
      const { id } = (await addHoliday({ date: '2026-06-12', name: 'Democracy Day' })).body.holiday;
      await api('put', `/holidays/${id}`).send({ name: 'June 12' });
      await api('delete', `/holidays/${id}`);

      const deliveries = await IntegrationDelivery.find({ target: 'time_attendance' }).sort({ createdAt: 1 }).lean();
      const holidayEvents = deliveries.filter((delivery) => delivery.event.startsWith('holiday.'));
      expect(holidayEvents.map((delivery) => delivery.event)).toEqual(['holiday.updated', 'holiday.updated', 'holiday.cancelled']);
      expect(holidayEvents.map((delivery) => delivery.payload.data.holidayId)).toEqual([id, id, id]);
      expect(holidayEvents[1].payload.data).toMatchObject({ organizationId: 'org-a', name: 'June 12', status: 'active' });
      expect(holidayEvents[2].payload.data).toMatchObject({ status: 'cancelled' });

      const logs = await AuditLog.find({ organizationId: 'org-a', resourceType: 'PublicHoliday' }).sort({ performedAt: 1 }).lean();
      expect(logs.map((log) => log.action)).toEqual(['public_holiday_created', 'public_holiday_updated', 'public_holiday_deleted']);
      expect(logs[1].previousState.name).toBe('Democracy Day');
      expect(logs[1].newState.name).toBe('June 12');
    });
  });

  describe('Nigeria preset', () => {
    const loadPreset = (year, options) => api('post', '/holidays/presets/ng', options).send({ year });
    const byName = (holidays) => Object.fromEntries(holidays.map((holiday) => [holiday.name, holiday]));

    test('computes Easter correctly', () => {
      expect(easterSunday(2026)).toBe('2026-04-05');
      expect(easterSunday(2027)).toBe('2027-03-28');
      expect(easterSunday(2024)).toBe('2024-03-31');
      expect(easterSunday(2038)).toBe('2038-04-25');
    });

    test('adds 2026: fixed holidays every year, Easter and Eid dates for 2026 only, Eid flagged', async () => {
      const response = await loadPreset(2026);

      expect(response.status).toBe(200);
      expect(response.body.skipped).toEqual([]);
      expect(response.body.manualEntryRequired).toEqual([]);
      expect(response.body.calendar).toBe('NG');
      const added = byName(response.body.added);
      expect(Object.keys(added)).toHaveLength(13);
      expect(added["New Year's Day"]).toMatchObject({ date: '2026-01-01', isRecurring: true, needsConfirmation: false });
      expect(added["Workers' Day"]).toMatchObject({ date: '2026-05-01', isRecurring: true });
      expect(added['Democracy Day']).toMatchObject({ date: '2026-06-12', isRecurring: true });
      expect(added['Independence Day']).toMatchObject({ date: '2026-10-01', isRecurring: true });
      expect(added['Christmas Day']).toMatchObject({ date: '2026-12-25', isRecurring: true });
      expect(added['Boxing Day']).toMatchObject({ date: '2026-12-26', isRecurring: true });
      expect(added['Good Friday']).toMatchObject({ date: '2026-04-03', isRecurring: false, needsConfirmation: false });
      expect(added['Easter Monday']).toMatchObject({ date: '2026-04-06', isRecurring: false, needsConfirmation: false });
      expect(added['Eid-el-Fitr']).toMatchObject({ date: '2026-03-20', isRecurring: false, needsConfirmation: true });
      expect(added['Eid-el-Kabir']).toMatchObject({ date: '2026-05-27', isRecurring: false, needsConfirmation: true });
      expect(added['Eid-el-Maulud']).toMatchObject({ date: '2026-08-26', isRecurring: false, needsConfirmation: true });
      expect(added['Eid-el-Fitr holiday']).toMatchObject({ date: '2026-03-19', isRecurring: false, needsConfirmation: true });
      expect(added['Eid-el-Kabir holiday']).toMatchObject({ date: '2026-05-28', isRecurring: false, needsConfirmation: true });

      const stored = await storedHolidays();
      expect(stored).toHaveLength(13);
      expect(stored.every((holiday) => holiday.date.toISOString().endsWith('T00:00:00.000Z'))).toBe(true);

      const events = await IntegrationDelivery.countDocuments({ event: 'holiday.updated' });
      expect(events).toBe(13);
      expect(await AuditLog.countDocuments({ organizationId: 'org-a', action: 'public_holidays_preset_applied' })).toBe(1);
    });

    test('running it twice adds nothing new', async () => {
      await loadPreset(2026);
      const again = await loadPreset(2026);

      expect(again.status).toBe(200);
      expect(again.body.added).toEqual([]);
      expect(again.body.skipped).toHaveLength(13);
      expect(await storedHolidays()).toHaveLength(13);
      expect(await IntegrationDelivery.countDocuments({ event: 'holiday.updated' })).toBe(13);
    });

    test('a second year adds only that year\'s moving holidays; the yearly ones already apply', async () => {
      await loadPreset(2026);
      const response = await loadPreset(2027);

      expect(response.status).toBe(200);
      const added = byName(response.body.added);
      expect(Object.keys(added).sort()).toEqual(['Easter Monday', 'Eid-el-Fitr', 'Eid-el-Kabir', 'Eid-el-Maulud', 'Good Friday']);
      expect(added['Good Friday'].date).toBe('2027-03-26');
      expect(added['Easter Monday'].date).toBe('2027-03-29');
      expect(added['Eid-el-Fitr'].date).toBe('2027-03-10');
      expect(added['Eid-el-Kabir'].date).toBe('2027-05-17');
      expect(added['Eid-el-Maulud'].date).toBe('2027-08-15');
      expect(response.body.skipped.map((item) => item.name).sort()).toEqual([
        'Boxing Day', 'Christmas Day', 'Democracy Day', 'Independence Day', "New Year's Day", "Workers' Day",
      ]);
      expect(await storedHolidays()).toHaveLength(18);
    });

    test('QA round 1: a one-off in an earlier year does not stop this year\'s holiday being added', async () => {
      await LeavePolicy.updateOne({ organizationId: 'org-a' }, { $set: { timezone: 'Africa/Lagos' } });
      await addHoliday({ date: '2025-12-25', name: 'Christmas Day' });
      await addHoliday({ date: '2025-10-01', name: 'Independence Day' });

      const response = await loadPreset(2026);

      expect(response.status).toBe(200);
      const added = byName(response.body.added);
      expect(Object.keys(added)).toHaveLength(13);
      expect(added['Christmas Day']).toMatchObject({ date: '2026-12-25', isRecurring: false });
      expect(added['Independence Day']).toMatchObject({ date: '2026-10-01', isRecurring: false });
      expect(added['Boxing Day']).toMatchObject({ date: '2026-12-26', isRecurring: true });
      expect(response.body.skipped).toEqual([]);
      expect(response.body.addedThisYearOnly.map(({ holiday, conflicts }) => [holiday.name, conflicts.map((c) => c.date)]))
        .toEqual([['Independence Day', ['2025-10-01']], ['Christmas Day', ['2025-12-25']]]);

      // The 2025 one-offs are untouched
      const stored = await storedHolidays();
      expect(stored.filter((holiday) => holiday.date.toISOString().startsWith('2025-'))).toHaveLength(2);

      // Mon 21 - Fri 25 Dec 2026: Christmas Day is excluded
      const preview = await request(app)
        .get('/api/leave-requests/preview')
        .query({ startDate: '2026-12-21', endDate: '2026-12-25' })
        .set('x-test-organization', 'org-a')
        .set('x-test-user', 'employee');
      expect(preview.body).toEqual({ numberOfDays: 4, excludedHolidays: [{ name: 'Christmas Day', date: '2026-12-25' }] });

      // Running it again adds nothing
      const again = await loadPreset(2026);
      expect(again.body.added).toEqual([]);
      expect(again.body.skipped).toHaveLength(13);
    });

    test('skips a preset date only when that exact date is already a holiday', async () => {
      await addHoliday({ date: '2026-04-03', name: 'Good Friday (company)' });
      await addHoliday({ date: '2020-06-12', name: 'June 12', isRecurring: true });
      await addHoliday({ date: '2025-04-03', name: 'Last year only' });

      const response = await loadPreset(2026);

      expect(response.body.skipped.map((item) => [item.name, item.existingHoliday.name]).sort())
        .toEqual([['Democracy Day', 'June 12'], ['Good Friday', 'Good Friday (company)']]);
      expect(response.body.added).toHaveLength(11);
    });

    test('stops listing an Eid holiday to enter by hand once HR has added it for that year', async () => {
      const first = await loadPreset(2035);
      expect(first.body.manualEntryRequired).toEqual(['Eid-el-Fitr', 'Eid-el-Kabir', 'Eid-el-Maulud']);

      await addHoliday({ date: '2035-01-10', name: 'Eid el-Fitr' });
      const second = await loadPreset(2035);

      expect(second.body.added).toEqual([]);
      expect(second.body.manualEntryRequired).toEqual(['Eid-el-Kabir', 'Eid-el-Maulud']);
      // A 2034 entry does not count for 2035
      await addHoliday({ date: '2034-02-20', name: 'Eid-el-Kabir' });
      expect((await loadPreset(2035)).body.manualEntryRequired).toEqual(['Eid-el-Kabir', 'Eid-el-Maulud']);
    });

    test('skips a holiday HR already has, reporting the existing one', async () => {
      await addHoliday({ date: '2026-12-25', name: 'Xmas (company)' });
      const response = await loadPreset(2026);

      const skipped = byName(response.body.skipped);
      expect(skipped['Christmas Day'].existingHoliday).toMatchObject({ name: 'Xmas (company)', date: '2026-12-25' });
      expect(response.body.added).toHaveLength(12);
    });

    test('a year outside the Eid table adds fixed and Easter holidays and asks for the Eid dates by hand', async () => {
      const response = await loadPreset(2035);

      expect(response.status).toBe(200);
      expect(response.body.manualEntryRequired).toEqual(['Eid-el-Fitr', 'Eid-el-Kabir', 'Eid-el-Maulud']);
      const added = byName(response.body.added);
      expect(Object.keys(added)).toHaveLength(8);
      expect(added['Good Friday'].date).toBe('2035-03-23');
      expect(added['Easter Monday'].date).toBe('2035-03-26');
    });

    test('keeps an existing holiday calendar and rejects an invalid year', async () => {
      await LeavePolicy.updateOne({ organizationId: 'org-a' }, { $set: { holidayCalendar: 'NG-LAGOS' } });
      const response = await loadPreset(2026);
      expect(response.body.calendar).toBe('NG-LAGOS');

      expect((await loadPreset('twenty')).status).toBe(400);
      expect((await loadPreset(1800)).status).toBe(400);
    });

    test('confirming an Eid date by editing clears the flag', async () => {
      const added = byName((await loadPreset(2026)).body.added);
      const eid = added['Eid-el-Maulud'];

      const response = await api('put', `/holidays/${eid.id}`).send({ date: '2026-08-25' });

      expect(response.status).toBe(200);
      expect(response.body.holiday).toMatchObject({ date: '2026-08-25', needsConfirmation: false });
    });

    test('the preset table matches its comment: two declared days for each 2026 Eid, one expected day later', () => {
      const eidDays = (year) => buildNigeriaHolidays(year).holidays
        .filter((holiday) => holiday.name.startsWith('Eid'))
        .map(({ name, date }) => [name, date]);

      expect(eidDays(2026)).toEqual([
        ['Eid-el-Fitr holiday', '2026-03-19'],
        ['Eid-el-Fitr', '2026-03-20'],
        ['Eid-el-Kabir', '2026-05-27'],
        ['Eid-el-Kabir holiday', '2026-05-28'],
        ['Eid-el-Maulud', '2026-08-26'],
      ]);
      expect(eidDays(2027)).toHaveLength(3);
      expect(eidDays(2028)).toHaveLength(3);
      expect(buildNigeriaHolidays(2026).holidays.filter((holiday) => holiday.name.startsWith('Eid'))
        .every((holiday) => holiday.needsConfirmation && !holiday.isRecurring)).toBe(true);
    });

    test('moving Eid-el-Fitr onto its second declared day is refused', async () => {
      const added = byName((await loadPreset(2026)).body.added);

      const response = await api('put', `/holidays/${added['Eid-el-Fitr'].id}`).send({ date: '2026-03-19' });

      expect(response.status).toBe(400);
      expect(response.body.code).toBe('DUPLICATE_HOLIDAY');
      const stored = byName((await storedHolidays()).map((holiday) => ({ ...holiday, date: holiday.date.toISOString().slice(0, 10) })));
      expect(stored['Eid-el-Fitr'].date).toBe('2026-03-20');
      expect(stored['Eid-el-Fitr holiday'].date).toBe('2026-03-19');
    });

    // The preset skips a date that is already taken and lists it as already there, the
    // same as on a rerun. An Eid on Workers' Day or Democracy Day would vanish quietly, so the
    // table must keep every preset date apart. When a new Eid date fails this, add it
    // as a second day of the fixed holiday or report it in the preset summary.
    test.each(Object.keys(NG_EID_DATES).map(Number))('no %i preset date falls on another preset holiday', (year) => {
      const { holidays } = buildNigeriaHolidays(year);
      const byDate = new Map();
      for (const holiday of holidays) byDate.set(holiday.date, [...(byDate.get(holiday.date) || []), holiday.name]);
      const clashes = [...byDate].filter(([, names]) => names.length > 1);

      expect(clashes).toEqual([]);
      const eidCount = Object.keys(NG_EID_NAMES).length + (NG_EID_EXTRA_DAYS[year] || []).length;
      expect(holidays.filter((holiday) => holiday.name.startsWith('Eid'))).toHaveLength(eidCount);
    });

    test('only touches the calling organization', async () => {
      await loadPreset(2026);
      expect(await storedHolidays('org-b')).toHaveLength(0);
    });
  });

  describe('leave day counts follow holiday changes', () => {
    const preview = () => request(app)
      .get('/api/leave-requests/preview')
      .query({ startDate: '2026-06-08', endDate: '2026-06-12' })
      .set('x-test-organization', 'org-a')
      .set('x-test-user', 'employee');

    test('adding, editing and deleting a holiday changes the preview count', async () => {
      // Same setup as the SS-3 preview test: an organization timezone that
      // matches the test host. Counting with the default 'UTC' on a host
      // ahead of UTC shifts the range by a day (known follow-up, out of scope).
      await LeavePolicy.updateOne({ organizationId: 'org-a' }, { $set: { timezone: 'Africa/Lagos' } });
      // Mon 8 - Fri 12 Jun 2026
      expect((await preview()).body).toEqual({ numberOfDays: 5, excludedHolidays: [] });

      const { id } = (await addHoliday({ date: '2026-06-12', name: 'Democracy Day', isRecurring: true })).body.holiday;
      expect((await preview()).body).toEqual({
        numberOfDays: 4,
        excludedHolidays: [{ name: 'Democracy Day', date: '2026-06-12' }],
      });

      // Moving it to a Saturday gives the day back
      await api('put', `/holidays/${id}`).send({ date: '2026-06-13' });
      expect((await preview()).body).toEqual({ numberOfDays: 5, excludedHolidays: [] });

      // Moving it back into the range and renaming shows the new name
      await api('put', `/holidays/${id}`).send({ date: '2026-06-10', name: 'Company Day' });
      expect((await preview()).body).toEqual({
        numberOfDays: 4,
        excludedHolidays: [{ name: 'Company Day', date: '2026-06-10' }],
      });

      await api('delete', `/holidays/${id}`);
      expect((await preview()).body).toEqual({ numberOfDays: 5, excludedHolidays: [] });
    });
  });

  describe('review follow-ups (fd6793a8)', () => {
    const dateKeys = (holidays) => holidays.map((holiday) => holiday.date.toISOString().slice(0, 10));
    const quietErrors = () => jest.spyOn(console, 'error').mockImplementation(() => {});

    afterEach(() => jest.restoreAllMocks());

    // Makes the next LeavePolicy.findOne behave as if another admin saved a
    // holiday right after this request read the policy.
    const changePolicyAfterNextRead = (holiday) => {
      const originalFindOne = LeavePolicy.findOne;
      jest.spyOn(LeavePolicy, 'findOne').mockImplementationOnce(function findThenChange(...args) {
        const query = originalFindOne.apply(this, args);
        const exec = query.exec.bind(query);
        query.exec = async (...execArgs) => {
          const policy = await exec(...execArgs);
          await LeavePolicy.collection.updateOne(
            { _id: policy._id },
            {
              $push: { holidays: { _id: new mongoose.Types.ObjectId(), isRecurring: false, needsConfirmation: false, ...holiday } },
              $inc: { __v: 1 },
            }
          );
          return policy;
        };
        return query;
      });
    };

    // Holds the next `count` policy reads until all of them have read, so the
    // requests overlap for certain: both read the same version, then both save.
    const overlapNextReads = (count = 2) => {
      const originalFindOne = LeavePolicy.findOne;
      let calls = 0;
      let reads = 0;
      let releaseAll;
      const allRead = new Promise((resolve) => { releaseAll = resolve; });
      jest.spyOn(LeavePolicy, 'findOne').mockImplementation(function holdUntilAllRead(...args) {
        const query = originalFindOne.apply(this, args);
        calls += 1;
        if (calls > count) return query;
        const exec = query.exec.bind(query);
        query.exec = async (...execArgs) => {
          const policy = await exec(...execArgs);
          reads += 1;
          if (reads === count) releaseAll();
          await allRead;
          return policy;
        };
        return query;
      });
    };

    describe('concurrent changes', () => {
      test('a change that lost a race is refused with POLICY_CHANGED and saves nothing', async () => {
        changePolicyAfterNextRead({ date: new Date('2026-06-12T00:00:00.000Z'), name: 'Democracy Day' });
        quietErrors();

        const lost = await addHoliday({ date: '2026-06-12', name: 'Democracy Day' });

        expect(lost.status).toBe(409);
        expect(lost.body.code).toBe('POLICY_CHANGED');
        expect(lost.body.error).toMatch(/Reload/);
        expect(dateKeys(await storedHolidays())).toEqual(['2026-06-12']);
        expect(await AuditLog.countDocuments({ resourceType: 'PublicHoliday' })).toBe(0);
        expect(await IntegrationDelivery.countDocuments({ event: /^holiday\./ })).toBe(0);

        // After a reload the same request sees the other admin's holiday.
        const retry = await addHoliday({ date: '2026-06-12', name: 'Democracy Day' });
        expect(retry.status).toBe(400);
        expect(retry.body.code).toBe('DUPLICATE_HOLIDAY');
      });

      test('a preset that lost a race is refused the same way', async () => {
        changePolicyAfterNextRead({ date: new Date('2026-01-01T00:00:00.000Z'), name: 'New Year', isRecurring: true });
        quietErrors();

        const lost = await api('post', '/holidays/presets/ng').send({ year: 2026 });

        expect(lost.status).toBe(409);
        expect(lost.body.code).toBe('POLICY_CHANGED');
        expect(dateKeys(await storedHolidays())).toEqual(['2026-01-01']);
      });

      test('two presets at once never store the same date twice', async () => {
        quietErrors();
        for (let run = 0; run < 5; run += 1) {
          await LeavePolicy.updateOne({ organizationId: 'org-a' }, { $set: { holidays: [] } });
          overlapNextReads(2);
          const responses = await Promise.all([
            api('post', '/holidays/presets/ng').send({ year: 2026 }),
            api('post', '/holidays/presets/ng').send({ year: 2026 }),
          ]);

          for (const response of responses) {
            expect([200, 409]).toContain(response.status);
            if (response.status === 409) expect(response.body.code).toBe('POLICY_CHANGED');
          }
          // Both read the empty list, so exactly one must lose the race.
          expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
          jest.restoreAllMocks();
          quietErrors();
          const keys = dateKeys(await storedHolidays());
          expect(keys.length).toBeGreaterThan(0);
          expect(new Set(keys).size).toBe(keys.length);
        }
      });

      test('two adds of the same date at once store it once', async () => {
        quietErrors();
        for (let run = 0; run < 5; run += 1) {
          await LeavePolicy.updateOne({ organizationId: 'org-a' }, { $set: { holidays: [] } });
          overlapNextReads(2);
          const responses = await Promise.all([
            addHoliday({ date: '2026-06-12', name: 'Democracy Day' }),
            addHoliday({ date: '2026-06-12', name: 'Democracy Day' }),
          ]);

          // Both read before either saved, so the second save must be refused
          // as a lost race (not as a duplicate it could not have seen).
          expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
          jest.restoreAllMocks();
          quietErrors();
          expect(dateKeys(await storedHolidays())).toEqual(['2026-06-12']);
        }
      });
    });

    describe('editing a yearly holiday from another year', () => {
      test('the list returns the stored date beside the date in the viewed year', async () => {
        await addHoliday({ date: '2024-01-01', name: 'New Year', isRecurring: true });

        const listed = await api('get', '/holidays?year=2026');

        expect(listed.body.holidays).toEqual([
          expect.objectContaining({ date: '2026-01-01T00:00:00.000Z', storedDate: '2024-01-01', isRecurring: true }),
        ]);
      });

      test('renaming keeps the stored year, the audit date and the attendance date', async () => {
        const { id } = (await addHoliday({ date: '2024-01-01', name: 'New Year', isRecurring: true })).body.holiday;

        // What the edit dialog sends when opened from the 2026 view.
        const renamed = await api('put', `/holidays/${id}`).send({ name: 'New Year’s Day', date: '2026-01-01', isRecurring: true });

        expect(renamed.status).toBe(200);
        expect(renamed.body.holiday).toMatchObject({ name: 'New Year’s Day', date: '2024-01-01', isRecurring: true });
        expect(dateKeys(await storedHolidays())).toEqual(['2024-01-01']);

        const update = await AuditLog.findOne({ action: 'public_holiday_updated' }).lean();
        expect(new Date(update.newState.date).toISOString()).toBe(new Date(update.previousState.date).toISOString());
        const [, event] = await IntegrationDelivery.find({ event: 'holiday.updated' }).sort({ createdAt: 1 }).lean();
        expect(new Date(event.payload.data.date).toISOString()).toBe('2024-01-01T00:00:00.000Z');
      });

      test('a new month or day, or turning off "every year", still saves the date sent', async () => {
        const { id } = (await addHoliday({ date: '2024-01-01', name: 'New Year', isRecurring: true })).body.holiday;

        await api('put', `/holidays/${id}`).send({ date: '2026-01-02', isRecurring: true });
        expect(dateKeys(await storedHolidays())).toEqual(['2026-01-02']);

        const { id: otherId } = (await addHoliday({ date: '2024-05-01', name: 'Workers’ Day', isRecurring: true })).body.holiday;
        await api('put', `/holidays/${otherId}`).send({ date: '2026-05-01', isRecurring: false });
        const stored = await storedHolidays();
        expect(stored.find((holiday) => holiday.name === 'Workers’ Day')).toMatchObject({ isRecurring: false });
        expect(dateKeys(stored)).toEqual(['2026-01-02', '2026-05-01']);
      });
    });

    describe('audit failure', () => {
      test('saves nothing and the retry succeeds, for add, edit, delete and the preset', async () => {
        quietErrors();
        const failAuditOnce = () => jest.spyOn(AuditLog, 'log').mockRejectedValueOnce(new Error('audit store unavailable'));

        failAuditOnce();
        const failedAdd = await addHoliday({ date: '2026-06-12', name: 'Democracy Day' });
        expect(failedAdd.status).toBe(500);
        expect(await storedHolidays()).toEqual([]);
        const added = await addHoliday({ date: '2026-06-12', name: 'Democracy Day' });
        expect(added.status).toBe(201);
        const { id } = added.body.holiday;

        failAuditOnce();
        const failedEdit = await api('put', `/holidays/${id}`).send({ name: 'June 12' });
        expect(failedEdit.status).toBe(500);
        expect((await storedHolidays())[0].name).toBe('Democracy Day');
        expect((await api('put', `/holidays/${id}`).send({ name: 'June 12' })).status).toBe(200);

        failAuditOnce();
        const failedDelete = await api('delete', `/holidays/${id}`);
        expect(failedDelete.status).toBe(500);
        expect(await storedHolidays()).toHaveLength(1);
        expect((await api('delete', `/holidays/${id}`)).status).toBe(200);
        expect(await storedHolidays()).toEqual([]);

        failAuditOnce();
        const failedPreset = await api('post', '/holidays/presets/ng').send({ year: 2026 });
        expect(failedPreset.status).toBe(500);
        expect(await storedHolidays()).toEqual([]);
        const preset = await api('post', '/holidays/presets/ng').send({ year: 2026 });
        expect(preset.status).toBe(200);
        expect(preset.body.added.length).toBeGreaterThan(0);

        // Only the successful changes were announced and audited.
        const actions = (await AuditLog.find({ resourceType: 'PublicHoliday' }).sort({ performedAt: 1 }).lean())
          .map((log) => log.action);
        expect(actions).toEqual([
          'public_holiday_created', 'public_holiday_updated', 'public_holiday_deleted', 'public_holidays_preset_applied',
        ]);
        expect(await IntegrationDelivery.countDocuments({ event: 'holiday.cancelled' })).toBe(1);
      });

      test('a CSV import saves nothing and queues no attendance events when its audit fails', async () => {
        quietErrors();
        jest.spyOn(AuditLog, 'log').mockRejectedValueOnce(new Error('audit store unavailable'));
        const csv = ['date,name', '2026-06-12,Democracy Day', '2026-10-02,Company Holiday'].join('\r\n');

        const failed = await api('post', '/holidays/import').send({ year: 2026, csv });
        expect(failed.status).toBe(500);
        expect(await storedHolidays()).toEqual([]);
        expect(await IntegrationDelivery.countDocuments({ event: 'holiday.updated' })).toBe(0);

        const retry = await api('post', '/holidays/import').send({ year: 2026, csv });
        expect(retry.status).toBe(201);
        expect(await storedHolidays()).toHaveLength(2);
        expect(await AuditLog.countDocuments({ action: 'public_holidays_imported' })).toBe(1);
      });
    });

    test('a timestamp without a zone is refused; one with an offset keeps its UTC day', async () => {
      const zoneless = await addHoliday({ date: '2026-10-01T23:30:00', name: 'Independence Day' });
      expect(zoneless.status).toBe(400);

      const withOffset = await addHoliday({ date: '2026-10-01T23:30:00+01:00', name: 'Independence Day' });
      expect(withOffset.status).toBe(201);
      expect(withOffset.body.holiday.date).toBe('2026-10-01');
    });
  });

  describe('code review follow-ups (05e76941)', () => {
    const dateKeys = (holidays) => holidays.map((holiday) => holiday.date.toISOString().slice(0, 10)).sort();
    const quietErrors = () => jest.spyOn(console, 'error').mockImplementation(() => {});
    const policyVersion = async () => (await LeavePolicy.findOne({ organizationId: 'org-a' }).lean()).__v;
    const counts = async () => ({
      audit: await AuditLog.countDocuments({ resourceType: 'PublicHoliday' }),
      outbox: await IntegrationDelivery.countDocuments({ event: /^holiday\./ }),
    });

    afterEach(() => jest.restoreAllMocks());

    const changePolicyAfterNextRead = (holiday) => {
      const originalFindOne = LeavePolicy.findOne;
      jest.spyOn(LeavePolicy, 'findOne').mockImplementationOnce(function findThenChange(...args) {
        const query = originalFindOne.apply(this, args);
        const exec = query.exec.bind(query);
        query.exec = async (...execArgs) => {
          const policy = await exec(...execArgs);
          await LeavePolicy.collection.updateOne(
            { _id: policy._id },
            {
              $push: { holidays: { _id: new mongoose.Types.ObjectId(), isRecurring: false, needsConfirmation: false, ...holiday } },
              $inc: { __v: 1 },
            }
          );
          return policy;
        };
        return query;
      });
    };

    describe('every holiday change refuses a lost race with POLICY_CHANGED', () => {
      const setupDemocracyDay = async () => (await addHoliday({ date: '2026-06-12', name: 'Democracy Day' })).body.holiday.id;
      const cases = [
        ['edit', setupDemocracyDay, (id) => api('put', `/holidays/${id}`).send({ name: 'June 12' })],
        ['delete by id', setupDemocracyDay, (id) => api('delete', `/holidays/${id}`)],
        ['legacy delete by date', setupDemocracyDay, () => api('delete', '/holidays').send({ date: '2026-06-12' })],
        ['replace with a yearly holiday',
          async () => (await addHoliday({ date: '2025-12-25', name: 'Christmas 2025' })).body.holiday.id,
          () => addHoliday({ date: '2026-12-25', name: 'Christmas Day', isRecurring: true, replaceOneOffs: true })],
        ['CSV import', async () => null,
          () => api('post', '/holidays/import').send({ year: 2026, csv: 'date,name\n2026-10-02,Company Holiday' })],
      ];

      test.each(cases)('%s', async (_label, setup, change) => {
        const id = await setup();
        const before = await storedHolidays();
        const beforeCounts = await counts();
        changePolicyAfterNextRead({ date: new Date('2026-11-11T00:00:00.000Z'), name: 'Other admin’s holiday' });
        quietErrors();

        const lost = await change(id);

        expect(lost.status).toBe(409);
        expect(lost.body.code).toBe('POLICY_CHANGED');
        // Only the other admin's holiday was added; this request changed nothing.
        const after = await storedHolidays();
        expect(dateKeys(after)).toEqual([...dateKeys(before), '2026-11-11'].sort());
        expect(after.map((holiday) => holiday.name).sort())
          .toEqual([...before.map((holiday) => holiday.name), 'Other admin’s holiday'].sort());
        expect(await counts()).toEqual(beforeCounts);
      });
    });

    describe('Time & Attendance outbox rows are saved with the change', () => {
      test('a failed outbox write saves nothing and the retry succeeds, for add, replace, edit, delete and the preset', async () => {
        quietErrors();
        // Fails the nth outbox insert (an upsert with $setOnInsert) from now.
        // Other findOneAndUpdate calls, such as the delivery worker claiming
        // rows in the background, pass through.
        const realFindOneAndUpdate = IntegrationDelivery.findOneAndUpdate.bind(IntegrationDelivery);
        const failOutboxInsert = (nth = 1) => {
          jest.restoreAllMocks();
          quietErrors();
          let inserts = 0;
          jest.spyOn(IntegrationDelivery, 'findOneAndUpdate').mockImplementation((filter, update, ...rest) => {
            if (update?.$setOnInsert) {
              inserts += 1;
              if (inserts === nth) return Promise.reject(new Error('outbox unavailable'));
            }
            return realFindOneAndUpdate(filter, update, ...rest);
          });
        };
        const failOutboxOnce = () => failOutboxInsert(1);

        failOutboxOnce();
        expect((await addHoliday({ date: '2025-12-25', name: 'Christmas 2025' })).status).toBe(500);
        expect(await storedHolidays()).toEqual([]);
        expect(await counts()).toEqual({ audit: 0, outbox: 0 });
        expect((await addHoliday({ date: '2025-12-25', name: 'Christmas 2025' })).status).toBe(201);

        // Replacing a one-off writes two rows (cancelled, then updated); fail the second.
        failOutboxInsert(2);
        const replaceBody = { date: '2026-12-25', name: 'Christmas Day', isRecurring: true, replaceOneOffs: true };
        expect((await addHoliday(replaceBody)).status).toBe(500);
        expect(dateKeys(await storedHolidays())).toEqual(['2025-12-25']);
        expect(await counts()).toEqual({ audit: 1, outbox: 1 });
        jest.restoreAllMocks();
        quietErrors();
        const replaced = await addHoliday(replaceBody);
        expect(replaced.status).toBe(201);
        const { id } = replaced.body.holiday;

        failOutboxOnce();
        expect((await api('put', `/holidays/${id}`).send({ name: 'Xmas' })).status).toBe(500);
        expect((await storedHolidays())[0].name).toBe('Christmas Day');
        expect((await api('put', `/holidays/${id}`).send({ name: 'Xmas' })).status).toBe(200);

        failOutboxOnce();
        expect((await api('delete', `/holidays/${id}`)).status).toBe(500);
        expect(await storedHolidays()).toHaveLength(1);
        expect((await api('delete', `/holidays/${id}`)).status).toBe(200);

        failOutboxOnce();
        expect((await api('post', '/holidays/presets/ng').send({ year: 2026 })).status).toBe(500);
        expect(await storedHolidays()).toEqual([]);
        const preset = await api('post', '/holidays/presets/ng').send({ year: 2026 });
        expect(preset.status).toBe(200);

        // Every saved change has its audit entry and its outbox rows; no failed one does.
        expect(await AuditLog.countDocuments({ resourceType: 'PublicHoliday' })).toBe(5);
        expect(await IntegrationDelivery.countDocuments({ event: 'holiday.cancelled' })).toBe(2);
        expect(await IntegrationDelivery.countDocuments({ event: 'holiday.updated' }))
          .toBe(1 + 1 + 1 + preset.body.added.length);
      });
    });

    describe('PUT /leave-policies', () => {
      test('refuses holidays and holidayCalendar, which only the /holidays routes change', async () => {
        await addHoliday({ date: '2026-06-12', name: 'Democracy Day' });
        const version = await policyVersion();

        const withHolidays = await api('put', '').send({ holidays: [] });
        expect(withHolidays.status).toBe(400);
        expect(withHolidays.body.code).toBe('USE_HOLIDAY_ROUTES');
        const withCalendar = await api('put', '').send({ holidayCalendar: 'GB', relieverRequirement: 'required' });
        expect(withCalendar.status).toBe(400);

        const stored = await LeavePolicy.findOne({ organizationId: 'org-a' }).lean();
        expect(dateKeys(stored.holidays)).toEqual(['2026-06-12']);
        expect(stored.holidayCalendar).not.toBe('GB');
        expect(stored.relieverRequirement).not.toBe('required');
        expect(stored.__v).toBe(version);

        // Other settings still save.
        expect((await api('put', '').send({ relieverRequirement: 'required' })).status).toBe(200);
      });
    });

    describe('re-applying the preset after HR moved an estimated Eid', () => {
      test('does not add the estimated date again', async () => {
        const first = await api('post', '/holidays/presets/ng').send({ year: 2027 });
        const eid = first.body.added.find((holiday) => holiday.name === 'Eid-el-Fitr');
        expect(eid.date).toBe('2027-03-10');
        expect((await api('put', `/holidays/${eid.id}`).send({ date: '2027-03-09' })).status).toBe(200);

        const again = await api('post', '/holidays/presets/ng').send({ year: 2027 });

        expect(again.status).toBe(200);
        expect(again.body.added).toEqual([]);
        expect(again.body.skipped).toContainEqual(expect.objectContaining({
          name: 'Eid-el-Fitr',
          date: '2027-03-10',
          existingHoliday: expect.objectContaining({ id: eid.id, date: '2027-03-09' }),
        }));
        const fitr = (await storedHolidays()).filter((holiday) => holiday.name === 'Eid-el-Fitr');
        expect(dateKeys(fitr)).toEqual(['2027-03-09']);
      });

      test('a holiday with the name in another year does not stop the Eid', async () => {
        await addHoliday({ date: '2026-03-20', name: 'Eid-el-Fitr' });
        const preset = await api('post', '/holidays/presets/ng').send({ year: 2027 });
        expect(preset.body.added.map((holiday) => holiday.name)).toContain('Eid-el-Fitr');
      });
    });

    test('a legacy delete that matches nothing saves nothing', async () => {
      await addHoliday({ date: '2026-06-12', name: 'Democracy Day' });
      const version = await policyVersion();
      const before = await counts();

      const response = await api('delete', '/holidays').send({ date: '2026-07-01' });

      expect(response.status).toBe(200);
      expect(await policyVersion()).toBe(version);
      expect(await counts()).toEqual(before);
    });
  });
});

const mongoose = require('mongoose');
const PayTemplate = require('../../models/PayTemplate');
const PayTemplateVersion = require('../../models/PayTemplateVersion');
const { buildNigeriaStarterTemplate } = require('../payTemplateStarters');
const payTemplateService = require('../PayTemplateService');

// No database: the Mongo collection calls are stubbed so the real Mongoose
// save path, validators and middleware run.
describe('PayTemplate versioning', () => {
  let storedVersions;
  let storedTemplates;

  beforeEach(() => {
    // No database: tell the model what the fake deployment supports, since it
    // refuses to guess while the connection is closed.
    PayTemplate.setTransactionSupportForTesting(PayTemplate.db, false);
    storedVersions = [];
    jest.spyOn(PayTemplateVersion.collection, 'insertOne').mockImplementation(async (doc) => {
      storedVersions.push(JSON.parse(JSON.stringify(doc)));
      return { acknowledged: true, insertedId: doc._id };
    });
    jest.spyOn(PayTemplateVersion, 'findOne').mockImplementation((filter) => {
      const matches = storedVersions.filter((version) => String(version.templateId) === String(filter.templateId));
      const latest = matches.sort((left, right) => right.version - left.version)[0] || null;
      const chain = {
        sort: () => chain, select: () => chain, session: () => chain, lean: () => Promise.resolve(latest),
      };
      return chain;
    });
    storedTemplates = new Map();
    jest.spyOn(PayTemplate.collection, 'insertOne').mockImplementation(async (doc) => {
      storedTemplates.set(String(doc._id), { __v: doc.__v ?? 0 });
      return { acknowledged: true, insertedId: doc._id };
    });
    jest.spyOn(PayTemplate.collection, 'updateOne').mockImplementation(async (where, update) => {
      const stored = storedTemplates.get(String(where._id));
      if (!stored || (where.__v !== undefined && where.__v !== stored.__v)) {
        return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
      }
      stored.__v += update.$inc?.__v || 0;
      return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
    });
    jest.spyOn(PayTemplate, 'findOne').mockImplementation((filter) => {
      const stored = storedTemplates.get(String(filter._id));
      const chain = {
        select: () => chain, session: () => chain, lean: () => Promise.resolve(stored ? { ...stored } : null),
      };
      return chain;
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    PayTemplate.setTransactionSupportForTesting(PayTemplate.db, undefined);
  });

  const newTemplate = () => new PayTemplate(buildNigeriaStarterTemplate({ organizationId: 'org-test', createdBy: 'user-hr-1' }));

  test('creating a template writes version 1 with a sha256 content hash', async () => {
    const template = newTemplate();
    await template.save();

    expect(template.version).toBe(1);
    expect(template.contentHash).toMatch(/^[a-f0-9]{64}$/);
    expect(template.contentHash).toBe(PayTemplate.computeContentHash(template));
    expect(storedVersions).toHaveLength(1);
    expect(storedVersions[0]).toMatchObject({
      organizationId: 'org-test',
      templateId: String(template._id),
      version: 1,
      contentHash: template.contentHash,
      createdBy: 'user-hr-1',
    });
    expect(storedVersions[0].snapshot.components).toHaveLength(14);
    expect(storedVersions[0].createdAt).toBeDefined();
  });

  test('a saved edit bumps the version and writes a new immutable snapshot', async () => {
    const template = newTemplate();
    await template.save();
    const firstHash = template.contentHash;

    template.components.find((component) => component.code === 'nhf').formula = 'basic * 0.03';
    template.updatedBy = 'user-hr-2';
    await template.save();

    expect(template.version).toBe(2);
    expect(template.contentHash).not.toBe(firstHash);
    expect(storedVersions.map((version) => version.version)).toEqual([1, 2]);
    expect(storedVersions[1]).toMatchObject({ version: 2, contentHash: template.contentHash, createdBy: 'user-hr-2' });
    const nhfAt = (index) => storedVersions[index].snapshot.components.find((component) => component.code === 'nhf').formula;
    expect(nhfAt(0)).toBe('basic * 0.025');
    expect(nhfAt(1)).toBe('basic * 0.03');
    expect(PayTemplate.collection.updateOne).toHaveBeenCalledTimes(1);
  });

  test('an edit to a loaded template continues from the stored version', async () => {
    const template = newTemplate();
    await template.save();
    const loaded = PayTemplate.hydrate(template.toObject());
    loaded.name = 'Nigeria – Head office';
    await loaded.save();
    expect(loaded.version).toBe(2);
    expect(storedVersions[1].snapshot.name).toBe('Nigeria – Head office');
    // Same inputs and components, so the content hash is unchanged.
    expect(storedVersions[1].contentHash).toBe(storedVersions[0].contentHash);
  });

  test('archiving (status only) does not create a version', async () => {
    const template = newTemplate();
    await template.save();
    template.status = 'archived';
    await template.save();
    expect(template.version).toBe(1);
    expect(storedVersions).toHaveLength(1);
  });

  // N1 review should-fix: on a standalone server there is no commit step, so
  // each write must re-check the deadline. supportsTransactions() can still be
  // waiting (first write after start-up, or after a failed hello) when the
  // deadline timer fires and the request answers 503. The clock is held 1 ms
  // short of the deadline, so only the timer says the time is up.
  describe('N1 review: standalone writes after a slow supportsTransactions()', () => {
    const LIMIT_MS = 40;
    const SLOW_MS = 120;
    const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
    const slowStandaloneAnswer = () => {
      PayTemplate.setTransactionSupportForTesting(PayTemplate.db, wait(SLOW_MS).then(() => false));
    };
    const clockShortOf = (deadline) => {
      const realNow = Date.now.bind(Date);
      jest.spyOn(Date, 'now').mockImplementation(() => Math.min(realNow(), deadline.at - 1));
    };
    const sendsSoFar = () => PayTemplateVersion.collection.insertOne.mock.calls.length
      + PayTemplate.collection.insertOne.mock.calls.length
      + PayTemplate.collection.updateOne.mock.calls.length;

    test('save: the timer fires during the wait, so nothing is sent and the 503 says "not saved"', async () => {
      const template = newTemplate();
      await template.save(); // stored as v1 (fast answer from beforeEach)
      const sentBefore = sendsSoFar();
      template.name = 'Edited while the hello is slow';
      slowStandaloneAnswer();
      const deadline = PayTemplate.createWriteDeadline(null, LIMIT_MS);
      clockShortOf(deadline);
      const saving = template.saveWithin(deadline);
      const error = await saving.catch((caught) => caught);
      expect(error).toMatchObject({ code: 'PAY_TEMPLATE_UNAVAILABLE', outcome: 'not_saved' });
      expect(Date.now()).toBeLessThan(deadline.at);
      expect(payTemplateService.unavailableError(error, 'save').message).toMatch(/not saved/);
      await wait(SLOW_MS + 80); // the answer arrives (standalone) and the save carries on
      expect(sendsSoFar()).toBe(sentBefore);
      expect(deadline.phase).toBe('before-write');
      expect(storedVersions).toHaveLength(1);
    });

    test('archive (status only): the same wait sends no update, and the 503 says "nothing was deleted"', async () => {
      const template = newTemplate();
      await template.save();
      const sentBefore = sendsSoFar();
      template.status = 'archived';
      slowStandaloneAnswer();
      const deadline = PayTemplate.createWriteDeadline(null, LIMIT_MS);
      clockShortOf(deadline);
      const error = await template.saveWithin(deadline).catch((caught) => caught);
      expect(error).toMatchObject({ outcome: 'not_saved' });
      expect(payTemplateService.unavailableError(error, 'delete').message).toMatch(/nothing was deleted/);
      await wait(SLOW_MS + 80);
      expect(sendsSoFar()).toBe(sentBefore);
    });

    test('hard delete: the same wait sends no delete, and the 503 says "nothing was deleted"', async () => {
      const template = newTemplate();
      await template.save();
      const deleteOne = jest.spyOn(PayTemplate, 'deleteOne');
      const purge = jest.spyOn(PayTemplateVersion, 'purgeForHardDeletedTemplate');
      slowStandaloneAnswer();
      const deadline = PayTemplate.createWriteDeadline(null, LIMIT_MS);
      clockShortOf(deadline);
      const error = await template.hardDelete(deadline).catch((caught) => caught);
      expect(error).toMatchObject({ outcome: 'not_saved' });
      expect(payTemplateService.unavailableError(error, 'delete').message).toMatch(/nothing was deleted/);
      await wait(SLOW_MS + 80);
      expect(deleteOne).not.toHaveBeenCalled();
      expect(purge).not.toHaveBeenCalled();
    });

    test('in time, a standalone save still writes, and only then is the outcome unconfirmed', async () => {
      const template = newTemplate();
      await template.save();
      template.name = 'Edited in time';
      slowStandaloneAnswer();
      const deadline = PayTemplate.createWriteDeadline(null, SLOW_MS * 4);
      await template.saveWithin(deadline);
      expect(deadline.phase).toBe('unconfirmed');
      expect(storedVersions).toHaveLength(2);
    });
  });

  test('an invalid template is rejected before any version is written', async () => {
    const template = newTemplate();
    template.components.push({ code: 'loop_a', name: 'Loop A', kind: 'info', formula: 'loop_b' });
    template.components.push({ code: 'loop_b', name: 'Loop B', kind: 'info', formula: 'loop_a' });
    await expect(template.save()).rejects.toThrow(/dependency cycle/);
    expect(storedVersions).toHaveLength(0);
    expect(PayTemplate.collection.insertOne).not.toHaveBeenCalled();
  });

  test('PayTemplateVersion records cannot be changed or deleted', async () => {
    const version = PayTemplateVersion.hydrate({
      _id: new mongoose.Types.ObjectId(),
      organizationId: 'org-test',
      templateId: new mongoose.Types.ObjectId(),
      version: 1,
      contentHash: 'a'.repeat(64),
      snapshot: {},
    });
    version.version = 2;
    await expect(version.save()).rejects.toThrow(/immutable/);
    await expect(version.deleteOne()).rejects.toThrow(/immutable/);
    await expect(PayTemplateVersion.updateOne({ _id: version._id }, { version: 3 })).rejects.toThrow(/immutable/);
    await expect(PayTemplateVersion.findOneAndUpdate({ _id: version._id }, { version: 3 })).rejects.toThrow(/immutable/);
    await expect(PayTemplateVersion.deleteMany({})).rejects.toThrow(/immutable/);
  });

  test('finding 3: the template uses optimistic concurrency', () => {
    expect(PayTemplate.schema.options.optimisticConcurrency).toBe(true);
  });

  test('finding 3: a duplicate version number becomes a typed conflict error', async () => {
    const { PayTemplateConflictError } = PayTemplate;
    expect(typeof PayTemplateConflictError).toBe('function');
    PayTemplateVersion.collection.insertOne.mockImplementation(async () => {
      throw Object.assign(new Error('E11000 duplicate key error collection: paytemplateversions'), { code: 11000, keyPattern: { templateId: 1, version: 1 } });
    });
    const error = await newTemplate().save().catch((caught) => caught);
    expect(error).toBeInstanceOf(PayTemplateConflictError);
    expect(error).toMatchObject({ code: 'PAY_TEMPLATE_CONFLICT', statusCode: 409 });
  });

  test('review nit: an E11000 on any other index is not a version conflict', async () => {
    const { PayTemplateConflictError } = PayTemplate;
    const duplicate = Object.assign(new Error('E11000 duplicate key error index: organizationId_1_name_1'), { code: 11000, keyPattern: { organizationId: 1, name: 1 } });
    PayTemplateVersion.collection.insertOne.mockRejectedValueOnce(duplicate);
    const error = await newTemplate().save().catch((caught) => caught);
    expect(error).not.toBeInstanceOf(PayTemplateConflictError);
    expect(error).toBe(duplicate);
  });

  test('review #2: a transient error that is not a write conflict is rethrown unchanged, label kept', async () => {
    const { PayTemplateConflictError } = PayTemplate;
    const transient = Object.assign(new Error('NoSuchTransaction'), { code: 251, errorLabels: ['TransientTransactionError'] });
    PayTemplateVersion.collection.insertOne.mockRejectedValueOnce(transient);
    const error = await newTemplate().save().catch((caught) => caught);
    expect(error).not.toBeInstanceOf(PayTemplateConflictError);
    expect(error).toBe(transient);
    expect(error.errorLabels).toEqual(['TransientTransactionError']);
  });

  test('review #4: with the deployment unknown and no connection, save() refuses (503) instead of assuming standalone', async () => {
    PayTemplate.setTransactionSupportForTesting(PayTemplate.db, undefined);
    expect(PayTemplate.db.readyState).not.toBe(1);
    const error = await newTemplate().save().catch((caught) => caught);
    expect(error).toBeInstanceOf(PayTemplate.PayTemplateUnavailableError);
    expect(error).toMatchObject({ code: 'PAY_TEMPLATE_UNAVAILABLE', statusCode: 503 });
    expect(storedVersions).toHaveLength(0);
  });

  describe('QA r2: a dropped connection', () => {
    const conn = PayTemplate.db;
    let restoreReadyState;
    beforeEach(() => {
      PayTemplate.setTransactionSupportForTesting(conn, true);
      mongoose.set('bufferTimeoutMS', 60);
      // The connection is down (readyState 0) at save time.
      Object.defineProperty(conn, 'readyState', { configurable: true, get: () => 0, set: () => {} });
      restoreReadyState = () => { delete conn.readyState; };
    });
    afterEach(() => {
      restoreReadyState();
      mongoose.set('bufferTimeoutMS', undefined);
    });

    test('save() waits no longer than bufferTimeoutMS, then refuses with a 503 and writes nothing', async () => {
      const startSession = jest.spyOn(conn, 'startSession');
      const started = Date.now();
      const error = await newTemplate().save().catch((caught) => caught);
      expect(error).toBeInstanceOf(PayTemplate.PayTemplateUnavailableError);
      expect(error).toMatchObject({ code: 'PAY_TEMPLATE_UNAVAILABLE', statusCode: 503 });
      expect(Date.now() - started).toBeLessThan(2000);
      expect(startSession).not.toHaveBeenCalled();
      expect(storedVersions).toHaveLength(0);
      expect(conn.listenerCount('connected')).toBe(0);
    }, 5000);

    test('a connection that comes back within the limit is used', async () => {
      const session = { id: 'synthetic-session' };
      jest.spyOn(conn, 'startSession').mockResolvedValue(session);
      const waiting = PayTemplate.startSessionWithin(conn);
      conn.emit('connected');
      await expect(waiting).resolves.toBe(session);
    });
  });

  test('finding 3: saving a stale copy is a conflict and writes no version', async () => {
    const { PayTemplateConflictError } = PayTemplate;
    const template = newTemplate();
    await template.save();
    const editorA = PayTemplate.hydrate(template.toObject());
    const editorB = PayTemplate.hydrate(template.toObject());

    editorA.components.find((component) => component.code === 'nhf').formula = 'basic * 0.03';
    await editorA.save();
    expect(editorA.version).toBe(2);

    editorB.components.find((component) => component.code === 'nsitf').formula = 'gross * 0.02';
    const error = await editorB.save().catch((caught) => caught);
    expect(error).toBeInstanceOf(PayTemplateConflictError);
    expect(storedVersions.map((version) => version.version)).toEqual([1, 2]);
  });

  test('finding 3: a version-guarded update that matches nothing becomes a conflict', async () => {
    const { PayTemplateConflictError } = PayTemplate;
    const template = newTemplate();
    await template.save();
    PayTemplate.collection.updateOne.mockResolvedValue({ acknowledged: true, matchedCount: 0, modifiedCount: 0 });
    template.status = 'archived';
    const error = await template.save().catch((caught) => caught);
    expect(error).toBeInstanceOf(PayTemplateConflictError);
  });

  test('finding 5: the content hash covers taxYear, payFrequency and currency', () => {
    const base = buildNigeriaStarterTemplate({ organizationId: 'org-test' });
    const hash = PayTemplate.computeContentHash(base);
    expect(PayTemplate.computeContentHash({ ...base, taxYear: { startMonth: 4 } })).not.toBe(hash);
    expect(PayTemplate.computeContentHash({ ...base, currency: 'GHS' })).not.toBe(hash);
    expect(PayTemplate.computeContentHash({ ...base, payFrequency: 'weekly' })).not.toBe(hash);
    expect(PayTemplate.computeContentHash({ ...base, name: 'Renamed' })).toBe(hash);
  });

  test('versions are unique per template and version number', () => {
    const entry = PayTemplateVersion.schema.indexes().find(([keys]) => keys.templateId === 1 && keys.version === 1);
    expect(entry[1]).toMatchObject({ unique: true });
  });
});

// QA r3 #2: the write deadline. The end-to-end proof (a frozen server, no late
// commit) is in payTemplatesRouteReplicaSet.test.js; this covers the rules.
describe('PayTemplate write deadline (QA r3)', () => {
  test('a timeout before any commit says nothing was saved; after the commit was sent, it says unconfirmed', () => {
    const deadline = PayTemplate.createWriteDeadline(PayTemplate.db, 1000);
    for (const phase of ['before-write', 'in-transaction']) {
      deadline.phase = phase;
      expect(deadline.timeoutError()).toMatchObject({ code: 'PAY_TEMPLATE_UNAVAILABLE', statusCode: 503, outcome: 'not_saved' });
    }
    for (const phase of ['committing', 'unconfirmed']) {
      deadline.phase = phase;
      expect(deadline.timeoutError()).toMatchObject({ statusCode: 503, outcome: 'unknown' });
    }
  });

  test('raceDeadline answers 503 at the limit while the work is still pending, and passes results through in time', async () => {
    const pending = new Promise(() => {});
    const started = Date.now();
    await expect(PayTemplate.raceDeadline(pending, PayTemplate.createWriteDeadline(PayTemplate.db, 80)))
      .rejects.toMatchObject({ code: 'PAY_TEMPLATE_UNAVAILABLE', outcome: 'not_saved' });
    expect(Date.now() - started).toBeLessThan(1000);
    await expect(PayTemplate.raceDeadline(Promise.resolve('done'), PayTemplate.createWriteDeadline(PayTemplate.db, 1000))).resolves.toBe('done');
  });

  test('the default limit is Mongoose\'s bufferTimeoutMS', () => {
    const previous = mongoose.get('bufferTimeoutMS');
    mongoose.set('bufferTimeoutMS', 2500);
    try {
      expect(PayTemplate.createWriteDeadline(PayTemplate.db).remaining()).toBeGreaterThan(2000);
      expect(PayTemplate.createWriteDeadline(PayTemplate.db).remaining()).toBeLessThanOrEqual(2500);
    } finally {
      mongoose.set('bufferTimeoutMS', previous);
    }
  });
});

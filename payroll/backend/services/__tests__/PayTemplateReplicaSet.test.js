/**
 * PayTemplate versioning against a real single-node replica set
 * (mongodb-memory-server). Covers concurrent saves with and without a caller
 * session. Synthetic data only.
 *
 * The MongoDB binary version follows MONGOMS_VERSION (default 8.0.28, the
 * production major) and is downloaded once into the mongodb-memory-server cache.
 */
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const PayTemplate = require('../../models/PayTemplate');
const PayTemplateVersion = require('../../models/PayTemplateVersion');
const { buildNigeriaStarterTemplate } = require('../payTemplateStarters');

const { PayTemplateConflictError } = PayTemplate;

jest.setTimeout(180000);

let replSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({
    binary: { version: process.env.MONGOMS_VERSION || '8.0.28' },
    replSet: { count: 1, storageEngine: 'wiredTiger' },
  });
  await mongoose.connect(replSet.getUri('payroll_paytemplate_rs_test'));
  await PayTemplate.init();
  await PayTemplateVersion.init();
});

afterAll(async () => {
  await mongoose.disconnect();
  if (replSet) await replSet.stop();
});

const component = (template, code) => template.components.find((item) => item.code === code);
const create = () => PayTemplate.create(buildNigeriaStarterTemplate({ organizationId: 'org-rs-test', createdBy: 'hr-setup' }));
const versionsOf = (templateId) => PayTemplateVersion.find({ templateId }).sort({ version: 1 }).lean();
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Stored state: the head snapshot must match the template, and every stored version must belong to a winning save. */
async function inspect(templateId, winners) {
  const template = await PayTemplate.findById(templateId).lean();
  const versions = await versionsOf(templateId);
  const head = versions.find((version) => version.version === template.version);
  return {
    template,
    versions,
    headMatches: !!head && head.contentHash === template.contentHash
      && PayTemplate.computeContentHash(head.snapshot) === head.contentHash,
    orphans: versions.length - 1 - winners,
  };
}

function editors(template) {
  return Promise.all([PayTemplate.findById(template._id), PayTemplate.findById(template._id)]).then(([a, b]) => {
    component(a, 'nhf').formula = 'basic * 0.03';
    a.updatedBy = 'editor-A';
    component(b, 'nsitf').formula = 'gross * 0.02';
    b.updatedBy = 'editor-B';
    return [a, b];
  });
}

describe('PayTemplate versioning on a replica set', () => {
  test('concurrent saves without a session: one winner, a typed 409 for the loser, never an orphaned snapshot', async () => {
    const tally = { rounds: 0, oneWinner: 0, typedConflicts: 0, otherErrors: [], mismatched: 0, orphaned: 0 };
    for (let offset = 0; offset < 20; offset += 1) {
      for (let round = 0; round < 2; round += 1) {
        const template = await create();
        const [a, b] = await editors(template);
        const results = await Promise.allSettled([
          a.save(),
          (async () => { if (offset) await sleep(offset); return b.save(); })(),
        ]);
        const winners = results.filter((result) => result.status === 'fulfilled').length;
        const state = await inspect(template._id, winners);
        tally.rounds += 1;
        if (winners === 1) tally.oneWinner += 1;
        results.filter((result) => result.status === 'rejected').forEach(({ reason }) => {
          if (reason instanceof PayTemplateConflictError && reason.statusCode === 409) tally.typedConflicts += 1;
          else tally.otherErrors.push(`${reason.name}: ${reason.message}`);
        });
        if (!state.headMatches) tally.mismatched += 1;
        if (state.orphans !== 0) tally.orphaned += 1;
      }
    }
    expect(tally).toEqual({
      rounds: 40, oneWinner: 40, typedConflicts: 40, otherErrors: [], mismatched: 0, orphaned: 0,
    });
  });

  test('forced interleaving: the refused editor leaves no snapshot', async () => {
    const template = await create();
    const [a, b] = await editors(template);

    // Hold B at its latest-version lookup, after its stale-copy check passed.
    let release;
    let reachedLookup;
    const gate = new Promise((resolve) => { release = resolve; });
    const bAtLookup = new Promise((resolve) => { reachedLookup = resolve; });
    const realFindOne = PayTemplateVersion.findOne;
    let calls = 0;
    const spy = jest.spyOn(PayTemplateVersion, 'findOne').mockImplementation(function heldFindOne(...args) {
      const query = realFindOne.apply(this, args);
      calls += 1;
      if (calls === 1) {
        const lean = query.lean.bind(query);
        query.lean = (...leanArgs) => {
          const inner = lean(...leanArgs);
          return { then: (resolve, reject) => { reachedLookup(); return gate.then(() => inner).then(resolve, reject); } };
        };
      }
      return query;
    });

    const savingB = b.save();
    savingB.catch(() => {});
    await bAtLookup;
    spy.mockRestore();
    await a.save();
    release();
    const resultB = (await Promise.allSettled([savingB]))[0];

    expect(resultB.status).toBe('rejected');
    expect(resultB.reason).toBeInstanceOf(PayTemplateConflictError);
    expect(resultB.reason).toMatchObject({ code: 'PAY_TEMPLATE_CONFLICT', statusCode: 409 });
    const state = await inspect(template._id, 1);
    expect(state.versions.map((version) => [version.version, version.createdBy])).toEqual([[1, 'hr-setup'], [2, 'editor-A']]);
    expect(state.template.version).toBe(2);
    expect(state.headMatches).toBe(true);
    // B's in-memory version is rolled back, so a reload-and-retry numbers correctly.
    expect(b.version).toBe(1);
  });

  test('inside caller-owned transactions the loser gets a typed 409 that withTransaction can retry', async () => {
    const outcome = { oneWinner: 0, orphaned: 0, mismatched: 0, losers: [] };
    for (let round = 0; round < 10; round += 1) {
      const template = await create();
      const edit = async (who, code, formula) => {
        const doc = await PayTemplate.findById(template._id);
        component(doc, code).formula = formula;
        doc.updatedBy = who;
        const session = await mongoose.startSession();
        try {
          session.startTransaction();
          doc.$session(session);
          await doc.save();
          await session.commitTransaction();
        } catch (error) {
          await session.abortTransaction().catch(() => {});
          throw error;
        } finally {
          await session.endSession();
        }
      };
      const results = await Promise.allSettled([
        edit('editor-A', 'nhf', 'basic * 0.03'),
        edit('editor-B', 'nsitf', 'gross * 0.02'),
      ]);
      const winners = results.filter((result) => result.status === 'fulfilled').length;
      const state = await inspect(template._id, winners);
      if (winners === 1) outcome.oneWinner += 1;
      if (state.orphans !== 0) outcome.orphaned += 1;
      if (!state.headMatches) outcome.mismatched += 1;
      results.filter((result) => result.status === 'rejected').forEach(({ reason }) => outcome.losers.push(reason));
    }
    expect(outcome).toMatchObject({ oneWinner: 10, orphaned: 0, mismatched: 0 });
    expect(outcome.losers).toHaveLength(10);
    for (const reason of outcome.losers) {
      expect(reason).toBeInstanceOf(PayTemplateConflictError);
      expect(reason).toMatchObject({ code: 'PAY_TEMPLATE_CONFLICT', statusCode: 409 });
    }
    // A write conflict is labelled transient so session.withTransaction retries it.
    expect(outcome.losers.some((reason) => reason.hasErrorLabel?.('TransientTransactionError'))).toBe(true);
  });

  test('withTransaction retries a conflicting edit that reloads, so both edits land with no orphan', async () => {
    const template = await create();
    let attempts = 0;
    const edit = async (who, code, formula) => {
      const session = await mongoose.startSession();
      try {
        await session.withTransaction(async () => {
          attempts += 1;
          const doc = await PayTemplate.findById(template._id).session(session);
          component(doc, code).formula = formula;
          doc.updatedBy = who;
          await doc.save();
        });
      } finally {
        await session.endSession();
      }
    };
    const results = await Promise.allSettled([
      edit('editor-A', 'nhf', 'basic * 0.03'),
      edit('editor-B', 'nsitf', 'gross * 0.02'),
    ]);
    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled']);
    const state = await inspect(template._id, 2);
    expect(state.orphans).toBe(0);
    expect(state.headMatches).toBe(true);
    expect(state.template.version).toBe(3);
    expect(component(state.template, 'nhf').formula).toBe('basic * 0.03');
    expect(component(state.template, 'nsitf').formula).toBe('gross * 0.02');
    expect(attempts).toBeGreaterThanOrEqual(2);
  });

  test('a stale copy within withTransaction ends as a typed 409, not a retry loop', async () => {
    const template = await create();
    const stale = await PayTemplate.findById(template._id);
    const fresh = await PayTemplate.findById(template._id);
    component(fresh, 'nhf').formula = 'basic * 0.03';
    await fresh.save();

    component(stale, 'nsitf').formula = 'gross * 0.02';
    const session = await mongoose.startSession();
    const error = await session.withTransaction(async () => {
      stale.$session(session);
      await stale.save();
    }).catch((caught) => caught).finally(() => session.endSession());
    expect(error).toBeInstanceOf(PayTemplateConflictError);
    expect((await versionsOf(template._id)).map((version) => version.version)).toEqual([1, 2]);
  });

  test('an ordinary save still writes the template and its snapshot together', async () => {
    const template = await create();
    const doc = await PayTemplate.findById(template._id);
    component(doc, 'nhf').formula = 'basic * 0.03';
    await doc.save();
    expect(doc.$session()).toBeNull();
    const state = await inspect(template._id, 1);
    expect(state.template.version).toBe(2);
    expect(state.headMatches).toBe(true);
    expect(state.orphans).toBe(0);
  });
});

const mongoose = require('mongoose');
const PayTemplate = require('../../models/PayTemplate');
const PayTemplateVersion = require('../../models/PayTemplateVersion');
const { buildNigeriaStarterTemplate } = require('../payTemplateStarters');

// No database: the Mongo collection calls are stubbed so the real Mongoose
// save path, validators and middleware run.
describe('PayTemplate versioning', () => {
  let storedVersions;

  beforeEach(() => {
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
    jest.spyOn(PayTemplate.collection, 'insertOne').mockImplementation(async (doc) => ({ acknowledged: true, insertedId: doc._id }));
    jest.spyOn(PayTemplate.collection, 'updateOne').mockResolvedValue({ acknowledged: true, matchedCount: 1, modifiedCount: 1 });
  });

  afterEach(() => {
    jest.restoreAllMocks();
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

  test('versions are unique per template and version number', () => {
    const entry = PayTemplateVersion.schema.indexes().find(([keys]) => keys.templateId === 1 && keys.version === 1);
    expect(entry[1]).toMatchObject({ unique: true });
  });
});

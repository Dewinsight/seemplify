// Each organization's own hiring request form: one draft, one published version,
// and every version published before it.
const { HiringForm, HiringFormEvent } = require('../models/HiringForm');
const { assertDefinition, defaultDefinition, fieldsOf, normalizeDefinition } = require('./hiringFormDefinition');

const refuse = (statusCode, message, code) => Object.assign(new Error(message), { statusCode, code });
const actorOf = (access) => ({ user: access.user._id, name: access.name });

const latest = (organizationId) => HiringForm.findOne({ organization: organizationId, version: { $exists: true } }).sort({ version: -1 });

/** The form people fill in now. An organization that never edited it gets the default as version 1. */
async function currentForm(organizationId) {
  const found = await latest(organizationId);
  if (found) return found;
  try {
    return await HiringForm.create({ organization: organizationId, status: 'published', version: 1, ...defaultDefinition(), publishedAt: new Date(), publishedBy: { name: 'Seemplify default' } });
  } catch (error) {
    if (error.code === 11000) return latest(organizationId);
    throw error;
  }
}

/** Every field id published so far, with its type. */
async function usedTypes(organizationId) {
  await currentForm(organizationId);
  const types = {};
  for (const form of await HiringForm.find({ organization: organizationId, version: { $exists: true } }).sort({ version: 1 }).lean()) {
    for (const item of fieldsOf(form)) types[item.id] = item.type;
  }
  return types;
}

const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

/** What changed, in words, for the history. */
function describeChanges(before, after) {
  const place = (definition) => new Map(definition.sections.flatMap((section, s) => section.fields.map((item, f) => [item.id, { item, at: `${section.id}:${f}`, section, order: s * 1000 + f }])));
  const [old, now] = [place(before), place(after)];
  const lines = [];
  for (const [id, { item, section }] of now) if (!old.has(id)) lines.push(`Added "${item.label}" to ${section.title}`);
  for (const [id, { item }] of old) if (!now.has(id)) lines.push(`Removed "${item.label}"`);
  for (const [id, { item, section }] of now) {
    const previous = old.get(id);
    if (!previous) continue;
    if (previous.item.label !== item.label) lines.push(`Renamed "${previous.item.label}" to "${item.label}"`);
    if (previous.item.required !== item.required) lines.push(`"${item.label}" is now ${item.required ? 'required' : 'optional'}`);
    if (!same(previous.item.options, item.options)) lines.push(`Changed the options of "${item.label}"`);
    if (previous.section.id !== section.id) lines.push(`Moved "${item.label}" to ${section.title}`);
    const rest = ({ label, required, options, ...other }) => other;
    if (!same(rest(previous.item), rest(item))) lines.push(`Changed the help text or rules of "${item.label}"`);
  }
  const order = (map, other) => [...map.keys()].filter((id) => other.has(id));
  if (!same(order(old, now), order(now, old))) lines.push('Changed the order of questions');
  const titles = (definition) => definition.sections.map(({ id, title, description, audience }) => ({ id, title, description, audience }));
  if (!same(titles(before), titles(after))) lines.push('Changed the sections');
  if (!same(before.approvalSteps, after.approvalSteps)) lines.push(`Approval steps are now: ${after.approvalSteps.map((step) => step.name).join(', then ')}`);
  return lines.slice(0, 60);
}

const plain = (form) => normalizeDefinition(form.toObject ? form.toObject() : form);
const record = (organizationId, access, action, extra = {}) => HiringFormEvent.create({ organization: organizationId, action, actor: actorOf(access), ...extra });

async function settings(organizationId) {
  const [published, draft, versions, events] = [
    await currentForm(organizationId),
    ...await Promise.all([
      HiringForm.findOne({ organization: organizationId, status: 'draft' }),
      HiringForm.find({ organization: organizationId, version: { $exists: true } }).select('version status note publishedAt publishedBy').sort({ version: -1 }).lean(),
      HiringFormEvent.find({ organization: organizationId }).sort({ createdAt: -1 }).limit(100).lean()
    ])
  ];
  return { published, draft, versions, events, usedFieldIds: Object.keys(await usedTypes(organizationId)) };
}

async function saveDraft({ organizationId, access, input, revision, action = 'draft_saved' }) {
  const definition = normalizeDefinition(input);
  assertDefinition(definition, { usedTypes: await usedTypes(organizationId) });
  const changed = { ...definition, updatedBy: actorOf(access) };
  const stale = () => refuse(409, 'Someone else changed this draft. Reload the page to see their version.', 'HIRING_FORM_CHANGED');
  let draft;
  if (revision) {
    draft = await HiringForm.findOneAndUpdate({ organization: organizationId, status: 'draft', revision: Number(revision) }, { $set: changed, $inc: { revision: 1 } }, { new: true });
    if (!draft) throw stale();
  } else {
    try { draft = await HiringForm.create({ organization: organizationId, status: 'draft', ...changed }); } catch (error) { throw error.code === 11000 ? stale() : error; }
  }
  await record(organizationId, access, action);
  return draft;
}

async function restoreDefault({ organizationId, access, revision }) {
  return saveDraft({ organizationId, access, input: defaultDefinition(), revision, action: 'default_restored' });
}

async function discardDraft({ organizationId, access }) {
  const removed = await HiringForm.findOneAndDelete({ organization: organizationId, status: 'draft' });
  if (removed) await record(organizationId, access, 'draft_discarded');
}

async function publish({ organizationId, access, revision, note, people }) {
  const draft = await HiringForm.findOne({ organization: organizationId, status: 'draft' });
  if (!draft) throw refuse(409, 'There is no draft to publish.', 'NO_DRAFT');
  if (draft.revision !== Number(revision)) throw refuse(409, 'Someone else changed this draft. Reload the page to see their version.', 'HIRING_FORM_CHANGED');
  const definition = plain(draft);
  assertDefinition(definition, { usedTypes: await usedTypes(organizationId), publishing: true });
  for (const step of definition.approvalSteps) {
    if (step.people.some((id) => !people.has(id))) throw refuse(400, `${step.name}: one of the people named is no longer an employee.`, 'HIRING_FORM_INVALID');
  }
  const before = await currentForm(organizationId);
  let published;
  try {
    published = await HiringForm.findOneAndUpdate(
      { _id: draft._id, status: 'draft', revision: draft.revision },
      { $set: { ...definition, status: 'published', version: before.version + 1, note: String(note || '').trim().slice(0, 500), publishedAt: new Date(), publishedBy: actorOf(access) } },
      { new: true }
    );
  } catch (error) { if (error.code !== 11000) throw error; }
  if (!published) throw refuse(409, 'The form was just published by someone else. Reload the page.', 'HIRING_FORM_CHANGED');
  await HiringForm.updateMany({ organization: organizationId, status: 'published', version: { $lt: published.version } }, { $set: { status: 'replaced' } });
  await record(organizationId, access, 'published', { version: published.version, note: published.note, changes: describeChanges(plain(before), definition) });
  return published;
}

const versionOf = (organizationId, version) => HiringForm.findOne({ organization: organizationId, version: Number(version) || 0 });

module.exports = { currentForm, describeChanges, discardDraft, publish, restoreDefault, saveDraft, settings, versionOf };

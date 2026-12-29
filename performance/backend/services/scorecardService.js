'use strict';

const mongoose = require('mongoose');
const GoalPeriod = require('../models/GoalPeriod');
const { Scorecard, ScorecardTemplate, ScorecardEvent } = require('../models/Scorecard');
const { hasPermission, getUserRole } = require('../middleware/rbac');
const { resolveOrganizationId, getActorId } = require('./tenantPolicy');
const { loadPerformanceDirectory } = require('./performanceDirectoryService');
const { publishDomainEvent } = require('./outboxService');
const rules = require('./scorecardDefinition');

const { scorecardError, text, number } = rules;
const notFound = () => scorecardError('This scorecard does not exist, or you cannot open it.', { status: 404, code: 'SCORECARD_NOT_FOUND' });
const refused = message => scorecardError(message, { status: 403, code: 'SCORECARD_FORBIDDEN' });
const conflict = message => scorecardError(message, { status: 409, code: 'SCORECARD_CONFLICT' });
const RANK = { organization: 0, department: 1, team: 2, individual: 3 };
const plain = value => (typeof value?.toObject === 'function' ? value.toObject() : value);

/**
 * Who is asking, and what they may touch. The people, teams and departments a
 * manager answers for come live from Seemplify Identity, not from the claims in
 * their session, so someone who changes team loses access straight away.
 */
function viewerOf(req) {
  const user = req.session?.user;
  const role = getUserRole(user);
  const may = permission => hasPermission(role, permission, user);
  const viewer = {
    organizationId: resolveOrganizationId(req), userId: getActorId(req), name: user?.name || user?.email || 'Someone',
    viewAll: may('scorecard:view:all') || may('scorecard:manage:all'), manageAll: may('scorecard:manage:all'),
    viewTeam: may('scorecard:view:team') || may('scorecard:manage:team'), manageTeam: may('scorecard:manage:team'),
    viewOwn: may('scorecard:view:own'), updateOwn: may('scorecard:update:own')
  };
  const directory = scope => {
    // A copy of the request, so asking for one's own reports does not change
    // what the rest of the request sees.
    const scoped = Object.create(req, { query: { value: { ...req.query, scope } }, _performanceDirectory: { value: undefined, writable: true } });
    return loadPerformanceDirectory(scoped);
  };
  let reach;
  viewer.reach = () => {
    reach ||= (async () => {
      const found = await directory('managed');
      const organization = (user?.organizations || []).find(item => String(item.id || item._id) === viewer.organizationId) || {};
      const departments = (organization.departmentHeadPermissions || []).map(item => String(item.id));
      return {
        individual: new Set((found?.members || []).filter(item => String(item.userId) !== viewer.userId).map(item => String(item.userId))),
        team: new Set((found?.teams || []).map(item => String(item.id))),
        department: new Set(departments), organization: new Set()
      };
    })();
    return reach;
  };
  let everyone;
  viewer.directory = () => (everyone ||= directory(viewer.manageAll ? 'organization' : 'managed'));
  return viewer;
}

const isOwn = (viewer, card) => card.level === 'individual' && String(card.ownerId) === viewer.userId;
const answersFor = async (viewer, card) => (await viewer.reach())[card.level].has(String(card.ownerId));

async function canView(viewer, card) {
  if (isOwn(viewer, card)) return viewer.viewOwn && card.status !== 'draft';
  return viewer.viewAll || (viewer.viewTeam && await answersFor(viewer, card));
}
// Nobody sets or closes their own scorecard, whatever their role.
async function canManage(viewer, card) {
  if (isOwn(viewer, card)) return false;
  return viewer.manageAll || (viewer.manageTeam && await answersFor(viewer, card));
}

async function load(viewer, id) {
  if (!mongoose.isValidObjectId(id)) throw notFound();
  const card = await Scorecard.findOne({ _id: id, organizationId: viewer.organizationId });
  if (!card || !(await canView(viewer, card))) throw notFound();
  return card;
}
async function loadToManage(viewer, id) {
  const card = await load(viewer, id);
  if (!(await canManage(viewer, card))) throw refused(isOwn(viewer, card) ? 'Your manager or HR sets and closes your scorecard.' : 'You can view this scorecard but not change it.');
  return card;
}

const actorOf = viewer => ({ userId: viewer.userId, name: viewer.name });
const record = (viewer, card, type, { note, details } = {}) => ScorecardEvent.create({
  organizationId: viewer.organizationId, scorecardId: card._id, type, actor: actorOf(viewer), note, details
});

async function tell(card, viewer, { type, title, message, isAction = false }) {
  if (card.level !== 'individual' || String(card.ownerId) === viewer.userId) return;
  try {
    await publishDomainEvent({
      eventId: `${type}:${card._id}:${card.revision}`, eventType: type, organizationId: card.organizationId,
      aggregate: { type: 'scorecard', id: String(card._id) }, actor: { userId: viewer.userId },
      recipients: [{ userId: card.ownerId, name: card.owner?.name, email: card.owner?.email, channels: ['in_app', 'email'] }],
      notification: { category: 'scorecard', title, message, deepLink: `/scorecards/${card._id}`, isAction, action: { kind: 'open', label: 'Open scorecard' }, target: { type: 'scorecard', id: String(card._id) } }
    });
  } catch (error) {
    // The scorecard is saved either way; a failed notice must not undo it.
    console.error('Scorecard notification failed:', error.message);
  }
}

function applyScore(card) {
  const result = rules.scoreScorecard(plain(card));
  Object.assign(card, { score: result.score, coverage: result.coverage, grade: result.grade || undefined });
  card.perspectiveScores = result.perspectives;
  return result;
}

// Saves only if nobody else saved first.
async function saveRevision(card, viewer) {
  const revision = card.revision;
  card.revision = revision + 1;
  card.updatedBy = actorOf(viewer);
  card.$where = { revision };
  try {
    await card.save();
  } catch (error) {
    if (['DocumentNotFoundError', 'VersionError'].includes(error.name)) throw conflict('Someone else changed this scorecard. Reload it and try again.');
    throw error;
  }
}
function expectRevision(card, sent) {
  if (sent !== undefined && Number(sent) !== card.revision) throw conflict('Someone else changed this scorecard. Reload it and try again.');
}

function summary(card) {
  const { _id, level, ownerId, owner, period, periodId, status, score, coverage, grade, perspectiveScores, parentId, updatedAt, template } = card;
  return { id: String(_id), level, ownerId, owner, period: { id: String(periodId), ...period }, status, score, coverage, grade: grade || null, perspectives: perspectiveScores || [], parentId: parentId ? String(parentId) : null, templateName: template?.name, updatedAt };
}

async function describe(viewer, card) {
  const value = plain(card);
  const manage = await canManage(viewer, card);
  const parent = card.parentId ? await Scorecard.findOne({ _id: card.parentId, organizationId: viewer.organizationId }) : null;
  const children = manage || viewer.viewAll ? await Scorecard.find({ organizationId: viewer.organizationId, parentId: card._id }).lean() : [];
  const visibleChildren = [];
  for (const child of children) if (!isOwn(viewer, child) && await canView(viewer, child)) visibleChildren.push(child);
  return {
    ...summary(value), description: value.description, scoring: value.scoring, weightsEditable: value.template?.weightsEditable !== false, feedsAppraisal: value.template?.feedsAppraisal === true,
    revision: value.revision, finalised: value.finalised?.at ? value.finalised : null, perspectiveSetup: value.perspectives, objectives: value.objectives,
    result: rules.scoreScorecard(value), problems: rules.readinessProblems(value),
    parent: parent && await canView(viewer, parent) ? summary(plain(parent)) : null,
    children: visibleChildren.map(child => ({ ...summary(child), supports: child.objectives.filter(row => row.parentObjectiveId).map(row => ({ objectiveId: String(row.parentObjectiveId), title: row.title })) })),
    can: {
      edit: manage && value.status !== 'finalised', activate: manage && value.status === 'draft', remove: manage && value.status === 'draft',
      finalise: manage && value.status === 'active', reopen: viewer.manageAll && manage && value.status === 'finalised',
      cascade: manage && value.level !== 'individual' && value.status !== 'draft',
      record: value.status === 'active' && (manage || (isOwn(viewer, card) && viewer.updateOwn)), rate: value.status === 'active' && manage
    }
  };
}

/* Templates */

async function ensureTemplate(organizationId) {
  const existing = await ScorecardTemplate.findOne({ organizationId, isDefault: true });
  if (existing) return existing;
  try {
    return await ScorecardTemplate.create({ organizationId, isDefault: true, ...rules.defaultTemplate(), createdBy: { name: 'Seemplify' } });
  } catch (error) {
    if (error.code === 11000) return ScorecardTemplate.findOne({ organizationId, isDefault: true });
    throw error;
  }
}
const mustManageAll = viewer => { if (!viewer.manageAll) throw refused('Only HR can change scorecard templates.'); };
async function listTemplates(viewer) {
  if (!viewer.manageTeam && !viewer.manageAll) throw refused('Only HR and managers use scorecard templates.');
  await ensureTemplate(viewer.organizationId);
  return ScorecardTemplate.find({ organizationId: viewer.organizationId, ...(viewer.manageAll ? {} : { status: 'active' }) }).sort({ isDefault: -1, name: 1 }).lean();
}
const templateEvent = (viewer, template, type, details) => ScorecardEvent.create({ organizationId: viewer.organizationId, templateId: template._id, type, actor: actorOf(viewer), details });
async function createTemplate(viewer, body) {
  mustManageAll(viewer);
  const template = await ScorecardTemplate.create({ organizationId: viewer.organizationId, ...rules.normalizeTemplate(body), createdBy: actorOf(viewer) });
  await templateEvent(viewer, template, 'template_created');
  return template;
}
async function updateTemplate(viewer, id, body) {
  mustManageAll(viewer);
  const filter = { _id: mongoose.isValidObjectId(id) ? id : null, organizationId: viewer.organizationId };
  const template = await ScorecardTemplate.findOne(filter).lean();
  if (!template) throw scorecardError('This template does not exist.', { status: 404 });
  const next = body.restoreDefault === true ? { ...rules.defaultTemplate(), name: template.name } : rules.normalizeTemplate(body);
  const status = body.status === 'archived' ? 'archived' : 'active';
  if (status === 'archived' && template.isDefault) throw scorecardError('The starting template stays available. Edit it instead.');
  const saved = await ScorecardTemplate.findOneAndUpdate({ ...filter, version: Number(body.version ?? template.version) }, { $set: { ...next, status, updatedBy: actorOf(viewer) }, $inc: { version: 1 } }, { new: true });
  if (!saved) throw conflict('Someone else changed this template. Reload it and try again.');
  await templateEvent(viewer, saved, body.restoreDefault ? 'template_restored' : status !== template.status ? `template_${status}` : 'template_changed', { version: saved.version });
  return saved;
}

/* Scorecards */

// Ids come from requests: only a real id, as text, goes into a query.
const idOrNull = value => (value && mongoose.isValidObjectId(value) ? String(value) : null);

// Everyone and everything this person may write a scorecard for.
async function listOwners(viewer) {
  if (!viewer.manageAll && !viewer.manageTeam) throw refused('Only HR and managers create scorecards.');
  const directory = await viewer.directory();
  const reach = viewer.manageAll ? null : await viewer.reach();
  const within = (level, id) => !reach || reach[level].has(String(id));
  const teams = (directory?.teams || []).map(team => ({ level: 'team', id: String(team.id), name: team.name, departmentId: team.departmentId || undefined, departmentName: team.departmentName || undefined }));
  const departments = [...new Map(teams.filter(team => team.departmentId).map(team => [String(team.departmentId), { level: 'department', id: String(team.departmentId), name: team.departmentName || 'Department' }])).values()];
  const people = (directory?.members || []).filter(person => String(person.userId) !== viewer.userId).map(person => {
    const team = (person.teams || []).find(item => item.role === 'member') || person.teams?.[0];
    return { level: 'individual', id: String(person.userId), name: person.name, email: person.email, jobTitle: person.jobTitle || undefined,
      teamId: team?.id, teamName: team?.name, departmentId: person.departmentId || team?.departmentId || undefined,
      departmentName: departments.find(item => item.id === String(person.departmentId || team?.departmentId))?.name };
  });
  return [
    ...(viewer.manageAll ? [{ level: 'organization', id: viewer.organizationId, name: viewer.organizationName || 'The organization' }] : []),
    ...departments.filter(item => within('department', item.id)), ...teams.filter(item => within('team', item.id)), ...people.filter(item => within('individual', item.id))
  ];
}
async function findOwner(viewer, level, id) {
  if (level === 'individual' && String(id) === viewer.userId) throw refused('Your manager or HR sets your own scorecard.');
  const owner = (await listOwners(viewer)).find(item => item.level === level && item.id === String(id));
  if (!owner) throw refused('You can only create scorecards for people and teams you manage.');
  return owner;
}
async function findPeriod(viewer, id) {
  const periodId = idOrNull(id);
  const period = periodId ? await GoalPeriod.findOne({ _id: periodId, organizationId: viewer.organizationId }).lean() : null;
  if (!period) throw scorecardError('Choose a performance period.');
  if (['closed', 'archived'].includes(period.status)) throw scorecardError(`${period.name} is closed. Choose another period.`);
  return period;
}

function blankCard(viewer, owner, period, template) {
  const { id, level, name, ...details } = owner;
  return {
    organizationId: viewer.organizationId, level, ownerId: id, owner: { name, ...details }, periodId: period._id,
    period: { name: period.name, startDate: period.startDate, endDate: period.endDate }, template, createdBy: actorOf(viewer), objectives: []
  };
}
async function insert(card) {
  try { return await Scorecard.create(card); } catch (error) {
    if (error.code === 11000) throw conflict(`${card.owner.name} already has a scorecard for ${card.period.name}.`);
    throw error;
  }
}

async function create(viewer, body) {
  const owner = await findOwner(viewer, body.level, body.ownerId);
  const period = await findPeriod(viewer, body.periodId);
  const template = body.templateId
    ? await ScorecardTemplate.findOne({ _id: idOrNull(body.templateId), organizationId: viewer.organizationId, status: 'active' }).lean()
    : plain(await ensureTemplate(viewer.organizationId));
  if (!template) throw scorecardError('Choose a scorecard template.');
  const starters = body.useStarters === false ? [] : template.starters;
  const objectives = template.perspectives.flatMap(perspective => {
    const inside = starters.filter(row => row.perspectiveKey === perspective.key);
    const shares = rules.spreadWeights(inside.map(() => 1));
    return inside.map((row, index) => {
      const weights = rules.spreadWeights(row.measures.map(() => 1));
      return { perspectiveKey: row.perspectiveKey, title: row.title, weight: shares[index], measures: row.measures.map((measure, at) => ({ ...measure, weight: weights[at] })) };
    });
  });
  const card = await insert({
    ...blankCard(viewer, owner, period, { templateId: template._id, name: template.name, version: template.version, weightsEditable: template.weightsEditable, feedsAppraisal: template.feedsAppraisal }),
    perspectives: template.perspectives, scoring: template.scoring, objectives
  });
  await record(viewer, card, 'created', { details: { template: template.name, templateVersion: template.version } });
  return card;
}

async function edit(viewer, id, body) {
  const card = await loadToManage(viewer, id);
  if (card.status === 'finalised') throw conflict('This scorecard is final. HR can reopen it.');
  expectRevision(card, body.revision);
  const reason = text(body.reason, 500);
  if (card.status === 'active' && !reason) throw scorecardError('Say why this scorecard is changing after it started.');
  const before = plain(card);
  const next = rules.normalizeStructure(body, { ...before, weightsEditable: card.template?.weightsEditable });
  if (card.status === 'active') {
    const problems = rules.readinessProblems(next);
    if (problems.length) throw scorecardError(problems[0], { errors: problems });
  }
  card.perspectives = next.perspectives;
  card.objectives = next.objectives;
  applyScore(card);
  await saveRevision(card, viewer);
  await record(viewer, card, 'changed', { note: reason || undefined, details: { changes: changesBetween(before, plain(card)) } });
  if (card.status === 'active') await tell(card, viewer, { type: 'scorecard.changed', title: 'Your scorecard changed', message: 'Your objectives or targets were updated. Open your scorecard to see the changes.' });
  return card;
}

function changesBetween(before, after) {
  const changes = [];
  const weights = new Map(before.perspectives.map(row => [row.key, row.weight]));
  for (const row of after.perspectives) if (weights.get(row.key) !== row.weight) changes.push(`${row.name}: weight ${weights.get(row.key)} to ${row.weight}`);
  const old = new Map(before.objectives.map(row => [String(row._id), row]));
  for (const row of after.objectives) {
    const was = old.get(String(row._id));
    old.delete(String(row._id));
    if (!was) { changes.push(`Added objective "${row.title}"`); continue; }
    if (was.title !== row.title) changes.push(`Renamed "${was.title}" to "${row.title}"`);
    if (was.weight !== row.weight) changes.push(`"${row.title}": weight ${was.weight} to ${row.weight}`);
    const oldMeasures = new Map(was.measures.map(item => [String(item._id), item]));
    for (const item of row.measures) {
      const wasMeasure = oldMeasures.get(String(item._id));
      oldMeasures.delete(String(item._id));
      if (!wasMeasure) { changes.push(`Added measure "${item.name}"`); continue; }
      for (const field of ['name', 'baseline', 'target', 'weight', 'direction', 'method', 'unitType']) {
        if ((wasMeasure[field] ?? null) !== (item[field] ?? null)) changes.push(`"${item.name}": ${field} ${wasMeasure[field] ?? 'not set'} to ${item[field] ?? 'not set'}`);
      }
    }
    for (const gone of oldMeasures.values()) changes.push(`Removed measure "${gone.name}"`);
  }
  for (const gone of old.values()) changes.push(`Removed objective "${gone.title}"`);
  return changes.slice(0, 100);
}

async function activate(viewer, id, body) {
  const card = await loadToManage(viewer, id);
  if (card.status !== 'draft') throw conflict('This scorecard has already started.');
  expectRevision(card, body.revision);
  const problems = rules.readinessProblems(plain(card));
  if (problems.length) throw scorecardError(problems[0], { errors: problems });
  card.status = 'active';
  card.activatedAt = new Date();
  applyScore(card);
  await saveRevision(card, viewer);
  await record(viewer, card, 'started');
  await tell(card, viewer, { type: 'scorecard.started', title: 'Your scorecard is ready', message: `Your objectives for ${card.period.name} are set. Open your scorecard to see them and record progress.`, isAction: true });
  return card;
}

async function recordProgress(viewer, id, body) {
  const card = await load(viewer, id);
  const manage = await canManage(viewer, card);
  if (!manage && !(isOwn(viewer, card) && viewer.updateOwn)) throw refused('You cannot record progress on this scorecard.');
  if (card.status !== 'active') throw conflict(card.status === 'draft' ? 'Start the scorecard before recording progress.' : 'This scorecard is final.');
  const updates = Array.isArray(body.updates) ? body.updates : [];
  if (!updates.length || updates.length > 200) throw scorecardError('Enter at least one result.');
  const measures = new Map(card.objectives.flatMap(row => row.measures.map(measure => [String(measure._id), measure])));
  const changes = [];
  for (const update of updates) {
    const measure = measures.get(String(update?.measureId || ''));
    if (!measure) throw scorecardError('One of these measures is no longer on the scorecard. Reload it and try again.', { status: 409 });
    if (measure.unitType === 'rating' && !manage) throw refused(`"${measure.name}" is rated by the manager.`);
    const from = measure.actual;
    if (update.notApplicable !== undefined) {
      if (!manage) throw refused('Only a manager can leave a measure out.');
      const reason = text(update.notApplicable, 300);
      measure.notApplicable = reason ? { reason, by: actorOf(viewer), at: new Date() } : undefined;
      changes.push({ measure: measure.name, ...(reason ? { leftOut: reason } : { countedAgain: true }) });
    }
    if (update.actual !== undefined) {
      const clearing = update.actual === null || update.actual === '';
      const actual = clearing ? null : number(update.actual);
      if (!clearing && actual === null) throw scorecardError(`"${measure.name}" needs a number.`);
      if (measure.unitType === 'yes_no' && ![0, 1, null].includes(actual)) throw scorecardError(`"${measure.name}" is either yes or no.`);
      const { min, max } = card.scoring.scale;
      if (measure.unitType === 'rating' && actual !== null && (actual < min || actual > max)) throw scorecardError(`"${measure.name}" is rated from ${min} to ${max}.`);
      if (actual === from) continue;
      measure.actual = actual;
      measure.updatedAt = new Date();
      measure.updatedBy = actorOf(viewer);
      changes.push({ measure: measure.name, from, to: actual });
    }
  }
  if (!changes.length) return card;
  applyScore(card);
  await saveRevision(card, viewer);
  await record(viewer, card, 'progress', { note: text(body.note, 1000) || undefined, details: { changes, score: card.score, coverage: card.coverage } });
  return card;
}

async function finalise(viewer, id, body) {
  const card = await loadToManage(viewer, id);
  if (card.status !== 'active') throw conflict(card.status === 'draft' ? 'Start the scorecard first.' : 'This scorecard is already final.');
  expectRevision(card, body.revision);
  const result = applyScore(card);
  const names = new Map(card.objectives.flatMap(row => row.measures.map(measure => [String(measure._id), measure.name])));
  const waiting = result.objectives.flatMap(row => row.measures).filter(measure => measure.state === 'waiting' && measure.weight > 0);
  if (waiting.length) throw scorecardError(`Record a result or leave out: ${waiting.map(measure => names.get(measure.id)).slice(0, 5).join(', ')}.`, { errors: waiting.map(measure => `"${names.get(measure.id)}" has no result.`) });
  if (card.score === null) throw scorecardError('There is nothing to score. Every measure is left out.');
  card.status = 'finalised';
  card.finalised = { by: actorOf(viewer), at: new Date(), comment: text(body.comment, 2000) || undefined };
  await saveRevision(card, viewer);
  await record(viewer, card, 'finalised', { note: card.finalised.comment, details: { score: card.score, grade: card.grade } });
  await tell(card, viewer, { type: 'scorecard.finalised', title: 'Your scorecard result is ready', message: `Your scorecard for ${card.period.name} is final. Open it to see your result.` });
  return card;
}

async function reopen(viewer, id, body) {
  const card = await loadToManage(viewer, id);
  if (!viewer.manageAll) throw refused('Only HR can reopen a final scorecard.');
  if (card.status !== 'finalised') throw conflict('This scorecard is not final.');
  const reason = text(body.reason, 500);
  if (!reason) throw scorecardError('Say why the scorecard is being reopened.');
  const details = { score: card.score, grade: card.grade };
  card.status = 'active';
  card.finalised = undefined;
  await saveRevision(card, viewer);
  await record(viewer, card, 'reopened', { note: reason, details });
  return card;
}

async function removeDraft(viewer, id) {
  const card = await loadToManage(viewer, id);
  if (card.status !== 'draft') throw conflict('Only a scorecard that has not started can be deleted.');
  const { deletedCount } = await Scorecard.deleteOne({ _id: card._id, organizationId: viewer.organizationId, status: 'draft', revision: card.revision });
  if (!deletedCount) throw conflict('This scorecard changed. Reload it and try again.');
  await record(viewer, card, 'deleted', { details: { owner: card.owner.name, period: card.period.name } });
}

/* Cascading */

// Scorecards above someone's own area that they may build on. A manager who
// cannot open one still sees what it aims for, but none of its numbers.
async function parentsFor(viewer, requestedPeriod) {
  if (!viewer.manageAll && !viewer.manageTeam) throw refused('Only HR and managers cascade objectives.');
  const periodId = idOrNull(requestedPeriod);
  if (!periodId) return [];
  const cards = await Scorecard.find({ organizationId: viewer.organizationId, periodId, level: { $ne: 'individual' }, status: { $ne: 'draft' } }).lean();
  return cards.sort((a, b) => RANK[a.level] - RANK[b.level]).map(card => ({
    id: String(card._id), level: card.level, name: card.owner.name,
    perspectives: card.perspectives.map(({ key, name }) => ({ key, name })), objectives: card.objectives.map(row => ({ id: String(row._id), title: row.title, perspectiveKey: row.perspectiveKey }))
  }));
}

async function cascade(viewer, id, body) {
  if (!viewer.manageAll && !viewer.manageTeam) throw refused('Only HR and managers cascade objectives.');
  const parent = mongoose.isValidObjectId(id) ? await Scorecard.findOne({ _id: id, organizationId: viewer.organizationId, status: { $ne: 'draft' }, level: { $ne: 'individual' } }).lean() : null;
  if (!parent) throw notFound();
  const chosen = new Set((Array.isArray(body.objectiveIds) ? body.objectiveIds : []).map(String));
  const objectives = parent.objectives.filter(row => chosen.has(String(row._id)));
  if (!objectives.length) throw scorecardError('Choose at least one objective to pass down.');
  const targets = [...new Map((Array.isArray(body.targets) ? body.targets : []).map(row => [`${row?.level}:${row?.ownerId}`, row])).values()];
  if (!targets.length || targets.length > 200) throw scorecardError('Choose who the objectives go to.');
  if (targets.some(row => !(RANK[row.level] > RANK[parent.level]))) throw scorecardError('Objectives can only be passed down, not up or across.');
  const owners = await listOwners(viewer);
  const resolved = targets.map(row => {
    const owner = owners.find(item => item.level === row.level && item.id === String(row.ownerId));
    if (!owner) throw refused('You can only pass objectives to people and teams you manage.');
    return owner;
  });
  const period = await findPeriod(viewer, parent.periodId);
  const seesNumbers = await canView(viewer, parent);
  const copied = parent.perspectives.flatMap(perspective => {
    const inside = objectives.filter(row => row.perspectiveKey === perspective.key);
    const shares = rules.spreadWeights(inside.map(row => row.weight));
    return inside.map((row, index) => ({
      perspectiveKey: row.perspectiveKey, title: row.title, description: row.description, weight: shares[index], parentObjectiveId: row._id, parentTitle: row.title,
      measures: row.measures.map(({ name, description, unitType, unit, direction, method, baseline, target, weight }) => ({
        name, description, unitType, unit, direction, method, weight, baseline: seesNumbers ? baseline : null, target: seesNumbers || unitType === 'yes_no' ? target : null
      }))
    }));
  });
  const created = [];
  const skipped = [];
  for (const owner of resolved) {
    try {
      const card = await insert({ ...blankCard(viewer, owner, period, parent.template), perspectives: parent.perspectives, scoring: parent.scoring, parentId: parent._id, objectives: copied });
      await record(viewer, card, 'cascaded', { details: { from: parent.owner.name, objectives: objectives.map(row => row.title) } });
      created.push({ id: String(card._id), name: owner.name });
    } catch (error) {
      if (error.code !== 'SCORECARD_CONFLICT') throw error;
      skipped.push({ name: owner.name, reason: error.message });
    }
  }
  return { created, skipped };
}

/* Lists and the consolidated report */

async function scopeFilter(viewer, view) {
  const base = { organizationId: viewer.organizationId };
  if (view === 'mine') {
    if (!viewer.viewOwn) throw refused('You cannot view scorecards.');
    return { ...base, level: 'individual', ownerId: viewer.userId, status: { $ne: 'draft' } };
  }
  if (view === 'organization' && viewer.viewAll) return { ...base, $nor: [{ level: 'individual', ownerId: viewer.userId, status: 'draft' }] };
  if (!viewer.viewTeam) throw refused('You can only view your own scorecard.');
  const reach = await viewer.reach();
  return { ...base, $or: ['individual', 'team', 'department'].map(level => ({ level, ownerId: { $in: [...reach[level]] } })) };
}
async function list(viewer, { view = 'mine', periodId, level, status } = {}) {
  const filter = await scopeFilter(viewer, view);
  const period = idOrNull(periodId);
  if (period) filter.periodId = period;
  if (view !== 'mine' && rules.LEVELS.includes(level)) filter.level = String(level);
  if (view !== 'mine' && ['draft', 'active', 'finalised'].includes(status)) filter.status = String(status);
  const cards = await Scorecard.find(filter).select('-objectives -scoring').sort({ 'period.startDate': -1, 'owner.name': 1 }).limit(2000).lean();
  return cards.sort((a, b) => RANK[a.level] - RANK[b.level]).map(summary);
}

const mean = values => (values.length ? Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 100) / 100 : null);
async function report(viewer, { periodId, departmentId, teamId } = {}) {
  const period = idOrNull(periodId);
  if (!period) throw scorecardError('Choose a performance period.');
  const filter = await scopeFilter(viewer, viewer.viewAll ? 'organization' : 'team');
  const cards = (await Scorecard.find({ ...filter, periodId: period }).select('-objectives').sort({ 'owner.name': 1 }).lean());
  const people = cards.filter(card => card.level === 'individual' && card.status !== 'draft'
    && (!departmentId || card.owner.departmentId === departmentId) && (!teamId || card.owner.teamId === teamId));
  const scored = people.filter(card => card.score !== null);
  const average = rows => ({ people: rows.length, scored: rows.filter(row => row.score !== null).length, average: mean(rows.filter(row => row.score !== null).map(row => row.score)) });
  const perspectives = new Map();
  for (const card of scored) for (const row of card.perspectiveScores || []) {
    if (row.score === null || row.score === undefined) continue;
    if (!perspectives.has(row.key)) perspectives.set(row.key, { key: row.key, name: row.name, scores: [] });
    perspectives.get(row.key).scores.push(row.score);
  }
  const groups = (idField, nameField, none) => [...people.reduce((map, card) => {
    const key = card.owner[idField] || '';
    if (!map.has(key)) map.set(key, { id: key, name: card.owner[nameField] || none, rows: [] });
    map.get(key).rows.push(card);
    return map;
  }, new Map()).values()].map(({ rows, ...group }) => ({ ...group, ...average(rows) })).sort((a, b) => a.name.localeCompare(b.name));
  const grades = [...scored.reduce((map, card) => map.set(card.grade || 'No grade', (map.get(card.grade || 'No grade') || 0) + 1), new Map())];
  const order = scored[0]?.scoring?.grades?.map(row => row.label) || [];
  return {
    scope: viewer.viewAll ? 'organization' : 'team', ...average(people),
    status: { draft: cards.filter(card => card.level === 'individual' && card.status === 'draft').length, active: people.filter(card => card.status === 'active').length, finalised: people.filter(card => card.status === 'finalised').length },
    perspectives: [...perspectives.values()].map(({ scores, ...row }) => ({ ...row, average: mean(scores), scorecards: scores.length })),
    departments: groups('departmentId', 'departmentName', 'No department'), teams: groups('teamId', 'teamName', 'No team'),
    grades: grades.map(([label, count]) => ({ label, count })).sort((a, b) => order.indexOf(a.label) - order.indexOf(b.label)),
    shared: cards.filter(card => card.level !== 'individual' && card.status !== 'draft').sort((a, b) => RANK[a.level] - RANK[b.level]).map(summary),
    rows: people.map(summary)
  };
}

// A cell that starts with one of these is run as a formula by spreadsheets.
const cell = value => { const content = String(value ?? ''); return `"${(typeof value === 'string' && /^[=+\-@\t\r]/.test(content) ? `'${content}` : content).replaceAll('"', '""')}"`; };
function reportCsv({ perspectives, rows }) {
  const head = ['Name', 'Email', 'Job title', 'Department', 'Team', 'Status', 'Score', 'Grade', 'Measured %', ...perspectives.map(row => row.name)];
  return `\uFEFF${[head, ...rows.map(row => [row.owner.name, row.owner.email, row.owner.jobTitle, row.owner.departmentName, row.owner.teamName, row.status, row.score, row.grade, row.coverage,
    ...perspectives.map(item => row.perspectives.find(entry => entry.key === item.key)?.score)])].map(line => line.map(cell).join(',')).join('\r\n')}`;
}

async function history(viewer, id) {
  const card = await load(viewer, id);
  return ScorecardEvent.find({ organizationId: viewer.organizationId, scorecardId: card._id }).sort({ at: -1 }).limit(200).select('type actor.name note details at').lean();
}

/**
 * The scorecard behind a person's appraisal, or null when none applies. A final
 * scorecard is used before one still running, and the latest period first.
 */
// Only a final scorecard counts: closing one already requires a result for every
// weighted measure. `pending` names a newer one that is still open, so a reviewer
// can be told that it is not counted yet.
async function appraisalEvidence({ organizationId, employeeId, periodStart, periodEnd }) {
  const cards = await Scorecard.find({
    organizationId: String(organizationId), level: 'individual', ownerId: String(employeeId), 'template.feedsAppraisal': true,
    'period.startDate': { $lte: periodEnd }, 'period.endDate': { $gte: periodStart }
  }).sort({ 'period.endDate': -1, _id: -1 }).lean();
  const card = cards.find(item => item.status === 'finalised' && item.score !== null);
  const newest = cards[0];
  return {
    pending: newest && newest !== card && newest.status !== 'finalised' ? newest.period.name : null,
    used: card ? { id: String(card._id), revision: card.revision, status: card.status, period: card.period.name, score: card.score, coverage: card.coverage, grade: card.grade || null,
      perspectives: (card.perspectiveScores || []).map(({ key, name, weight, score }) => ({ key, name, weight, score })) } : null
  };
}

module.exports = {
  activate, appraisalEvidence, cascade, create, createTemplate, describe, edit, finalise, history, list, listOwners, listTemplates,
  load, parentsFor, recordProgress, removeDraft, reopen, report, reportCsv, updateTemplate, viewerOf
};

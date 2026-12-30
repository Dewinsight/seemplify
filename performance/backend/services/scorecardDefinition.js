'use strict';

/**
 * Balanced scorecard rules (IMP-09). Pure functions: no database, no request.
 *
 * A template describes how an organization measures performance: which
 * perspectives it uses, what each is worth and how results turn into scores.
 * A scorecard copies its template when it is created, so changing a template
 * never changes a scorecard that already exists.
 *
 * Weights work the same way at every step and must total 100:
 *   measures inside an objective, objectives inside a perspective, and
 *   perspectives inside the scorecard.
 */

const LEVELS = Object.freeze(['organization', 'department', 'team', 'individual']);
const UNIT_TYPES = Object.freeze(['number', 'percent', 'currency', 'yes_no', 'rating']);
const DIRECTIONS = Object.freeze(['higher', 'lower']);
// linear: how far from the starting point to the target
// target: all or nothing
// bands:  the template's steps turn attainment into a score
// rating: a manager's judgement on the template's scale
const METHODS = Object.freeze(['linear', 'target', 'bands', 'rating']);
const LIMITS = Object.freeze({ perspectives: 8, objectives: 40, measures: 10, name: 160, description: 1000, bands: 10 });

function scorecardError(message, { status = 422, code = 'SCORECARD_INVALID', errors } = {}) {
  return Object.assign(new Error(message), { status, code, ...(errors ? { errors } : {}) });
}

const text = (value, max = LIMITS.name) => String(value ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').trim().slice(0, max);
const isBlank = value => value === undefined || value === null || value === '';
function number(value) {
  if (isBlank(value) || typeof value === 'object') return null;
  const parsed = typeof value === 'boolean' ? Number(value) : Number(value);
  return Number.isFinite(parsed) && Math.abs(parsed) <= 1e15 ? parsed : null;
}
const round = value => (value === null ? null : Math.round((value + Number.EPSILON) * 100) / 100);
const totals100 = weights => Math.abs(weights.reduce((sum, weight) => sum + weight, 0) - 100) < 0.05;
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

/** The starting template. An organization changes any of it. */
function defaultTemplate() {
  return {
    name: 'Balanced scorecard',
    description: 'Four views of performance, equally weighted to begin with.',
    perspectives: [
      { key: 'financial', name: 'Financial', description: 'Revenue, cost and value for the owners', weight: 25 },
      { key: 'customer', name: 'Customer', description: 'What customers experience and say', weight: 25 },
      { key: 'internal_process', name: 'Internal Business Processes', description: 'How well the work itself runs', weight: 25 },
      { key: 'learning_growth', name: 'Learning and Growth', description: 'Skills, tools and the way people work', weight: 25 }
    ],
    weightsEditable: true,
    feedsAppraisal: false,
    scoring: {
      cap: 100,
      scale: { min: 1, max: 5 },
      bands: [{ from: 100, score: 100 }, { from: 90, score: 80 }, { from: 75, score: 60 }, { from: 50, score: 40 }],
      grades: [
        { from: 90, label: 'Outstanding' }, { from: 75, label: 'Exceeds expectations' }, { from: 60, label: 'Meets expectations' },
        { from: 40, label: 'Needs improvement' }, { from: 0, label: 'Below expectations' }
      ]
    },
    starters: [
      { perspectiveKey: 'financial', title: 'Grow revenue', measures: [{ name: 'Revenue against plan', unitType: 'percent', direction: 'higher', method: 'linear', target: 100 }] },
      { perspectiveKey: 'customer', title: 'Raise customer satisfaction', measures: [{ name: 'Satisfaction score', unitType: 'percent', direction: 'higher', method: 'linear' }] },
      { perspectiveKey: 'internal_process', title: 'Deliver on time', measures: [{ name: 'Work delivered on time', unitType: 'percent', direction: 'higher', method: 'linear' }] },
      { perspectiveKey: 'learning_growth', title: 'Build skills', measures: [{ name: 'Planned training completed', unitType: 'percent', direction: 'higher', method: 'linear', target: 100 }] }
    ]
  };
}

function uniqueKey(name, taken) {
  const base = text(name).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'perspective';
  let key = base;
  for (let count = 2; taken.has(key); count += 1) key = `${base}_${count}`;
  return key;
}

function steps(list, limit, build) {
  return (Array.isArray(list) ? list : []).slice(0, limit).map(build).sort((a, b) => b.from - a.from);
}

/** Checks and tidies a template. Throws with every problem at once. */
function normalizeTemplate(input = {}) {
  const errors = [];
  const name = text(input.name);
  if (!name) errors.push('Name the template.');

  const perspectives = [];
  const taken = new Set();
  const rows = Array.isArray(input.perspectives) ? input.perspectives : [];
  if (rows.length < 1 || rows.length > LIMITS.perspectives) errors.push(`Use between 1 and ${LIMITS.perspectives} perspectives.`);
  for (const row of rows.slice(0, LIMITS.perspectives)) {
    const rowName = text(row?.name);
    const weight = number(row?.weight);
    if (!rowName) { errors.push('Every perspective needs a name.'); continue; }
    if (perspectives.some(item => item.name.toLowerCase() === rowName.toLowerCase())) errors.push(`"${rowName}" is listed twice.`);
    if (weight === null || weight < 0 || weight > 100) errors.push(`${rowName}: the weight must be from 0 to 100.`);
    const given = /^[a-z0-9_]{1,48}$/.test(row?.key || '') && !taken.has(row.key) ? row.key : uniqueKey(rowName, taken);
    taken.add(given);
    perspectives.push({ key: given, name: rowName, description: text(row.description, LIMITS.description), weight: weight ?? 0 });
  }
  if (perspectives.length && !totals100(perspectives.map(item => item.weight))) errors.push('Perspective weights must total 100.');

  const scoring = input.scoring || {};
  const cap = number(scoring.cap) ?? 100;
  if (cap < 100 || cap > 200) errors.push('The most a measure can score must be from 100 to 200.');
  const min = number(scoring.scale?.min) ?? 1;
  const max = number(scoring.scale?.max) ?? 5;
  if (min < 0 || max > 100 || max <= min) errors.push('The rating scale must run from a lower number to a higher one.');
  const bands = steps(scoring.bands, LIMITS.bands, row => ({ from: number(row?.from) ?? NaN, score: number(row?.score) ?? NaN }));
  if (bands.some(row => !(row.from >= 0 && row.from <= 1000 && row.score >= 0 && row.score <= cap))) errors.push('Each scoring step needs an attainment and a score.');
  const grades = steps(scoring.grades, LIMITS.bands, row => ({ from: number(row?.from) ?? NaN, label: text(row?.label, 60) }));
  if (grades.some(row => !(row.from >= 0 && row.from <= cap) || !row.label)) errors.push('Each grade needs a starting score and a name.');
  if (grades.length && !grades.some(row => row.from === 0)) errors.push('One grade must start from 0, so every score has a grade.');
  for (const [list, what] of [[bands, 'scoring steps'], [grades, 'grades']]) {
    if (new Set(list.map(row => row.from)).size !== list.length) errors.push(`Two ${what} start from the same number.`);
  }

  const keys = new Set(perspectives.map(item => item.key));
  const starters = (Array.isArray(input.starters) ? input.starters : []).slice(0, LIMITS.objectives)
    .filter(row => keys.has(row?.perspectiveKey) && text(row?.title))
    .map(row => ({
      perspectiveKey: row.perspectiveKey,
      title: text(row.title),
      measures: (Array.isArray(row.measures) ? row.measures : []).slice(0, LIMITS.measures).filter(item => text(item?.name)).map(item => normalizeMeasure(item, errors, text(row.title)))
        .map(({ weight, ...item }) => item)
    }));

  if (errors.length) throw scorecardError(errors[0], { errors: [...new Set(errors)] });
  return {
    name, description: text(input.description, LIMITS.description), perspectives,
    weightsEditable: input.weightsEditable !== false, feedsAppraisal: input.feedsAppraisal === true,
    scoring: { cap, scale: { min, max }, bands, grades }, starters
  };
}

function normalizeMeasure(row, errors, where) {
  const name = text(row?.name);
  const unitType = UNIT_TYPES.includes(row?.unitType) ? row.unitType : 'number';
  const method = unitType === 'rating' ? 'rating' : unitType === 'yes_no' ? 'target' : METHODS.includes(row?.method) && row.method !== 'rating' ? row.method : 'linear';
  const weight = isBlank(row?.weight) ? 0 : number(row.weight);
  if (weight === null || weight < 0 || weight > 100) errors.push(`${where}: "${name}" needs a weight from 0 to 100.`);
  for (const field of ['baseline', 'target']) {
    if (!isBlank(row?.[field]) && number(row[field]) === null) errors.push(`${where}: the ${field === 'baseline' ? 'starting point' : 'target'} for "${name}" must be a number.`);
  }
  return {
    name, description: text(row?.description, LIMITS.description), unitType, unit: text(row?.unit, 20), method,
    direction: unitType === 'yes_no' || unitType === 'rating' ? 'higher' : DIRECTIONS.includes(row?.direction) ? row.direction : 'higher',
    baseline: ['yes_no', 'rating'].includes(unitType) ? null : number(row?.baseline),
    target: unitType === 'yes_no' ? 1 : unitType === 'rating' ? null : number(row?.target),
    weight: weight ?? 0
  };
}

/**
 * Checks and tidies the structure someone sends for a scorecard. Ids are kept
 * only when they are already on the scorecard, and results are never taken from
 * here: `current` supplies them, so editing a target cannot rewrite progress.
 */
function normalizeStructure(input = {}, current = {}) {
  const errors = [];
  const currentPerspectives = current.perspectives || [];
  const changedWeights = new Map((Array.isArray(input.perspectives) ? input.perspectives : []).map(row => [row?.key, number(row?.weight)]));
  const perspectives = currentPerspectives.map(row => {
    const weight = current.weightsEditable !== false && changedWeights.has(row.key) ? changedWeights.get(row.key) : row.weight;
    if (weight === null || weight < 0 || weight > 100) errors.push(`${row.name}: the weight must be from 0 to 100.`);
    return { ...row, weight: weight ?? 0 };
  });

  const keys = new Set(perspectives.map(row => row.key));
  const existing = new Map((current.objectives || []).map(row => [String(row._id), row]));
  // Leaving the list out changes nothing. Clearing it takes an empty list.
  const rows = Array.isArray(input.objectives) ? input.objectives : current.objectives || [];
  if (rows.length > LIMITS.objectives) errors.push(`A scorecard can hold ${LIMITS.objectives} objectives.`);
  const objectives = rows.slice(0, LIMITS.objectives).map((row, index) => {
    const title = text(row?.title);
    const label = title || `Objective ${index + 1}`;
    if (!title) errors.push('Every objective needs a title.');
    if (!keys.has(row?.perspectiveKey)) errors.push(`${label}: choose a perspective.`);
    const weight = isBlank(row?.weight) ? 0 : number(row.weight);
    if (weight === null || weight < 0 || weight > 100) errors.push(`${label}: the weight must be from 0 to 100.`);
    const before = existing.get(String(row?._id || ''));
    const measuresBefore = new Map((before?.measures || []).map(item => [String(item._id), item]));
    const list = Array.isArray(row?.measures) ? row.measures : [];
    if (list.length > LIMITS.measures) errors.push(`${label}: an objective can hold ${LIMITS.measures} measures.`);
    const measures = list.slice(0, LIMITS.measures).map(item => {
      const measure = normalizeMeasure(item, errors, label);
      if (!measure.name) errors.push(`${label}: every measure needs a name.`);
      const old = measuresBefore.get(String(item?._id || ''));
      if (!old) return measure;
      // A result only still means something if it is counted in the same unit.
      const sameUnit = old.unitType === measure.unitType;
      return { _id: old._id, ...measure, ...(sameUnit ? { actual: old.actual, updatedAt: old.updatedAt, updatedBy: old.updatedBy, notApplicable: old.notApplicable } : {}) };
    });
    return {
      ...(before ? { _id: before._id, parentObjectiveId: before.parentObjectiveId, parentTitle: before.parentTitle } : {}),
      perspectiveKey: row?.perspectiveKey, title, description: text(row?.description, LIMITS.description), weight: weight ?? 0, measures
    };
  });
  if (errors.length) throw scorecardError(errors[0], { errors: [...new Set(errors)] });
  return { perspectives, objectives };
}

/** What still stops a scorecard from starting. Empty when it is ready. */
function readinessProblems({ perspectives = [], objectives = [] }) {
  const problems = [];
  if (!totals100(perspectives.map(row => row.weight))) problems.push('Perspective weights must total 100.');
  for (const perspective of perspectives) {
    const inside = objectives.filter(row => row.perspectiveKey === perspective.key);
    if (perspective.weight > 0 && !inside.length) problems.push(`${perspective.name} is worth ${perspective.weight}% but has no objectives.`);
    if (perspective.weight === 0 && inside.length) problems.push(`${perspective.name} has objectives but is worth 0%.`);
    if (inside.length && !totals100(inside.map(row => row.weight))) problems.push(`Objective weights in ${perspective.name} must total 100.`);
  }
  for (const objective of objectives) {
    if (!objective.measures.length) { problems.push(`"${objective.title}" needs at least one measure.`); continue; }
    if (!totals100(objective.measures.map(row => row.weight))) problems.push(`Measure weights in "${objective.title}" must total 100.`);
    for (const measure of objective.measures) {
      if (measure.unitType === 'rating' || measure.unitType === 'yes_no') continue;
      if (number(measure.target) === null) problems.push(`"${measure.name}" needs a target.`);
      else if (number(measure.baseline) !== null) {
        const gap = measure.target - measure.baseline;
        if (gap === 0 || (gap > 0) !== (measure.direction === 'higher')) problems.push(`"${measure.name}" starts at ${measure.baseline} and aims for ${measure.target}, which does not match "${measure.direction} is better".`);
      }
    }
  }
  return problems;
}

function attainmentOf(measure) {
  const actual = number(measure.actual);
  const target = number(measure.target);
  const baseline = number(measure.baseline);
  if (actual === null || target === null) return null;
  if (baseline !== null && baseline !== target) return ((actual - baseline) / (target - baseline)) * 100;
  if (measure.direction === 'lower') {
    if (actual <= target) return actual > 0 && target > 0 ? (target / actual) * 100 : Infinity;
    return target > 0 ? (target / actual) * 100 : 0;
  }
  if (target > 0) return (actual / target) * 100;
  return actual >= target ? 100 : 0;
}

function scoreMeasure(measure, scoring) {
  if (measure.notApplicable?.reason) return { state: 'excluded', score: null };
  const actual = number(measure.actual);
  if (actual === null) return { state: 'waiting', score: null };
  const cap = scoring?.cap ?? 100;
  if (measure.unitType === 'rating' || measure.method === 'rating') {
    const { min = 1, max = 5 } = scoring?.scale || {};
    return { state: 'scored', score: clamp(((actual - min) / (max - min)) * 100, 0, 100) };
  }
  const attainment = attainmentOf(measure);
  if (attainment === null) return { state: 'waiting', score: null };
  if (measure.method === 'target') return { state: 'scored', score: attainment >= 100 - 1e-9 ? 100 : 0 };
  if (measure.method === 'bands') {
    const band = [...(scoring?.bands || [])].sort((a, b) => b.from - a.from).find(row => attainment >= row.from - 1e-9);
    return { state: 'scored', score: band ? band.score : 0 };
  }
  return { state: 'scored', score: clamp(attainment, 0, cap) };
}

// One rule for every step. A part without a result is left out and the rest
// carry its share, so "not measured yet" is never treated as zero; `coverage`
// says how much of the weight the score rests on.
function combine(parts) {
  const counted = parts.filter(part => part.state !== 'excluded' && part.weight > 0);
  if (!counted.length) return { state: parts.length ? 'excluded' : 'waiting', score: null, coverage: 0 };
  const scored = counted.filter(part => part.score !== null);
  const total = counted.reduce((sum, part) => sum + part.weight, 0);
  const coverage = counted.reduce((sum, part) => sum + part.weight * (part.coverage ?? (part.score === null ? 0 : 100)), 0) / total;
  if (!scored.length) return { state: 'waiting', score: null, coverage };
  const scoredWeight = scored.reduce((sum, part) => sum + part.weight, 0);
  return { state: 'scored', score: scored.reduce((sum, part) => sum + part.score * part.weight, 0) / scoredWeight, coverage };
}

const gradeOf = (score, scoring) => (score === null ? null
  : [...(scoring?.grades || [])].sort((a, b) => b.from - a.from).find(row => round(score) >= row.from)?.label || null);

function scoreScorecard({ perspectives = [], objectives = [], scoring = {} }) {
  const scoredObjectives = objectives.map(objective => {
    const measures = (objective.measures || []).map(measure => ({ id: String(measure._id || ''), weight: measure.weight, ...scoreMeasure(measure, scoring) }));
    return { id: String(objective._id || ''), perspectiveKey: objective.perspectiveKey, weight: objective.weight, ...combine(measures), measures };
  });
  const scoredPerspectives = perspectives.map(perspective => ({
    key: perspective.key, name: perspective.name, weight: perspective.weight,
    ...combine(scoredObjectives.filter(row => row.perspectiveKey === perspective.key))
  }));
  const overall = combine(scoredPerspectives);
  const tidy = row => ({ ...row, score: round(row.score), ...(row.coverage === undefined ? {} : { coverage: round(row.coverage) }) });
  return {
    score: round(overall.score), coverage: round(overall.coverage), grade: gradeOf(overall.score, scoring),
    perspectives: scoredPerspectives.map(tidy),
    objectives: scoredObjectives.map(row => tidy({ ...row, measures: row.measures.map(tidy) }))
  };
}

/** Shares 100 in proportion, to two decimals, without losing the remainder. */
function spreadWeights(weights) {
  if (!weights.length) return [];
  const total = weights.reduce((sum, weight) => sum + Math.max(0, weight || 0), 0);
  const shares = weights.map(weight => Math.floor(((total ? Math.max(0, weight || 0) / total : 1 / weights.length) * 100) * 100) / 100);
  shares[0] = round(shares[0] + 100 - shares.reduce((sum, share) => sum + share, 0));
  return shares;
}

module.exports = {
  LEVELS, UNIT_TYPES, DIRECTIONS, METHODS, LIMITS,
  attainmentOf, defaultTemplate, gradeOf, normalizeStructure, normalizeTemplate, number, readinessProblems,
  scoreMeasure, scoreScorecard, scorecardError, spreadWeights, text
};

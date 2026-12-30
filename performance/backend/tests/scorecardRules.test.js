const test = require('node:test');
const assert = require('node:assert/strict');
const { attainmentOf, defaultTemplate, normalizeStructure, normalizeTemplate, readinessProblems, scoreMeasure, scoreScorecard, spreadWeights } = require('../services/scorecardDefinition');

const { scoring } = defaultTemplate();
const measure = (fields) => ({ _id: 'm', name: 'Measure', unitType: 'number', direction: 'higher', method: 'linear', baseline: null, target: 100, weight: 100, actual: null, ...fields });
const scored = (fields, rules = scoring) => scoreMeasure(measure(fields), rules).score;

test('the four standard perspectives start equally weighted, and pass their own checks', () => {
  const template = normalizeTemplate(defaultTemplate());
  assert.deepEqual(template.perspectives.map(row => [row.name, row.weight]), [['Financial', 25], ['Customer', 25], ['Internal Business Processes', 25], ['Learning and Growth', 25]]);
  assert.equal(template.starters.length, 4);
});

test('linear scores measure the distance from start to target, both ways', () => {
  assert.equal(scored({ actual: 80 }), 80);
  assert.equal(scored({ baseline: 50, actual: 75 }), 50);
  assert.equal(scored({ baseline: 50, actual: 40 }), 0);
  assert.equal(scored({ actual: 130 }), 100);
  assert.equal(scored({ actual: 130 }, { ...scoring, cap: 120 }), 120);
  assert.equal(scored({ direction: 'lower', baseline: 20, target: 10, actual: 15 }), 50);
  assert.equal(scored({ direction: 'lower', target: 10, actual: 20 }), 50);
  assert.equal(scored({ direction: 'lower', target: 10, actual: 8 }), 100);
  assert.equal(scored({ direction: 'lower', target: 0, actual: 0 }), 100);
  assert.equal(scored({ direction: 'lower', target: 0, actual: 3 }), 0);
  assert.equal(attainmentOf(measure({ actual: null })), null);
});

test('target, step, yes or no and rated measures', () => {
  assert.equal(scored({ method: 'target', actual: 99.9 }), 0);
  assert.equal(scored({ method: 'target', actual: 100 }), 100);
  assert.deepEqual([100, 95, 80, 60, 10].map(actual => scored({ method: 'bands', actual })), [100, 80, 60, 40, 0]);
  assert.equal(scored({ unitType: 'yes_no', method: 'target', target: 1, actual: 1 }), 100);
  assert.equal(scored({ unitType: 'yes_no', method: 'target', target: 1, actual: 0 }), 0);
  assert.equal(scored({ unitType: 'rating', method: 'rating', target: null, actual: 4 }), 75);
});

const card = () => ({
  scoring,
  perspectives: [{ key: 'financial', name: 'Financial', weight: 60 }, { key: 'customer', name: 'Customer', weight: 40 }],
  objectives: [
    { _id: 'o1', perspectiveKey: 'financial', title: 'Revenue', weight: 70, measures: [measure({ _id: 'a', weight: 50, actual: 80 }), measure({ _id: 'b', weight: 50, actual: 40 })] },
    { _id: 'o2', perspectiveKey: 'financial', title: 'Cost', weight: 30, measures: [measure({ _id: 'c', actual: 90 })] },
    { _id: 'o3', perspectiveKey: 'customer', title: 'Service', weight: 100, measures: [measure({ _id: 'd', actual: 50 })] }
  ]
});

test('weights multiply through measures, objectives and perspectives', () => {
  const result = scoreScorecard(card());
  // Revenue 60, Cost 90: 60 x 0.7 + 90 x 0.3 = 69. Overall 69 x 0.6 + 50 x 0.4 = 61.4.
  assert.deepEqual(result.objectives.map(row => row.score), [60, 90, 50]);
  assert.deepEqual(result.perspectives.map(row => row.score), [69, 50]);
  assert.equal(result.score, 61.4);
  assert.equal(result.coverage, 100);
  assert.equal(result.grade, 'Meets expectations');
});

test('a measure without a result is not a zero, and coverage says so', () => {
  const value = card();
  value.objectives[0].measures[1].actual = null;
  value.objectives[2].measures[0].actual = null;
  const result = scoreScorecard(value);
  assert.equal(result.objectives[0].score, 80);
  assert.equal(result.perspectives[1].score, null);
  assert.equal(result.score, 83);           // (80 x 70 + 90 x 30) / 100
  assert.equal(result.coverage, 39);        // 60 x (70 x 50% + 30) / 100
  for (const row of value.objectives) for (const item of row.measures) item.actual = null;
  assert.deepEqual([scoreScorecard(value).score, scoreScorecard(value).coverage, scoreScorecard(value).grade], [null, 0, null]);
});

test('a measure left out passes its share to the rest', () => {
  const value = card();
  value.objectives[0].measures[1].notApplicable = { reason: 'Project cancelled' };
  const result = scoreScorecard(value);
  assert.equal(result.objectives[0].score, 80);
  assert.equal(result.coverage, 100);
});

test('a scorecard cannot start until its weights and targets add up', () => {
  assert.deepEqual(readinessProblems(card()), []);
  const value = card();
  value.perspectives[0].weight = 50;
  value.objectives[1].weight = 20;
  value.objectives[2].measures = [];
  value.objectives[0].measures[0].target = null;
  const problems = readinessProblems(value).join('\n');
  for (const expected of [/Perspective weights must total 100/, /Objective weights in Financial/, /"Service" needs at least one measure/, /"Measure" needs a target/]) assert.match(problems, expected);
  const backwards = card();
  backwards.objectives[1].measures[0] = measure({ direction: 'lower', baseline: 10, target: 20 });
  assert.match(readinessProblems(backwards).join(), /does not match "lower is better"/);
});

test('bad templates are refused with every reason', () => {
  assert.throws(() => normalizeTemplate({ ...defaultTemplate(), perspectives: [{ name: 'Only one', weight: 90 }], scoring: { cap: 500, grades: [{ from: 50, label: 'Good' }] } }), error => {
    assert.equal(error.errors.length, 3);
    return true;
  });
  const renamed = normalizeTemplate({ ...defaultTemplate(), starters: [], perspectives: [{ key: 'financial', name: 'Money', weight: 50 }, { name: 'Community impact', weight: 50 }] });
  assert.deepEqual(renamed.perspectives.map(row => row.key), ['financial', 'community_impact']);
});

test('an edit keeps results, and cannot send its own', () => {
  const current = card();
  const sent = structuredClone(current);
  sent.objectives[0].measures[0].actual = 100;
  sent.objectives[0].measures[0].target = 160;
  sent.objectives[0].measures.push({ name: 'New', weight: 0, actual: 100 });
  const next = normalizeStructure(sent, current);
  assert.equal(next.objectives[0].measures[0].actual, 80);
  assert.equal(next.objectives[0].measures[0].target, 160);
  assert.equal(next.objectives[0].measures[2].actual, undefined);
  sent.perspectives[0].weight = 10;
  assert.equal(normalizeStructure(sent, { ...current, weightsEditable: false }).perspectives[0].weight, 60);
});

test('spread weights always total exactly 100', () => {
  for (const weights of [[1, 1, 1], [50, 20], [0, 0, 0, 0, 0, 0, 0], [33.3]]) {
    assert.equal(Math.round(spreadWeights(weights).reduce((sum, weight) => sum + weight, 0) * 100) / 100, 100);
  }
});

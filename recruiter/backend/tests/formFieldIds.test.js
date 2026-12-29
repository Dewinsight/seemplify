const assert = require('node:assert/strict');
const { test } = require('node:test');
const { normalizeFormFields } = require('../services/onboardingWorkflowService');

test('field ids keep their form, and a long run of dashes is handled quickly', () => {
  const idOf = (id) => normalizeFormFields([{ id, label: 'Bank name', type: 'text' }])[0].id;
  assert.equal(idOf('--Bank Name--'), 'bank-name');
  assert.equal(idOf('a--b_c'), 'a--b_c');
  const started = process.hrtime.bigint();
  assert.equal(idOf(`a${'-'.repeat(200000)}b`).length, 90);
  assert.ok(Number(process.hrtime.bigint() - started) / 1e6 < 1000);
});

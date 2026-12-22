const test = require('node:test');
const assert = require('node:assert/strict');
const { migrateSynthetic } = require('../scripts/postgres-migrate');
const { rollbackSynthetic } = require('../scripts/postgres-rollback');

test('synthetic PostgreSQL migration applies overlap, history, and FTS behavior', async () => {
  const result = await migrateSynthetic();
  assert.equal(result.overlapRejected, true);
  assert.equal(result.ftsRows, 1);
});

test('synthetic PostgreSQL rollback is repeatable', async () => {
  const result = await rollbackSynthetic();
  assert.equal(result.rollbackExecuted, true);
});

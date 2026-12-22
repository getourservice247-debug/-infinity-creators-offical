const test = require('node:test');
const assert = require('node:assert/strict');
const { pgAll, pgOne, pgRun, pgInsertReturning, pgTransaction } = require('../src/db/postgres/central-repository');

test('central PostgreSQL repository translates placeholders and preserves rows', async () => {
  const calls = [];
  const database = {
    async query(sql, values) {
      calls.push({ sql, values });
      if (/RETURNING id/.test(sql)) return { rows: [{ id: 42 }], rowCount: 1 };
      if (/COUNT/.test(sql)) return { rows: [{ count: '3' }], rowCount: 1 };
      return { rows: [{ id: 7 }], rowCount: 1 };
    },
    async transaction(operation) {
      return operation(this);
    }
  };
  assert.equal((await pgOne(database, 'SELECT id FROM synthetic WHERE id=?', [7])).id, 7);
  assert.equal((await pgAll(database, 'SELECT COUNT(*) AS count FROM synthetic WHERE id=?', [7]))[0].count, '3');
  await pgRun(database, 'UPDATE synthetic SET value=? WHERE id=?', ['x', 7]);
  assert.equal(await pgInsertReturning(database, 'INSERT INTO synthetic(value) VALUES (?)', ['x']), 42);
  await pgTransaction(database, async client => {
    await pgRun(client, 'UPDATE synthetic SET value=?', ['committed']);
  });
  assert.ok(calls.every(call => !call.sql.includes('?')));
});

test('central PostgreSQL repository rejects SQLite fallback outside PostgreSQL mode', async () => {
  await assert.rejects(pgAll({ prepare: () => ({}) }, 'SELECT 1'), /outside PostgreSQL mode/);
  await assert.rejects(pgTransaction({ exec: () => {} }, async () => {}), /outside PostgreSQL mode/);
});

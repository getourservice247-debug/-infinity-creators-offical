const test = require('node:test');
const assert = require('node:assert/strict');
const { createDatabase } = require('../src/db/database-factory');

test('production mode rejects missing PostgreSQL configuration', () => {
  assert.throws(() => createDatabase({
    nodeEnv: 'production',
    databaseUrl: '',
    sqliteModule: { db: {}, mode: 'sqlite' }
  }), /DATABASE_URL/);
});

test('production mode with DATABASE_URL selects PostgreSQL', () => {
  const result = createDatabase({
    nodeEnv: 'production',
    databaseUrl: 'postgres://test:test@localhost:5432/infinity_test'
  });
  assert.equal(result.mode, 'postgresql');
  assert.equal(typeof result.database.query, 'function');
  assert.equal(typeof result.database.transaction, 'function');
});

test('development mode defaults to an isolated SQLite module', () => {
  const result = createDatabase({
    nodeEnv: 'test',
    databaseUrl: '',
    sqliteModule: { db: {}, mode: 'sqlite' }
  });
  assert.equal(result.mode, 'sqlite');
  assert.equal(result.database.mode, 'sqlite');
});

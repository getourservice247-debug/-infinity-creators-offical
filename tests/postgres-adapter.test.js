const test = require('node:test');
const assert = require('node:assert/strict');
const { createPostgresDatabase, normalizeConnectionString } = require('../src/db/postgres/adapter');
const { translateSqlitePlaceholders } = require('../src/db/postgres/placeholder-translation');

class FakePool {
  constructor(options) {
    this.options = options;
    this.calls = [];
    this.released = 0;
    this.ended = false;
  }

  async query(sql, values) {
    this.calls.push({ sql, values });
    return { rows: [{ connected: 1 }], rowCount: 1 };
  }

  async connect() {
    const pool = this;
    return {
      query: async (sql, values) => {
        pool.calls.push({ sql, values });
        return { rows: [], rowCount: 0 };
      },
      release() {
        pool.released += 1;
      }
    };
  }

  async end() {
    this.ended = true;
  }
}

test('PostgreSQL connection URLs are validated without echoing credentials', () => {
  assert.equal(
    normalizeConnectionString('postgresql://test-user:test-password@localhost:5432/infinity_test'),
    'postgresql://test-user:test-password@localhost:5432/infinity_test'
  );
  assert.throws(() => normalizeConnectionString(''), /DATABASE_URL is required/);
  assert.throws(() => normalizeConnectionString('https://example.test/not-a-database'), /postgres or postgresql/);
  assert.throws(() => normalizeConnectionString('postgres://localhost'), /host and database/);
});

test('SQLite positional placeholders translate while SQL literals and comments remain unchanged', () => {
  const sql = `
    SELECT ?, '?', "?", $$?$$, $tag$?$tag$
    -- ?
    /* outer ? /* nested ? */ */
    WHERE value = ? AND note = 'escaped ''?'''
  `;
  assert.equal(
    translateSqlitePlaceholders(sql, [4, 'x']),
    `
    SELECT $1, '?', "?", $$?$$, $tag$?$tag$
    -- ?
    /* outer ? /* nested ? */ */
    WHERE value = $2 AND note = 'escaped ''?'''
  `
  );
});

test('SQLite placeholder translation rejects ambiguous syntax and parameter count mismatches', () => {
  assert.throws(() => translateSqlitePlaceholders('SELECT ?1', [1]), /unnumbered/);
  assert.throws(() => translateSqlitePlaceholders('SELECT ??', [1]), /unnumbered/);
  assert.throws(() => translateSqlitePlaceholders('SELECT ?', []), /1 placeholders but 0 values/);
  assert.throws(() => translateSqlitePlaceholders('SELECT 1 /* open', []), /Unterminated SQL block comment/);
});

test('PostgreSQL adapter exposes parameterized queries, transactions, health, and close', async () => {
  let pool;
  const database = createPostgresDatabase({
    connectionString: 'postgres://test-user:test-password@localhost:5432/infinity_test',
    Pool: class extends FakePool {
      constructor(options) {
        super(options);
        pool = this;
      }
    }
  });

  await database.query('SELECT $1::integer', [7]);
  await database.querySqlite('SELECT ?::integer', [8]);
  const value = await database.transaction(async transaction => {
    await transaction.querySqlite('INSERT INTO test_table(value) VALUES (?)', ['synthetic']);
    return 'committed';
  });
  assert.equal(value, 'committed');
  assert.equal(await database.health(), true);
  await database.close();

  assert.equal(pool.options.max, 10);
  assert.equal(pool.calls[0].sql, 'SELECT $1::integer');
  assert.equal(pool.calls[1].sql, 'SELECT $1::integer');
  assert.deepEqual(pool.calls[1].values, [8]);
  assert.ok(pool.calls.some(call => call.sql === 'BEGIN'));
  assert.ok(pool.calls.some(call => call.sql === 'COMMIT'));
  assert.equal(pool.released, 1);
  assert.equal(pool.ended, true);
});

test('PostgreSQL transaction rolls back and releases its client after a callback fails', async () => {
  let pool;
  const database = createPostgresDatabase({
    connectionString: 'postgres://test-user:test-password@localhost:5432/infinity_test',
    Pool: class extends FakePool {
      constructor(options) {
        super(options);
        pool = this;
      }
    }
  });

  await assert.rejects(database.transaction(async () => {
    throw new Error('synthetic failure');
  }), /synthetic failure/);
  assert.ok(pool.calls.some(call => call.sql === 'ROLLBACK'));
  assert.equal(pool.released, 1);
});

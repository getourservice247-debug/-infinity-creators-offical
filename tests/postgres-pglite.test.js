const test = require('node:test');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');
const { PGlitePool } = require('../src/db/postgres/pglite-pool');
const { createPostgresDatabase } = require('../src/db/postgres/adapter');

test('PostgreSQL adapter runs parameterized SQL through a PGlite pool wrapper', async () => {
  const pg = await PGlite.create();
  await pg.exec(`
    CREATE TABLE synthetic_customers (
      id serial primary key,
      email text not null unique,
      account_status text not null default 'ACTIVE'
    )
  `);
  const database = createPostgresDatabase({
    connectionString: 'postgres://synthetic:test@localhost:5432/infinity_test',
    Pool: class {
      constructor() {
        this.pool = new PGlitePool(pg);
      }
      async query(sql, values) { return this.pool.query(sql, values); }
      async connect() { return this.pool.connect(); }
      async end() { await pg.close(); }
    }
  });

  await database.query(
    'INSERT INTO synthetic_customers(email) VALUES ($1) RETURNING id,email',
    ['customer@example.test']
  );
  const found = await database.query(
    'SELECT id,email,account_status FROM synthetic_customers WHERE email=$1',
    ['customer@example.test']
  );
  assert.equal(found.rows[0].email, 'customer@example.test');
  assert.equal(found.rows[0].account_status, 'ACTIVE');

  await assert.rejects(database.transaction(async transaction => {
    await transaction.query(
      'INSERT INTO synthetic_customers(email) VALUES ($1)',
      ['rollback@example.test']
    );
    throw new Error('synthetic rollback');
  }), /synthetic rollback/);

  const afterRollback = await database.query(
    'SELECT count(*)::integer AS count FROM synthetic_customers WHERE email=$1',
    ['rollback@example.test']
  );
  assert.equal(afterRollback.rows[0].count, 0);
});

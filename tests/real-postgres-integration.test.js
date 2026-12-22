const test = require('node:test');
const assert = require('node:assert/strict');
const { verifyRealPostgres } = require('../scripts/verify-real-postgres');

const enabled = process.env.RUN_REAL_POSTGRES_TESTS === '1'
  && process.env.REAL_POSTGRES_AUTHORIZED === '1'
  && Boolean(process.env.TEST_DATABASE_URL);

test('isolated real PostgreSQL CRM, auth, audit and Owner Setup integration', {
  skip: enabled ? false : 'Requires explicit isolated real PostgreSQL authorization and TEST_DATABASE_URL'
}, async () => {
  const result = await verifyRealPostgres();
  assert.equal(result.realPostgresServerVerified, true);
  assert.equal(result.crmStatusAfterRollback, 'DRAFT');
  assert.equal(result.ownerSetupStatus, 'IN PROGRESS');
  assert.equal(result.auditWrites, 2);
  assert.equal(result.sessionWrites, 1);
});

test('real PostgreSQL harness never cleans a non-empty public schema', async () => {
  const saved = process.env.REAL_POSTGRES_AUTHORIZED;
  process.env.REAL_POSTGRES_AUTHORIZED = '1';
  const ddl = [];
  class FakePool {
    async query(sql) {
      if (/COUNT\(\*\).*AS count/i.test(sql)) return { rows: [{ count: 1 }] };
      ddl.push(sql);
      return { rows: [], rowCount: 0 };
    }
    async connect() { throw new Error('not reached'); }
    async end() {}
  }
  try {
    await assert.rejects(
      verifyRealPostgres({
        connectionString: 'postgres://test:test@localhost:5432/isolated_test',
        Pool: FakePool
      }),
      /empty public schema/
    );
    assert.equal(ddl.some(sql => /DROP SCHEMA public CASCADE/i.test(sql)), false);
  } finally {
    if (saved === undefined) delete process.env.REAL_POSTGRES_AUTHORIZED;
    else process.env.REAL_POSTGRES_AUTHORIZED = saved;
  }
});

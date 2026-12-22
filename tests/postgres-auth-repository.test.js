const test = require('node:test');
const assert = require('node:assert/strict');
const { createPostgresDatabase } = require('../src/db/postgres/adapter');
const { PostgreSqlAuthRepository } = require('../src/db/postgres/auth-repository');

test('PostgreSQL auth repository uses async parameterized session operations', async () => {
  const calls = [];
  const FakePool = class {
    async query(sql, values) {
      calls.push({ sql, values });
      if (/FROM recipients/.test(sql)) return { rows: [{ id: 7, account_status: 'ACTIVE' }], rowCount: 1 };
      if (/FROM sessions/.test(sql)) return { rows: [{ user_type: 'recipient', user_id: 7, csrf_token: 'csrf', expires_at: '2099-01-01' }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    }
    async end() {}
  };
  const database = createPostgresDatabase({
    connectionString: 'postgres://test:test@localhost:5432/infinity_test',
    Pool: FakePool
  });
  const repository = new PostgreSqlAuthRepository(database);

  const recipient = await repository.findRecipientById(7);
  const created = await repository.createSession({ userType: 'recipient', userId: 7 });
  const session = await repository.sessionFromId(created.id);
  await repository.destroySession(created.id);

  assert.equal(recipient.account_status, 'ACTIVE');
  assert.equal(session.user_type, 'recipient');
  assert.ok(calls.every(call => !/\b\?\b/.test(call.sql)));
  await database.close();
});

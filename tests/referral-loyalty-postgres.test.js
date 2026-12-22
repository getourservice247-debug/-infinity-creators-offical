const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { registerReferralLoyaltyRoutes } = require('../src/customer/referral-loyalty-routes');

function createHarness(responses = []) {
  const routes = new Map();
  const calls = [];
  let transactionCount = 0;
  const query = async (sql, values = [], connection = 'pool') => {
    calls.push({ sql, values, connection });
    return responses.shift() || { rows: [], rowCount: 0 };
  };
  const db = {
    query: (sql, values) => query(sql, values),
    async transaction(callback) {
      transactionCount += 1;
      return callback({ query: (sql, values) => query(sql, values, 'transaction') });
    }
  };
  const app = {};
  for (const method of ['get', 'post', 'put']) {
    app[method] = (path, ...handlers) => routes.set(`${method.toUpperCase()} ${path}`, handlers.at(-1));
  }
  const middleware = () => (_req, _res, next) => next();
  registerReferralLoyaltyRoutes(app, {
    db,
    requireSession: middleware,
    requireCsrf: (_req, _res, next) => next(),
    requirePermission: middleware,
    unifiedIdentity: req => req.identity || null,
    audit: async () => {}
  });
  return { routes, calls, db, transactionCount: () => transactionCount };
}

function createResponse() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    }
  };
}

test('PostgreSQL referral endpoint uses async parameterized queries without SQLite methods', async () => {
  const { routes, calls, db } = createHarness([
    { rows: [{ code: 'A1B2C3D4E5F6' }] },
    { rows: [] }
  ]);
  const res = createResponse();
  await routes.get('GET /api/recipient/referrals')({ identity: { id: 5 } }, res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { code: 'A1B2C3D4E5F6', referrals: [] });
  assert.deepEqual(calls[0].values, [5]);
  assert.ok(calls.every(call => !call.sql.includes('?')));
  assert.equal(typeof db.prepare, 'undefined');
  assert.equal(typeof db.exec, 'undefined');
});

test('PostgreSQL reward writes use the transaction connection and return generated IDs', async () => {
  const { routes, calls, transactionCount } = createHarness([
    { rows: [{ id: 12, status: 'PENDING', referrer_identity_id: 4, recipient_id: 22 }] },
    { rows: [{ qualifying_order: 1 }] },
    { rows: [] },
    { rows: [] },
    { rows: [{ id: 90 }] },
    { rows: [], rowCount: 1 },
    { rows: [], rowCount: 1 },
    { rows: [], rowCount: 1 }
  ]);
  const res = createResponse();
  await routes.get('POST /api/admin/referrals/:id/reward')({
    params: { id: '12' },
    body: { points: 50, reason: 'Synthetic reward' },
    session: { userId: 2 },
    identity: { id: 2 }
  }, res);

  assert.equal(res.statusCode, 201);
  assert.deepEqual(res.body, { ok: true, points: 50 });
  assert.equal(transactionCount(), 1);
  assert.ok(calls.every(call => call.connection === 'transaction'));
  assert.match(calls.find(call => call.sql.includes('INSERT INTO loyalty_transactions')).sql, /RETURNING id/i);
  assert.equal(calls.find(call => call.sql.includes('INSERT INTO referral_rewards')).values[1], 90);
});

test('SQLite fallback retains referral code and reward transaction behavior', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE referral_codes (identity_id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE);
    CREATE TABLE referral_associations (
      id INTEGER PRIMARY KEY, referrer_identity_id INTEGER, referred_identity_id INTEGER,
      status TEXT, created_at TEXT, rewarded_at TEXT
    );
    CREATE TABLE unified_user_identities (id INTEGER PRIMARY KEY, full_name TEXT, recipient_id INTEGER);
    CREATE TABLE referral_rewards (
      id INTEGER PRIMARY KEY, association_id INTEGER UNIQUE, loyalty_transaction_id INTEGER,
      points INTEGER, awarded_by_identity_id INTEGER
    );
    CREATE TABLE crm_orders (recipient_id INTEGER, status TEXT);
    CREATE TABLE loyalty_accounts (identity_id INTEGER PRIMARY KEY, balance INTEGER DEFAULT 0, updated_at TEXT);
    CREATE TABLE loyalty_transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, identity_id INTEGER, actor_identity_id INTEGER,
      point_delta INTEGER, reason TEXT, source_type TEXT, source_id INTEGER
    );
  `);
  db.prepare("INSERT INTO referral_associations VALUES (12,4,22,'PENDING',NULL,NULL)").run();
  db.prepare('INSERT INTO unified_user_identities VALUES (22,NULL,220)').run();
  db.prepare("INSERT INTO crm_orders VALUES (220,'COMPLETED')").run();

  const routes = new Map();
  const app = {
    get(path, ...handlers) {
      routes.set(`GET ${path}`, handlers.at(-1));
    },
    post(path, ...handlers) {
      routes.set(`POST ${path}`, handlers.at(-1));
    },
    put() {}
  };
  const middleware = () => (_req, _res, next) => next();
  registerReferralLoyaltyRoutes(app, {
    db,
    requireSession: middleware,
    requireCsrf: (_req, _res, next) => next(),
    requirePermission: middleware,
    unifiedIdentity: req => req.identity || null,
    audit: async () => {}
  });

  const referralResponse = createResponse();
  await routes.get('GET /api/recipient/referrals')({ identity: { id: 30 } }, referralResponse);
  assert.match(referralResponse.body.code, /^[A-F0-9]{12}$/);
  assert.equal(db.prepare('SELECT code FROM referral_codes WHERE identity_id=30').get().code, referralResponse.body.code);

  const rewardResponse = createResponse();
  await routes.get('POST /api/admin/referrals/:id/reward')({
    params: { id: '12' },
    body: { points: 40, reason: 'SQLite synthetic reward' },
    session: { userId: 2 },
    identity: { id: 2 }
  }, rewardResponse);
  assert.deepEqual(rewardResponse.body, { ok: true, points: 40 });
  assert.equal(db.prepare('SELECT balance FROM loyalty_accounts WHERE identity_id=4').get().balance, 40);
  assert.equal(db.prepare('SELECT status FROM referral_associations WHERE id=12').get().status, 'REWARDED');
  db.close();
});

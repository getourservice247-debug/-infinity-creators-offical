const test = require('node:test');
const assert = require('node:assert/strict');
const { registerCustomerRoutes } = require('../src/customer/routes');

function createApp() {
  const routes = new Map();
  return {
    routes,
    get(path, ...handlers) {
      routes.set(`GET ${path}`, handlers);
    },
    post(path, ...handlers) {
      routes.set(`POST ${path}`, handlers);
    }
  };
}

function createResponse() {
  return {
    statusCode: 200,
    body: undefined,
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

function recipientMiddleware() {
  return (req, res, next) => {
    req.session = { userId: 42 };
    if (typeof next === 'function') next();
  };
}

test('customer wallet routes use PostgreSQL adapter and preserve JSON totals', async () => {
  const app = createApp();
  const calls = [];
  const db = {
    transaction: async callback => callback({ query: async () => ({ rows: [] }) }),
    async query(sql, values) {
      calls.push({ sql, values });
      if (sql.includes('SUM(amount_minor)')) return { rows: [{ total: '30000' }] };
      if (sql.includes('SUM(r.amount_minor)')) return { rows: [{ total: '5000' }] };
      if (sql.includes('SUM(outstanding_minor)')) return { rows: [{ total: '22000' }] };
      if (sql.includes('COUNT(*)')) return { rows: [{ count: '2' }] };
      return { rows: [] };
    }
  };

  registerCustomerRoutes(app, {
    db,
    databaseMode: 'postgresql',
    requireSession: () => recipientMiddleware(),
    requireCsrf: (req, res, next) => next(),
    uploadStorage: {},
    validFileSignature: () => true,
    safeDownloadFilename: value => value,
    audit: null
  });

  const handlers = app.routes.get('GET /api/recipient/wallet');
  const handler = handlers.at(-1);
  const req = { session: { userId: 42 }, query: {} };
  const res = createResponse();
  await handler(req, res);

  assert.deepEqual(res.body, {
    currency: 'PKR',
    paidMinor: 30000,
    refundedMinor: 5000,
    netPaidMinor: 25000,
    outstandingMinor: 22000,
    invoiceCount: 2
  });
  assert.equal(calls.length, 4);
  assert.ok(calls.every(call => call.sql.includes('$1')));
  assert.ok(calls.every(call => !call.sql.includes('?')));
  assert.equal(typeof db.prepare, 'undefined');
});

test('customer PostgreSQL route propagates adapter failures', async () => {
  const app = createApp();
  const db = {
    transaction: async callback => callback({ query: async () => ({ rows: [] }) }),
    async query() {
      throw new Error('synthetic PostgreSQL failure');
    }
  };

  registerCustomerRoutes(app, {
    db,
    databaseMode: 'postgresql',
    requireSession: () => recipientMiddleware(),
    requireCsrf: (req, res, next) => next(),
    uploadStorage: {},
    validFileSignature: () => true,
    safeDownloadFilename: value => value
  });

  const handler = app.routes.get('GET /api/recipient/wallet').at(-1);
  await assert.rejects(
    handler({ session: { userId: 42 }, query: {} }, createResponse()),
    /synthetic PostgreSQL failure/
  );
});

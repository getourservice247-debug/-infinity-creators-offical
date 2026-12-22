const test = require('node:test');
const assert = require('node:assert/strict');
const { registerAnalyticsRoutes } = require('../src/analytics/routes');

function register(db) {
  const routes = new Map();
  const app = {
    get(path, ...handlers) { routes.set(`GET ${path}`, handlers[handlers.length - 1]); },
    put(path, ...handlers) { routes.set(`PUT ${path}`, handlers[handlers.length - 1]); },
    post(path, ...handlers) { routes.set(`POST ${path}`, handlers[handlers.length - 1]); }
  };
  const middleware = () => {};
  registerAnalyticsRoutes(app, {
    db,
    requireSession: middleware,
    requirePermission: middleware,
    requireCsrf: middleware
  });
  return routes;
}

function response() {
  return {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
    type(value) { this.contentType = value; return this; },
    attachment(value) { this.filename = value; return this; },
    send(value) { this.body = value; return this; }
  };
}

function postgresDb(query) {
  return {
    query,
    async transaction(callback) {
      return callback({ query });
    }
  };
}

test('PostgreSQL analytics overview succeeds using information_schema only', async () => {
  const statements = [];
  const routes = register(postgresDb(async (sql, values) => {
    statements.push({ sql, values });
    if (/information_schema\.(tables|columns)/i.test(sql)) {
      return { rows: [{ is_present: false }], rowCount: 1 };
    }
    throw new Error(`Unexpected synthetic query: ${sql}`);
  }));
  const res = response();

  await routes.get('GET /api/admin/analytics/v2/overview')({ query: {} }, res);

  assert.equal(routes.size, 9);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.organization.users, 0);
  assert.ok(statements.length > 0);
  assert.ok(statements.every(({ sql }) => /\$\d+/.test(sql)));
  assert.ok(statements.every(({ sql }) => !/sqlite_master|PRAGMA|datetime\(/i.test(sql)));
});

test('PostgreSQL date filters use numbered timestamp bounds', async () => {
  const statements = [];
  const routes = register(postgresDb(async (sql, values) => {
    statements.push({ sql, values });
    if (/information_schema\.tables/i.test(sql)) {
      return { rows: [{ is_present: values[0] === 'crm_orders' }], rowCount: 1 };
    }
    if (/information_schema\.columns/i.test(sql)) {
      return {
        rows: [{ is_present: values[0] === 'crm_orders' && values[1] === 'created_at' }],
        rowCount: 1
      };
    }
    if (/SELECT COUNT\(\*\) AS count FROM "crm_orders"/i.test(sql)) {
      return { rows: [{ count: '2' }], rowCount: 1 };
    }
    throw new Error(`Unexpected synthetic query: ${sql}`);
  }));
  const res = response();

  await routes.get('GET /api/admin/analytics/v2/overview')({
    query: { from: '2026-01-01', to: '2026-01-07' }
  }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.crm.orders, 2);
  const filtered = statements.find(({ sql }) => /SELECT COUNT\(\*\) AS count FROM "crm_orders"/i.test(sql));
  assert.match(filtered.sql, /CAST\(crm_orders\."created_at" AS timestamptz\) >= \$1::timestamptz/);
  assert.match(filtered.sql, /CAST\(crm_orders\."created_at" AS timestamptz\) < \$2::timestamptz/);
  assert.equal(filtered.values.length, 2);
});

test('PostgreSQL analytics errors return a synthetic failure response', async () => {
  const routes = register(postgresDb(async () => {
    throw new Error('synthetic database unavailable');
  }));
  const res = response();

  await routes.get('GET /api/admin/analytics/v2/overview')({ query: {} }, res);

  assert.equal(res.statusCode, 500);
  assert.deepEqual(res.body, { error: 'synthetic database unavailable' });
});

test('SQLite fallback still serves analytics departments', async () => {
  const db = {
    prepare(sql) {
      if (sql.includes('sqlite_master')) return { get: () => ({ present: 1 }) };
      if (sql.startsWith('SELECT id,name,slug,is_active')) {
        return { all: () => [{ id: 7, name: 'Synthetic', slug: 'synthetic', is_active: 1 }] };
      }
      throw new Error(`Unexpected synthetic SQLite query: ${sql}`);
    },
    exec() {}
  };
  const routes = register(db);
  const res = response();

  await routes.get('GET /api/admin/analytics/v2/departments')({}, res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.departments, [{ id: 7, name: 'Synthetic', slug: 'synthetic', is_active: 1 }]);
});

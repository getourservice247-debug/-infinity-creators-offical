const test = require('node:test');
const assert = require('node:assert/strict');
const { registerCreativeRoutes } = require('../src/creative/routes');

function captureApp() {
  const routes = new Map();
  const app = {
    get(path, ...handlers) { routes.set(`GET ${path}`, handlers); },
    post(path, ...handlers) { routes.set(`POST ${path}`, handlers); },
    put(path, ...handlers) { routes.set(`PUT ${path}`, handlers); }
  };
  return { app, routes };
}

function middleware() {
  return (_req, _res, next) => next();
}

function response() {
  return {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    type() { return this; },
    send(body) { this.body = body; return this; }
  };
}

function deps(db) {
  return {
    db,
    projectRoot: process.cwd(),
    uploadStorage: {},
    requireSession: () => middleware(),
    requireCsrf: (_req, _res, next) => next(),
    requirePermission: () => middleware(),
    requireCrmOrderScope: resolve => (req, res, next) => next(),
    memoryUpload: { array: () => middleware() },
    unifiedIdentity: () => null,
    audit: () => {},
    notifyUnifiedRecipient: () => {},
    validCrmFileSignature: () => true,
    safeDownloadFilename: value => value,
    safeJson: value => value,
    canManageAllCrm: () => true
  };
}

test('creative catalogue uses async PostgreSQL numbered parameters', async () => {
  const { app, routes } = captureApp();
  const calls = [];
  const db = {
    async query(sql, values) {
      calls.push({ sql, values });
      if (sql.includes('FROM crm_services')) {
        return { rows: [{ id: 1, name: 'Brand Design', slug: 'brand-design', pricing_type: 'FIXED' }] };
      }
      if (sql.includes('FROM crm_service_categories')) return { rows: [{ id: 3, name: 'Design', slug: 'design' }] };
      if (sql.includes('FROM service_addons') || sql.includes('FROM service_requirements') || sql.includes('FROM service_packages')) {
        return { rows: [] };
      }
      return { rows: [] };
    },
    async transaction(callback) {
      return callback({ query: this.query });
    }
  };

  registerCreativeRoutes(app, deps(db));
  const res = response();
  await routes.get('GET /api/creative/catalogue').at(-1)({ query: {} }, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.categories.length, 1);
  assert.equal(res.body.services[0].name, 'Brand Design');
  assert.ok(calls.every(call => !call.sql.includes('?')));
  assert.ok(calls.some(call => /\$\d+/.test(call.sql)));
  assert.equal(typeof db.prepare, 'undefined');
});

test('creative SQLite fallback remains available', async () => {
  const { app, routes } = captureApp();
  const db = {
    prepare(sql) {
      if (sql.includes('FROM crm_service_categories')) {
        return { all: () => [{ id: 3, name: 'Design', slug: 'design', is_active: 1 }] };
      }
      if (sql.includes('FROM crm_services')) {
        return { all: () => [] };
      }
      throw new Error(`Unexpected SQLite query: ${sql}`);
    },
    exec() {}
  };
  registerCreativeRoutes(app, deps(db));
  const res = response();
  await routes.get('GET /api/admin/creative/catalogue').at(-1)({ query: {}, session: { userId: 1 } }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.categories, [{ id: 3, name: 'Design', slug: 'design', is_active: 1 }]);
});

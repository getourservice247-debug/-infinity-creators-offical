const test = require('node:test');
const assert = require('node:assert/strict');
const { registerAppointmentRoutes } = require('../src/appointments/routes');

function captureApp() {
  const routes = new Map();
  const app = {
    get(path, ...handlers) { routes.set(`GET ${path}`, handlers); },
    post(path, ...handlers) { routes.set(`POST ${path}`, handlers); },
    patch(path, ...handlers) { routes.set(`PATCH ${path}`, handlers); }
  };
  return { app, routes };
}

function fakePostgresDb(responder) {
  return {
    async query(sql, values) {
      return responder(sql, values);
    },
    async transaction(callback) {
      const client = {
        async query(sql, values) { return responder(sql, values); }
      };
      return callback(client);
    }
  };
}

test('appointment services route uses PostgreSQL $1 SQL and synthetic rows', async () => {
  const { app, routes } = captureApp();
  const db = fakePostgresDb(async (sql) => {
    assert.match(sql, /is_active=TRUE/);
    assert.doesNotMatch(sql, /\?/);
    return { rows: [{ id: 1, name: 'Portrait' }] };
  });
  registerAppointmentRoutes(app, {
    db,
    requireSession: () => (_req, _res, next) => next(),
    requireCsrf: (_req, _res, next) => next(),
    requirePermission: () => (_req, _res, next) => next()
  });

  let json;
  await routes.get('GET /api/appointments/services')[0]({}, {
    status() { return this; },
    json(value) { json = value; return this; }
  });
  assert.deepEqual(json, { services: [{ id: 1, name: 'Portrait' }] });
});

test('appointment slots route parameterizes $1 and $2 placeholders', async () => {
  const { app, routes } = captureApp();
  const db = fakePostgresDb(async (sql, values) => {
    assert.match(sql, /\$1/);
    assert.match(sql, /\$2/);
    assert.equal(values.length, 2);
    assert.doesNotMatch(sql, /\?/);
    return { rows: [] };
  });
  registerAppointmentRoutes(app, {
    db,
    requireSession: () => (_req, _res, next) => next(),
    requireCsrf: (_req, _res, next) => next(),
    requirePermission: () => (_req, _res, next) => next()
  });

  let json;
  await routes.get('GET /api/appointments/slots')[0]({
    query: { from: '2026-12-21T09:00:00Z', to: '2026-12-22T09:00:00Z' }
  }, {
    status() { return this; },
    json(value) { json = value; return this; }
  });
  assert.deepEqual(json, { slots: [] });
});

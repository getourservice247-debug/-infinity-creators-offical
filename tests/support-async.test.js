const test = require('node:test');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');
const { PGlitePool } = require('../src/db/postgres/pglite-pool');
const { createPostgresDatabase } = require('../src/db/postgres/adapter');
const { addSlaMinutes, createSlaEvents, runSlaSweep } = require('../src/support/sla');

async function createDatabase() {
  const pg = await PGlite.create();
  await pg.exec(`
    CREATE TABLE support_sla_calendars (
      id serial PRIMARY KEY, department_id integer, timezone text NOT NULL,
      weekly_hours_json text NOT NULL, holiday_dates_json text NOT NULL
    );
    CREATE TABLE support_sla_policies (
      id serial PRIMARY KEY, is_active integer NOT NULL, priority text NOT NULL,
      department_id integer, first_response_minutes integer NOT NULL, resolution_minutes integer NOT NULL
    );
    CREATE TABLE support_sla_events (
      id serial PRIMARY KEY, ticket_id integer NOT NULL, event_type text NOT NULL,
      deadline_at text, cycle_number integer NOT NULL, completed_at text,
      breached integer NOT NULL DEFAULT 0, remaining_minutes integer, escalated integer NOT NULL DEFAULT 0
    );
    CREATE TABLE support_tickets (
      id serial PRIMARY KEY, ticket_number text NOT NULL, priority text NOT NULL,
      department_id integer, assigned_identity_id integer, sla_paused_at text,
      status text NOT NULL, due_at text, first_response_at text, sla_paused_minutes integer NOT NULL DEFAULT 0
    );
    CREATE TABLE support_sla_escalation_rules (
      id serial PRIMARY KEY, is_active integer NOT NULL, priority text NOT NULL,
      event_type text NOT NULL, department_id integer, escalated_to_identity_id integer
    );
    CREATE TABLE support_escalations (
      id serial PRIMARY KEY, ticket_id integer NOT NULL, escalated_to_identity_id integer,
      sla_event_id integer NOT NULL, reason text NOT NULL, status text NOT NULL
    );
    CREATE TABLE unified_notifications (
      id serial PRIMARY KEY, identity_id integer NOT NULL, category text NOT NULL,
      title text NOT NULL, message text NOT NULL, relevant_url text NOT NULL
    );
    CREATE TABLE audit_logs (
      id serial PRIMARY KEY, administrator_id integer, action text NOT NULL,
      entity_type text NOT NULL, entity_id text NOT NULL, details text
    );
    CREATE TABLE support_ticket_categories (
      id serial PRIMARY KEY, name text NOT NULL, is_active integer NOT NULL, sort_order integer NOT NULL
    );
    CREATE TABLE support_ticket_priorities (
      id serial PRIMARY KEY, name text NOT NULL, is_active integer NOT NULL, sort_order integer NOT NULL
    );
    CREATE TABLE support_complaint_categories (
      id serial PRIMARY KEY, name text NOT NULL, is_active integer NOT NULL, sort_order integer NOT NULL
    );
    CREATE TABLE support_notification_preferences (
      identity_id integer PRIMARY KEY, tickets_enabled integer NOT NULL DEFAULT 1,
      complaints_enabled integer NOT NULL DEFAULT 1, assignments_enabled integer NOT NULL DEFAULT 1,
      updated_at text
    );
  `);
  const database = createPostgresDatabase({
    connectionString: 'postgres://support:test@localhost:5432/support_test',
    Pool: class {
      constructor() { this.pool = new PGlitePool(pg); }
      query(sql, values) { return this.pool.query(sql, values); }
      connect() { return this.pool.connect(); }
      end() { return pg.close(); }
    }
  });
  return database;
}

test('support SLA uses async PostgreSQL queries and commits sweep changes', async () => {
  const db = await createDatabase();
  try {
    const hours = { 1: { start: '09:00', end: '17:00' }, 2: { start: '09:00', end: '17:00' },
      3: { start: '09:00', end: '17:00' }, 4: { start: '09:00', end: '17:00' },
      5: { start: '09:00', end: '17:00' } };
    await db.query(
      'INSERT INTO support_sla_calendars (department_id,timezone,weekly_hours_json,holiday_dates_json) VALUES ($1,$2,$3,$4)',
      [7, 'UTC', JSON.stringify(hours), JSON.stringify([])]
    );
    const deadline = await addSlaMinutes(db, '2026-12-18T16:30:00.000Z', 60, 7);
    assert.equal(deadline, '2026-12-21T09:30:00.000Z');

    await db.query(`INSERT INTO support_sla_policies (is_active,priority,department_id,first_response_minutes,resolution_minutes)
      VALUES (1,'HIGH',7,30,120)`);
    const ticketResult = await db.query(`INSERT INTO support_tickets
      (ticket_number,priority,department_id,status) VALUES ('IC-TKT-ASYNC','HIGH',7,'OPEN') RETURNING id`);
    const ticket = { id: ticketResult.rows[0].id, priority: 'HIGH', department_id: 7 };
    await createSlaEvents(db, ticket, new Date('2026-12-18T10:00:00.000Z'));
    const early = await runSlaSweep(db, new Date('2026-12-18T10:15:00.000Z'));
    const late = await runSlaSweep(db, new Date('2026-12-21T10:30:00.000Z'));
    assert.deepEqual(early, []);
    assert.deepEqual(late.map(event => event.eventType), ['FIRST_RESPONSE', 'RESOLUTION']);
    const events = await db.query('SELECT breached FROM support_sla_events WHERE ticket_id=$1 ORDER BY id', [ticket.id]);
    assert.deepEqual(events.rows.map(event => event.breached), [1, 1]);

    const rollbackTicket = await db.query(`INSERT INTO support_tickets
      (ticket_number,priority,department_id,status) VALUES ('IC-TKT-ROLLBACK','HIGH',7,'OPEN') RETURNING id`);
    const rollbackEvent = await db.query(`INSERT INTO support_sla_events
      (ticket_id,event_type,deadline_at,cycle_number) VALUES ($1,'FIRST_RESPONSE','2020-01-01T00:00:00.000Z',1) RETURNING id`,
    [rollbackTicket.rows[0].id]);
    await db.query('DROP TABLE audit_logs');
    await assert.rejects(runSlaSweep(db, new Date('2026-12-22T00:00:00.000Z')), /audit_logs/);
    const rolledBack = await db.query('SELECT breached FROM support_sla_events WHERE id=$1', [rollbackEvent.rows[0].id]);
    assert.equal(rolledBack.rows[0].breached, 0);
  } finally {
    await db.close();
  }
});

test('support routes preserve the SQLite development fallback with async handlers', async () => {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_PATH = ':memory:';
  const { db: sqlite, initializeDatabase } = require('../src/db/database');
  const { registerSupportRoutes } = require('../src/support/routes');
  const { runSlaSweep } = require('../src/support/sla');
  const express = require('express');
  initializeDatabase();
  assert.deepEqual(await runSlaSweep(sqlite, new Date('2026-12-22T12:00:00.000Z')), []);

  const app = express();
  registerSupportRoutes(app, {
    db: sqlite,
    projectRoot: process.cwd(),
    uploadStorage: { categoryDirectory: () => process.cwd() },
    requireSession: () => (req, res, next) => { req.session = { userType: 'recipient', userId: 1 }; next(); },
    requireCsrf: (req, res, next) => next(),
    requirePermission: () => (req, res, next) => next(),
    unifiedIdentity: async () => ({ id: 1 }),
    ensurePasswordResetIdentity: async () => null,
    safeDownloadFilename: value => value,
    validFileSignature: () => true,
    audit: () => {},
    safeJson: (value, fallback = []) => {
      try { return JSON.parse(value || ''); } catch { return fallback; }
    }
  });

  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/support/options`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.ok(Array.isArray(body.categories));
    assert.ok(Array.isArray(body.priorities));
    assert.ok(Array.isArray(body.complaintCategories));
  } finally {
    await new Promise(resolve => server.close(resolve));
    sqlite.close();
  }
});

test('support routes use asynchronous PostgreSQL queries in production mode', async () => {
  const db = await createDatabase();
  const { registerSupportRoutes } = require('../src/support/routes');
  const express = require('express');
  await db.query("INSERT INTO support_ticket_categories(name,is_active,sort_order) VALUES ('ACCOUNT',1,1)");
  await db.query("INSERT INTO support_ticket_priorities(name,is_active,sort_order) VALUES ('HIGH',1,1)");
  await db.query("INSERT INTO support_complaint_categories(name,is_active,sort_order) VALUES ('SERVICE',1,1)");

  const app = express();
  app.use(express.json());
  registerSupportRoutes(app, {
    db,
    projectRoot: process.cwd(),
    uploadStorage: { categoryDirectory: () => process.cwd() },
    requireSession: () => (req, res, next) => { req.session = { userType: 'recipient', userId: 1 }; next(); },
    requireCsrf: (req, res, next) => next(),
    requirePermission: () => (req, res, next) => next(),
    unifiedIdentity: async () => ({ id: 1 }),
    ensurePasswordResetIdentity: async () => null,
    safeDownloadFilename: value => value,
    validFileSignature: () => true,
    audit: () => {},
    safeJson: (value, fallback = []) => {
      try { return JSON.parse(value || ''); } catch { return fallback; }
    }
  });
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/support/options`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      categories: ['ACCOUNT'],
      priorities: ['HIGH'],
      complaintCategories: ['SERVICE']
    });

    const preferences = await fetch(`http://127.0.0.1:${server.address().port}/api/support/preferences`);
    assert.equal(preferences.status, 200);
    assert.deepEqual((await preferences.json()).preferences, {
      tickets_enabled: 1, complaints_enabled: 1, assignments_enabled: 1
    });
    const updated = await fetch(`http://127.0.0.1:${server.address().port}/api/support/preferences`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticketsEnabled: false, complaintsEnabled: true, assignmentsEnabled: false })
    });
    assert.equal(updated.status, 200);
    const saved = await db.query('SELECT tickets_enabled,complaints_enabled,assignments_enabled FROM support_notification_preferences WHERE identity_id=1');
    assert.deepEqual(saved.rows[0], { tickets_enabled: 0, complaints_enabled: 1, assignments_enabled: 0 });
  } finally {
    await new Promise(resolve => server.close(resolve));
    await db.close();
  }
});

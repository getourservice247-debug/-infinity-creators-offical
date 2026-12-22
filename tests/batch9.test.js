const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const bcrypt = require('bcryptjs');

const databasePath = path.join(__dirname, '..', 'data', 'batch9-test.sqlite');
process.env.NODE_ENV = 'test';
process.env.APP_URL = 'http://127.0.0.1';
process.env.DATABASE_PATH = databasePath;
process.env.UPLOAD_DIR = path.join(__dirname, '..', 'data', 'batch9-test-uploads');

function cookies(response) {
  const values = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [response.headers.get('set-cookie') || ''];
  return values.map(value => value.split(';')[0]).filter(Boolean).join('; ');
}

test('Batch 9 cross-module analytics filters, privacy, exports and schedule delivery status', async t => {
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.rmSync(databasePath + suffix, { force: true }); } catch (_) {}
  }
  const app = require('../src/app');
  const { db } = require('../src/db/database');
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const request = (url, options) => fetch(`http://127.0.0.1:${server.address().port}${url}`, options);

  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
    for (const suffix of ['', '-wal', '-shm']) {
      try { fs.rmSync(databasePath + suffix, { force: true }); } catch (_) {}
    }
    try { fs.rmSync(process.env.UPLOAD_DIR, { recursive: true, force: true }); } catch (_) {}
  });

  const role = db.prepare("SELECT id FROM roles WHERE name='SUPER_ADMIN'").get();
  const password = 'Batch9-Test-Password!';
  const adminId = Number(db.prepare(`
    INSERT INTO administrators(full_name,email,password_hash,role_id,is_active)
    VALUES (?,?,?,?,1)
  `).run('Batch 9 Admin', 'batch9-admin@test.example', await bcrypt.hash(password, 8), role.id).lastInsertRowid);
  const login = await request('/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'batch9-admin@test.example', password })
  });
  assert.equal(login.status, 200);
  const cookie = cookies(login);
  const csrf = (await (await request('/api/auth/csrf', { headers: { Cookie: cookie } })).json()).csrfToken;

  const departmentId = Number(db.prepare('INSERT INTO unified_departments(name,slug) VALUES (?,?)')
    .run('Batch 9 Analytics', 'batch9-analytics').lastInsertRowid);
  const otherDepartmentId = Number(db.prepare('INSERT INTO unified_departments(name,slug) VALUES (?,?)')
    .run('Batch 9 Other', 'batch9-other').lastInsertRowid);
  const recipientIds = [];
  for (const [suffix, department] of [['one', departmentId], ['two', otherDepartmentId]]) {
    const recipientId = Number(db.prepare('INSERT INTO recipients(recipient_id,full_name,email) VALUES (?,?,?)')
      .run(`B9-${suffix}`, `Batch Nine ${suffix}`, `private-${suffix}@example.test`).lastInsertRowid);
    recipientIds.push(recipientId);
    const identityId = Number(db.prepare(`
      INSERT INTO unified_user_identities(normalized_email,recipient_id,full_name)
      VALUES (?,?,?)
    `).run(`private-${suffix}@example.test`, recipientId, `Batch Nine ${suffix}`).lastInsertRowid);
    db.prepare('INSERT INTO unified_department_memberships(identity_id,department_id) VALUES (?,?)')
      .run(identityId, department);
  }

  const day = new Date().toISOString().slice(0, 10);
  const targetOrderId = Number(db.prepare(`
    INSERT INTO crm_orders(order_number,recipient_id,project_title,budget_minor,status,created_at)
    VALUES (?,?,?,?,?,?)
  `).run('B9-ORDER-1', recipientIds[0], 'Batch 9 Analytics', 50000, 'IN_PROGRESS', `${day}T08:00:00.000Z`).lastInsertRowid);
  db.prepare(`
    INSERT INTO support_tickets(ticket_number,identity_id,subject,description,category,department_id,created_at)
    SELECT 'B9-TICKET-1',id,'private subject','private description','GENERAL',?,?
    FROM unified_user_identities WHERE recipient_id=?
  `).run(departmentId, `${day}T09:00:00.000Z`, recipientIds[0]);
  db.prepare(`
    INSERT INTO support_tickets(ticket_number,identity_id,subject,description,category,department_id,created_at)
    SELECT 'B9-TICKET-2',id,'another private subject','another private description','GENERAL',?,?
    FROM unified_user_identities WHERE recipient_id=?
  `).run(otherDepartmentId, `${day}T09:00:00.000Z`, recipientIds[1]);
  db.prepare(`
    INSERT INTO finance_expenses(expense_number,department_id,category,amount_minor,expense_date,status)
    VALUES ('B9-EXP-1',?,'TEST',12500,?,'APPROVED')
  `).run(departmentId, day);
  db.prepare(`
    INSERT INTO finance_payments(transaction_id,recipient_id,order_id,amount_minor,payment_method,status,confirmed_at)
    VALUES ('B9-PAY-1',?,?,34500,'MANUAL','SUCCESSFUL',?)
  `).run(recipientIds[0], targetOrderId, `${day}T10:00:00.000Z`);
  const promotionId = Number(db.prepare(`
    INSERT INTO service_promotions(code,discount_type,discount_value,status)
    VALUES ('B9-PROMO','FIXED',10,'ACTIVE')
  `).run().lastInsertRowid);
  db.prepare(`
    INSERT INTO service_promotion_uses(promotion_id,recipient_id,order_id,discount_minor,used_at)
    VALUES (?,?,?,?,?)
  `).run(promotionId, recipientIds[0], targetOrderId, 5000, `${day}T10:00:00.000Z`);
  db.prepare(`
    INSERT INTO notification_history(recipient_id,channel,template_name,recipient_address,subject,delivery_status)
    VALUES (?,'EMAIL','PRIVATE-TEMPLATE','private-destination@example.test','private-subject','SENT')
  `).run(recipientIds[0]);

  const unauthorized = await request('/api/admin/analytics/v2/overview');
  assert.equal(unauthorized.status, 401);
  const baseRunCount = db.prepare('SELECT COUNT(*) AS count FROM analytics_report_runs').get().count;
  const query = `?from=${day}&to=${day}&department=${departmentId}`;
  const response = await request(`/api/admin/analytics/v2/overview${query}`, { headers: { Cookie: cookie } });
  assert.equal(response.status, 200, await response.clone().text());
  const metrics = await response.json();
  assert.equal(metrics.crm.orders, 1);
  assert.equal(metrics.support.tickets, 1);
  assert.equal(metrics.finance.expensesMinor, 12500);
  assert.equal(metrics.finance.recordedRevenueMinor, 34500);
  assert.deepEqual(metrics.finance.recordedRevenueByCurrency, [{ currency: 'PKR', totalMinor: 34500 }]);
  assert.equal(metrics.promotions.uses, 1);
  assert.equal(metrics.promotions.discountMinor, 5000);
  assert.equal(metrics.notifications.sent, 1);
  assert.equal(metrics.integrations.appointments, 'not_configured');
  assert.equal(JSON.stringify(metrics).includes('private-'), false);

  const restrictedRoleId = Number(db.prepare('INSERT INTO roles(name,permissions) VALUES (?,?)')
    .run('BATCH9_NO_ANALYTICS', '[]').lastInsertRowid);
  const restrictedPassword = 'Batch9-Restricted-Password!';
  db.prepare('INSERT INTO administrators(full_name,email,password_hash,role_id,is_active) VALUES (?,?,?,?,1)')
    .run('Batch 9 Restricted', 'batch9-restricted@test.example', await bcrypt.hash(restrictedPassword, 8), restrictedRoleId);
  const restrictedLogin = await request('/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'batch9-restricted@test.example', password: restrictedPassword })
  });
  assert.equal(restrictedLogin.status, 200);
  const forbidden = await request('/api/admin/analytics/v2/overview', { headers: { Cookie: cookies(restrictedLogin) } });
  assert.equal(forbidden.status, 403);

  const filteredOut = await request(`/api/admin/analytics/v2/overview?from=2000-01-01&to=2000-01-02&department=batch9-other`, {
    headers: { Cookie: cookie }
  });
  assert.equal(filteredOut.status, 200);
  assert.equal((await filteredOut.json()).crm.orders, 0);
  assert.equal((await request('/api/admin/analytics/v2/overview?department=unknown', { headers: { Cookie: cookie } })).status, 400);

  const csv = await request(`/api/admin/analytics/v2/export.csv${query}`, { headers: { Cookie: cookie } });
  assert.equal(csv.status, 200);
  const csvText = await csv.text();
  assert.match(csvText, /"finance","recordedRevenueMinor","34500"/);
  assert.match(csvText, /"notifications","sent","1"/);
  assert.doesNotMatch(csvText, /private-(one|two)|private-destination|private-subject/);

  const trends = await request(`/api/admin/analytics/v2/trends${query}`, { headers: { Cookie: cookie } });
  assert.equal(trends.status, 200);
  assert.equal((await trends.json()).orders.length, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM analytics_report_runs').get().count, baseRunCount);

  db.prepare(`
    INSERT INTO support_tickets(ticket_number,identity_id,subject,description,category,department_id,created_at)
    SELECT 'B9-TICKET-LATE',id,'late private subject','private description','GENERAL',?,?
    FROM unified_user_identities WHERE recipient_id=?
  `).run(departmentId, `${day}T20:00:00.000Z`, recipientIds[0]);
  const timezoneUpdate = await request('/api/admin/analytics/v2/settings', {
    method: 'PUT',
    headers: { Cookie: cookie, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' },
    body: JSON.stringify({ timezone: 'Asia/Karachi' })
  });
  assert.equal(timezoneUpdate.status, 200);
  const nextDay = new Date(Date.parse(`${day}T00:00:00.000Z`) + 86400000).toISOString().slice(0, 10);
  const timezoneRange = await request(`/api/admin/analytics/v2/overview?from=${nextDay}&to=${nextDay}&department=${departmentId}`, {
    headers: { Cookie: cookie }
  });
  assert.equal(timezoneRange.status, 200);
  assert.equal((await timezoneRange.json()).support.tickets, 1);

  const createSchedule = await request('/api/admin/analytics/v2/schedules', {
    method: 'POST',
    headers: { Cookie: cookie, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Batch 9 department report',
      reportType: 'crm',
      frequency: 'DAILY',
      timezone: 'UTC',
      nextRunAt: new Date(Date.now() + 86400000).toISOString(),
      department: String(departmentId)
    })
  });
  assert.equal(createSchedule.status, 201);
  const scheduleId = (await createSchedule.json()).id;
  const schedules = await (await request('/api/admin/analytics/v2/schedules', { headers: { Cookie: cookie } })).json();
  assert.equal(schedules.schedules[0].deliveryStatus, 'NOT_CONFIGURED');
  assert.equal(JSON.stringify(schedules).includes('batch9-admin@test.example'), false);
  const run = await request(`/api/admin/analytics/v2/schedules/${scheduleId}/run`, {
    method: 'POST',
    headers: { Cookie: cookie, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' },
    body: '{}'
  });
  assert.equal(run.status, 200);
  assert.equal((await run.json()).deliveryStatus, 'NOT_CONFIGURED');
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM analytics_report_runs WHERE schedule_id=?').get(scheduleId).count, 1);
});

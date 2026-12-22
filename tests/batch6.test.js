const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const bcrypt = require('bcryptjs');

const projectRoot = path.resolve(__dirname, '..');
const suffix = `${process.pid}-${Date.now()}`;
const dataRoot = path.join(projectRoot, 'data');
const dbPath = path.join(dataRoot, `test-batch6-${suffix}.db`);
const uploadPath = path.join(dataRoot, `test-batch6-uploads-${suffix}`);
process.env.NODE_ENV = 'test';
process.env.APP_URL = 'http://127.0.0.1:3006';
process.env.DATABASE_PATH = dbPath;
process.env.UPLOAD_DIR = uploadPath;

for (const part of ['', '-shm', '-wal']) fs.rmSync(dbPath + part, { force: true });

const app = require('../src/app');
const { db } = require('../src/db/database');

async function loginAdmin(port, email, password) {
  const response = await fetch(`http://127.0.0.1:${port}/api/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password })
  });
  assert.equal(response.status, 200);
  const cookie = (response.headers.get('set-cookie') || '').split(';')[0];
  const csrfToken = (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`, {
    headers: { Cookie: cookie }
  }).then(result => result.json())).csrfToken;
  return { cookie, csrfToken };
}

async function registerCustomer(port, username) {
  const response = await fetch(`http://127.0.0.1:${port}/api/recipient/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: `Batch 6 ${username}`,
      username,
      email: `${username}@example.test`,
      password: `Batch6-${username}-Password!`,
      phone: '+920000000006',
      country: 'Pakistan',
      city: 'Karachi',
      accountType: 'INDIVIDUAL'
    })
  });
  assert.equal(response.status, 201);
  const body = await response.json();
  const cookie = (response.headers.get('set-cookie') || '').split(';')[0];
  const csrfToken = (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`, {
    headers: { Cookie: cookie }
  }).then(result => result.json())).csrfToken;
  const identity = db.prepare(`
    SELECT i.id FROM unified_user_identities i JOIN recipients r ON r.id=i.recipient_id
    WHERE r.recipient_id=?
  `).get(body.recipientId);
  return { cookie, csrfToken, identityId: identity.id };
}

test('Batch 6 appointments enforce RBAC, timezone schedules, overlap, history and notifications', async () => {
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const port = server.address().port;
  try {
    for (const route of ['/appointments', '/admin/appointments']) {
      const response = await fetch(`http://127.0.0.1:${port}${route}`);
      assert.equal(response.status, 200);
      assert.match(await response.text(), /appointments-i18n\.js/);
    }

    for (const table of [
      'appointment_staff',
      'appointment_schedules',
      'appointment_slots',
      'appointment_bookings',
      'appointment_booking_status_history'
    ]) {
      assert.equal(db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name=?").get(table).count, 1);
    }
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/appointments`)).status, 401);

    const roleName = `BATCH6_MANAGER_${suffix}`;
    const roleId = Number(db.prepare('INSERT INTO roles (name,permissions) VALUES (?,?)')
      .run(roleName, JSON.stringify(['crm:manage'])).lastInsertRowid);
    const adminEmail = `batch6-admin-${suffix}@example.test`;
    const adminPassword = `Batch6-Admin-${suffix}-Password!`;
    const adminId = Number(db.prepare(`
      INSERT INTO administrators (full_name,email,password_hash,role_id,is_active)
      VALUES ('Batch 6 Manager',?,?,?,1)
    `).run(adminEmail, await bcrypt.hash(adminPassword, 8), roleId).lastInsertRowid);
    db.prepare(`
      INSERT INTO unified_user_identities (username,normalized_email,administrator_id,full_name,account_status)
      VALUES (?,?,?,'Batch 6 Manager','ACTIVE')
    `).run(`batch6-manager-${suffix}`, adminEmail, adminId);
    const manager = await loginAdmin(port, adminEmail, adminPassword);
    const staffIdentity = db.prepare('SELECT id FROM unified_user_identities WHERE administrator_id=?').get(adminId);
    assert.ok(staffIdentity);
    db.prepare(`
      INSERT INTO organization_employees (employee_id,identity_id,employment_status)
      VALUES (?,?, 'ACTIVE')
    `).run(`EMP-B6-${suffix}`, staffIdentity.id);

    const employeeResponse = await fetch(`http://127.0.0.1:${port}/api/admin/appointments/employees`, {
      headers: { Cookie: manager.cookie }
    });
    assert.equal(employeeResponse.status, 200);
    const employee = (await employeeResponse.json()).employees[0];
    const addStaff = await fetch(`http://127.0.0.1:${port}/api/admin/appointments/staff`, {
      method: 'POST',
      headers: { Cookie: manager.cookie, 'X-CSRF-Token': manager.csrfToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ identityId: employee.identity_id })
    });
    assert.equal(addStaff.status, 201);
    const staffId = (await addStaff.json()).staffId;

    const today = new Date();
    const targetDay = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + 1));
    const day = targetDay.getUTCDay();
    const date = targetDay.toISOString().slice(0, 10);
    const scheduleBody = {
      staffId,
      weekday: day,
      startTime: '09:00',
      endTime: '17:00',
      timezone: 'UTC',
      effectiveFrom: new Date().toISOString().slice(0, 10)
    };
    const schedule = await fetch(`http://127.0.0.1:${port}/api/admin/appointments/schedules`, {
      method: 'POST',
      headers: { Cookie: manager.cookie, 'X-CSRF-Token': manager.csrfToken, 'Content-Type': 'application/json' },
      body: JSON.stringify(scheduleBody)
    });
    assert.equal(schedule.status, 201);
    const duplicateSchedule = await fetch(`http://127.0.0.1:${port}/api/admin/appointments/schedules`, {
      method: 'POST',
      headers: { Cookie: manager.cookie, 'X-CSRF-Token': manager.csrfToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...scheduleBody, startTime: '10:00', endTime: '12:00' })
    });
    assert.equal(duplicateSchedule.status, 409);

    const categoryId = Number(db.prepare('INSERT INTO crm_service_categories (name,slug) VALUES (?,?)')
      .run(`Batch 6 ${suffix}`, `batch6-${suffix}`).lastInsertRowid);
    const serviceId = Number(db.prepare(`
      INSERT INTO crm_services (category_id,name,slug,is_active,is_public)
      VALUES (?, 'Consultation', ?, 1, 1)
    `).run(categoryId, `batch6-consult-${suffix}`).lastInsertRowid);
    const startsAt = `${date}T10:00:00.000Z`;
    const endsAt = `${date}T10:30:00.000Z`;
    const slotBody = { staffId, serviceId, startsAt, endsAt, timezone: 'UTC' };
    const addSlot = await fetch(`http://127.0.0.1:${port}/api/admin/appointments/slots`, {
      method: 'POST',
      headers: { Cookie: manager.cookie, 'X-CSRF-Token': manager.csrfToken, 'Content-Type': 'application/json' },
      body: JSON.stringify(slotBody)
    });
    assert.equal(addSlot.status, 201);
    const slotId = (await addSlot.json()).slotId;
    const overlappingSlot = await fetch(`http://127.0.0.1:${port}/api/admin/appointments/slots`, {
      method: 'POST',
      headers: { Cookie: manager.cookie, 'X-CSRF-Token': manager.csrfToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...slotBody, startsAt: `${date}T10:15:00.000Z`, endsAt: `${date}T10:45:00.000Z` })
    });
    assert.equal(overlappingSlot.status, 409);

    const customer = await registerCustomer(port, `batch6-customer-${suffix}`);
    const preferences = await fetch(`http://127.0.0.1:${port}/api/preferences`, {
      method: 'PUT',
      headers: { Cookie: customer.cookie, 'X-CSRF-Token': customer.csrfToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ language: 'ur', theme: 'light', timezone: 'Asia/Karachi' })
    });
    assert.equal(preferences.status, 200);
    assert.equal((await preferences.json()).preferences.language, 'ur');
    assert.equal(db.prepare(`
      SELECT language FROM unified_user_preferences WHERE identity_id=?
    `).get(customer.identityId).language, 'ur');

    const available = await fetch(`http://127.0.0.1:${port}/api/appointments/slots?from=${encodeURIComponent(new Date().toISOString())}&to=${encodeURIComponent(new Date(Date.now() + 7 * 86400000).toISOString())}`);
    assert.equal(available.status, 200);
    assert.ok((await available.json()).slots.some(slot => slot.id === slotId));
    const bookingResponse = await fetch(`http://127.0.0.1:${port}/api/appointments/bookings`, {
      method: 'POST',
      headers: { Cookie: customer.cookie, 'X-CSRF-Token': customer.csrfToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ slotId, serviceId, timezone: 'Asia/Karachi', note: 'Batch 6 test booking' })
    });
    assert.equal(bookingResponse.status, 201);
    const bookingId = (await bookingResponse.json()).booking.id;
    assert.equal(db.prepare('SELECT status FROM appointment_bookings WHERE id=?').get(bookingId).status, 'REQUESTED');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM appointment_booking_status_history WHERE booking_id=?').get(bookingId).count, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM notification_history WHERE template_name='appointment.requested'").get().count, 2);

    const updateStatus = await fetch(`http://127.0.0.1:${port}/api/admin/appointments/bookings/${bookingId}`, {
      method: 'PATCH',
      headers: { Cookie: manager.cookie, 'X-CSRF-Token': manager.csrfToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'CONFIRMED', note: 'Confirmed for the customer' })
    });
    assert.equal(updateStatus.status, 200);
    const history = await fetch(`http://127.0.0.1:${port}/api/admin/appointments/bookings/${bookingId}/history`, {
      headers: { Cookie: manager.cookie }
    });
    assert.equal((await history.json()).history.length, 2);

    const cancellation = await fetch(`http://127.0.0.1:${port}/api/appointments/bookings/${bookingId}/cancel`, {
      method: 'POST', headers: { Cookie: customer.cookie, 'X-CSRF-Token': customer.csrfToken }
    });
    assert.equal(cancellation.status, 200);
    assert.equal(db.prepare('SELECT status FROM appointment_slots WHERE id=?').get(slotId).status, 'OPEN');
    const secondBooking = await fetch(`http://127.0.0.1:${port}/api/appointments/bookings`, {
      method: 'POST',
      headers: { Cookie: customer.cookie, 'X-CSRF-Token': customer.csrfToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ slotId, serviceId, timezone: 'UTC' })
    });
    assert.equal(secondBooking.status, 201);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM appointment_booking_status_history WHERE booking_id=?').get(bookingId).count, 3);

    const translations = fs.readFileSync(path.join(projectRoot, 'public', 'assets', 'js', 'appointments-i18n.js'), 'utf8');
    assert.match(translations, /ur:\s*\{/);
    assert.match(translations, /ur-PK/);
    assert.match(translations, /professional translation review/);
  } finally {
    await new Promise(resolve => server.close(resolve));
    db.close();
    for (const part of ['', '-shm', '-wal']) fs.rmSync(dbPath + part, { force: true });
    fs.rmSync(uploadPath, { recursive: true, force: true });
  }
});

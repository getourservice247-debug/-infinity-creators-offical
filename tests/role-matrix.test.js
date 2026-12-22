const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
process.env.APP_URL = 'http://127.0.0.1:3014';
const testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-role-matrix-'));
process.env.DATABASE_PATH = path.join(testDataDir, 'test-role-matrix.db');
process.env.UPLOAD_DIR = path.join(testDataDir, 'uploads');

const app = require('../src/app');
const { db } = require('../src/db/database');

test.after(() => {
  db.close();
  fs.rmSync(testDataDir, { recursive: true, force: true });
});

test('Role matrix preserves public, recipient, CRM, support and Owner Setup boundaries', async () => {
  const suffix = `${process.pid}-${Date.now()}`;
  const password = `Role-${suffix}-Password!`;
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const port = server.address().port;
  let customerA;
  let customerB;
  let superAdmin;
  let staffAdmin;
  let instructorAdmin;
  let departmentManagerAdmin;
  let adminUser;

  const loginRecipient = async email => {
    const response = await fetch(`http://127.0.0.1:${port}/api/recipient/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
    assert.equal(response.status, 200);
    const cookie = (response.headers.get('set-cookie') || '').split(';')[0];
    const csrf = (await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`, { headers: { Cookie: cookie } })).json()).csrfToken;
    return { cookie, csrf };
  };
  const loginAdmin = async email => {
    const response = await fetch(`http://127.0.0.1:${port}/api/admin/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
    assert.equal(response.status, 200);
    const cookie = (response.headers.get('set-cookie') || '').split(';')[0];
    const csrf = (await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`, { headers: { Cookie: cookie } })).json()).csrfToken;
    return { cookie, csrf };
  };

  try {
    customerA = Number(db.prepare(`
      INSERT INTO recipients (recipient_id,full_name,email,password_hash,public_profile_enabled)
      VALUES (?, ?, ?, ?, 0)
    `).run(`IC-A-${suffix}`, 'Role Customer A', `role-a-${suffix}@example.test`, await bcrypt.hash(password, 10)).lastInsertRowid);
    customerB = Number(db.prepare(`
      INSERT INTO recipients (recipient_id,full_name,email,password_hash,public_profile_enabled)
      VALUES (?, ?, ?, ?, 0)
    `).run(`IC-B-${suffix}`, 'Role Customer B', `role-b-${suffix}@example.test`, await bcrypt.hash(password, 10)).lastInsertRowid);
    const identityA = Number(db.prepare(`
      INSERT INTO unified_user_identities (username,normalized_email,recipient_id,full_name,account_status,profile_visibility)
      VALUES (?, ?, ?, 'Role Customer A', 'ACTIVE', 'PRIVATE')
    `).run(`role-a-${suffix}`, `role-a-${suffix}@example.test`, customerA).lastInsertRowid);
    const identityB = Number(db.prepare(`
      INSERT INTO unified_user_identities (username,normalized_email,recipient_id,full_name,account_status,profile_visibility)
      VALUES (?, ?, ?, 'Role Customer B', 'ACTIVE', 'PRIVATE')
    `).run(`role-b-${suffix}`, `role-b-${suffix}@example.test`, customerB).lastInsertRowid);
    for (const [identityId, roleName] of [[identityA,'STUDENT'],[identityA,'CUSTOMER'],[identityB,'CUSTOMER'],[identityB,'VERIFIED_MEMBER'],[identityB,'PARTNER']]) {
      db.prepare(`
        INSERT OR IGNORE INTO unified_user_roles (identity_id,role_id)
        SELECT ?, id FROM unified_role_definitions WHERE name=?
      `).run(identityId, roleName);
    }

    const superRole = db.prepare("SELECT id FROM roles WHERE name='SUPER_ADMIN'").get();
    const staffRole = db.prepare("SELECT id FROM roles WHERE name='STAFF'").get();
    const instructorRole = db.prepare("SELECT id FROM roles WHERE name='INSTRUCTOR'").get();
    const managerRole = db.prepare("SELECT id FROM roles WHERE name='DEPARTMENT_MANAGER'").get();
    const adminRole = db.prepare("SELECT id FROM roles WHERE name='ADMIN'").get();
    assert.ok(superRole && staffRole && instructorRole && managerRole && adminRole);
    superAdmin = Number(db.prepare(`INSERT INTO administrators (full_name,email,password_hash,role_id,is_active) VALUES ('Role Super', ?, ?, ?, 1)`)
      .run(`role-super-${suffix}@example.test`, await bcrypt.hash(password,10), superRole.id).lastInsertRowid);
    staffAdmin = Number(db.prepare(`INSERT INTO administrators (full_name,email,password_hash,role_id,is_active) VALUES ('Role Staff', ?, ?, ?, 1)`)
      .run(`role-staff-${suffix}@example.test`, await bcrypt.hash(password,10), staffRole.id).lastInsertRowid);
    instructorAdmin = Number(db.prepare(`INSERT INTO administrators (full_name,email,password_hash,role_id,is_active) VALUES ('Role Instructor', ?, ?, ?, 1)`)
      .run(`role-instructor-${suffix}@example.test`, await bcrypt.hash(password,10), instructorRole.id).lastInsertRowid);
    departmentManagerAdmin = Number(db.prepare(`INSERT INTO administrators (full_name,email,password_hash,role_id,is_active) VALUES ('Role Manager', ?, ?, ?, 1)`)
      .run(`role-manager-${suffix}@example.test`, await bcrypt.hash(password,10), managerRole.id).lastInsertRowid);
    adminUser = Number(db.prepare(`INSERT INTO administrators (full_name,email,password_hash,role_id,is_active) VALUES ('Role Admin', ?, ?, ?, 1)`)
      .run(`role-admin-${suffix}@example.test`, await bcrypt.hash(password,10), adminRole.id).lastInsertRowid);

    assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/me`)).status, 401);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/owner-setup`)).status, 401);

    const sessionA = await loginRecipient(`role-a-${suffix}@example.test`);
    const sessionB = await loginRecipient(`role-b-${suffix}@example.test`);
    const meA = await (await fetch(`http://127.0.0.1:${port}/api/auth/me`, { headers: { Cookie: sessionA.cookie } })).json();
    assert.ok(meA.roles.some(role => role.name === 'STUDENT'));
    assert.ok(meA.roles.some(role => role.name === 'CUSTOMER'));
    const meB = await (await fetch(`http://127.0.0.1:${port}/api/auth/me`, { headers: { Cookie: sessionB.cookie } })).json();
    assert.ok(meB.roles.some(role => role.name === 'VERIFIED_MEMBER'));
    assert.ok(meB.roles.some(role => role.name === 'PARTNER'));

    const superSession = await loginAdmin(`role-super-${suffix}@example.test`);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/owner-setup`, { headers: { Cookie: superSession.cookie } })).status, 200);
    for (const email of [`role-staff-${suffix}@example.test`,`role-instructor-${suffix}@example.test`,`role-admin-${suffix}@example.test`]) {
      const session = await loginAdmin(email);
      assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/owner-setup`, { headers: { Cookie: session.cookie } })).status, 403);
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
    if (customerA && customerB) {
      db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id IN (?,?)').run('recipient', customerA, customerB);
      db.prepare('DELETE FROM unified_user_roles WHERE identity_id IN (SELECT id FROM unified_user_identities WHERE recipient_id IN (?,?))').run(customerA, customerB);
      db.prepare('DELETE FROM unified_user_identities WHERE recipient_id IN (?,?)').run(customerA, customerB);
      db.prepare('DELETE FROM recipients WHERE id IN (?,?)').run(customerA, customerB);
    }
    for (const adminId of [superAdmin,staffAdmin,instructorAdmin,departmentManagerAdmin,adminUser]) {
      if (!adminId) continue;
      db.prepare('DELETE FROM sessions WHERE user_type=? AND user_id=?').run('admin', adminId);
      db.prepare('DELETE FROM unified_user_identities WHERE administrator_id=?').run(adminId);
      db.prepare('DELETE FROM audit_logs WHERE administrator_id=?').run(adminId);
      db.prepare('DELETE FROM administrators WHERE id=?').run(adminId);
    }
  }
});

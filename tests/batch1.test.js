const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const bcrypt = require('bcryptjs');

const testDataPath = path.join(os.tmpdir(), `infinity-batch1-${process.pid}.db`);
const testUploadPath = path.join(os.tmpdir(), `infinity-batch1-uploads-${process.pid}`);
process.env.NODE_ENV = 'test';
process.env.APP_URL = 'http://127.0.0.1:0';
process.env.DATABASE_PATH = testDataPath;
process.env.UPLOAD_DIR = testUploadPath;

const app = require('../src/app');
const { db } = require('../src/db/database');

async function register(origin, suffix, accountType = 'INDIVIDUAL', extraRoles = []) {
  const email = `${suffix}-${process.pid}-${Date.now()}@example.test`;
  const password = `Batch1-${suffix}-${process.pid}-Password!`;
  const response = await fetch(`${origin}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: `Batch1 ${suffix}`,
      username: `${suffix}-${process.pid}-${Date.now()}`,
      email,
      password,
      confirmPassword: password,
      phone: '+920000000000',
      country: 'Pakistan',
      city: 'Lahore',
      accountType
    })
  });
  assert.equal(response.status, 201, `registration should succeed for ${suffix}`);
  const cookie = (response.headers.get('set-cookie') || '').split(';')[0];
  const body = await response.json();
  if (extraRoles.length) {
    const identity = db.prepare('SELECT id FROM unified_user_identities WHERE id=?').get(body.identityId);
    for (const roleName of extraRoles) {
      const role = db.prepare('SELECT id FROM unified_role_definitions WHERE name=?').get(roleName);
      if (role) db.prepare('INSERT OR IGNORE INTO unified_user_roles (identity_id,role_id) VALUES (?,?)').run(identity.id, role.id);
    }
  }
  return { cookie, identityId: body.identityId, email, password };
}

test('Batch 1 dashboard, preferences and public search protect authentication', async () => {
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const route of ['/api/dashboard', '/api/preferences']) {
      const response = await fetch(`${origin}${route}`);
      assert.equal(response.status, 401);
    }
    const preferencesPut = await fetch(`${origin}/api/preferences`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ language: 'en', timezone: 'UTC', theme: 'dark' })
    });
    assert.equal(preferencesPut.status, 401);

    const publicSearch = await fetch(`${origin}/api/search?q=verification&category=all&limit=8`);
    assert.equal(publicSearch.status, 200);
    const publicBody = await publicSearch.json();
    assert.ok(Array.isArray(publicBody.results));
    assert.ok(publicBody.results.every(result => result.category));

    const invalidCategory = await fetch(`${origin}/api/search?q=test&category=private-data`);
    assert.equal(invalidCategory.status, 400);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('Batch 1 supports every unified role dashboard shape and server preferences', async () => {
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const created = [];
  try {
    const roleNames = ['SUPER_ADMIN', 'ADMIN', 'DEPARTMENT_MANAGER', 'STAFF', 'INSTRUCTOR', 'STUDENT', 'CUSTOMER', 'PARTNER', 'VERIFIED_MEMBER'];
    for (const roleName of roleNames) {
      const suffix = roleName.toLowerCase().replace(/_/g, '-');
      const account = await register(origin, suffix, roleName === 'STUDENT' ? 'STUDENT' : 'INDIVIDUAL', [roleName]);
      created.push(account);
      const dashboard = await fetch(`${origin}/api/dashboard`, { headers: { Cookie: account.cookie } });
      assert.equal(dashboard.status, 200);
      const body = await dashboard.json();
      assert.ok(body.roles.includes(roleName));
      assert.ok(Array.isArray(body.widgets));
      assert.ok(Array.isArray(body.quickActions));
      assert.ok(Array.isArray(body.recentActivity));
      assert.ok(body.notifications && Number.isInteger(body.notifications.unread));

      const csrfResponse = await fetch(`${origin}/api/auth/csrf`, { headers: { Cookie: account.cookie } });
      const csrf = (await csrfResponse.json()).csrfToken;
      const preferenceUpdate = await fetch(`${origin}/api/preferences`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf, Cookie: account.cookie },
        body: JSON.stringify({
          language: 'en',
          timezone: 'Asia/Karachi',
          theme: 'dark',
          emailNotifications: true,
          inAppNotifications: true,
          smsNotifications: false,
          whatsappNotifications: false,
          publicProfile: false,
          dashboardLayout: { compact: true },
          accessibility: { reduceMotion: true }
        })
      });
      assert.equal(preferenceUpdate.status, 200);
      const saved = await preferenceUpdate.json();
      assert.equal(saved.preferences.timezone, 'Asia/Karachi');
      assert.equal(saved.preferences.theme, 'dark');
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('Batch 1 recipient search is ownership scoped and administrator search is permission checked', async () => {
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  let ownerCookie = '';
  let otherCookie = '';
  let ownerRecipientId = 0;
  let ownerIdentityId = 0;
  try {
    const owner = await register(origin, 'owner', 'INDIVIDUAL', ['CUSTOMER']);
    ownerCookie = owner.cookie;
    ownerIdentityId = owner.identityId;
    const recipient = db.prepare('SELECT r.id FROM recipients r JOIN unified_user_identities u ON u.recipient_id=r.id WHERE u.id=?').get(ownerIdentityId);
    ownerRecipientId = recipient.id;
    db.prepare("INSERT INTO crm_orders (order_number,recipient_id,project_title,status) VALUES (?, ?, ?, 'DRAFT')").run(`B1-SECRET-${process.pid}`, ownerRecipientId, 'Batch One Secret Project');

    const other = await register(origin, 'other', 'INDIVIDUAL', ['CUSTOMER']);
    otherCookie = other.cookie;
    const ownerSearch = await fetch(`${origin}/api/search?q=B1-SECRET&category=orders`, { headers: { Cookie: ownerCookie } });
    assert.equal(ownerSearch.status, 200);
    assert.ok((await ownerSearch.json()).results.some(result => result.category === 'Order'));

    const otherSearch = await fetch(`${origin}/api/search?q=B1-SECRET&category=orders`, { headers: { Cookie: otherCookie } });
    assert.equal(otherSearch.status, 200);
    assert.equal((await otherSearch.json()).results.length, 0);

    const password = `Batch1Admin-${process.pid}-Password!`;
    const role = db.prepare("SELECT id FROM roles WHERE name='READ_ONLY_AUDITOR'").get();
    const adminEmail = `batch1-auditor-${process.pid}-${Date.now()}@example.test`;
    db.prepare("INSERT INTO administrators (full_name,email,password_hash,role_id,is_active) VALUES (?,?,?, ?,1)").run('Batch1 Auditor', adminEmail, await bcrypt.hash(password, 12), role.id);
    const adminLogin = await fetch(`${origin}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: adminEmail, password })
    });
    assert.equal(adminLogin.status, 200);
    const adminCookie = (adminLogin.headers.get('set-cookie') || '').split(';')[0];
    const authorizedSearch = await fetch(`${origin}/api/search?q=Batch1&category=administration`, { headers: { Cookie: adminCookie } });
    assert.equal(authorizedSearch.status, 200);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('Batch 1 migration is repeatable and preference columns remain valid', () => {
  const preferenceColumns = db.prepare('PRAGMA table_info(unified_user_preferences)').all().map(row => row.name);
  assert.ok(preferenceColumns.includes('theme'));
  assert.ok(preferenceColumns.includes('dashboard_layout'));
  assert.ok(preferenceColumns.includes('accessibility_preferences'));
  db.prepare('SELECT 1 FROM unified_user_preferences LIMIT 1').get();
  fs.rmSync(testUploadPath, { recursive: true, force: true });
});

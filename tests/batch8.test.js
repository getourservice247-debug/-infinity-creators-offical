const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const bcrypt = require('bcryptjs');

const projectRoot = path.resolve(__dirname, '..');
const dbPath = path.join(projectRoot, 'data', 'test-batch8.db');
const uploadPath = path.join(projectRoot, 'data', 'test-batch8-uploads');
process.env.NODE_ENV = 'test';
process.env.APP_URL = 'http://127.0.0.1:3088';
process.env.DATABASE_PATH = dbPath;
process.env.UPLOAD_DIR = uploadPath;
for (const suffix of ['', '-shm', '-wal']) fs.rmSync(dbPath + suffix, { force: true });

const app = require('../src/app');
const { db } = require('../src/db/database');

async function createAdmin(email, roleName, permissions) {
  let role = db.prepare('SELECT id FROM roles WHERE name=?').get(roleName);
  if (!role) {
    role = { id: Number(db.prepare('INSERT INTO roles (name,permissions) VALUES (?,?)')
      .run(roleName, JSON.stringify(permissions)).lastInsertRowid) };
  }
  const password = `Batch8-${process.pid}-Password!`;
  const adminId = Number(db.prepare(`INSERT INTO administrators
    (full_name,email,password_hash,role_id,is_active) VALUES (?,?,?,?,1)`)
    .run(`Batch 8 ${roleName}`, email, await bcrypt.hash(password, 8), role.id).lastInsertRowid);
  return { adminId, email, password };
}

async function login(port, account) {
  const response = await fetch(`http://127.0.0.1:${port}/api/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: account.email, password: account.password })
  });
  assert.equal(response.status, 200);
  return (response.headers.get('set-cookie') || '').split(';')[0];
}

test('Batch 8 admin dashboard scopes statistics and protects Owner Setup', async () => {
  const suffix = `${process.pid}-${Date.now()}`;
  const superAdmin = await createAdmin(`batch8-super-${suffix}@example.test`, 'SUPER_ADMIN', ['*']);
  const scopedAdmin = await createAdmin(`batch8-dept-${suffix}@example.test`, `BATCH8_DEPT_${suffix}`, [
    'documents:read', 'audit:read', 'account.view'
  ]);
  let departmentId;
  let identityId;
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const port = server.address().port;

  try {
    const superCookie = await login(port, superAdmin);
    const dashboardResponse = await fetch(`http://127.0.0.1:${port}/api/admin/dashboard`, {
      headers: { Cookie: superCookie }
    });
    assert.equal(dashboardResponse.status, 200);
    const dashboard = await dashboardResponse.json();
    assert.equal(dashboard.scope, 'GLOBAL');
    assert.equal(dashboard.access.credentials, true);
    assert.equal(dashboard.access.audit, true);
    assert.equal(dashboard.documents, db.prepare('SELECT COUNT(*) AS count FROM documents').get().count);
    assert.ok(Array.isArray(dashboard.verificationTrend));

    identityId = Number(db.prepare(`INSERT INTO unified_user_identities
      (username,normalized_email,administrator_id,full_name)
      VALUES (?,?,?,'Batch 8 Department Admin')`)
      .run(`batch8-${suffix}`, `batch8-identity-${suffix}@example.test`, scopedAdmin.adminId).lastInsertRowid);
    departmentId = Number(db.prepare('INSERT INTO unified_departments (name,slug) VALUES (?,?)')
      .run(`Batch 8 Department ${suffix}`, `batch8-${suffix}`).lastInsertRowid);
    db.prepare(`INSERT INTO organization_employees (employee_id,identity_id,department_id)
      VALUES (?,?,?)`).run(`B8-${suffix}`, identityId, departmentId);

    const scopedCookie = await login(port, scopedAdmin);
    const scopedResponse = await fetch(`http://127.0.0.1:${port}/api/admin/dashboard`, {
      headers: { Cookie: scopedCookie }
    });
    assert.equal(scopedResponse.status, 200);
    const scopedDashboard = await scopedResponse.json();
    assert.equal(scopedDashboard.scope, 'DEPARTMENT');
    assert.equal(scopedDashboard.access.credentials, false);
    assert.equal(scopedDashboard.documents, null);
    assert.equal(scopedDashboard.recipients, null);
    assert.deepEqual(scopedDashboard.recentAudit, []);
    assert.equal(scopedDashboard.access.organization, true);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/owner-setup`, {
      headers: { Cookie: scopedCookie }
    })).status, 403);
  } finally {
    await new Promise(resolve => server.close(resolve));
    if (departmentId) db.prepare('DELETE FROM organization_employees WHERE department_id=?').run(departmentId);
    for (const account of [superAdmin, scopedAdmin]) {
      db.prepare("DELETE FROM sessions WHERE user_type='admin' AND user_id=?").run(account.adminId);
      db.prepare('DELETE FROM audit_logs WHERE administrator_id=?').run(account.adminId);
      db.prepare('DELETE FROM unified_user_identities WHERE administrator_id=?').run(account.adminId);
      db.prepare('DELETE FROM administrators WHERE id=?').run(account.adminId);
    }
    if (departmentId) db.prepare('DELETE FROM unified_departments WHERE id=?').run(departmentId);
    db.prepare('DELETE FROM roles WHERE name LIKE ?').run(`BATCH8_DEPT_${suffix}`);
    db.close();
    for (const suffixPath of ['', '-shm', '-wal']) fs.rmSync(dbPath + suffixPath, { force: true });
    fs.rmSync(uploadPath, { recursive: true, force: true });
  }
});

test('Batch 8 admin center exposes grouped navigation and authorized shortcuts', () => {
  const html = fs.readFileSync(path.join(projectRoot, 'public', 'admin.html'), 'utf8');
  const client = fs.readFileSync(path.join(projectRoot, 'public', 'assets', 'js', 'app.js'), 'utf8');
  for (const label of [
    'ENGAGEMENT &amp; PROFILES', 'Notification Activity', 'Communication',
    'Referrals &amp; Reports', 'Membership', 'Appointments', 'Profile Management',
    'AI Assistant', 'Analytics', 'Audit Log'
  ]) assert.match(html, new RegExp(label));
  assert.match(client, /data-admin-shortcut/);
  assert.match(client, /adminRole === 'SUPER_ADMIN'/);
  assert.match(client, /JSON\.parse\(me\.administrator\.permissions/);
  assert.match(client, /data\.access\.audit/);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const bcrypt = require('bcryptjs');

const testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-batch4-'));
const dbPath = path.join(testDataDir, 'test-batch4.db');
process.env.NODE_ENV = 'test';
process.env.APP_URL = 'http://127.0.0.1:3001';
process.env.DATABASE_PATH = dbPath;
process.env.UPLOAD_DIR = path.join(testDataDir, 'uploads');

const app = require('../src/app');
const { db, initializeDatabase } = require('../src/db/database');

test.after(() => {
  db.close();
  fs.rmSync(testDataDir, { recursive: true, force: true });
});

async function loginAdmin(port, suffix, roleName, permissions) {
  let role = db.prepare('SELECT id FROM roles WHERE name=?').get(roleName);
  if (!role) {
    role = { id: Number(db.prepare('INSERT INTO roles (name,permissions) VALUES (?,?)').run(roleName, JSON.stringify(permissions)).lastInsertRowid) };
  }
  const email = `batch4-${suffix}@example.test`;
  const password = `Batch4-${suffix}-Password!`;
  const result = db.prepare('INSERT INTO administrators (full_name,email,password_hash,role_id,is_active) VALUES (?,?,?,?,1)')
    .run(`Batch4 ${suffix}`, email, await bcrypt.hash(password, 8), role.id);
  const login = await fetch(`http://127.0.0.1:${port}/api/admin/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password })
  });
  assert.equal(login.status, 200);
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  const csrf = (await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`, { headers: { Cookie: cookie } })).json()).csrfToken;
  return { id: Number(result.lastInsertRowid), cookie, csrf };
}

test('Batch 4 profiles and project workspace', async () => {
  initializeDatabase();
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const port = server.address().port;
  try {
    const columns = db.prepare('PRAGMA table_info(unified_user_identities)').all().map(column => column.name);
    assert.ok(columns.includes('profile_approval_status'));
    assert.ok(columns.includes('profile_published_at'));
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name='crm_project_subtasks'").get().count, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name='crm_project_updates'").get().count, 1);

    for (const route of ['/profiles', '/profiles/demo', '/admin/profiles', '/workspace', '/workspace/projects/1']) {
      const response = await fetch(`http://127.0.0.1:${port}${route}`);
      assert.equal(response.status, 200);
    }

    const admin = await loginAdmin(port, `${process.pid}-${Date.now()}`, 'SUPER_ADMIN', ['*']);
    let identity = db.prepare('SELECT id FROM unified_user_identities WHERE administrator_id=?').get(admin.id);
    if (!identity) {
      const inserted = db.prepare(`
        INSERT INTO unified_user_identities (username,normalized_email,administrator_id,full_name,profile_visibility,profile_approval_status,account_status,email_verified)
        VALUES (?, ?, ?, 'Batch4 Administrator', 'PRIVATE', 'APPROVED', 'ACTIVE', 1)
      `).run(`batch4-admin-${process.pid}`, `batch4-admin-${process.pid}@example.test`, admin.id);
      identity = { id: Number(inserted.lastInsertRowid) };
    }
    db.prepare("UPDATE unified_user_identities SET username='batch4-pro',profile_visibility='PUBLIC',profile_approval_status='APPROVED' WHERE id=?").run(identity.id);

    db.prepare("UPDATE unified_user_identities SET profile_approval_status='PENDING' WHERE id=?").run(identity.id);
    const pendingMemberList = await fetch(`http://127.0.0.1:${port}/api/members?search=batch4-pro`);
    assert.deepEqual((await pendingMemberList.json()).members, []);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/members/batch4-pro`)).status, 404);
    db.prepare("UPDATE unified_user_identities SET profile_approval_status='APPROVED' WHERE id=?").run(identity.id);

    const publicProfile = await fetch(`http://127.0.0.1:${port}/api/profiles/batch4-pro`);
    assert.equal(publicProfile.status, 200);
    assert.equal((await publicProfile.json()).profile.username, 'batch4-pro');

    db.prepare("UPDATE unified_user_identities SET profile_visibility='PRIVATE' WHERE id=?").run(identity.id);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/profiles/batch4-pro`)).status, 404);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/profiles/batch4-pro`, { headers: { Cookie: admin.cookie } })).status, 200);

    const recipientResponse = await fetch(`http://127.0.0.1:${port}/api/recipient/register`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'Batch4 Customer', username: `batch4customer-${process.pid}`, email: `batch4customer-${process.pid}@example.test`, password: 'Batch4Customer!Password', phone: '+920000000001', country: 'Pakistan', city: 'Karachi', accountType: 'BUSINESS' })
    });
    assert.equal(recipientResponse.status, 201);
    const recipient = await recipientResponse.json();
    const recipientRow = db.prepare('SELECT id FROM recipients WHERE recipient_id=?').get(recipient.recipientId);
    const cookie = (recipientResponse.headers.get('set-cookie') || '').split(';')[0];
    const csrf = (await (await fetch(`http://127.0.0.1:${port}/api/auth/csrf`, { headers: { Cookie: cookie } })).json()).csrfToken;

    const order = db.prepare(`
      INSERT INTO crm_orders (order_number,recipient_id,project_title,status)
      VALUES (?, ?, 'Batch 4 Project', 'IN_PROGRESS')
    `).run(`IC-BATCH4-${process.pid}`, recipientRow.id);
    const orderId = Number(order.lastInsertRowid);
    const project = db.prepare(`
      INSERT INTO crm_projects (project_number,order_id,title,status,progress_percent)
      VALUES (?, ?, 'Batch 4 Workspace', 'IN_PROGRESS', 25)
    `).run(`PRO-BATCH4-${process.pid}`, orderId);
    const projectId = Number(project.lastInsertRowid);
    const task = db.prepare(`
      INSERT INTO crm_project_tasks (project_id,title,status,assigned_to,sort_order)
      VALUES (?, 'Batch task', 'TODO', ?, 10)
    `).run(projectId, admin.id);
    const taskId = Number(task.lastInsertRowid);

    const subtask = await fetch(`http://127.0.0.1:${port}/api/workspace/tasks/${taskId}/subtasks`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': admin.csrf, Cookie: admin.cookie },
      body: JSON.stringify({ title: 'Focused subtask', status: 'TODO' })
    });
    assert.equal(subtask.status, 201);
    const subtaskBody=await subtask.json();
    const subtaskUpdate=await fetch(`http://127.0.0.1:${port}/api/workspace/subtasks/${subtaskBody.subtaskId}`,{
      method:'PATCH',headers:{'Content-Type':'application/json','X-CSRF-Token':admin.csrf,Cookie:admin.cookie},
      body:JSON.stringify({title:'Completed focused subtask',status:'DONE'})
    });
    assert.equal(subtaskUpdate.status,200);
    assert.equal((await subtaskUpdate.json()).status,'DONE');
    const projectSubtask=await fetch(`http://127.0.0.1:${port}/api/workspace/projects/${projectId}/subtasks`,{
      method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':admin.csrf,Cookie:admin.cookie},
      body:JSON.stringify({taskId,title:'Project-scoped subtask'})
    });
    assert.equal(projectSubtask.status,201);

    const internal = await fetch(`http://127.0.0.1:${port}/api/workspace/projects/${projectId}/updates`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': admin.csrf, Cookie: admin.cookie },
      body: JSON.stringify({ title: 'Internal checkpoint', body: 'PRIVATE-BATCH4-NOTE', visibility: 'INTERNAL' })
    });
    assert.equal(internal.status, 201);
    const customerUpdate = await fetch(`http://127.0.0.1:${port}/api/workspace/projects/${projectId}/updates`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': admin.csrf, Cookie: admin.cookie },
      body: JSON.stringify({ title: 'Customer checkpoint', body: 'Visible progress', visibility: 'CUSTOMER' })
    });
    assert.equal(customerUpdate.status, 201);

    const customerDetail = await fetch(`http://127.0.0.1:${port}/api/workspace/projects/${projectId}`, { headers: { Cookie: cookie } });
    assert.equal(customerDetail.status, 200);
    const detail = await customerDetail.json();
    assert.equal(JSON.stringify(detail.updates).includes('PRIVATE-BATCH4-NOTE'), false);
    assert.equal(detail.updates.some(update => update.title === 'Customer checkpoint'), true);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

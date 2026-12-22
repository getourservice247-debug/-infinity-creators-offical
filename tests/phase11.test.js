const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const bcrypt = require('bcryptjs');

const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-phase11-'));
process.env.NODE_ENV = 'test';
process.env.APP_URL = 'http://127.0.0.1';
process.env.DATABASE_PATH = path.join(temporaryDirectory, 'phase11.db');
process.env.UPLOAD_DIR = path.join(temporaryDirectory, 'uploads');

function cookies(response) {
  const values = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [response.headers.get('set-cookie') || ''];
  return values.map(value => value.split(';')[0]).filter(Boolean).join('; ');
}

test('Phase 11 analytics overview, date validation, exports, schedules and authorization', async t => {
  const app = require('../src/app');
  const { db } = require('../src/db/database');
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const port = server.address().port;
  const request = (url, options) => fetch(`http://127.0.0.1:${port}${url}`, options);

  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  });

  const role = db.prepare("SELECT id FROM roles WHERE name='SUPER_ADMIN'").get();
  const password = 'Phase11-Test-Password!';
  db.prepare('INSERT INTO administrators(full_name,email,password_hash,role_id,is_active) VALUES (?,?,?,?,1)')
    .run('Phase 11 Test Admin', 'phase11@test.example', await bcrypt.hash(password, 8), role.id);
  const login = await request('/api/admin/login', {
    method: 'POST', headers: {'Content-Type':'application/json'},
    body: JSON.stringify({email:'phase11@test.example', password})
  });
  assert.equal(login.status, 200);
  const cookie = cookies(login);
  const csrf = (await (await request('/api/auth/csrf', {headers:{Cookie:cookie}})).json()).csrfToken;

  const unauthorized = await request('/api/admin/analytics/v2/overview');
  assert.equal(unauthorized.status, 401);

  const overview = await request('/api/admin/analytics/v2/overview', {headers:{Cookie:cookie}});
  assert.equal(overview.status, 200);
  const body = await overview.json();
  assert.ok(body.organization && body.crm && body.academy && body.finance && body.ai);

  const badDate = await request('/api/admin/analytics/v2/overview?from=2026-99-99', {headers:{Cookie:cookie}});
  assert.equal(badDate.status, 400);
  const reversed = await request('/api/admin/analytics/v2/overview?from=2026-02-02&to=2026-02-01', {headers:{Cookie:cookie}});
  assert.equal(reversed.status, 400);

  const trends = await request('/api/admin/analytics/v2/trends', {headers:{Cookie:cookie}});
  assert.equal(trends.status, 200);
  assert.ok(Array.isArray((await trends.json()).orders));

  const csv = await request('/api/admin/analytics/v2/export.csv', {headers:{Cookie:cookie}});
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  const csvText = await csv.text();
  assert.match(csvText, /"organization","users"/);
  assert.doesNotMatch(csvText, /\r?\n"[^"]*","[^"]*",[=+\-@]/);

  const schedules = await request('/api/admin/analytics/v2/schedules', {headers:{Cookie:cookie}});
  assert.equal(schedules.status, 200);
  const create = await request('/api/admin/analytics/v2/schedules', {
    method:'POST',
    headers:{Cookie:cookie,'X-CSRF-Token':csrf,'Content-Type':'application/json'},
    body:JSON.stringify({
      name:'Daily organization',
      reportType:'organization',
      frequency:'DAILY',
      timezone:'UTC',
      nextRunAt:new Date(Date.now()+86400000).toISOString()
    })
  });
  assert.equal(create.status, 201);
  const scheduleId=(await create.json()).id;
  const run = await request(`/api/admin/analytics/v2/schedules/${scheduleId}/run`, {
    method:'POST',
    headers:{Cookie:cookie,'X-CSRF-Token':csrf,'Content-Type':'application/json'},
    body:'{}'
  });
  assert.equal(run.status, 200);

  const invalidTimezone = await request('/api/admin/analytics/v2/settings', {
    headers:{Cookie:cookie}
  });
  assert.equal(invalidTimezone.status, 200);
  const timezoneUpdate = await request('/api/admin/analytics/v2/settings', {
    method:'PUT',
    headers:{Cookie:cookie,'X-CSRF-Token':csrf,'Content-Type':'application/json'},
    body:JSON.stringify({timezone:'Not/AZone'})
  });
  assert.equal(timezoneUpdate.status, 400);
});

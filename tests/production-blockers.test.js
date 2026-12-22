const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const bcrypt = require('bcryptjs');

const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-production-blockers-'));
process.env.NODE_ENV = 'test';
process.env.APP_URL = 'http://127.0.0.1:3019';
process.env.ALLOWED_ORIGINS = '';
process.env.DATABASE_PATH = path.join(temporaryDirectory, 'production-blockers.db');
process.env.UPLOAD_DIR = path.join(temporaryDirectory, 'uploads');
process.env.BACKUP_DIR = path.join(temporaryDirectory, 'backups');
process.env.TRUST_PROXY = 'loopback';
process.env.ALLOW_SANDBOX_PAYMENT_ROUTES = 'false';

const env = require('../src/config/env');
const app = require('../src/app');
const { db } = require('../src/db/database');

test.after(() => {
  db.close();
  fs.rmSync(temporaryDirectory, { recursive: true, force: true });
});

test('production configuration rejects missing and unsafe deployment settings', () => {
  const keys = ['NODE_ENV','APP_URL','ALLOWED_ORIGINS','DATABASE_PATH','UPLOAD_DIR','BACKUP_DIR','DATABASE_URL','PRIVATE_STORAGE_PROVIDER','PRIVATE_OBJECT_STORAGE_ENDPOINT','PRIVATE_OBJECT_STORAGE_BUCKET','PRIVATE_OBJECT_STORAGE_ACCESS_KEY_ID','PRIVATE_OBJECT_STORAGE_SECRET_ACCESS_KEY','JOBS_SECRET','SESSION_SECRET','TRUST_PROXY','ALLOW_SANDBOX_PAYMENT_ROUTES'];
  const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  try {
    process.env.NODE_ENV = 'production';
    process.env.DATABASE_URL = 'postgres://synthetic:test@localhost:5432/infinity_test';
    process.env.PRIVATE_STORAGE_PROVIDER = 's3';
    process.env.PRIVATE_OBJECT_STORAGE_ENDPOINT = 'https://objects.example.test';
    process.env.PRIVATE_OBJECT_STORAGE_BUCKET = 'synthetic-private';
    process.env.PRIVATE_OBJECT_STORAGE_ACCESS_KEY_ID = 'synthetic-access';
    process.env.PRIVATE_OBJECT_STORAGE_SECRET_ACCESS_KEY = 'synthetic-secret';
    process.env.JOBS_SECRET = `production-${'j'.repeat(40)}-jobs`;
    process.env.APP_URL = 'http://portal.example.test';
    process.env.ALLOWED_ORIGINS = 'http://portal.example.test';
    process.env.DATABASE_PATH = path.join(temporaryDirectory, 'db.sqlite');
    process.env.UPLOAD_DIR = path.join(temporaryDirectory, 'uploads');
    process.env.BACKUP_DIR = path.join(temporaryDirectory, 'backups');
    process.env.SESSION_SECRET = `production-${'x'.repeat(40)}-secret`;
    process.env.TRUST_PROXY = 'loopback';
    process.env.ALLOW_SANDBOX_PAYMENT_ROUTES = 'false';

    assert.throws(() => env.validateProductionConfiguration(), /APP_URL.*HTTPS|HTTPS.*APP_URL/i);

    process.env.APP_URL = 'https://portal.example.test';
    process.env.ALLOWED_ORIGINS = '*';
    assert.throws(() => env.validateProductionConfiguration(), /Wildcard|ALLOWED_ORIGINS/i);

    process.env.ALLOWED_ORIGINS = 'https://portal.example.test';
    process.env.DATABASE_URL = 'postgres://synthetic:test@localhost:5432/infinity_test';
    process.env.PRIVATE_STORAGE_PROVIDER = 's3';
    process.env.PRIVATE_OBJECT_STORAGE_ENDPOINT = 'https://objects.example.test';
    process.env.PRIVATE_OBJECT_STORAGE_BUCKET = 'synthetic-private';
    process.env.PRIVATE_OBJECT_STORAGE_ACCESS_KEY_ID = 'synthetic-access';
    process.env.PRIVATE_OBJECT_STORAGE_SECRET_ACCESS_KEY = 'synthetic-secret';
    process.env.JOBS_SECRET = `production-${'j'.repeat(40)}-jobs`;
    process.env.SESSION_SECRET = 'replace-with-a-unique-random-production-secret';
    assert.throws(() => env.validateProductionConfiguration(), /SESSION_SECRET/i);

    process.env.SESSION_SECRET = `production-${'x'.repeat(40)}-secret`;
    process.env.TRUST_PROXY = 'true';
    assert.throws(() => env.validateProductionConfiguration(), /TRUST_PROXY/i);

    process.env.TRUST_PROXY = 'loopback';
    process.env.ALLOW_SANDBOX_PAYMENT_ROUTES = 'true';
    assert.throws(() => env.validateProductionConfiguration(), /Sandbox payment routes/i);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('proxy trust setting rejects broad values and accepts exact safe scopes', () => {
  assert.equal(env.validateTrustProxySetting('loopback'), 'loopback');
  assert.equal(env.validateTrustProxySetting('127.0.0.1'), '127.0.0.1');
  assert.equal(env.validateTrustProxySetting('10.0.0.0/8'), '10.0.0.0/8');
  assert.equal(env.validateTrustProxySetting('*'), null);
  assert.equal(env.validateTrustProxySetting('true'), null);
  assert.equal(env.validateTrustProxySetting('proxy.example.test'), null);
});

test('sandbox route helper is disabled in production', () => {
  const savedNodeEnv = process.env.NODE_ENV;
  const savedFlag = process.env.ALLOW_SANDBOX_PAYMENT_ROUTES;
  try {
    process.env.NODE_ENV = 'production';
    process.env.ALLOW_SANDBOX_PAYMENT_ROUTES = 'false';
    assert.equal(env.sandboxPaymentsEnabled(), false);
    process.env.ALLOW_SANDBOX_PAYMENT_ROUTES = 'true';
    assert.equal(env.sandboxPaymentsEnabled(), false);
  } finally {
    if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = savedNodeEnv;
    if (savedFlag === undefined) delete process.env.ALLOW_SANDBOX_PAYMENT_ROUTES;
    else process.env.ALLOW_SANDBOX_PAYMENT_ROUTES = savedFlag;
  }
});

test('internal scheduled-job endpoint requires a configured secret', async () => {
  const savedSecret = process.env.JOBS_SECRET;
  process.env.JOBS_SECRET = `test-${'j'.repeat(40)}-jobs`;
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const unauthorized = await fetch(`${baseUrl}/api/internal/jobs/process`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
    assert.equal(unauthorized.status, 401);

    const authorized = await fetch(`${baseUrl}/api/internal/jobs/process`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-JOBS-Secret': process.env.JOBS_SECRET
      },
      body: '{}'
    });
    assert.equal(authorized.status, 200);
  } finally {
    await new Promise(resolve => server.close(resolve));
    if (savedSecret === undefined) delete process.env.JOBS_SECRET;
    else process.env.JOBS_SECRET = savedSecret;
  }
});

test('sandbox routes reject production requests and forbidden paths are not static', async () => {
  const suffix = `${process.pid}-${Date.now()}`;
  const password = `Production-${suffix}-Password!`;
  const recipient = db.prepare(`
    INSERT INTO recipients (recipient_id,full_name,email,password_hash,account_status,public_profile_enabled)
    VALUES (?, ?, ?, ?, 'ACTIVE', 0)
  `).run(`IC-REC-PROD-${suffix}`, 'Production Test Recipient', `production-${suffix}@example.test`, await bcrypt.hash(password, 10));
  const recipientId = Number(recipient.lastInsertRowid);

  db.prepare(`
    INSERT OR IGNORE INTO unified_user_identities (username,normalized_email,recipient_id,full_name,account_status,profile_visibility)
    VALUES (?, ?, ?, 'Production Test Recipient', 'ACTIVE', 'PRIVATE')
  `).run(`production-${suffix}`, `production-${suffix}@example.test`, recipientId);

  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    for (const forbidden of ['/.env', '/.env.example', '/data/infinity-creators.db', '/backups', '/node_modules/express', '/REGISTRATION/login.html']) {
      const response = await fetch(`${baseUrl}${forbidden}`);
      assert.equal(response.status, 404, `${forbidden} must not be served`);
    }

    process.env.NODE_ENV = 'production';
    process.env.ALLOW_SANDBOX_PAYMENT_ROUTES = 'false';

    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: `production-${suffix}`, password })
    });
    assert.equal(login.status, 200);
    const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
    const csrfResponse = await fetch(`${baseUrl}/api/auth/csrf`, { headers: { Cookie: cookie } });
    assert.equal(csrfResponse.status, 200);
    const csrfToken = (await csrfResponse.json()).csrfToken;

    const checkout = await fetch(`${baseUrl}/api/recipient/academy/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRF-Token': csrfToken },
      body: JSON.stringify({ courseId: 1, idempotencyKey: `sandbox-${suffix}` })
    });
    assert.equal(checkout.status, 403);

    const confirm = await fetch(`${baseUrl}/api/recipient/academy/payments/999999/confirm-sandbox`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRF-Token': csrfToken },
      body: '{}'
    });
    assert.equal(confirm.status, 403);
  } finally {
    process.env.NODE_ENV = 'test';
    process.env.ALLOW_SANDBOX_PAYMENT_ROUTES = 'false';
    await new Promise(resolve => server.close(resolve));
  }
});

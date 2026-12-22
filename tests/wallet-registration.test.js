const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const isolatedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-wallet-registration-'));
const browserOrigin = 'http://localhost:1000';

process.env.NODE_ENV = 'test';
process.env.PORT = '1000';
process.env.APP_URL = 'http://localhost:3000';
process.env.ALLOWED_ORIGINS = '';
process.env.DATABASE_PATH = path.join(isolatedRoot, 'wallet-registration.db');
process.env.UPLOAD_DIR = path.join(isolatedRoot, 'uploads');

const app = require('../src/app');
const { db } = require('../src/db/database');

test('wallet registration, origin policy, sessions, and wallet login', async () => {
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const suffix = `${process.pid}-${Date.now()}`;
  const email = `wallet-${suffix}@example.test`;
  const username = `wallet-${suffix}`;
  const password = `Wallet-${suffix}-Password!`;
  const validAccount = {
    fullName: 'Wallet Test Customer',
    username,
    email,
    password,
    phone: '+920000000000',
    country: 'Pakistan',
    city: 'Karachi',
    accountType: 'INDIVIDUAL'
  };
  const request = (url, options = {}) => fetch(`${base}${url}`, {
    ...options,
    headers: { Origin: browserOrigin, ...(options.headers || {}) }
  });
  const requestWithOrigin = (origin, url, options = {}) => new Promise((resolve, reject) => {
    const request = http.request(new URL(url, base), {
      method: options.method || 'GET',
      headers: { Origin: origin, Host: new URL(origin).host, ...(options.headers || {}) }
    }, response => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => resolve({
        status: response.statusCode,
        headers: {
          get(name) {
            const value = response.headers[name.toLowerCase()];
            return Array.isArray(value) ? value.join('; ') : value || null;
          }
        },
        json: async () => JSON.parse(body),
        text: async () => body
      }));
    });
    request.on('error', reject);
    if (options.body) request.write(options.body);
    request.end();
  });

  try {
    const accountPage = await request('/account');
    assert.equal(accountPage.status, 200);
    assert.match(await accountPage.text(), /Create wallet account/);

    const preflight = await request('/api/recipient/register', {
      method: 'OPTIONS',
      headers: {
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type, x-csrf-token'
      }
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), browserOrigin);
    assert.equal(preflight.headers.get('access-control-allow-credentials'), 'true');
    assert.match(preflight.headers.get('access-control-allow-methods'), /\bPOST\b/);
    assert.equal(preflight.headers.get('access-control-allow-headers'), 'content-type, x-csrf-token');
    assert.match(preflight.headers.get('vary'), /Origin/i);
    assert.ok(preflight.headers.get('content-security-policy'));

    const rejectedHeaderPreflight = await request('/api/recipient/register', {
      method: 'OPTIONS',
      headers: {
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'x-unapproved-header'
      }
    });
    assert.equal(rejectedHeaderPreflight.status, 403);
    assert.equal(rejectedHeaderPreflight.headers.get('access-control-allow-headers'), null);

    const rejectedPreflight = await request('/api/recipient/register', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://untrusted.example.test',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type'
      }
    });
    assert.equal(rejectedPreflight.status, 403);
    assert.equal(rejectedPreflight.headers.get('access-control-allow-origin'), null);

    const rejectedRegistration = await request('/api/recipient/register', {
      method: 'POST',
      headers: {
        Origin: 'https://untrusted.example.test',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ ...validAccount, email: `blocked-${suffix}@example.test` })
    });
    assert.equal(rejectedRegistration.status, 403);
    assert.deepEqual(await rejectedRegistration.json(), { error: 'Origin is not allowed' });
    assert.equal(db.prepare('SELECT id FROM recipients WHERE email=?').get(`blocked-${suffix}@example.test`), undefined);

    const registration = await request('/api/recipient/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(validAccount)
    });
    assert.equal(registration.status, 201);
    assert.equal(registration.headers.get('access-control-allow-origin'), browserOrigin);
    assert.equal(registration.headers.get('access-control-allow-credentials'), 'true');
    const registered = await registration.json();
    assert.ok(registered.recipientId);
    assert.ok(registered.csrfToken);
    assert.equal(Object.prototype.hasOwnProperty.call(registered, 'password'), false);

    const recipient = db.prepare(`
      SELECT id,recipient_id,full_name,email,account_type,password_hash
      FROM recipients WHERE email=?
    `).get(email);
    assert.ok(recipient);
    assert.equal(recipient.recipient_id, registered.recipientId);
    assert.equal(recipient.full_name, validAccount.fullName);
    assert.equal(recipient.account_type, 'INDIVIDUAL');
    assert.notEqual(recipient.password_hash, password);

    const identity = db.prepare(`
      SELECT id,username,normalized_email,recipient_id
      FROM unified_user_identities WHERE recipient_id=?
    `).get(recipient.id);
    assert.ok(identity);
    assert.equal(identity.username, username);
    assert.equal(identity.normalized_email, email);

    const lanOrigin = 'http://192.168.18.12:1000';
    const lanAccount = {
      ...validAccount,
      username: `wallet-lan-${suffix}`,
      email: `wallet-lan-${suffix}@example.test`
    };
    const lanRegistration = await requestWithOrigin(lanOrigin, '/api/recipient/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(lanAccount)
    });
    assert.equal(lanRegistration.status, 201);
    assert.equal(lanRegistration.headers.get('access-control-allow-origin'), lanOrigin);
    assert.equal(lanRegistration.headers.get('access-control-allow-credentials'), 'true');
    const lanLogin = await requestWithOrigin(lanOrigin, '/api/recipient/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: lanAccount.email, password })
    });
    assert.equal(lanLogin.status, 200);
    const lanCookie = (lanLogin.headers.get('set-cookie') || '').split(';')[0];
    const lanWallet = await requestWithOrigin(lanOrigin, '/api/recipient/wallet', {
      headers: { Cookie: lanCookie }
    });
    assert.equal(lanWallet.status, 200);

    const registrationCookie = (registration.headers.get('set-cookie') || '').split(';')[0];
    const identityResponse = await request('/api/auth/me', { headers: { Cookie: registrationCookie } });
    assert.equal(identityResponse.status, 200);
    assert.equal((await identityResponse.json()).userType, 'recipient');

    const csrfResponse = await request('/api/auth/csrf', { headers: { Cookie: registrationCookie } });
    assert.equal(csrfResponse.status, 200);
    assert.ok((await csrfResponse.json()).csrfToken);

    const duplicateEmail = await request('/api/recipient/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...validAccount, username: `different-${suffix}`, email: email.toUpperCase() })
    });
    assert.equal(duplicateEmail.status, 409);

    const duplicateUsername = await request('/api/recipient/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...validAccount, username: username.toUpperCase(), email: `different-${suffix}@example.test` })
    });
    assert.equal(duplicateUsername.status, 409);

    const invalidEmail = await request('/api/recipient/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...validAccount, email: 'not-an-email', username: `invalid-email-${suffix}` })
    });
    assert.equal(invalidEmail.status, 400);

    const missingFields = await request('/api/recipient/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    assert.equal(missingFields.status, 400);

    const missingUsername = await request('/api/recipient/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...validAccount, username: '' })
    });
    assert.equal(missingUsername.status, 400);

    const invalidAccountType = await request('/api/recipient/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...validAccount, accountType: 'ADMIN' })
    });
    assert.equal(invalidAccountType.status, 400);

    const shortPassword = await request('/api/recipient/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...validAccount, username: `short-password-${suffix}`, password: 'short' })
    });
    assert.equal(shortPassword.status, 400);

    const login = await request('/api/recipient/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
    assert.equal(login.status, 200);
    const loginCookie = (login.headers.get('set-cookie') || '').split(';')[0];

    const wallet = await request('/api/recipient/wallet', { headers: { Cookie: loginCookie } });
    assert.equal(wallet.status, 200);
    assert.equal((await wallet.json()).currency, 'PKR');

    const adminPage = await request('/admin');
    assert.equal(adminPage.status, 200);
    const protectedDashboard = await request('/api/admin/dashboard');
    assert.equal(protectedDashboard.status, 401);

    const publicRegistration = await request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Unified Test Customer',
        username: `unified-${suffix}`,
        email: `unified-${suffix}@example.test`,
        password,
        confirmPassword: password,
        accountType: 'INDIVIDUAL'
      })
    });
    assert.equal(publicRegistration.status, 201);

    const lanUnifiedRegistration = await requestWithOrigin(lanOrigin, '/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Unified LAN Test Customer',
        username: `unified-lan-${suffix}`,
        email: `unified-lan-${suffix}@example.test`,
        password,
        confirmPassword: password,
        accountType: 'INDIVIDUAL'
      })
    });
    assert.equal(lanUnifiedRegistration.status, 201);
    assert.equal(lanUnifiedRegistration.headers.get('access-control-allow-origin'), lanOrigin);
    const lanUnifiedCookie = (lanUnifiedRegistration.headers.get('set-cookie') || '').split(';')[0];
    const lanUnifiedIdentity = await requestWithOrigin(lanOrigin, '/api/auth/me', {
      headers: { Cookie: lanUnifiedCookie }
    });
    assert.equal(lanUnifiedIdentity.status, 200);
  } finally {
    await new Promise(resolve => server.close(resolve));
    db.close();
    fs.rmSync(isolatedRoot, { recursive: true, force: true });
  }
});

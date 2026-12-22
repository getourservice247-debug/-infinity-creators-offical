const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const bcrypt = require('bcryptjs');

const projectRoot = path.resolve(__dirname, '..');
const testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-security-remediation-'));
process.env.NODE_ENV = 'test';
process.env.APP_URL = 'http://127.0.0.1:3018';
process.env.DATABASE_PATH = path.join(testDataDir, 'security-remediation.db');
process.env.UPLOAD_DIR = path.join(testDataDir, 'uploads');

const app = require('../src/app');
const { db } = require('../src/db/database');
const renderPaymentHistory = require('../public/assets/js/payment-rendering');

function fakeDocument() {
  return {
    createElement(tagName) {
      return { tagName, textContent: '', children: [], appendChild(child) { this.children.push(child); } };
    }
  };
}

test.after(() => {
  db.close();
  fs.rmSync(testDataDir, { recursive: true, force: true });
});

test('admin APIs enforce session, active administrator, permission, and CSRF checks', async () => {
  const suffix = `${process.pid}-${Date.now()}`;
  const adminEmail = `secure-admin-${suffix}@example.test`;
  const staffEmail = `secure-staff-${suffix}@example.test`;
  const recipientEmail = `secure-user-${suffix}@example.test`;
  const password = `Security-${suffix}-Password!`;
  const superRole = db.prepare("SELECT id FROM roles WHERE name='SUPER_ADMIN'").get();
  const staffRole = db.prepare("SELECT id FROM roles WHERE name='STAFF'").get();
  assert.ok(superRole);
  assert.ok(staffRole);

  db.prepare(`
    INSERT INTO administrators (full_name,email,password_hash,role_id,is_active)
    VALUES (?, ?, ?, ?, 1)
  `).run('Security Test Admin', adminEmail, await bcrypt.hash(password, 10), superRole.id);
  db.prepare(`
    INSERT INTO administrators (full_name,email,password_hash,role_id,is_active)
    VALUES (?, ?, ?, ?, 1)
  `).run('Security Test Staff', staffEmail, await bcrypt.hash(password, 10), staffRole.id);

  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const jsonRequest = (route, options = {}) => fetch(`${baseUrl}${route}`, {
    ...options,
    headers: { ...(options.headers || {}), ...(options.body ? { 'Content-Type': 'application/json' } : {}) }
  });

  try {
    assert.equal((await jsonRequest('/api/admin/profiles')).status, 401);
    assert.equal((await jsonRequest('/api/admin/profiles', {
      headers: { Cookie: 'ic_session=invalid-session' }
    })).status, 401);
    assert.equal((await jsonRequest('/api/admin/private-unregistered-operation', {
      method: 'POST',
      body: '{}'
    })).status, 401);

    const registration = await jsonRequest('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        fullName: 'Security Test User',
        username: `secure-user-${suffix}`,
        email: recipientEmail,
        password,
        confirmPassword: password,
        phone: '+920000000123',
        country: 'Pakistan',
        city: 'Lahore',
        accountType: 'INDIVIDUAL'
      })
    });
    assert.equal(registration.status, 201);
    const recipientCookie = (registration.headers.get('set-cookie') || '').split(';')[0];
    assert.equal((await jsonRequest('/api/admin/profiles', {
      headers: { Cookie: recipientCookie }
    })).status, 401);

    const recipientLogin = await jsonRequest('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: `secure-user-${suffix}`, password })
    });
    assert.equal(recipientLogin.status, 200);
    const recipientSession = (recipientLogin.headers.get('set-cookie') || '').split(';')[0];
    const csrfResponse = await jsonRequest('/api/auth/csrf', { headers: { Cookie: recipientSession } });
    assert.equal(csrfResponse.status, 200);
    const csrfToken = (await csrfResponse.json()).csrfToken;
    assert.equal((await jsonRequest('/api/auth/logout', {
      method: 'POST',
      headers: { Cookie: recipientSession, 'X-CSRF-Token': csrfToken },
      body: '{}'
    })).status, 200);
    assert.equal((await jsonRequest('/api/auth/me', { headers: { Cookie: recipientSession } })).status, 401);

    const adminLogin = await jsonRequest('/api/admin/login', {
      method: 'POST',
      body: JSON.stringify({ email: adminEmail, password })
    });
    assert.equal(adminLogin.status, 200);
    const adminCookie = (adminLogin.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(adminCookie);
    assert.equal((await jsonRequest('/api/admin/me', { headers: { Cookie: adminCookie } })).status, 200);
    assert.equal((await jsonRequest('/api/admin/profiles', { headers: { Cookie: adminCookie } })).status, 200);

    const adminWithoutCsrf = await jsonRequest('/api/admin/private-unregistered-operation', {
      method: 'POST',
      headers: { Cookie: adminCookie },
      body: '{}'
    });
    assert.equal(adminWithoutCsrf.status, 403);

    const staffLogin = await jsonRequest('/api/admin/login', {
      method: 'POST',
      body: JSON.stringify({ email: staffEmail, password })
    });
    assert.equal(staffLogin.status, 200);
    const staffCookie = (staffLogin.headers.get('set-cookie') || '').split(';')[0];
    assert.equal((await jsonRequest('/api/admin/owner-setup', { headers: { Cookie: staffCookie } })).status, 403);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('payment history renders supplied values as text', () => {
  const malicious = '<img src=x onerror=alert(1)>';
  const createContainer = () => ({
    ownerDocument: fakeDocument(),
    textContent: '',
    children: [],
    appendChild(child) { this.children.push(child); }
  });
  const container = createContainer();
  renderPaymentHistory(container, [{
    id: 'payment-1',
    transaction_id: malicious,
    status: '<svg onload=alert(2)>',
    amount_minor: 123456
  }]);
  assert.equal(container.children.length, 1);
  assert.equal(container.children[0].textContent, `${malicious} · <svg onload=alert(2)> · PKR 1,234.56`);
  assert.deepEqual(container.children[0].children, []);

  const normalContainer = createContainer();
  renderPaymentHistory(normalContainer, [{
    id: 'payment-2',
    transaction_id: 'TX-2026-001',
    status: 'SUCCESSFUL',
    amount_minor: 250000
  }]);
  assert.equal(normalContainer.children[0].textContent, 'TX-2026-001 · SUCCESSFUL · PKR 2,500');
  const emptyContainer = createContainer();
  renderPaymentHistory(emptyContainer, []);
  assert.equal(emptyContainer.textContent, 'No payments recorded.');
});

test('unserved legacy registration pages are excluded from the conversion and publish trees', () => {
  assert.equal(fs.existsSync(path.join(projectRoot, 'REGISTRATION')), false);
  assert.equal(fs.existsSync(path.join(projectRoot, 'dist', 'REGISTRATION')), false);
});

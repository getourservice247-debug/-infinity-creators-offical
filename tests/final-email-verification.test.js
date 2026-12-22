const test = require('node:test');
const after = require('node:test').after;
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const bcrypt = require('bcryptjs');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-final-email-'));
process.env.NODE_ENV = 'test';
process.env.APP_URL = 'http://127.0.0.1';
process.env.DATABASE_PATH = path.join(tempDir, 'isolated.db');
process.env.UPLOAD_DIR = path.join(tempDir, 'uploads');
delete process.env.PASSWORD_RESET_DELIVERY_WEBHOOK_URL;

const app = require('../src/app');
const { db, initializeDatabase } = require('../src/db/database');

after(() => {
  db.close();
  for (const suffix of ['', '-wal', '-shm']) {
    fs.rmSync(`${process.env.DATABASE_PATH}${suffix}`, { force: true });
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('registration stays unverified and manual verification is permissioned, CSRF-protected and audited', async () => {
  const suffix = `${process.pid}-${Date.now()}`;
  const email = `manual-verification-${suffix}@example.test`;
  const password = `Customer-${suffix}-Password!`;
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const originalWebhook = process.env.PASSWORD_RESET_DELIVERY_WEBHOOK_URL;
  const originalError = console.error;
  const errors = [];
  console.error = (...messages) => errors.push(messages.join(' '));

  try {
    const registration = await fetch(`${origin}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'Synthetic Customer', email, password, accountType: 'INDIVIDUAL' })
    });
    assert.equal(registration.status, 201);
    const registrationBody = await registration.json();
    const customerCookie = registration.headers.get('set-cookie').split(';')[0];
    const identity = db.prepare('SELECT * FROM unified_user_identities WHERE id=?').get(registrationBody.identityId);
    assert.equal(identity.email_verified, 0);
    assert.equal(identity.account_status, 'ACTIVE');
    assert.equal(Object.hasOwn(registrationBody, 'verificationToken'), false);

    for (const [accountType, expectedRole] of [['STUDENT', 'STUDENT'], ['PARTNER', 'PARTNER']]) {
      const typedRegistration = await fetch(`${origin}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: `Synthetic ${accountType}`,
          email: `${accountType.toLowerCase()}-${suffix}@example.test`,
          username: `${accountType.toLowerCase()}-${suffix}`,
          password,
          accountType
        })
      });
      assert.equal(typedRegistration.status, 201);
      const typedBody = await typedRegistration.json();
      const typedRoles = db.prepare(`
        SELECT r.name FROM unified_user_roles ur
        JOIN unified_role_definitions r ON r.id=ur.role_id
        WHERE ur.identity_id=? ORDER BY r.name
      `).all(typedBody.identityId).map(row => row.name);
      assert.deepEqual(typedRoles, [expectedRole]);
    }

    const tokensBefore = db.prepare('SELECT COUNT(*) AS count FROM unified_verification_tokens WHERE identity_id=?').get(identity.id).count;
    const noProvider = await fetch(`${origin}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email })
    });
    assert.equal(noProvider.status, 503);
    assert.equal(
      db.prepare('SELECT COUNT(*) AS count FROM unified_verification_tokens WHERE identity_id=?').get(identity.id).count,
      tokensBefore
    );
    assert.ok(errors.every(message => !message.includes(email)));

    const managerRole = db.prepare("SELECT id FROM roles WHERE name='DEPARTMENT_MANAGER'").get();
    const superAdminRole = db.prepare("SELECT id FROM roles WHERE name='SUPER_ADMIN'").get();
    assert.ok(managerRole);
    assert.ok(superAdminRole);
    const managerEmail = `manager-${suffix}@example.test`;
    const verifierEmail = `verifier-${suffix}@example.test`;
    db.prepare('INSERT INTO administrators (full_name,email,password_hash,role_id,is_active) VALUES (?,?,?,?,1)')
      .run('Synthetic Manager', managerEmail, await bcrypt.hash(password, 10), managerRole.id);
    db.prepare('INSERT INTO administrators (full_name,email,password_hash,role_id,is_active) VALUES (?,?,?,?,1)')
      .run('Synthetic Super Admin', verifierEmail, await bcrypt.hash(password, 10), superAdminRole.id);

    async function login(userEmail) {
      const response = await fetch(`${origin}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: userEmail, password })
      });
      assert.equal(response.status, 200);
      return {
        cookie: response.headers.get('set-cookie').split(';')[0],
        csrfToken: (await response.json()).csrfToken
      };
    }

    const manager = await login(managerEmail);
    const verifier = await login(verifierEmail);
    const url = `${origin}/api/admin/users/${identity.id}/verify-email-manually`;
    const request = (body, options = {}) => fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(options.cookie ? { Cookie: options.cookie } : {}),
        ...(options.csrfToken ? { 'X-CSRF-Token': options.csrfToken } : {})
      },
      body: JSON.stringify(body)
    });
    const validEvidence = {
      verificationMethod: 'IN_PERSON_MAILBOX_ACCESS',
      evidenceRecordId: `INTAKE-${suffix}`,
      attestedMailboxAccess: true
    };

    assert.equal((await request(validEvidence)).status, 401);
    assert.equal((await request(validEvidence, { cookie: customerCookie })).status, 401);
    assert.equal((await request(validEvidence, { cookie: manager.cookie, csrfToken: manager.csrfToken })).status, 403);
    assert.equal((await request(validEvidence, { cookie: verifier.cookie })).status, 403);
    assert.equal((await request({ ...validEvidence, evidenceRecordId: 'x' }, { cookie: verifier.cookie, csrfToken: verifier.csrfToken })).status, 400);
    assert.equal((await request({ ...validEvidence, attestedMailboxAccess: false }, { cookie: verifier.cookie, csrfToken: verifier.csrfToken })).status, 400);
    assert.equal((await request({ ...validEvidence, token: 'not-accepted' }, { cookie: verifier.cookie, csrfToken: verifier.csrfToken })).status, 400);
    assert.equal(db.prepare('SELECT email_verified FROM unified_user_identities WHERE id=?').get(identity.id).email_verified, 0);

    const verified = await request(validEvidence, { cookie: verifier.cookie, csrfToken: verifier.csrfToken });
    assert.equal(verified.status, 200);
    const verifiedBody = await verified.json();
    assert.equal(verifiedBody.emailVerified, true);
    assert.equal(Object.hasOwn(verifiedBody, 'token'), false);
    assert.equal(db.prepare('SELECT email_verified FROM unified_user_identities WHERE id=?').get(identity.id).email_verified, 1);
    assert.equal((await request(validEvidence, { cookie: verifier.cookie, csrfToken: verifier.csrfToken })).status, 409);

    const audit = db.prepare(`
      SELECT action,details FROM audit_logs
      WHERE action='account.email.verify.manual' AND entity_id=?
    `).get(String(identity.id));
    assert.ok(audit);
    assert.deepEqual(JSON.parse(audit.details), {
      method: 'IN_PERSON_MAILBOX_ACCESS',
      evidenceRecordId: validEvidence.evidenceRecordId,
      attestedMailboxAccess: true
    });
    assert.equal(audit.details.includes('not-accepted'), false);
  } finally {
    console.error = originalError;
    if (originalWebhook === undefined) delete process.env.PASSWORD_RESET_DELIVERY_WEBHOOK_URL;
    else process.env.PASSWORD_RESET_DELIVERY_WEBHOOK_URL = originalWebhook;
    await new Promise(resolve => server.close(resolve));
  }
});

test('legacy identity migration does not infer email verification or misclassify roles', async () => {
  const suffix = `${process.pid}-${Date.now()}`;
  const email = `legacy-student-${suffix}@example.test`;
  const passwordHash = await bcrypt.hash(`Legacy-${suffix}-Password!`, 10);
  const recipient = db.prepare(`
    INSERT INTO recipients (recipient_id,full_name,email,password_hash,account_type,account_status)
    VALUES (?, ?, ?, ?, 'STUDENT', 'ACTIVE')
  `).run(`IC-REC-LEGACY-${suffix}`, 'Legacy Synthetic Student', email, passwordHash);
  const recipientId = Number(recipient.lastInsertRowid);
  const administratorIds = [];
  for (const roleName of ['ADMIN', 'DEPARTMENT_MANAGER']) {
    const role = db.prepare('SELECT id FROM roles WHERE name=?').get(roleName);
    const result = db.prepare(`
      INSERT INTO administrators (full_name,email,password_hash,role_id,is_active)
      VALUES (?, ?, ?, ?, 1)
    `).run(`Legacy Synthetic ${roleName}`, `${roleName.toLowerCase()}-${suffix}@example.test`, passwordHash, role.id);
    administratorIds.push({ id: Number(result.lastInsertRowid), roleName });
  }

  initializeDatabase();
  const student = db.prepare('SELECT * FROM unified_user_identities WHERE recipient_id=?').get(recipientId);
  assert.equal(student.email_verified, 0);
  const studentRoles = db.prepare(`
    SELECT r.name FROM unified_user_roles ur
    JOIN unified_role_definitions r ON r.id=ur.role_id
    WHERE ur.identity_id=? ORDER BY r.name
  `).all(student.id).map(row => row.name);
  assert.deepEqual(studentRoles, ['STUDENT']);

  for (const administrator of administratorIds) {
    const identity = db.prepare('SELECT * FROM unified_user_identities WHERE administrator_id=?').get(administrator.id);
    assert.equal(identity.email_verified, 0);
    const roles = db.prepare(`
      SELECT r.name FROM unified_user_roles ur
      JOIN unified_role_definitions r ON r.id=ur.role_id
      WHERE ur.identity_id=? ORDER BY r.name
    `).all(identity.id).map(row => row.name);
    assert.deepEqual(roles, [administrator.roleName]);
  }

  initializeDatabase();
  assert.equal(db.prepare('SELECT email_verified FROM unified_user_identities WHERE recipient_id=?').get(recipientId).email_verified, 0);
  assert.deepEqual(db.prepare(`
    SELECT r.name FROM unified_user_roles ur
    JOIN unified_role_definitions r ON r.id=ur.role_id
    JOIN unified_user_identities u ON u.id=ur.identity_id
    WHERE u.recipient_id=? ORDER BY r.name
  `).all(recipientId).map(row => row.name), ['STUDENT']);
});

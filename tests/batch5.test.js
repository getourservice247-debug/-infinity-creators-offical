const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const bcrypt = require('bcryptjs');

const testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-batch5-'));
const dbPath = path.join(testDataDir, 'test-batch5.db');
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

async function registerMember(port, tag) {
  const response = await fetch(`http://127.0.0.1:${port}/api/auth/register`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: `Batch 5 ${tag}`, email: `batch5-${tag}-${process.pid}@example.test`,
      username: `batch5-${tag}-${process.pid}`, password: 'Batch5-Test-Password!'
    })
  });
  assert.equal(response.status, 201);
  const data = await response.json();
  return {
    identityId: data.identityId,
    recipientId: db.prepare('SELECT id FROM recipients WHERE recipient_id=?').get(data.recipientId).id,
    cookie: (response.headers.get('set-cookie') || '').split(';')[0],
    csrf: data.csrfToken
  };
}

async function adminSession(port) {
  const role = db.prepare('INSERT INTO roles (name,permissions) VALUES (?,?)').run('BATCH5_ADMIN', JSON.stringify(['*']));
  const email = `batch5-admin-${process.pid}@example.test`;
  const password = 'Batch5-Admin-Password!';
  db.prepare('INSERT INTO administrators (full_name,email,password_hash,role_id,is_active) VALUES (?,?,?,?,1)')
    .run('Batch 5 Admin', email, await bcrypt.hash(password, 8), Number(role.lastInsertRowid));
  const response = await fetch(`http://127.0.0.1:${port}/api/admin/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password })
  });
  assert.equal(response.status, 200);
  const data = await response.json();
  return { cookie: (response.headers.get('set-cookie') || '').split(';')[0], csrf: data.csrfToken };
}

test('Batch 5 referrals, membership, loyalty and promotions', async () => {
  initializeDatabase();
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const port = server.address().port;
  const call = (route, options = {}) => fetch(`http://127.0.0.1:${port}${route}`, options);
  try {
    for (const route of ['/referrals', '/admin/referrals', '/offers', '/admin/promotions']) {
      assert.equal((await call(route)).status, 200);
    }
    for (const name of [
      'referral_codes', 'referral_associations', 'referral_rewards', 'membership_levels',
      'membership_enrollments', 'loyalty_accounts', 'loyalty_transactions', 'loyalty_rewards'
    ]) {
      assert.equal(db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name=?").get(name).count, 1);
    }

    const referrer = await registerMember(port, 'referrer');
    const invitee = await registerMember(port, 'invitee');
    const ownReferralResponse = await call('/api/recipient/referrals', { headers: { Cookie: referrer.cookie } });
    assert.equal(ownReferralResponse.status, 200);
    const ownReferral = await ownReferralResponse.json();
    assert.match(ownReferral.code, /^[A-F0-9]{12}$/);

    const selfReferral = await call('/api/recipient/referrals/apply', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: referrer.cookie, 'X-CSRF-Token': referrer.csrf },
      body: JSON.stringify({ code: ownReferral.code })
    });
    assert.equal(selfReferral.status, 400);

    const applyReferral = await call('/api/recipient/referrals/apply', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: invitee.cookie, 'X-CSRF-Token': invitee.csrf },
      body: JSON.stringify({ code: ownReferral.code })
    });
    assert.equal(applyReferral.status, 201);
    const duplicateReferral = await call('/api/recipient/referrals/apply', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: invitee.cookie, 'X-CSRF-Token': invitee.csrf },
      body: JSON.stringify({ code: ownReferral.code })
    });
    assert.equal(duplicateReferral.status, 409);

    const admin = await adminSession(port);
    assert.equal((await call('/api/admin/referrals', { headers: { Cookie: admin.cookie } })).status, 200);
    const associationId = db.prepare('SELECT id FROM referral_associations WHERE referred_identity_id=?').get(invitee.identityId).id;
    const prematureReward = await call(`/api/admin/referrals/${associationId}/reward`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: admin.cookie, 'X-CSRF-Token': admin.csrf },
      body: JSON.stringify({ points: 500, reason: 'Validated referral reward' })
    });
    assert.equal(prematureReward.status, 409);

    db.prepare("INSERT INTO crm_orders (order_number,recipient_id,project_title,status) VALUES (?, ?, 'Completed qualifying order', 'COMPLETED')")
      .run(`B5-${process.pid}`, invitee.recipientId);
    const reward = await call(`/api/admin/referrals/${associationId}/reward`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: admin.cookie, 'X-CSRF-Token': admin.csrf },
      body: JSON.stringify({ points: 500, reason: 'Validated referral reward' })
    });
    assert.equal(reward.status, 201);
    const duplicateReward = await call(`/api/admin/referrals/${associationId}/reward`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: admin.cookie, 'X-CSRF-Token': admin.csrf },
      body: JSON.stringify({ points: 500, reason: 'Duplicate referral reward' })
    });
    assert.equal(duplicateReward.status, 409);

    const adjustment = await call('/api/admin/loyalty/adjustments', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: admin.cookie, 'X-CSRF-Token': admin.csrf },
      body: JSON.stringify({ identityId: referrer.identityId, pointDelta: 100, reason: 'Support adjustment' })
    });
    assert.equal(adjustment.status, 201);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM audit_logs WHERE action='loyalty.adjustment'").get().count, 1);
    assert.equal(db.prepare('SELECT balance FROM loyalty_accounts WHERE identity_id=?').get(referrer.identityId).balance, 600);

    const bronze = db.prepare("SELECT id FROM membership_levels WHERE name='Bronze'").get();
    const enrolled = await call('/api/recipient/membership/enroll', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: referrer.cookie, 'X-CSRF-Token': referrer.csrf },
      body: JSON.stringify({ levelId: bronze.id })
    });
    assert.equal(enrolled.status, 201);
    const duplicatedEnrollment = await call('/api/recipient/membership/enroll', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: referrer.cookie, 'X-CSRF-Token': referrer.csrf },
      body: JSON.stringify({ levelId: bronze.id })
    });
    assert.equal(duplicatedEnrollment.status, 409);
    const silver = db.prepare("SELECT id FROM membership_levels WHERE name='Silver'").get();
    const upgraded = await call('/api/recipient/membership/enroll', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: referrer.cookie, 'X-CSRF-Token': referrer.csrf },
      body: JSON.stringify({ levelId: silver.id })
    });
    assert.equal(upgraded.status, 201);
    const redeemed = await call('/api/recipient/loyalty/redeem', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: referrer.cookie, 'X-CSRF-Token': referrer.csrf },
      body: JSON.stringify({ rewardId: db.prepare("SELECT id FROM loyalty_rewards WHERE name='Welcome reward'").get().id })
    });
    assert.equal(redeemed.status, 201);
    assert.equal(db.prepare('SELECT balance FROM loyalty_accounts WHERE identity_id=?').get(referrer.identityId).balance, 100);

    const serviceCategory = db.prepare("INSERT INTO crm_service_categories (name,slug) VALUES ('Batch 5','batch-5')").run();
    const service = db.prepare(`
      INSERT INTO crm_services (category_id,name,slug,indicative_price_minor,currency,is_active,is_public)
      VALUES (?, 'Batch 5 service','batch-5-service',10000,'PKR',1,1)
    `).run(Number(serviceCategory.lastInsertRowid));
    const packageRow = db.prepare(`
      INSERT INTO service_packages (service_id,name,price_minor,currency,is_active,is_public)
      VALUES (?, 'Batch package',10000,'PKR',1,1)
    `).run(Number(service.lastInsertRowid));
    const createdPromotion = await call('/api/admin/promotions', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: admin.cookie, 'X-CSRF-Token': admin.csrf },
      body: JSON.stringify({ code: 'BATCH5', discountType: 'PERCENT', discountValue: 10, minimumAmountMinor: 5000 })
    });
    assert.equal(createdPromotion.status, 201);
    const invalidCoupon = await call('/api/promotions/validate', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: invitee.cookie, 'X-CSRF-Token': invitee.csrf },
      body: JSON.stringify({ code: 'NOT-A-COUPON', serviceId: Number(service.lastInsertRowid), packageId: Number(packageRow.lastInsertRowid) })
    });
    assert.equal(invalidCoupon.status, 400);
    const validCoupon = await call('/api/promotions/validate', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: invitee.cookie, 'X-CSRF-Token': invitee.csrf },
      body: JSON.stringify({ code: 'BATCH5', serviceId: Number(service.lastInsertRowid), packageId: Number(packageRow.lastInsertRowid) })
    });
    assert.equal(validCoupon.status, 200);
    assert.equal((await validCoupon.json()).discountMinor, 1000);
    const orderForm = new FormData();
    orderForm.set('serviceId', String(service.lastInsertRowid));
    orderForm.set('packageId', String(packageRow.lastInsertRowid));
    orderForm.set('projectTitle', 'Batch 5 discounted order');
    orderForm.set('projectDescription', 'Verify coupon use writes atomically with the order.');
    orderForm.set('customerRequirements', '');
    orderForm.set('promotionCode', 'BATCH5');
    const orderResponse = await call('/api/creative/orders', {
      method: 'POST', headers: { Cookie: invitee.cookie, 'X-CSRF-Token': invitee.csrf },
      body: orderForm
    });
    assert.equal(orderResponse.status, 201);
    assert.equal((await orderResponse.json()).totalMinor, 9000);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM service_promotion_uses WHERE promotion_id=(SELECT id FROM service_promotions WHERE code=?)')
      .get('BATCH5').count, 1);
    const usedCoupon = await call('/api/promotions/validate', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: invitee.cookie, 'X-CSRF-Token': invitee.csrf },
      body: JSON.stringify({ code: 'BATCH5', serviceId: Number(service.lastInsertRowid), packageId: Number(packageRow.lastInsertRowid) })
    });
    assert.equal(usedCoupon.status, 400);
    const couponsWithoutAuthentication = await call('/api/promotions/validate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'BATCH5', serviceId: Number(service.lastInsertRowid), packageId: Number(packageRow.lastInsertRowid) })
    });
    assert.equal(couponsWithoutAuthentication.status, 401);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

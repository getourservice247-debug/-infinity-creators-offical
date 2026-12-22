const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..');
const isolatedRoot = path.join(projectRoot, 'data', `batch3-test-${process.pid}`);
process.env.NODE_ENV = 'test';
process.env.APP_URL = 'http://127.0.0.1:3001';
process.env.DATABASE_PATH = path.join(isolatedRoot, 'batch3.db');
process.env.UPLOAD_DIR = path.join(isolatedRoot, 'uploads');

const app = require('../src/app');
const { db, initializeDatabase } = require('../src/db/database');

async function createRecipient(port, suffix, name) {
  const response = await fetch(`http://127.0.0.1:${port}/api/recipient/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: `${name} Batch3`,
      username: `${name.toLowerCase()}-${suffix}`,
      email: `${name.toLowerCase()}-${suffix}@example.test`,
      password: `Batch3-${suffix}-Password!`,
      phone: '+920000000000',
      country: 'Pakistan',
      city: 'Karachi',
      accountType: 'INDIVIDUAL'
    })
  });
  assert.equal(response.status, 201);
  const body = await response.json();
  const cookie = (response.headers.get('set-cookie') || '').split(';')[0];
  const csrf = await fetch(`http://127.0.0.1:${port}/api/auth/csrf`, {
    headers: { Cookie: cookie }
  }).then(result => result.json());
  const recipient = db.prepare('SELECT id FROM recipients WHERE recipient_id=?').get(body.recipientId);
  return { id: recipient.id, cookie, csrf: csrf.csrfToken };
}

test('Batch 3 wallet, billing, and secure document vault are recipient-owned', async () => {
  initializeDatabase();
  fs.mkdirSync(isolatedRoot, { recursive: true });
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const port = server.address().port;
  const suffix = `${process.pid}-${Date.now()}`;
  let first;
  let second;
  try {
    first = await createRecipient(port, suffix, 'vaultalpha');
    second = await createRecipient(port, suffix, 'vaultbeta');

    const invoice = db.prepare(`
      INSERT INTO finance_invoices
        (invoice_number,recipient_id,subtotal_minor,total_minor,outstanding_minor,currency,status,invoice_date)
      VALUES (?, ?, 52000, 52000, 22000, 'PKR', 'PARTIALLY_PAID', '2026-12-01')
    `).run(`IC-B3-${suffix}`, first.id);
    const payment = db.prepare(`
      INSERT INTO finance_payments
        (transaction_id,recipient_id,invoice_id,amount_minor,currency,payment_method,status,provider,test_mode,confirmed_at)
      VALUES (?, ?, ?, 30000, 'PKR', 'BANK_TRANSFER', 'SUCCESSFUL', 'MANUAL', 0, '2026-12-02T12:00:00.000Z')
    `).run(`IC-PAY-B3-${suffix}`, first.id, Number(invoice.lastInsertRowid));
    db.prepare(`
      INSERT INTO finance_refunds (refund_number,payment_id,amount_minor,reason,status,requester_recipient_id)
      VALUES (?, ?, 5000, 'Previously approved refund', 'COMPLETED', ?)
    `).run(`IC-REF-B3-${suffix}`, Number(payment.lastInsertRowid), first.id);

    const walletPage = await fetch(`http://127.0.0.1:${port}/my-wallet`);
    assert.equal(walletPage.status, 200);
    const walletHtml = await walletPage.text();
    assert.match(walletHtml, /\/logo\/logo\.png/);
    assert.match(walletHtml, /motion-system\.js/);
    const documentsPage = await fetch(`http://127.0.0.1:${port}/documents`);
    assert.equal(documentsPage.status, 200);
    assert.match(await documentsPage.text(), /Private document vault/);

    const totals = await fetch(`http://127.0.0.1:${port}/api/recipient/wallet`, {
      headers: { Cookie: first.cookie }
    }).then(response => response.json());
    assert.deepEqual({
      paid: totals.paidMinor,
      refunded: totals.refundedMinor,
      net: totals.netPaidMinor,
      outstanding: totals.outstandingMinor
    }, { paid: 30000, refunded: 5000, net: 25000, outstanding: 22000 });
    const secondTotals = await fetch(`http://127.0.0.1:${port}/api/recipient/wallet`, {
      headers: { Cookie: second.cookie }
    }).then(response => response.json());
    assert.equal(secondTotals.paidMinor, 0);

    const transactions = await fetch(`http://127.0.0.1:${port}/api/recipient/wallet/transactions`, {
      headers: { Cookie: second.cookie }
    }).then(response => response.json());
    assert.equal(transactions.transactions.length, 0);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/recipient/wallet/receipts/${payment.lastInsertRowid}`, {
      headers: { Cookie: second.cookie }
    })).status, 404);
    const receipt = await fetch(`http://127.0.0.1:${port}/api/recipient/wallet/receipts/${payment.lastInsertRowid}`, {
      headers: { Cookie: first.cookie }
    });
    assert.equal(receipt.status, 200);
    assert.match(receipt.headers.get('content-type'), /application\/pdf/);
    assert.match(receipt.headers.get('cache-control'), /no-store/);

    const missingCsrfRefund = await fetch(`http://127.0.0.1:${port}/api/recipient/finance/refunds`, {
      method: 'POST',
      headers: { Cookie: first.cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ paymentId: Number(payment.lastInsertRowid), amountMinor: 1000, reason: 'Wrong account' })
    });
    assert.equal(missingCsrfRefund.status, 403);
    const refundData = new FormData();
    refundData.set('paymentId', String(payment.lastInsertRowid));
    refundData.set('amountMinor', '1000');
    refundData.set('reason', 'Customer refund request');
    const refundResponse = await fetch(`http://127.0.0.1:${port}/api/recipient/finance/refunds`, {
      method: 'POST',
      headers: { Cookie: first.cookie, 'X-CSRF-Token': first.csrf },
      body: refundData
    });
    assert.equal(refundResponse.status, 201);
    const rejectedOtherRefund = await fetch(`http://127.0.0.1:${port}/api/recipient/finance/refunds`, {
      method: 'POST',
      headers: { Cookie: second.cookie, 'X-CSRF-Token': second.csrf },
      body: refundData
    });
    assert.equal(rejectedOtherRefund.status, 404);

    const category = db.prepare("SELECT id FROM document_categories WHERE is_active=1 ORDER BY sort_order,name LIMIT 1").get();
    const uploadDocument = async (customer, content = '%PDF-1.4\nVault test') => {
      const form = new FormData();
      form.set('categoryId', String(category.id));
      form.set('file', new Blob([content], { type: 'application/pdf' }), `private-${suffix}.pdf`);
      return fetch(`http://127.0.0.1:${port}/api/recipient/vault/documents`, {
        method: 'POST',
        headers: { Cookie: customer.cookie, 'X-CSRF-Token': customer.csrf },
        body: form
      });
    };
    const upload = await uploadDocument(first);
    assert.equal(upload.status, 201);
    const documentId = (await upload.json()).documentId;
    const listed = await fetch(`http://127.0.0.1:${port}/api/recipient/vault/documents?q=private-${suffix}`, {
      headers: { Cookie: first.cookie }
    }).then(response => response.json());
    assert.equal(listed.documents.length, 1);
    assert.equal(listed.documents[0].category_id, category.id);
    assert.equal(JSON.stringify(listed).includes(isolatedRoot), false);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/recipient/vault/files/${documentId}`, {
      headers: { Cookie: second.cookie }
    })).status, 404);
    const download = await fetch(`http://127.0.0.1:${port}/api/recipient/vault/files/${documentId}`, {
      headers: { Cookie: first.cookie }
    });
    assert.equal(download.status, 200);
    assert.match(download.headers.get('cache-control'), /no-store/);
    assert.match(download.headers.get('content-disposition'), /private-/);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/recipient/vault/files/${documentId}`)).status, 401);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/recipient/vault/files/not-a-document-id`, {
      headers: { Cookie: first.cookie }
    })).status, 404);
    const storedDocument = db.prepare('SELECT storage_key FROM crm_customer_documents WHERE id=? AND recipient_id=?')
      .get(documentId, first.id);
    const storedPath = path.join(isolatedRoot, 'uploads', 'crm-uploads', storedDocument.storage_key);
    assert.equal(fs.existsSync(storedPath), true);
    fs.rmSync(storedPath);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/recipient/vault/files/${documentId}`, {
      headers: { Cookie: first.cookie }
    })).status, 404);
    assert.equal((await uploadDocument(first, 'not a pdf')).status, 400);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/recipient/vault/documents`, {
      method: 'POST',
      headers: { Cookie: first.cookie },
      body: new FormData()
    })).status, 403);
  } finally {
    await new Promise(resolve => server.close(resolve));
    db.close();
    fs.rmSync(isolatedRoot, { recursive: true, force: true });
  }
});

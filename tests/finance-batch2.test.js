const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const bcrypt = require('bcryptjs');

const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-finance-batch2-'));
const uploadDirectory = path.join(temporaryDirectory, 'uploads');
process.env.NODE_ENV = 'test';
process.env.APP_URL = 'http://127.0.0.1:3002';
process.env.DATABASE_PATH = path.join(temporaryDirectory, 'finance-batch2-isolated.db');
process.env.UPLOAD_DIR = uploadDirectory;

const app = require('../src/app');
const { db } = require('../src/db/database');

test('Finance batch 2 refund evidence, authorization, finalized payroll and accounting reconciliation', async () => {
  const suffix = `${process.pid}-${Date.now()}`;
  const superRole = db.prepare("SELECT id FROM roles WHERE name='SUPER_ADMIN'").get();
  const financeAdminRole = db.prepare("INSERT INTO roles (name,permissions) VALUES ('FINANCE_ADMIN',?)")
    .run(JSON.stringify(['finance.view', 'finance.manage']));
  const managerRole = db.prepare("INSERT INTO roles (name,permissions) VALUES (?,?)")
    .run(`BATCH2_DEPARTMENT_MANAGER_${suffix}`, JSON.stringify(['finance.view', 'finance.manage']));
  const passwordFor = label => `Batch2-${label}-${suffix}!`;
  const insertAdmin = async (label, roleId) => {
    const email = `finance-batch2-${label}-${suffix}@example.test`;
    const result = db.prepare(`
      INSERT INTO administrators (full_name,email,password_hash,role_id,is_active)
      VALUES (?, ?, ?, ?, 1)
    `).run(`Finance Batch 2 ${label}`, email, await bcrypt.hash(passwordFor(label), 4), roleId);
    return { id: Number(result.lastInsertRowid), email, password: passwordFor(label) };
  };
  const superAdmin = await insertAdmin('Super', superRole.id);
  const financeAdmin = await insertAdmin('Finance', Number(financeAdminRole.lastInsertRowid));
  const manager = await insertAdmin('Manager', Number(managerRole.lastInsertRowid));
  const managerIdentity = db.prepare(`
    INSERT INTO unified_user_identities (username,normalized_email,administrator_id,full_name)
    VALUES (?, ?, ?, ?)
  `).run(`finance-batch2-manager-${suffix}`, manager.email, manager.id, 'Finance Batch 2 Manager');
  const accounting = db.prepare("SELECT id FROM unified_departments WHERE name='Accounting'").get();
  const marketing = db.prepare("SELECT id FROM unified_departments WHERE name='Digital Marketing'").get();
  assert.ok(accounting && marketing);
  db.prepare(`
    INSERT INTO organization_employees (employee_id,identity_id,department_id,employment_status)
    VALUES (?, ?, ?, 'ACTIVE')
  `).run(`FIN-B2-MGR-${suffix}`, Number(managerIdentity.lastInsertRowid), marketing.id);

  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = async (url, options = {}, cookie = '', csrf = '') => {
    const headers = { ...(options.headers || {}) };
    if (cookie) headers.Cookie = cookie;
    if (csrf && ['POST', 'PUT', 'PATCH', 'DELETE'].includes((options.method || 'GET').toUpperCase())) {
      headers['X-CSRF-Token'] = csrf;
    }
    return fetch(`${base}${url}`, { ...options, headers });
  };
  const json = (method, body) => ({
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const loginAdmin = async admin => {
    const response = await request('/api/admin/login', json('POST', { email: admin.email, password: admin.password }));
    assert.equal(response.status, 200);
    return (response.headers.get('set-cookie') || '').split(';')[0];
  };
  const getCsrf = async cookie => (await (await request('/api/auth/csrf', {}, cookie)).json()).csrfToken;
  const registerRecipient = async label => {
    const email = `finance-batch2-${label}-${suffix}@example.test`;
    const password = passwordFor(`recipient-${label}`);
    const response = await request('/api/recipient/register', json('POST', {
      fullName: `Finance Batch 2 ${label}`,
      username: `finance-batch2-${label}-${suffix}`,
      email,
      password,
      accountType: 'CUSTOMER',
      country: 'Pakistan',
      city: 'Lahore'
    }));
    assert.equal(response.status, 201);
    const cookie = (response.headers.get('set-cookie') || '').split(';')[0];
    const recipient = db.prepare('SELECT id FROM recipients WHERE email=?').get(email);
    const identity = db.prepare('SELECT id FROM unified_user_identities WHERE recipient_id=?').get(recipient.id);
    return { id: Number(recipient.id), identityId: Number(identity.id), cookie, csrf: await getCsrf(cookie) };
  };
  const multipartRefund = (paymentId, amountMinor, reason, evidence) => {
    const form = new FormData();
    form.set('paymentId', String(paymentId));
    form.set('amountMinor', String(amountMinor));
    form.set('reason', reason);
    if (evidence) form.set('evidence', evidence);
    return form;
  };
  let superCookie = '', superCsrf = '', financeCookie = '', financeCsrf = '', managerCookie = '', managerCsrf = '';
  let customerA, customerB, paymentId, refundId, payrollId, secondPayrollId, budgetId, expenseId;
  const createdJournals = [];
  try {
    superCookie = await loginAdmin(superAdmin);
    superCsrf = await getCsrf(superCookie);
    financeCookie = await loginAdmin(financeAdmin);
    financeCsrf = await getCsrf(financeCookie);
    managerCookie = await loginAdmin(manager);
    managerCsrf = await getCsrf(managerCookie);
    customerA = await registerRecipient('customer-a');
    customerB = await registerRecipient('customer-b');

    const employeeA = Number(db.prepare(`
      INSERT INTO organization_employees (employee_id,identity_id,department_id,employment_status)
      VALUES (?, ?, ?, 'ACTIVE')
    `).run(`FIN-B2-A-${suffix}`, customerA.identityId, accounting.id).lastInsertRowid);
    const employeeB = Number(db.prepare(`
      INSERT INTO organization_employees (employee_id,identity_id,department_id,employment_status)
      VALUES (?, ?, ?, 'ACTIVE')
    `).run(`FIN-B2-B-${suffix}`, customerB.identityId, marketing.id).lastInsertRowid);

    const invoiceResponse = await request('/api/admin/finance/invoices', json('POST', {
      recipientId: customerA.id,
      status: 'ISSUED',
      currency: 'PKR',
      items: [{ description: 'Batch 2 service', quantity: 1, unitPriceMinor: 10000, discountMinor: 0, taxMinor: 0 }]
    }), superCookie, superCsrf);
    assert.equal(invoiceResponse.status, 201);
    const invoice = await invoiceResponse.json();
    const paymentResponse = await request('/api/admin/finance/payments', json('POST', {
      recipientId: customerA.id,
      invoiceId: invoice.invoiceId,
      amountMinor: 10000,
      currency: 'PKR',
      paymentMethod: 'BANK_TRANSFER',
      sourceReference: `BATCH2-PAYMENT-${suffix}`,
      testMode: false
    }), superCookie, superCsrf);
    assert.equal(paymentResponse.status, 201);
    const payment = await paymentResponse.json();
    paymentId = payment.paymentId;
    assert.equal((await request(`/api/admin/finance/payments/${paymentId}/confirm`, json('POST', {}), superCookie, superCsrf)).status, 200);

    const evidenceBytes = Buffer.from('%PDF-1.7\nFinance refund evidence');
    const refundForm = multipartRefund(paymentId, 4000, 'Partial service refund request', new Blob([evidenceBytes], { type: 'application/pdf' }));
    refundForm.set('evidence', new Blob([evidenceBytes], { type: 'application/pdf' }), '../../refund-proof.pdf');
    const refundResponse = await request('/api/recipient/finance/refunds', {
      method: 'POST',
      headers: { 'X-CSRF-Token': customerA.csrf },
      body: refundForm
    }, customerA.cookie);
    assert.equal(refundResponse.status, 201);
    refundId = (await refundResponse.json()).refundId;

    const evidence = db.prepare('SELECT * FROM finance_refund_evidence WHERE refund_id=?').get(refundId);
    assert.ok(evidence);
    assert.equal(evidence.byte_size, evidenceBytes.length);
    assert.match(evidence.storage_key, /^[a-f0-9]{48}\.pdf$/);
    assert.ok(!evidence.original_filename.includes('/') && !evidence.original_filename.includes('\\'));
    const evidencePath = path.join(uploadDirectory, 'finance-refund-evidence', evidence.storage_key);
    assert.deepEqual(fs.readFileSync(evidencePath), evidenceBytes);
    const listResponse = await request('/api/recipient/finance/refunds', {}, customerA.cookie);
    const listedRefund = (await listResponse.json()).refunds.find(item => item.id === refundId);
    assert.equal(listedRefund.evidence[0].original_filename, 'refund-proof.pdf');
    assert.equal(Object.prototype.hasOwnProperty.call(listedRefund.evidence[0], 'storage_key'), false);

    const ownEvidence = await request(`/api/recipient/finance/refunds/${refundId}/evidence/${evidence.id}`, {}, customerA.cookie);
    assert.equal(ownEvidence.status, 200);
    assert.match(ownEvidence.headers.get('content-type'), /application\/octet-stream/);
    assert.deepEqual(Buffer.from(await ownEvidence.arrayBuffer()), evidenceBytes);
    assert.equal((await request(`/api/recipient/finance/refunds/${refundId}/evidence/${evidence.id}`, {}, customerB.cookie)).status, 404);
    assert.equal((await request(`/api/admin/finance/refunds/${refundId}/evidence/${evidence.id}`, {}, managerCookie)).status, 403);
    const adminEvidence = await request(`/api/admin/finance/refunds/${refundId}/evidence/${evidence.id}`, {}, financeCookie);
    assert.equal(adminEvidence.status, 200);
    assert.deepEqual(Buffer.from(await adminEvidence.arrayBuffer()), evidenceBytes);

    const badSignatureForm = multipartRefund(paymentId, 100, 'Reject invalid evidence');
    badSignatureForm.set('evidence', new Blob(['not a PDF'], { type: 'application/pdf' }), 'invalid-signature.pdf');
    const badSignature = await request('/api/recipient/finance/refunds', {
      method: 'POST',
      headers: { 'X-CSRF-Token': customerA.csrf },
      body: badSignatureForm
    }, customerA.cookie);
    assert.equal(badSignature.status, 400);
    const badMimeForm = multipartRefund(paymentId, 100, 'Reject mismatched MIME');
    badMimeForm.set('evidence', new Blob(['%PDF-1.7\nfake'], { type: 'text/plain' }), 'mismatched-mime.txt');
    const badMime = await request('/api/recipient/finance/refunds', {
      method: 'POST',
      headers: { 'X-CSRF-Token': customerA.csrf },
      body: badMimeForm
    }, customerA.cookie);
    assert.equal(badMime.status, 400);
    const oversizedForm = multipartRefund(paymentId, 100, 'Reject oversized evidence');
    oversizedForm.set('evidence', new Blob([new Uint8Array(10 * 1024 * 1024 + 1)], { type: 'application/pdf' }), 'oversized.pdf');
    const oversized = await request('/api/recipient/finance/refunds', {
      method: 'POST',
      headers: { 'X-CSRF-Token': customerA.csrf },
      body: oversizedForm
    }, customerA.cookie);
    assert.equal(oversized.status, 413);
    const noCsrf = await request('/api/recipient/finance/refunds', {
      method: 'POST',
      body: multipartRefund(paymentId, 100, 'Reject missing CSRF')
    }, customerA.cookie);
    assert.equal(noCsrf.status, 403);

    const managerDecision = await request(`/api/admin/finance/refunds/${refundId}/decision`, json('POST', { decision: 'APPROVED' }), managerCookie, managerCsrf);
    assert.equal(managerDecision.status, 403);
    const managerProcess = await request(`/api/admin/finance/refunds/${refundId}/process`, json('POST', { providerReference: 'UNAUTHORIZED-REFUND' }), managerCookie, managerCsrf);
    assert.equal(managerProcess.status, 403);
    assert.equal((await request('/api/admin/finance/refunds', {}, managerCookie)).status, 403);

    const approval = await request(`/api/admin/finance/refunds/${refundId}/decision`, json('POST', {
      decision: 'APPROVED',
      reason: 'Reviewed supporting evidence'
    }), financeCookie, financeCsrf);
    assert.equal(approval.status, 200);
    assert.equal((await request(`/api/admin/finance/refunds/${refundId}/decision`, json('POST', {
      decision: 'APPROVED',
      reason: 'Duplicate decision'
    }), superCookie, superCsrf)).status, 409);
    const firstReference = `B2-REFUND-${suffix}-1`;
    const firstProcess = await request(`/api/admin/finance/refunds/${refundId}/process`, json('POST', {
      providerReference: firstReference
    }), financeCookie, financeCsrf);
    assert.equal(firstProcess.status, 200);
    assert.equal((await (await request(`/api/admin/finance/refunds/${refundId}/process`, json('POST', {
      providerReference: firstReference
    }), financeCookie, financeCsrf)).json()).duplicate, true);

    const remainderForm = multipartRefund(paymentId, 6000, 'Remaining full payment refund');
    const remainderResponse = await request('/api/recipient/finance/refunds', {
      method: 'POST',
      headers: { 'X-CSRF-Token': customerA.csrf },
      body: remainderForm
    }, customerA.cookie);
    assert.equal(remainderResponse.status, 201);
    const remainderRefundId = (await remainderResponse.json()).refundId;
    const repeatRequest = await request('/api/recipient/finance/refunds', {
      method: 'POST',
      headers: { 'X-CSRF-Token': customerA.csrf },
      body: multipartRefund(paymentId, 1, 'Exceeded remaining payment')
    }, customerA.cookie);
    assert.equal(repeatRequest.status, 400);
    assert.equal((await request(`/api/admin/finance/refunds/${remainderRefundId}/decision`, json('POST', {
      decision: 'APPROVED'
    }), financeCookie, financeCsrf)).status, 200);
    const duplicateProviderReference = await request(`/api/admin/finance/refunds/${remainderRefundId}/process`, json('POST', {
      providerReference: firstReference
    }), financeCookie, financeCsrf);
    assert.equal(duplicateProviderReference.status, 409);
    assert.equal((await request(`/api/admin/finance/refunds/${remainderRefundId}/process`, json('POST', {
      providerReference: `B2-REFUND-${suffix}-2`
    }), financeCookie, financeCsrf)).status, 200);

    const paymentAfterRefunds = db.prepare('SELECT status,refunded_minor FROM finance_payments WHERE id=?').get(paymentId);
    assert.equal(paymentAfterRefunds.status, 'REFUNDED');
    assert.equal(paymentAfterRefunds.refunded_minor, 10000);
    const refundedInvoice = db.prepare('SELECT status,total_minor,amount_paid_minor,outstanding_minor FROM finance_invoices WHERE id=?').get(invoice.invoiceId);
    assert.deepEqual({ ...refundedInvoice }, { status: 'REFUNDED', total_minor: 0, amount_paid_minor: 0, outstanding_minor: 0 });
    const refundBalances = db.prepare(`
      SELECT SUM(l.debit_minor) debit,SUM(l.credit_minor) credit
      FROM finance_journal_lines l JOIN finance_journal_entries e ON e.id=l.entry_id
      WHERE e.source_type='REFUND' AND e.source_reference IN (?,?)
    `).get(`finance-refund-${refundId}`, `finance-refund-${remainderRefundId}`);
    assert.deepEqual({ ...refundBalances }, { debit: 10000, credit: 10000 });

    const profileResponse = await request('/api/admin/finance/payroll/profiles', json('POST', {
      employeeId: employeeA,
      baseSalaryMinor: 100000,
      currency: 'PKR',
      effectiveFrom: '2026-01-01',
      components: [
        { componentType: 'EARNING', name: 'Configured allowance', amountMinor: 10000 },
        { componentType: 'DEDUCTION', name: 'Configured deduction', amountMinor: 5000 }
      ]
    }), financeCookie, financeCsrf);
    assert.equal(profileResponse.status, 201);
    assert.equal((await request('/api/admin/finance/payroll/profiles', json('POST', {
      employeeId: employeeA,
      baseSalaryMinor: 100000,
      currency: 'PKR',
      effectiveFrom: '2026-01-01'
    }), managerCookie, managerCsrf)).status, 403);

    const periodOne = { periodStartsAt: '2026-01-01', periodEndsAt: '2026-01-31' };
    const payrollResponse = await request('/api/admin/finance/payroll', json('POST', { employeeId: employeeA, ...periodOne }), financeCookie, financeCsrf);
    assert.equal(payrollResponse.status, 201);
    const payroll = await payrollResponse.json();
    payrollId = payroll.payrollId;
    assert.equal(payroll.grossMinor, 110000);
    assert.equal(payroll.deductionsMinor, 5000);
    assert.equal(payroll.netMinor, 105000);
    assert.equal((await request('/api/admin/finance/payroll', json('POST', { employeeId: employeeA, ...periodOne }), financeCookie, financeCsrf)).status, 409);
    assert.equal((await request(`/api/admin/finance/payroll/${payrollId}/pay`, json('POST', { paymentReference: `B2-PAY-${suffix}-1` }), financeCookie, financeCsrf)).status, 409);
    assert.equal((await request(`/api/admin/finance/payroll/${payrollId}/status`, json('POST', { status: 'REVIEWED' }), financeCookie, financeCsrf)).status, 200);
    assert.equal((await request(`/api/admin/finance/payroll/${payrollId}/status`, json('POST', { status: 'APPROVED' }), superCookie, superCsrf)).status, 200);
    assert.equal((await request(`/api/admin/finance/payroll/${payrollId}/status`, json('POST', { status: 'FINALIZED' }), financeCookie, financeCsrf)).status, 200);
    assert.equal((await request(`/api/admin/finance/payroll/${payrollId}/pay`, json('POST', { paymentReference: `B2-PAY-${suffix}-1` }), managerCookie, managerCsrf)).status, 403);
    const payrollPayment = await request(`/api/admin/finance/payroll/${payrollId}/pay`, json('POST', { paymentReference: `B2-PAY-${suffix}-1` }), financeCookie, financeCsrf);
    assert.equal(payrollPayment.status, 200);
    assert.equal((await request(`/api/admin/finance/payroll/${payrollId}/pay`, json('POST', { paymentReference: `B2-PAY-${suffix}-1` }), financeCookie, financeCsrf)).status, 200);
    const duplicatePayrollPayment = await request(`/api/admin/finance/payroll/${payrollId}/pay`, json('POST', {
      paymentReference: `B2-PAY-${suffix}-1`
    }), financeCookie, financeCsrf);
    assert.equal((await duplicatePayrollPayment.json()).duplicate, true);

    const periodTwo = { periodStartsAt: '2026-02-01', periodEndsAt: '2026-02-28' };
    const secondPayrollResponse = await request('/api/admin/finance/payroll', json('POST', { employeeId: employeeA, ...periodTwo }), financeCookie, financeCsrf);
    assert.equal(secondPayrollResponse.status, 201);
    secondPayrollId = (await secondPayrollResponse.json()).payrollId;
    assert.equal((await request(`/api/admin/finance/payroll/${secondPayrollId}/status`, json('POST', { status: 'REVIEWED' }), financeCookie, financeCsrf)).status, 200);
    assert.equal((await request(`/api/admin/finance/payroll/${secondPayrollId}/status`, json('POST', { status: 'APPROVED' }), superCookie, superCsrf)).status, 200);
    assert.equal((await request(`/api/admin/finance/payroll/${secondPayrollId}/status`, json('POST', { status: 'FINALIZED' }), financeCookie, financeCsrf)).status, 200);
    const duplicatePayrollReference = await request(`/api/admin/finance/payroll/${secondPayrollId}/pay`, json('POST', { paymentReference: `B2-PAY-${suffix}-1` }), financeCookie, financeCsrf);
    assert.equal(duplicatePayrollReference.status, 409);
    assert.equal(db.prepare('SELECT status FROM finance_payroll_records WHERE id=?').get(secondPayrollId).status, 'FINALIZED');
    assert.equal((await request(`/api/admin/finance/payroll/${secondPayrollId}/pay`, json('POST', { paymentReference: `B2-PAY-${suffix}-2` }), financeCookie, financeCsrf)).status, 200);

    const ownPayroll = await request('/api/recipient/finance/payroll', {}, customerA.cookie);
    assert.equal((await ownPayroll.json()).payroll.length, 2);
    assert.match((await request(`/api/recipient/finance/payroll/${payrollId}/payslip.pdf`, {}, customerA.cookie)).headers.get('content-type'), /application\/pdf/);
    assert.equal((await request(`/api/recipient/finance/payroll/${payrollId}/payslip.pdf`, {}, customerB.cookie)).status, 404);
    assert.equal((await request(`/api/admin/finance/payroll/${payrollId}/payslip.pdf`, {}, managerCookie)).status, 403);

    const payrollJournal = db.prepare("SELECT id FROM finance_journal_entries WHERE source_reference=?").get(`payroll-${payrollId}`);
    const payrollLines = db.prepare(`
      SELECT a.code,l.debit_minor,l.credit_minor FROM finance_journal_lines l
      JOIN finance_accounts a ON a.id=l.account_id WHERE l.entry_id=?
    `).all(payrollJournal.id);
    assert.deepEqual(payrollLines.map(line => ({ ...line })), [
      { code: '5100', debit_minor: 110000, credit_minor: 0 },
      { code: '1000', debit_minor: 0, credit_minor: 105000 },
      { code: '2000', debit_minor: 0, credit_minor: 5000 }
    ]);

    const budgetStart = '2026-01-01', budgetEnd = '2026-12-31';
    const budgetResponse = await request('/api/admin/finance/budgets', json('POST', {
      departmentId: accounting.id,
      name: `Batch 2 budget ${suffix}`,
      periodType: 'CUSTOM',
      startsAt: budgetStart,
      endsAt: budgetEnd,
      totalMinor: 10000,
      currency: 'PKR',
      allocations: [{ category: 'Office', amountMinor: 10000 }]
    }), financeCookie, financeCsrf);
    assert.equal(budgetResponse.status, 201);
    budgetId = (await budgetResponse.json()).budgetId;
    assert.equal((await request(`/api/admin/finance/budgets/${budgetId}/decision`, json('POST', { decision: 'APPROVED' }), financeCookie, financeCsrf)).status, 200);
    const expenseResponse = await request('/api/admin/finance/expenses', json('POST', {
      departmentId: accounting.id,
      category: 'Office',
      amountMinor: 7000,
      expenseDate: '2026-03-01',
      currency: 'PKR'
    }), financeCookie, financeCsrf);
    assert.equal(expenseResponse.status, 201);
    expenseId = (await expenseResponse.json()).expenseId;
    const expenseDecision = await request(`/api/admin/finance/expenses/${expenseId}/decision`, json('POST', { decision: 'APPROVED' }), financeCookie, financeCsrf);
    assert.equal(expenseDecision.status, 200, await expenseDecision.text());
    let budget = (await (await request('/api/admin/finance/budgets', {}, financeCookie)).json()).budgets.find(row => row.id === budgetId);
    assert.equal(budget.committed_expense_minor, 7000);
    assert.equal(budget.actual_expense_minor, 0);
    assert.equal(budget.remaining_minor, 3000);
    assert.equal((await request(`/api/admin/finance/expenses/${expenseId}/pay`, json('POST', { paymentReference: `B2-EXP-${suffix}` }), financeCookie, financeCsrf)).status, 200);
    budget = (await (await request('/api/admin/finance/budgets', {}, financeCookie)).json()).budgets.find(row => row.id === budgetId);
    assert.equal(budget.committed_expense_minor, 0);
    assert.equal(budget.actual_expense_minor, 7000);
    assert.equal(budget.remaining_minor, 3000);

    const expenseJournal = db.prepare('SELECT id FROM finance_journal_entries WHERE source_reference=?').get(`expense-${expenseId}`);
    const expenseTotals = db.prepare('SELECT SUM(debit_minor) debit,SUM(credit_minor) credit FROM finance_journal_lines WHERE entry_id=?').get(expenseJournal.id);
    assert.deepEqual({ ...expenseTotals }, { debit: 7000, credit: 7000 });

    const accounts = db.prepare('SELECT id FROM finance_accounts WHERE code IN (?,?) ORDER BY code').all('1000', '4000');
    const duplicateSourceBody = {
      description: 'Unique source test',
      entryDate: '2026-03-02',
      sourceType: 'BATCH2_SOURCE',
      sourceReference: `B2-SOURCE-${suffix}`,
      post: true,
      lines: [
        { accountId: accounts.find(account => db.prepare('SELECT code FROM finance_accounts WHERE id=?').get(account.id).code === '1000').id, debitMinor: 1000, creditMinor: 0 },
        { accountId: accounts.find(account => db.prepare('SELECT code FROM finance_accounts WHERE id=?').get(account.id).code === '4000').id, debitMinor: 0, creditMinor: 1000 }
      ]
    };
    const sourceJournal = await request('/api/admin/finance/journals', json('POST', duplicateSourceBody), financeCookie, financeCsrf);
    assert.equal(sourceJournal.status, 201);
    const sourceJournalId = (await sourceJournal.json()).entryId;
    createdJournals.push(sourceJournalId);
    assert.equal((await request('/api/admin/finance/journals', json('POST', duplicateSourceBody), financeCookie, financeCsrf)).status, 409);
    assert.equal((await request(`/api/admin/finance/journals/${payrollJournal.id}`, json('PUT', { description: 'Silent edit attempt' }), financeCookie, financeCsrf)).status, 404);
    assert.equal(db.prepare('SELECT status FROM finance_journal_entries WHERE id=?').get(payrollJournal.id).status, 'POSTED');

    const trialBalance = await request('/api/admin/finance/reports/trial-balance', {}, financeCookie);
    assert.equal(trialBalance.status, 200);
    const totals = (await trialBalance.json()).totals;
    assert.equal(totals.debitMinor, totals.creditMinor);
    assert.ok(db.prepare("SELECT id FROM audit_logs WHERE action='finance.refund.evidence.upload' AND entity_id=?").get(String(refundId)));
    assert.ok(db.prepare("SELECT id FROM audit_logs WHERE action='finance.refund.evidence.download' AND entity_id=?").get(String(refundId)));
    assert.ok(db.prepare("SELECT id FROM audit_logs WHERE action='finance.payroll.status' AND entity_id=?").get(String(payrollId)));
    assert.ok(db.prepare("SELECT id FROM audit_logs WHERE action='finance.payroll.pay' AND entity_id=?").get(String(payrollId)));
    assert.ok(db.prepare("SELECT id FROM audit_logs WHERE action='finance.expense.pay' AND entity_id=?").get(String(expenseId)));
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
  } finally {
    await new Promise(resolve => server.close(resolve));
    db.close();
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});

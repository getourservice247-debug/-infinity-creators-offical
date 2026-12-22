const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const bcrypt = require('bcryptjs');

const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-finance-batch1-'));
process.env.NODE_ENV = 'test';
process.env.APP_URL = 'http://127.0.0.1:3001';
process.env.DATABASE_PATH = path.join(temporaryDirectory, 'finance-isolated.db');
process.env.UPLOAD_DIR = path.join(temporaryDirectory, 'uploads');

const app = require('../src/app');
const { db } = require('../src/db/database');

test('Finance batch 1 refunds, budgets, payroll, accounting, privacy and department scope', async () => {
  const suffix = `${process.pid}-${Date.now()}`;
  const superRole = db.prepare("SELECT id FROM roles WHERE name='SUPER_ADMIN'").get();
  const managerRoleResult = db.prepare("INSERT INTO roles (name,permissions) VALUES (?,?)")
    .run(`FINANCE_DEPARTMENT_MANAGER_${suffix}`, JSON.stringify(['finance.view', 'finance.manage']));
  const financeAdminRoleResult = db.prepare("INSERT INTO roles (name,permissions) VALUES (?,?)")
    .run('FINANCE_ADMIN', JSON.stringify(['finance.view', 'finance.manage']));
  const adminPassword = `FinanceBatch1-${suffix}-Admin!`;
  const adminResult = db.prepare(`
    INSERT INTO administrators (full_name,email,password_hash,role_id,is_active)
    VALUES (?,?,?,?,1)
  `).run('Finance Batch Test Admin', `finance-batch-${suffix}@example.test`,
    await bcrypt.hash(adminPassword, 4), superRole.id);
  const financeAdminPassword = `FinanceBatch1-${suffix}-Finance!`;
  const financeAdminResult = db.prepare(`
    INSERT INTO administrators (full_name,email,password_hash,role_id,is_active)
    VALUES (?,?,?,?,1)
  `).run('Finance Batch Test Finance Admin', `finance-admin-${suffix}@example.test`,
    await bcrypt.hash(financeAdminPassword, 4), Number(financeAdminRoleResult.lastInsertRowid));
  const managerPassword = `FinanceBatch1-${suffix}-Manager!`;
  const managerResult = db.prepare(`
    INSERT INTO administrators (full_name,email,password_hash,role_id,is_active)
    VALUES (?,?,?,?,1)
  `).run('Finance Department Manager', `finance-manager-${suffix}@example.test`,
    await bcrypt.hash(managerPassword, 4), Number(managerRoleResult.lastInsertRowid));
  const managerIdentity = db.prepare(`
    INSERT INTO unified_user_identities (username,normalized_email,administrator_id,full_name)
    VALUES (?,?,?,?)
  `).run(`finance-manager-${suffix}`, `finance-manager-${suffix}@example.test`,
    Number(managerResult.lastInsertRowid), 'Finance Department Manager');

  const accounting = db.prepare("SELECT id FROM unified_departments WHERE name='Accounting'").get();
  const marketing = db.prepare("SELECT id FROM unified_departments WHERE name='Digital Marketing'").get();
  assert.ok(accounting && marketing);
  db.prepare(`
    INSERT INTO organization_employees (employee_id,identity_id,department_id,employment_status)
    VALUES (?,?,?,'ACTIVE')
  `).run(`FIN-MGR-${suffix}`, Number(managerIdentity.lastInsertRowid), accounting.id);

  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  let adminCookie = '', adminCsrf = '', financeAdminCookie = '', managerCookie = '', managerCsrf = '';
  let recipientId, recipientCookie, recipientCsrf, secondRecipientId, secondRecipientCookie;
  const ids = { invoices: [], payments: [], refunds: [], budgets: [], expenses: [], payroll: [], journals: [] };
  const request = async (url, options = {}, cookie = '', csrf = '') => {
    const headers = { ...(options.headers || {}) };
    if (cookie) headers.Cookie = cookie;
    if (csrf && ['POST', 'PUT', 'PATCH', 'DELETE'].includes((options.method || 'GET').toUpperCase())) headers['X-CSRF-Token'] = csrf;
    return fetch(`${base}${url}`, { ...options, headers });
  };
  const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const loginAdmin = async (email, password) => {
    const response = await request('/api/admin/login', json('POST', { email, password }));
    assert.equal(response.status, 200);
    return (response.headers.get('set-cookie') || '').split(';')[0];
  };
  const getCsrf = async cookie => (await (await request('/api/auth/csrf', {}, cookie)).json()).csrfToken;
  const registerRecipient = async (name, email, password, username) => {
    const response = await request('/api/recipient/register', json('POST', {
      fullName: name, email, password, username, accountType: 'CUSTOMER',
      country: 'Pakistan', city: 'Lahore'
    }));
    assert.equal(response.status, 201);
    const body=await response.json();
    return {
      body,
      databaseId:db.prepare('SELECT id FROM recipients WHERE email=?').get(email).id,
      cookie:(response.headers.get('set-cookie') || '').split(';')[0]
    };
  };

  try {
    adminCookie = await loginAdmin(`finance-batch-${suffix}@example.test`, adminPassword);
    adminCsrf = await getCsrf(adminCookie);
    financeAdminCookie = await loginAdmin(`finance-admin-${suffix}@example.test`, financeAdminPassword);
    managerCookie = await loginAdmin(`finance-manager-${suffix}@example.test`, managerPassword);
    managerCsrf = await getCsrf(managerCookie);

    const registered = await registerRecipient('Finance Customer A', `customer-a-${suffix}@example.test`, `CustomerA-${suffix}!`, `customer-a-${suffix}`);
    recipientId = Number(registered.databaseId);
    recipientCookie = registered.cookie;
    recipientCsrf = await getCsrf(recipientCookie);
    const recipientIdentity=db.prepare('SELECT id FROM unified_user_identities WHERE recipient_id=?').get(recipientId);
    const recipientEmployee=db.prepare(`
      INSERT INTO organization_employees (employee_id,identity_id,department_id,employment_status)
      VALUES (?,?,?,'ACTIVE')
    `).run(`FIN-EMP-A-${suffix}`,recipientIdentity.id,accounting.id);
    const recipientEmployeeId=Number(recipientEmployee.lastInsertRowid);
    const second = await registerRecipient('Finance Customer B', `customer-b-${suffix}@example.test`, `CustomerB-${suffix}!`, `customer-b-${suffix}`);
    secondRecipientId = Number(second.databaseId);
    secondRecipientCookie = second.cookie;
    const secondIdentity=db.prepare('SELECT id FROM unified_user_identities WHERE recipient_id=?').get(secondRecipientId);
    const secondEmployee=db.prepare(`
      INSERT INTO organization_employees (employee_id,identity_id,department_id,employment_status)
      VALUES (?,?,?,'ACTIVE')
    `).run(`FIN-EMP-B-${suffix}`,secondIdentity.id,marketing.id);

    const invoiceResponse = await request('/api/admin/finance/invoices', json('POST', {
      recipientId, status: 'ISSUED', currency: 'PKR',
      items: [{ description: 'CRM service', quantity: 1, unitPriceMinor: 10000, discountMinor: 0, taxMinor: 0 }]
    }), adminCookie, adminCsrf);
    assert.equal(invoiceResponse.status, 201);
    const invoice = await invoiceResponse.json();
    ids.invoices.push(invoice.invoiceId);
    const adminInvoiceList = await request('/api/admin/finance/invoices', {}, adminCookie);
    assert.ok((await adminInvoiceList.json()).invoices.some(row => row.id === invoice.invoiceId));
    const adminInvoiceDetail = await request(`/api/admin/finance/invoices/${invoice.invoiceId}`, {}, adminCookie);
    assert.equal((await adminInvoiceDetail.json()).items.length, 1);
    const adminInvoicePdf = await request(`/api/admin/finance/invoices/${invoice.invoiceId}/pdf`, {}, adminCookie);
    assert.match(adminInvoicePdf.headers.get('content-type'), /application\/pdf/);
    const injectionLookup = await request(`/api/admin/finance/invoices/${encodeURIComponent(`${invoice.invoiceId}' OR 1=1--`)}`, {}, adminCookie);
    assert.equal(injectionLookup.status, 404);
    const invoiceJournal = db.prepare("SELECT id,status FROM finance_journal_entries WHERE source_reference=?").get(`invoice-${invoice.invoiceId}`);
    assert.equal(invoiceJournal.status, 'POSTED');
    let journalBalance = db.prepare(`
      SELECT SUM(debit_minor) debit,SUM(credit_minor) credit
      FROM finance_journal_lines WHERE entry_id=?
    `).get(invoiceJournal.id);
    assert.equal(journalBalance.debit, journalBalance.credit);

    const customerInvoices = await request('/api/recipient/finance/invoices', {}, recipientCookie);
    assert.equal(customerInvoices.status, 200);
    assert.equal((await customerInvoices.json()).invoices[0].invoice_number, invoice.invoiceNumber);
    const ownInvoicePdf = await request(`/api/recipient/finance/invoices/${invoice.invoiceId}/pdf`, {}, recipientCookie);
    assert.equal(ownInvoicePdf.status, 200);
    assert.match(ownInvoicePdf.headers.get('content-type'), /application\/pdf/);
    const secondCustomerPdf = await request(`/api/recipient/finance/invoices/${invoice.invoiceId}/pdf`, {}, secondRecipientCookie);
    assert.equal(secondCustomerPdf.status, 404);

    const paymentResponse = await request('/api/admin/finance/payments', json('POST', {
      recipientId, invoiceId: invoice.invoiceId, amountMinor: 10000, currency: 'PKR',
      paymentMethod: 'BANK_TRANSFER', sourceReference: `verified-bank-${suffix}`, testMode: false
    }), adminCookie, adminCsrf);
    assert.equal(paymentResponse.status, 201);
    const payment = await paymentResponse.json();
    ids.payments.push(payment.paymentId);
    const customerPayments = await request('/api/recipient/finance/payments', {}, recipientCookie);
    assert.ok((await customerPayments.json()).payments.some(row => row.id === payment.paymentId));
    const adminPaymentList = await request('/api/admin/finance/payments', {}, adminCookie);
    assert.ok((await adminPaymentList.json()).payments.some(row => row.id === payment.paymentId));
    const closedDate = new Date().toISOString().slice(0, 10);
    const closedPeriod = db.prepare("INSERT INTO finance_financial_periods (name,starts_at,ends_at,status) VALUES (?, ?, ?, 'CLOSED')")
      .run(`Closed payment rollback ${suffix}`, closedDate, closedDate);
    const failedConfirmation = await request(`/api/admin/finance/payments/${payment.paymentId}/confirm`, json('POST', {}), adminCookie, adminCsrf);
    assert.equal(failedConfirmation.status, 409);
    assert.equal(db.prepare('SELECT status FROM finance_payments WHERE id=?').get(payment.paymentId).status, 'INITIATED');
    assert.equal(db.prepare('SELECT outstanding_minor FROM finance_invoices WHERE id=?').get(invoice.invoiceId).outstanding_minor, 10000);
    db.prepare('DELETE FROM finance_financial_periods WHERE id=?').run(Number(closedPeriod.lastInsertRowid));
    const concurrentConfirmations = await Promise.all([
      request(`/api/admin/finance/payments/${payment.paymentId}/confirm`, json('POST', {}), adminCookie, adminCsrf),
      request(`/api/admin/finance/payments/${payment.paymentId}/confirm`, json('POST', {}), adminCookie, adminCsrf)
    ]);
    assert.deepEqual(concurrentConfirmations.map(response => response.status), [200, 200]);
    const confirmationBodies = await Promise.all(concurrentConfirmations.map(response => response.json()));
    assert.equal(confirmationBodies.filter(body => body.duplicate).length, 1);
    assert.ok(confirmationBodies.every(body => body.status === 'SUCCESSFUL'));
    const duplicatePayment = await request(`/api/admin/finance/payments/${payment.paymentId}/confirm`, json('POST', {}), adminCookie, adminCsrf);
    assert.equal((await duplicatePayment.json()).duplicate, true);
    assert.ok(db.prepare("SELECT id FROM finance_journal_entries WHERE source_reference=?").get(`finance-payment-${payment.paymentId}`));
    const duplicateReference = await request('/api/admin/finance/payments', json('POST', {
      recipientId, invoiceId: invoice.invoiceId, amountMinor: 1, paymentMethod: 'BANK_TRANSFER',
      sourceReference: `verified-bank-${suffix}`, testMode: false
    }), adminCookie, adminCsrf);
    assert.equal(duplicateReference.status, 409);

    const refundRequest = await request('/api/recipient/finance/refunds', json('POST', {
      paymentId: payment.paymentId, amountMinor: 3000, reason: 'Service adjustment requested',
      evidenceReference: `CASE-${suffix}`
    }), recipientCookie, recipientCsrf);
    assert.equal(refundRequest.status, 201);
    const refund = await refundRequest.json();
    ids.refunds.push(refund.refundId);
    const overReservedRefund = await request('/api/recipient/finance/refunds', json('POST', {
      paymentId: payment.paymentId, amountMinor: 8000, reason: 'Second request too large'
    }), recipientCookie, recipientCsrf);
    assert.equal(overReservedRefund.status, 400);
    const otherPaymentRefund = await request('/api/recipient/finance/refunds', json('POST', {
      paymentId: payment.paymentId, amountMinor: 1, reason: 'Unauthorized ownership attempt'
    }), secondRecipientCookie, await getCsrf(secondRecipientCookie));
    assert.equal(otherPaymentRefund.status, 404);

    const financeRefundList = await request('/api/admin/finance/refunds', {}, adminCookie);
    assert.equal(financeRefundList.status, 200);
    assert.ok((await financeRefundList.json()).refunds.some(row => row.id === refund.refundId));
    const approveRefund = await request(`/api/admin/finance/refunds/${refund.refundId}/decision`, json('POST', {
      decision: 'APPROVED', reason: 'Evidence reviewed'
    }), adminCookie, adminCsrf);
    assert.equal(approveRefund.status, 200);
    const processRefund = await request(`/api/admin/finance/refunds/${refund.refundId}/process`, json('POST', {
      providerReference: `MANUAL-REFUND-${suffix}`
    }), adminCookie, adminCsrf);
    assert.equal(processRefund.status, 200);
    const refundJournal = db.prepare("SELECT id FROM finance_journal_entries WHERE source_reference=?").get(`finance-refund-${refund.refundId}`);
    journalBalance = db.prepare('SELECT SUM(debit_minor) debit,SUM(credit_minor) credit FROM finance_journal_lines WHERE entry_id=?').get(refundJournal.id);
    assert.equal(journalBalance.debit, 3000);
    assert.equal(journalBalance.debit, journalBalance.credit);
    assert.equal(db.prepare('SELECT refunded_minor FROM finance_payments WHERE id=?').get(payment.paymentId).refunded_minor, 3000);
    const customerRefunds = await request('/api/recipient/finance/refunds', {}, recipientCookie);
    assert.ok((await customerRefunds.json()).refunds[0].history.some(history => history.new_status === 'COMPLETED'));
    const duplicateRefundProcess = await request(`/api/admin/finance/refunds/${refund.refundId}/process`, json('POST', {
      providerReference: `MANUAL-REFUND-${suffix}`
    }), adminCookie, adminCsrf);
    assert.equal((await duplicateRefundProcess.json()).duplicate, true);

    const budgetStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString().slice(0, 10);
    const budgetEnd = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0).toISOString().slice(0, 10);
    const budgetResponse = await request('/api/admin/finance/budgets', json('POST', {
      departmentId: accounting.id, name: `Accounting budget ${suffix}`, periodType: 'CUSTOM',
      startsAt: budgetStart, endsAt: budgetEnd, totalMinor: 10000, currency: 'PKR',
      allocations: [{ category: 'Office', amountMinor: 10000 }]
    }), adminCookie, adminCsrf);
    assert.equal(budgetResponse.status, 201);
    const budget = await budgetResponse.json();
    ids.budgets.push(budget.budgetId);
    assert.equal((await (await request(`/api/admin/finance/budgets/${budget.budgetId}/decision`, json('POST', { decision: 'APPROVED' }), adminCookie, adminCsrf)).json()).status, 'APPROVED');
    const invalidBudgetAmend = await request(`/api/admin/finance/budgets/${budget.budgetId}/amend`, json('POST', { totalMinor: 5000 }), adminCookie, adminCsrf);
    assert.equal(invalidBudgetAmend.status, 400);
    const otherBudgetResponse = await request('/api/admin/finance/budgets', json('POST', {
      departmentId: marketing.id, name: `Marketing budget ${suffix}`, periodType: 'CUSTOM',
      startsAt: budgetStart, endsAt: budgetEnd, totalMinor: 20000, currency: 'PKR',
      allocations: [{ category: 'Office', amountMinor: 20000 }]
    }), adminCookie, adminCsrf);
    assert.equal(otherBudgetResponse.status, 201);
    const otherBudget = await otherBudgetResponse.json();
    ids.budgets.push(otherBudget.budgetId);

    const managerBudgetsResponse = await request('/api/admin/finance/budgets', {}, managerCookie);
    assert.equal(managerBudgetsResponse.status, 200);
    const managerBudgets = (await managerBudgetsResponse.json()).budgets;
    assert.deepEqual(managerBudgets.map(row => row.department_id), [accounting.id]);
    const managerDeniedBudget = await request(`/api/admin/finance/budgets/${otherBudget.budgetId}/decision`, json('POST', { decision: 'APPROVED' }), managerCookie, managerCsrf);
    assert.equal(managerDeniedBudget.status, 403);
    assert.equal((await request('/api/admin/finance/invoices', {}, managerCookie)).status, 403);
    assert.equal((await request('/api/admin/finance/payments', {}, managerCookie)).status, 403);
    const managerCannotReadOtherPayroll=await request('/api/admin/finance/payroll/profiles', json('POST', {
      employeeId:Number(secondEmployee.lastInsertRowid),baseSalaryMinor:50000,currency:'PKR',effectiveFrom:budgetStart
    }),managerCookie,managerCsrf);
    assert.equal(managerCannotReadOtherPayroll.status,403);

    const expenseResponse = await request('/api/admin/finance/expenses', json('POST', {
      departmentId: accounting.id, category: 'Office', vendor: 'Test supplier',
      amountMinor: 7000, expenseDate: new Date().toISOString().slice(0, 10), currency: 'PKR'
    }), adminCookie, adminCsrf);
    assert.equal(expenseResponse.status, 201);
    const expense = await expenseResponse.json();
    ids.expenses.push(expense.expenseId);
    const expenseDecision = await request(`/api/admin/finance/expenses/${expense.expenseId}/decision`, json('POST', { decision: 'APPROVED' }), adminCookie, adminCsrf);
    assert.equal(expenseDecision.status, 200, await expenseDecision.text());
    const committedBudgets = (await (await request('/api/admin/finance/budgets', {}, adminCookie)).json()).budgets;
    const committedBudget = committedBudgets.find(row => row.id === budget.budgetId);
    assert.equal(committedBudget.actual_expense_minor, 0);
    assert.equal(committedBudget.committed_expense_minor, 7000);
    assert.equal(committedBudget.remaining_minor, 3000);
    const overspendResponse = await request('/api/admin/finance/expenses', json('POST', {
      departmentId: accounting.id, category: 'Office', amountMinor: 4000,
      expenseDate: new Date().toISOString().slice(0, 10), currency: 'PKR'
    }), adminCookie, adminCsrf);
    assert.equal(overspendResponse.status, 201);
    const overspend = await overspendResponse.json();
    ids.expenses.push(overspend.expenseId);
    const overspendDecision = await request(`/api/admin/finance/expenses/${overspend.expenseId}/decision`, json('POST', { decision: 'APPROVED' }), adminCookie, adminCsrf);
    assert.equal(overspendDecision.status, 409);
    const expensePaid = await request(`/api/admin/finance/expenses/${expense.expenseId}/pay`, json('POST', { paymentReference: `EXP-${suffix}` }), adminCookie, adminCsrf);
    assert.equal(expensePaid.status, 200);
    const paidBudgets = (await (await request('/api/admin/finance/budgets', {}, adminCookie)).json()).budgets;
    const paidBudget = paidBudgets.find(row => row.id === budget.budgetId);
    assert.equal(paidBudget.actual_expense_minor, 7000);
    assert.equal(paidBudget.committed_expense_minor, 0);
    assert.ok(db.prepare("SELECT id FROM finance_journal_entries WHERE source_reference=?").get(`expense-${expense.expenseId}`));

    const payrollProfile = await request('/api/admin/finance/payroll/profiles', json('POST', {
      employeeId: recipientEmployeeId,
      baseSalaryMinor: 120000, currency: 'PKR', effectiveFrom: budgetStart,
      components: [
        { componentType: 'EARNING', name: 'Configured housing allowance', amountMinor: 10000 },
        { componentType: 'DEDUCTION', name: 'Configured voluntary deduction', amountMinor: 5000 }
      ]
    }), adminCookie, adminCsrf);
    assert.equal(payrollProfile.status, 201);
    const employeeId=recipientEmployeeId;
    const periodStartsAt = budgetStart, periodEndsAt = budgetEnd;
    const payrollResponse = await request('/api/admin/finance/payroll', json('POST', { employeeId, periodStartsAt, periodEndsAt }), adminCookie, adminCsrf);
    assert.equal(payrollResponse.status, 201);
    const payroll = await payrollResponse.json();
    ids.payroll.push(payroll.payrollId);
    assert.equal(payroll.grossMinor, 130000);
    assert.equal(payroll.deductionsMinor, 5000);
    assert.equal(payroll.netMinor, 125000);
    assert.equal((await request('/api/admin/finance/payroll', json('POST', { employeeId, periodStartsAt, periodEndsAt }), adminCookie, adminCsrf)).status, 409);
    assert.equal((await request(`/api/admin/finance/payroll/${payroll.payrollId}/status`, json('POST', { status: 'REVIEWED' }), adminCookie, adminCsrf)).status, 200);
    assert.equal((await request(`/api/admin/finance/payroll/${payroll.payrollId}/status`, json('POST', { status: 'APPROVED' }), adminCookie, adminCsrf)).status, 200);
    assert.equal((await request(`/api/admin/finance/payroll/${payroll.payrollId}/pay`, json('POST', { paymentReference: `PAYROLL-${suffix}` }), adminCookie, adminCsrf)).status, 409);
    assert.equal((await request(`/api/admin/finance/payroll/${payroll.payrollId}/status`, json('POST', { status: 'FINALIZED' }), adminCookie, adminCsrf)).status, 200);
    assert.equal((await request(`/api/admin/finance/payroll/${payroll.payrollId}/pay`, json('POST', { paymentReference: `PAYROLL-${suffix}` }), adminCookie, adminCsrf)).status, 200);
    const ownPayroll = await request('/api/recipient/finance/payroll', {}, recipientCookie);
    assert.ok((await ownPayroll.json()).payroll.some(row => row.id === payroll.payrollId));
    assert.equal((await request(`/api/recipient/finance/payroll/${payroll.payrollId}/payslip.pdf`, {}, recipientCookie)).headers.get('content-type').includes('application/pdf'), true);
    assert.equal((await request(`/api/recipient/finance/payroll/${payroll.payrollId}/payslip.pdf`, {}, secondRecipientCookie)).status, 404);
    assert.equal((await request(`/api/admin/finance/payroll/${payroll.payrollId}/payslip.pdf`, {}, managerCookie)).status, 200);

    const accounts = (await (await request('/api/admin/finance/accounts', {}, adminCookie)).json()).accounts;
    const cash = accounts.find(row => row.code === '1000');
    const revenue = accounts.find(row => row.code === '4000');
    const unbalanced = await request('/api/admin/finance/journals', json('POST', {
      description: 'Reject unbalanced journal', post: true,
      lines: [{ accountId: cash.id, debitMinor: 1000, creditMinor: 0 }, { accountId: revenue.id, debitMinor: 0, creditMinor: 999 }]
    }), adminCookie, adminCsrf);
    assert.equal(unbalanced.status, 400);
    const noCsrf = await request('/api/admin/finance/journals', json('POST', {
      description: 'Reject missing CSRF', lines: []
    }), adminCookie);
    assert.equal(noCsrf.status, 403);
    const journalResponse = await request('/api/admin/finance/journals', json('POST', {
      description: `Reversal test ${suffix}`, entryDate: new Date().toISOString().slice(0, 10),
      sourceType: 'BATCH1_TEST', sourceReference: `batch1-${suffix}`, post: true,
      lines: [{ accountId: cash.id, debitMinor: 2000, creditMinor: 0 }, { accountId: revenue.id, debitMinor: 0, creditMinor: 2000 }]
    }), adminCookie, adminCsrf);
    assert.equal(journalResponse.status, 201);
    const journal = await journalResponse.json();
    ids.journals.push(journal.entryId);
    const reversed = await request(`/api/admin/finance/journals/${journal.entryId}/reverse`, json('POST', { reason: 'Test correction' }), adminCookie, adminCsrf);
    assert.equal(reversed.status, 201);
    ids.journals.push((await reversed.json()).reversalEntryId);
    assert.equal((await request(`/api/admin/finance/journals/${journal.entryId}/reverse`, json('POST', { reason: 'Duplicate' }), adminCookie, adminCsrf)).status, 409);
    const trial = await request('/api/admin/finance/reports/trial-balance', {}, adminCookie);
    assert.equal(trial.status, 200);
    assert.equal((await request('/api/admin/finance/overview', {}, financeAdminCookie)).status, 200);
    assert.equal((await request('/api/admin/finance/invoices', {}, financeAdminCookie)).status, 200);
    assert.equal((await request('/api/admin/finance/overview', {}, managerCookie)).status, 403);
    const trialTotals = (await trial.json()).totals;
    assert.equal(trialTotals.debitMinor, trialTotals.creditMinor);
    const profitLoss = await request(`/api/admin/finance/reports/profit-loss?from=${budgetStart}&to=${budgetEnd}`, {}, adminCookie);
    assert.equal(profitLoss.status, 200);
    const cashAccountId=db.prepare("SELECT id FROM finance_accounts WHERE code='1000'").get().id;
    const reportDate=new Date().toISOString().slice(0,10);
    const ledgerReport=await request(`/api/admin/finance/reports/ledger/${cashAccountId}?from=${reportDate}&to=${reportDate}`,{},adminCookie);
    assert.equal(ledgerReport.status,200);
    assert.ok((await ledgerReport.json()).entries.some(row=>row.source_reference===`finance-payment-${payment.paymentId}`));
    const departmentReport = await request('/api/admin/finance/reports/department', {}, managerCookie);
    assert.equal((await departmentReport.json()).departments.length, 1);
    assert.ok(db.prepare("SELECT id FROM audit_logs WHERE action='finance.refund.process' AND entity_id=?").get(String(refund.refundId)));
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
  } finally {
    await new Promise(resolve => server.close(resolve));
    const deleteRows = (sql, params = []) => { try { db.prepare(sql).run(...params); } catch (_) {} };
    for (const journalId of ids.journals.reverse()) {
      deleteRows('DELETE FROM finance_journal_lines WHERE entry_id=?', [journalId]);
      deleteRows('DELETE FROM finance_journal_entries WHERE id=?', [journalId]);
    }
    for (const refundId of ids.refunds) {
      const journal = db.prepare('SELECT id FROM finance_journal_entries WHERE source_reference=?').get(`finance-refund-${refundId}`);
      if (journal) {
        deleteRows('DELETE FROM finance_journal_lines WHERE entry_id=?', [journal.id]);
        deleteRows('DELETE FROM finance_journal_entries WHERE id=?', [journal.id]);
      }
      deleteRows('DELETE FROM finance_refund_history WHERE refund_id=?', [refundId]);
      deleteRows('DELETE FROM finance_refunds WHERE id=?', [refundId]);
    }
    for (const paymentId of ids.payments) {
      const journal = db.prepare('SELECT id FROM finance_journal_entries WHERE source_reference=?').get(`finance-payment-${paymentId}`);
      if (journal) {
        deleteRows('DELETE FROM finance_journal_lines WHERE entry_id=?', [journal.id]);
        deleteRows('DELETE FROM finance_journal_entries WHERE id=?', [journal.id]);
      }
      deleteRows('DELETE FROM finance_payments WHERE id=?', [paymentId]);
    }
    for (const invoiceId of ids.invoices) {
      const journal = db.prepare('SELECT id FROM finance_journal_entries WHERE source_reference=?').get(`invoice-${invoiceId}`);
      if (journal) {
        deleteRows('DELETE FROM finance_journal_lines WHERE entry_id=?', [journal.id]);
        deleteRows('DELETE FROM finance_journal_entries WHERE id=?', [journal.id]);
      }
      deleteRows('DELETE FROM finance_credit_notes WHERE invoice_id=?', [invoiceId]);
      deleteRows('DELETE FROM finance_invoice_items WHERE invoice_id=?', [invoiceId]);
      deleteRows('DELETE FROM finance_invoices WHERE id=?', [invoiceId]);
    }
    for (const expenseId of ids.expenses) {
      const journal=db.prepare('SELECT id FROM finance_journal_entries WHERE source_reference=?').get(`expense-${expenseId}`);
      deleteRows('DELETE FROM finance_expense_history WHERE expense_id=?', [expenseId]);
      deleteRows('DELETE FROM finance_expenses WHERE id=?', [expenseId]);
      if (journal) {
        deleteRows('DELETE FROM finance_journal_lines WHERE entry_id=?', [journal.id]);
        deleteRows('DELETE FROM finance_journal_entries WHERE id=?', [journal.id]);
      }
    }
    for (const budgetId of ids.budgets) {
      deleteRows('DELETE FROM finance_budget_allocations WHERE budget_id=?', [budgetId]);
      deleteRows('DELETE FROM finance_budget_history WHERE budget_id=?', [budgetId]);
      deleteRows('DELETE FROM finance_budgets WHERE id=?', [budgetId]);
    }
    for (const payrollId of ids.payroll) {
      const journal = db.prepare('SELECT id FROM finance_journal_entries WHERE source_reference=?').get(`payroll-${payrollId}`);
      deleteRows('DELETE FROM finance_payroll_payments WHERE payroll_id=?', [payrollId]);
      deleteRows('DELETE FROM finance_payroll_history WHERE payroll_id=?', [payrollId]);
      deleteRows('DELETE FROM finance_payroll_record_components WHERE payroll_id=?', [payrollId]);
      deleteRows('DELETE FROM finance_payroll_records WHERE id=?', [payrollId]);
      if (journal) {
        deleteRows('DELETE FROM finance_journal_lines WHERE entry_id=?', [journal.id]);
        deleteRows('DELETE FROM finance_journal_entries WHERE id=?', [journal.id]);
      }
    }
    if (recipientId) {
      const identity = db.prepare('SELECT id FROM unified_user_identities WHERE recipient_id=?').get(recipientId);
      if (identity) {
        const employee=db.prepare('SELECT id FROM organization_employees WHERE identity_id=?').get(identity.id);
        if(employee){
          const profile=db.prepare('SELECT id FROM finance_payroll_profiles WHERE employee_id=?').get(employee.id);
          if(profile){deleteRows('DELETE FROM finance_payroll_profile_components WHERE profile_id=?',[profile.id]);deleteRows('DELETE FROM finance_payroll_profiles WHERE id=?',[profile.id]);}
        }
        deleteRows('DELETE FROM organization_employees WHERE identity_id=?', [identity.id]);
        deleteRows('DELETE FROM unified_user_roles WHERE identity_id=?', [identity.id]);
        deleteRows('DELETE FROM unified_user_identities WHERE id=?', [identity.id]);
      }
      deleteRows('DELETE FROM recipients WHERE id=?', [recipientId]);
    }
    if (secondRecipientId) {
      const identity = db.prepare('SELECT id FROM unified_user_identities WHERE recipient_id=?').get(secondRecipientId);
      if (identity) {
        deleteRows('DELETE FROM organization_employees WHERE identity_id=?', [identity.id]);
        deleteRows('DELETE FROM organization_employees WHERE identity_id=?', [identity.id]);
        deleteRows('DELETE FROM unified_user_roles WHERE identity_id=?', [identity.id]);
        deleteRows('DELETE FROM unified_user_identities WHERE id=?', [identity.id]);
      }
      deleteRows('DELETE FROM recipients WHERE id=?', [secondRecipientId]);
    }
    const managerId=Number(managerResult.lastInsertRowid);
    const adminId=Number(adminResult.lastInsertRowid);
    const financeAdminId=Number(financeAdminResult.lastInsertRowid);
    const managerIdentityId=Number(managerIdentity.lastInsertRowid);
    deleteRows('DELETE FROM organization_employees WHERE identity_id=?', [managerIdentityId]);
    deleteRows('DELETE FROM unified_user_identities WHERE id=?', [managerIdentityId]);
    deleteRows('DELETE FROM sessions WHERE user_type=\'admin\' AND user_id IN (?,?,?)', [adminId,managerId,financeAdminId]);
    deleteRows('DELETE FROM audit_logs WHERE administrator_id IN (?,?,?)', [adminId,managerId,financeAdminId]);
    deleteRows('DELETE FROM administrators WHERE id IN (?,?,?)', [adminId,managerId,financeAdminId]);
    deleteRows('DELETE FROM roles WHERE id IN (?,?)', [Number(managerRoleResult.lastInsertRowid),Number(financeAdminRoleResult.lastInsertRowid)]);
    db.close();
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});

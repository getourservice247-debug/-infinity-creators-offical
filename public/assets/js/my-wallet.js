(() => {
  const $ = selector => document.querySelector(selector);
  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));
  const money = (minor, currency = 'PKR') =>
    `${escapeHtml(currency)} ${(Number(minor || 0) / 100).toFixed(2)}`;
  let csrfToken = '';

  async function api(url, options = {}) {
    const response = await fetch(url, { credentials: 'same-origin', ...options });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body.error || 'Unable to load wallet information');
    }
    return response.json();
  }

  async function loadWallet() {
    const status = $('#walletStatus');
    try {
      const csrf = await api('/api/auth/csrf');
      csrfToken = csrf.csrfToken;
      const [totals, invoices, transactions, refunds, payments] = await Promise.all([
        api('/api/recipient/wallet'),
        api('/api/recipient/finance/invoices'),
        api('/api/recipient/wallet/transactions'),
        api('/api/recipient/wallet/refunds'),
        api('/api/recipient/finance/payments')
      ]);
      $('#walletTotals').innerHTML = [
        ['Paid', money(totals.paidMinor)],
        ['Refunded', money(totals.refundedMinor)],
        ['Net paid', money(totals.netPaidMinor)],
        ['Outstanding', money(totals.outstandingMinor)]
      ].map(([label, amount]) => `<article><strong>${amount}</strong>${label}</article>`).join('');
      $('#walletInvoices').innerHTML = invoices.invoices.length ? invoices.invoices.map(invoice =>
        `<article><strong>${escapeHtml(invoice.invoice_number)}</strong>
        <p>${escapeHtml(invoice.status)} · ${money(invoice.total_minor, invoice.currency)}</p>
        <small>Outstanding: ${money(invoice.outstanding_minor, invoice.currency)}</small>
        <a href="/api/recipient/finance/invoices/${encodeURIComponent(invoice.id)}/pdf">Invoice PDF</a></article>`
      ).join('') : '<p>No invoices yet.</p>';
      $('#walletTransactions').innerHTML = transactions.transactions.length ? transactions.transactions.map(item => {
        const receipt = item.type === 'PAYMENT' && ['SUCCESSFUL', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(item.status)
          ? `<a href="/api/recipient/wallet/receipts/${encodeURIComponent(item.id)}">Receipt</a>` : '';
        return `<article><strong>${escapeHtml(item.reference)}</strong>
          <p>${escapeHtml(item.type)} · ${escapeHtml(item.status)} · ${money(item.amount_minor, item.currency)}</p>
          <small>${escapeHtml(item.effective_at || item.created_at)}${item.invoice_number ? ` · ${escapeHtml(item.invoice_number)}` : ''}</small>${receipt}</article>`;
      }).join('') : '<p>No transactions yet.</p>';
      $('#walletRefunds').innerHTML = refunds.refunds.length ? refunds.refunds.map(refund =>
        `<article><strong>${escapeHtml(refund.refund_number)}</strong>
        <p>${escapeHtml(refund.status)} · ${money(refund.amount_minor, refund.currency)}</p>
        <small>Payment ${escapeHtml(refund.transaction_id)}</small></article>`
      ).join('') : '<p>No refund requests.</p>';
      const eligible = payments.payments.filter(payment =>
        ['SUCCESSFUL', 'PARTIALLY_REFUNDED'].includes(payment.status) && Number(payment.test_mode) === 0);
      $('#refundRequest [name="paymentId"]').innerHTML =
        '<option value="">Choose a confirmed payment</option>' + eligible.map(payment =>
          `<option value="${escapeHtml(payment.id)}">${escapeHtml(payment.transaction_id)} · ${money(payment.amount_minor, payment.currency)}</option>`
        ).join('');
      if (!eligible.length) $('#refundRequest button').disabled = true;
      status.textContent = '';
    } catch (error) {
      status.textContent = `${error.message}. Please sign in to view your account.`;
    }
  }

  $('#refundRequest').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    data.delete('evidence');
    if (form.elements.evidence.files[0]) data.set('evidence', form.elements.evidence.files[0]);
    try {
      await api('/api/recipient/finance/refunds', {
        method: 'POST',
        headers: { 'X-CSRF-Token': csrfToken },
        body: data
      });
      form.reset();
      $('#walletStatus').textContent = 'Refund request submitted for review.';
      await loadWallet();
    } catch (error) {
      $('#walletStatus').textContent = error.message;
    }
  });

  loadWallet();
})();

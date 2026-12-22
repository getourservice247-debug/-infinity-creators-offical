(function (root, factory) {
  const render = factory();
  if (typeof module === 'object' && module.exports) module.exports = render;
  else root.renderPaymentHistory = render;
}(globalThis, function () {
  return function renderPaymentHistory(container, payments) {
    const documentRef = container.ownerDocument;
    container.textContent = '';

    if (!Array.isArray(payments) || payments.length === 0) {
      container.textContent = 'No payments recorded.';
      return;
    }

    for (const payment of payments) {
      const row = documentRef.createElement('p');
      const transaction = String(payment.transaction_id || payment.id || 'Payment');
      const status = String(payment.status || 'Unknown');
      const amountMinor = Number(payment.amount_minor || 0);
      const amount = Number.isFinite(amountMinor) ? (amountMinor / 100).toLocaleString() : '0';
      row.textContent = `${transaction} · ${status} · PKR ${amount}`;
      container.appendChild(row);
    }
  };
}));

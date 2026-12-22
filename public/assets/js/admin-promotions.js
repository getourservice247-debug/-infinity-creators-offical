(() => {
  const status = document.getElementById('promotionAdminStatus');
  const list = document.getElementById('promotionList');
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  async function request(url, options = {}) {
    const response = await fetch(url, { credentials: 'same-origin', ...options });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Request failed');
    return data;
  }
  async function load() {
    const { promotions } = await request('/api/admin/promotions');
    list.innerHTML = promotions.length ? `<ul>${promotions.map(promotion => `<li>
      <strong>${escape(promotion.code)}</strong> — ${escape(promotion.discount_type)} ${escape(promotion.discount_value)}; ${escape(promotion.status)}
      <button data-id="${promotion.id}" data-active="${promotion.status === 'ACTIVE' ? 'false' : 'true'}">${promotion.status === 'ACTIVE' ? 'Disable' : 'Enable'}</button>
    </li>`).join('')}</ul>` : '<p>No promotions configured.</p>';
    list.querySelectorAll('button').forEach(button => button.addEventListener('click', async () => {
      try {
        const csrf = (await request('/api/auth/csrf')).csrfToken;
        await request(`/api/admin/promotions/${button.dataset.id}`, {
          method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
          body: JSON.stringify({ isActive: button.dataset.active === 'true' })
        });
        status.textContent = 'Promotion status updated.';
        await load();
      } catch (error) { status.textContent = error.message; }
    }));
  }
  document.getElementById('promotionForm').addEventListener('submit', async event => {
    event.preventDefault();
    try {
      const csrf = (await request('/api/auth/csrf')).csrfToken;
      const values = Object.fromEntries(new FormData(event.currentTarget));
      values.discountValue = Number(values.discountValue);
      values.minimumAmountMinor = Number(values.minimumAmountMinor);
      values.perCustomerLimit = Number(values.perCustomerLimit);
      if (values.usageLimit) values.usageLimit = Number(values.usageLimit);
      await request('/api/admin/promotions', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: JSON.stringify(values)
      });
      status.textContent = 'Promotion created.';
      event.currentTarget.reset();
      await load();
    } catch (error) { status.textContent = error.message; }
  });
  load().catch(error => { status.textContent = error.message; });
})();

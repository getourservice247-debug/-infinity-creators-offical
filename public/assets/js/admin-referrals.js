(() => {
  const status = document.getElementById('adminReferralStatus');
  const list = document.getElementById('adminReferralList');
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  async function request(url, options = {}) {
    const response = await fetch(url, { credentials: 'same-origin', ...options });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Request failed');
    return data;
  }
  async function load() {
    const { referrals } = await request('/api/admin/referrals');
    list.innerHTML = referrals.length ? `<ul>${referrals.map(item => `<li>
      ${escape(item.referrer_name)} referred ${escape(item.referred_name)} — ${escape(item.status)}; completed orders: ${escape(item.qualifying_orders)}
      ${item.status === 'PENDING' && item.qualifying_orders ? `<form data-id="${item.id}" class="award-form"><label>Points <input name="points" type="number" min="1" max="100000" required></label><label>Reason <input name="reason" minlength="1" maxlength="300" required></label><button>Award points</button></form>` : ''}
      ${item.reward_points ? ` · awarded ${escape(item.reward_points)} points` : ''}
    </li>`).join('')}</ul>` : '<p>No referrals to review.</p>';
    list.querySelectorAll('.award-form').forEach(form => form.addEventListener('submit', async event => {
      event.preventDefault();
      try {
        const csrf = (await request('/api/auth/csrf')).csrfToken;
        const values = Object.fromEntries(new FormData(form));
        await request(`/api/admin/referrals/${form.dataset.id}/reward`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
          body: JSON.stringify(values)
        });
        status.textContent = 'Referral reward recorded.';
        await load();
      } catch (error) {
        status.textContent = error.message;
      }
    }));
  }
  load().catch(error => { status.textContent = error.message; });
})();

(() => {
  const status = document.getElementById('referralStatus');
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  async function request(url, options = {}) {
    const response = await fetch(url, { credentials: 'same-origin', ...options });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || 'Request failed');
    return body;
  }
  async function csrf() {
    return (await request('/api/auth/csrf')).csrfToken;
  }
  async function load() {
    const data = await request('/api/recipient/referrals');
    document.getElementById('referralCode').innerHTML = `Your code: <strong>${escape(data.code || 'Unavailable')}</strong>`;
    document.getElementById('referralList').innerHTML = data.referrals.length
      ? `<ul>${data.referrals.map(row => `<li>${escape(row.referred_name)} — ${escape(row.status)}${row.reward_points ? ` · ${escape(row.reward_points)} points` : ''}</li>`).join('')}</ul>`
      : '<p>No referrals yet.</p>';
  }
  document.getElementById('applyReferral').addEventListener('submit', async event => {
    event.preventDefault();
    status.textContent = 'Applying code…';
    try {
      await request('/api/recipient/referrals/apply', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': await csrf() },
        body: JSON.stringify({ code: document.getElementById('referralInput').value })
      });
      status.textContent = 'Referral code applied.';
      await load();
    } catch (error) {
      status.textContent = error.message;
    }
  });
  load().catch(error => {
    document.getElementById('referralCode').textContent = error.message;
  });
})();

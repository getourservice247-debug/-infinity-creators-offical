(() => {
  const status = document.getElementById('offersStatus');
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  async function request(url, options = {}) {
    const response = await fetch(url, { credentials: 'same-origin', ...options });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Request failed');
    return data;
  }
  async function load() {
    const offers = await request('/api/offers');
    document.getElementById('promotionOffers').innerHTML = offers.promotions.length
      ? `<ul>${offers.promotions.map(item => `<li><strong>${escape(item.code)}</strong> — ${escape(item.discount_type === 'PERCENT' ? `${item.discount_value}% off` : `${item.discount_value} minor units off`)}</li>`).join('')}</ul>`
      : '<p>No active promotions.</p>';
    document.getElementById('membershipLevels').innerHTML = `<ul>${offers.membershipLevels.map(level => `<li><strong>${escape(level.name)}</strong> — ${escape(level.description)}; ${escape(level.minimum_points)} points required <button data-level="${level.id}">Enroll</button><ul>${level.benefits.map(item => `<li>${escape(item)}</li>`).join('')}</ul></li>`).join('')}</ul>`;
    document.getElementById('loyaltyRewards').innerHTML = offers.rewards.length
      ? `<ul>${offers.rewards.map(item => `<li>${escape(item.name)} — ${escape(item.points_cost)} points <button data-reward="${item.id}">Redeem</button></li>`).join('')}</ul>`
      : '<p>No active rewards.</p>';
    document.querySelectorAll('[data-level]').forEach(button => button.addEventListener('click', () => enroll(button.dataset.level)));
    document.querySelectorAll('[data-reward]').forEach(button => button.addEventListener('click', () => redeem(button.dataset.reward)));
    try {
      const loyalty = await request('/api/recipient/loyalty');
      document.getElementById('loyaltyBalance').textContent = `Your points: ${loyalty.balance}`;
    } catch (_) {
      document.getElementById('loyaltyBalance').textContent = 'Sign in to view or redeem your points.';
    }
    status.textContent = '';
  }
  async function csrf() {
    return (await request('/api/auth/csrf')).csrfToken;
  }
  async function enroll(levelId) {
    try {
      await request('/api/recipient/membership/enroll', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': await csrf() },
        body: JSON.stringify({ levelId: Number(levelId) })
      });
      status.textContent = 'Membership enrollment updated.';
    } catch (error) { status.textContent = error.message; }
  }
  async function redeem(rewardId) {
    try {
      await request('/api/recipient/loyalty/redeem', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': await csrf() },
        body: JSON.stringify({ rewardId: Number(rewardId) })
      });
      status.textContent = 'Reward redeemed.';
      await load();
    } catch (error) { status.textContent = error.message; }
  }
  load().catch(error => { status.textContent = error.message; });
})();

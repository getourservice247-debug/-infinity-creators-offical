(function () {
  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
  })[character]);

  async function api(path, options = {}) {
    const response = await fetch(path, { headers: { Accept: 'application/json', ...(options.headers || {}) }, ...options });
    const type = response.headers.get('content-type') || '';
    const body = type.includes('application/json') ? await response.json() : null;
    if (!response.ok) throw new Error(body?.error || 'The request could not be completed.');
    return body || {};
  }

  async function csrf() {
    return (await api('/api/auth/csrf')).csrfToken;
  }

  function buildNavigation(session) {
    const nav = document.querySelector('[data-unified-navigation]');
    if (!nav) return;
    const roleNames = session?.roles?.map(role => role.name) || [];
    const administrator = Boolean(session?.administrator);
    const adminRole = session?.administrator?.role_name;
    const permissionValue = session?.administrator?.permissions;
    const adminPermissions = Array.isArray(permissionValue) ? permissionValue : JSON.parse(permissionValue || '[]');
    const canManageOffers = administrator &&
      (['SUPER_ADMIN', 'ADMIN'].includes(adminRole) || adminPermissions.includes('*') ||
        adminPermissions.includes('crm.manage') || adminPermissions.includes('crm:*'));
    const links = [
      ['Home', '/'],
      ['Verification', '/verify'],
      ['Services', '/services'],
      ['Offers', '/offers'],
      ['Academy', '/INFINITY-CREATORS/divisions/academy/index.html'],
      ['Profiles', '/members'],
      ['Support', '/support']
    ];
    if (session) {
      links.push(['Dashboard', '/dashboard']);
      links.push(['Account', '/account']);
      links.push(['Notifications', '/account']);
      if (session.userType === 'recipient') links.push(['Referrals', '/referrals']);
      if (roleNames.includes('CUSTOMER') || roleNames.includes('STUDENT') || roleNames.includes('PARTNER') || roleNames.includes('VERIFIED_MEMBER')) {
        links.push(['Documents', '/account']);
      }
    } else {
      links.push(['Login', '/login']);
    }
    if (administrator) {
      links.push(['Administration', '/admin']);
      if (canManageOffers) {
        links.push(['Referral administration', '/admin/referrals']);
        links.push(['Promotions', '/admin/promotions']);
      }
    }
    if (adminRole === 'SUPER_ADMIN') links.push(['Owner Setup', '/admin']);
    nav.replaceChildren();
    links.forEach(([label, url]) => {
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.textContent = label;
      if (url === window.location.pathname) anchor.setAttribute('aria-current', 'page');
      nav.append(anchor);
    });
  }

  async function initializeNavigation() {
    try {
      const session = await api('/api/auth/me');
      buildNavigation(session);
    } catch (_) {
      buildNavigation(null);
    }
  }

  async function loadDashboard() {
    const root = document.querySelector('[data-unified-dashboard]');
    if (!root) return;
    const status = document.querySelector('#dashboardStatus');
    try {
      const data = await api('/api/dashboard');
      const roleNames = data.roles || [];
      document.querySelector('#dashboardRoles').innerHTML = roleNames.map(role => `<article><strong>${escapeHtml(role)}</strong><span>Authorized role</span></article>`).join('') || '<article><strong>PUBLIC_VISITOR</strong><span>Public access</span></article>';
      document.querySelector('#dashboardActions').innerHTML = (data.quickActions || []).map(action => `<a class="button" href="${escapeHtml(action.url)}">${escapeHtml(action.label)}</a>`).join('');
      document.querySelector('#dashboardWidgets').innerHTML = (data.widgets || []).map(widget => `
        <article class="dashboard-widget">
          <span>${escapeHtml(widget.title)}</span>
          <strong>${escapeHtml(widget.value)}</strong>
          ${widget.detail ? `<small>${escapeHtml(widget.detail)}</small>` : ''}
          <a href="${escapeHtml(widget.url || '/dashboard')}">Open</a>
        </article>
      `).join('') || '<p class="dashboard-empty">No role-specific widgets are currently available.</p>';
      document.querySelector('#dashboardActivity').innerHTML = (data.recentActivity || []).map(item => `
        <li><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.detail || '')} · ${escapeHtml((item.createdAt || '').slice(0, 19).replace('T', ' '))}</small></li>
      `).join('') || '<li><strong>No recent activity</strong></li>';
      await loadApprovals();
    } catch (error) {
      status.textContent = error.message;
    }
  }

  async function loadApprovals() {
    try {
      const data = await api('/api/organization/approvals');
      const container = document.querySelector('#approvalWorkspace');
      if (!container) return;
      container.innerHTML = data.approvals?.length
        ? data.approvals.map(request => `<article class="approval-row"><div><strong>${escapeHtml(request.title)}</strong><small>${escapeHtml(request.status)}</small></div></article>`).join('')
        : '<p>No approval requests.</p>';
    } catch (_) {
      document.querySelector('#approvalWorkspace').innerHTML = '<p>Approval data is not available for this account.</p>';
    }
  }

  async function loadPreferences() {
    const form = document.querySelector('#preferenceForm');
    if (!form) return;
    try {
      const data = await api('/api/preferences');
      const preferences = data.preferences;
      form.elements.language.value = preferences.language || 'en';
      form.elements.timezone.value = preferences.timezone || 'UTC';
      form.elements.theme.value = preferences.theme || 'light';
      form.elements.emailNotifications.checked = Boolean(preferences.emailNotifications);
      form.elements.inAppNotifications.checked = Boolean(preferences.inAppNotifications);
      form.elements.smsNotifications.checked = Boolean(preferences.smsNotifications);
      form.elements.whatsappNotifications.checked = Boolean(preferences.whatsappNotifications);
      form.elements.publicProfile.checked = Boolean(preferences.publicProfile);
      document.documentElement.dataset.theme = preferences.theme === 'dark' ? 'dark' : 'light';
    } catch (error) {
      document.querySelector('#preferenceStatus').textContent = error.message;
    }
  }

  function setupPreferences() {
    const form = document.querySelector('#preferenceForm');
    if (!form) return;
    form.addEventListener('submit', async event => {
      event.preventEvent?.();
      event.preventDefault();
      const status = document.querySelector('#preferenceStatus');
      try {
        const response = await api('/api/preferences', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': await csrf() },
          body: JSON.stringify({
            language: form.elements.language.value,
            timezone: form.elements.timezone.value,
            theme: form.elements.theme.value,
            emailNotifications: form.elements.emailNotifications.checked,
            inAppNotifications: form.elements.inAppNotifications.checked,
            smsNotifications: form.elements.smsNotifications.checked,
            whatsappNotifications: form.elements.whatsappNotifications.checked,
            publicProfile: form.elements.publicProfile.checked,
            dashboardLayout: {},
            accessibility: {}
          })
        });
        status.textContent = 'Preferences saved.';
        document.documentElement.dataset.theme = response.preferences.theme === 'dark' ? 'dark' : 'light';
      } catch (error) {
        status.textContent = error.message;
      }
    });
  }

  function setupSearch() {
    const input = document.querySelector('#globalSearchInput');
    const category = document.querySelector('#globalSearchCategory');
    const results = document.querySelector('#globalSearchResults');
    const status = document.querySelector('#globalSearchStatus');
    if (!input || !results) return;
    let timer = null;
    let requestId = 0;
    async function runSearch() {
      const query = input.value.trim();
      const current = ++requestId;
      if (!query) {
        results.replaceChildren();
        status.textContent = '';
        return;
      }
      try {
        const data = await api(`/api/search?q=${encodeURIComponent(query)}&category=${encodeURIComponent(category.value)}&limit=12`);
        if (current !== requestId) return;
        if (!data.results.length) {
          results.innerHTML = '<li class="search-empty">No results available for this search.</li>';
          status.textContent = `0 results`;
          return;
        }
        results.innerHTML = data.results.map((item, index) => `
          <li><a href="${escapeHtml(item.url)}" role="option" id="global-search-option-${index}" tabindex="-1">
            <strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.category)} · ${escapeHtml(item.description)}</small>
          </a></li>
        `).join('');
        status.textContent = `${data.counts.total} result${data.counts.total === 1 ? '' : 's'} available.`;
      } catch (error) {
        status.textContent = error.message;
        results.replaceChildren();
      }
    }
    input.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(runSearch, 220);
    });
    category.addEventListener('change', runSearch);
    input.addEventListener('keydown', event => {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        results.querySelector('a')?.focus();
      }
      if (event.key === 'Escape') {
        results.replaceChildren();
        status.textContent = '';
        input.focus();
      }
    });
  }

  initializeNavigation();
  loadDashboard();
  loadPreferences();
  setupPreferences();
  setupSearch();
})();

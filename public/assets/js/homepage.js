(() => {
  const searchInput = document.querySelector('#platform-search');
  const searchResults = document.querySelector('#search-results');
  const searchStatus = document.querySelector('#search-status');
  const workspaceStatus = document.querySelector('#workspace-status');
  const workspaceActions = document.querySelector('#workspace-actions');
  const navToggle = document.querySelector('.nav-toggle');
  const navigation = document.querySelector('#primary-navigation');
  const index = [
    { title: 'Verification', description: 'Certificates, diplomas, awards and QR verification', url: '/verify', keywords: 'certificate credential document QR award lookup' },
    { title: 'Skills Academy', description: 'Course catalogue and account-based learning tools', url: '/INFINITY-CREATORS/divisions/academy/index.html', keywords: 'academy learning student instructor lessons exams assignments' },
    { title: 'Course catalogue', description: 'Browse available Infinity Creators courses', url: '/INFINITY-CREATORS/divisions/academy/courses.html', keywords: 'courses class training curriculum' },
    { title: 'Student dashboard', description: 'Student learning workspace; sign-in and enrollment may be required', url: '/INFINITY-CREATORS/divisions/academy/student-dashboard.html', keywords: 'student learning results assignments examinations' },
    { title: 'Registration & CRM', description: 'Create an account and follow service requests', url: '/register', keywords: 'registration customer CRM signup' },
    { title: 'Request a service', description: 'Start a service order or quotation request', url: '/service-order', keywords: 'order quotation service request' },
    { title: 'Accounts & Profiles', description: 'Open your account and manage your profile', url: '/account', keywords: 'account profile login settings' },
    { title: 'Public member directory', description: 'Browse member profiles published for public viewing', url: '/members', keywords: 'members directory users profiles' },
    { title: 'Organization & HR', description: 'View organization departments and approved public information', url: '/INFINITY-CREATORS/departments.html', keywords: 'organization HR department staff employees tasks leave' },
    { title: 'Finance & Accounting', description: 'Finance tools for authorized roles', url: '/admin', keywords: 'finance accounting invoices payments expenses budgets refunds payroll' },
    { title: 'Customer Support', description: 'Submit or follow a customer support request', url: '/support', keywords: 'support ticket complaint help center' },
    { title: 'Help center', description: 'Find help articles and frequently asked questions', url: '/help', keywords: 'help FAQ guide question' },
    { title: 'Creative & Business Services', description: 'Browse the current services catalogue', url: '/services', keywords: 'creative design business web branding logo CV poster' },
    { title: 'Portfolio & reviews', description: 'See approved portfolio examples and customer reviews', url: '/portfolio', keywords: 'portfolio review creative work' },
    { title: 'AI Assistant', description: 'Get platform guidance when the assistant is available', url: '/ai-assistant', keywords: 'AI assistant coding learning platform guidance' },
    { title: 'Analytics & Reporting', description: 'Analytics workspace for roles with reporting permission', url: '/admin', keywords: 'analytics report statistics export performance' },
    { title: 'Administration', description: 'Administrative workspace with server-enforced permissions', url: '/admin', keywords: 'admin user roles permissions owner setup audit' },
    { title: 'Security & Application Management', description: 'Application tools for authorized administrators', url: '/admin', keywords: 'security application management health logs backup settings' },
    { title: 'Sign in', description: 'Sign in to your Infinity Creators account', url: '/login', keywords: 'login password sign in' },
    { title: 'Register an account', description: 'Create a customer, student or partner account', url: '/register', keywords: 'register account signup create' },
    { title: 'Recover password', description: 'Request account password recovery', url: '/forgot-password', keywords: 'password recovery reset forgot' }
  ];
  let catalogueItems = [];
  let cataloguesUnavailable = false;

  function normalize(value) {
    return String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  }

  function makeResult(item) {
    const li = document.createElement('li');
    const link = document.createElement('a');
    link.href = item.url;
    link.setAttribute('role', 'option');
    const title = document.createElement('strong');
    title.textContent = item.title;
    const description = document.createElement('small');
    description.textContent = item.description;
    link.append(title, description);
    li.append(link);
    return li;
  }

  function closeResults() {
    searchResults.hidden = true;
    searchInput.setAttribute('aria-expanded', 'false');
  }

  let globalSearchRequest = 0;
  async function renderSearch() {
    const query = normalize(searchInput.value);
    const requestId = ++globalSearchRequest;
    searchResults.replaceChildren();
    if (!query) {
      searchStatus.textContent = '';
      closeResults();
      return;
    }

    const localResults = [...index, ...catalogueItems].filter(item => {
      const searchable = normalize(`${item.title} ${item.description} ${item.keywords || ''}`);
      return searchable.includes(query);
    }).slice(0, 8);
    let results = localResults;
    try {
      const response = await fetch(`/api/search?q=${encodeURIComponent(searchInput.value.trim())}&category=all&limit=8`, {
        headers: { Accept: 'application/json' },
        credentials: 'same-origin'
      });
      if (response.ok) {
        const data = await response.json();
        if (requestId === globalSearchRequest && Array.isArray(data.results)) {
          const seen = new Set(localResults.map(item => `${item.title}|${item.url}`));
          results = [...localResults];
          data.results.forEach(item => {
            const key = `${item.title}|${item.url}`;
            if (!seen.has(key)) {
              seen.add(key);
              results.push({ title: item.title, description: `${item.category} · ${item.description}`, url: item.url, keywords: '' });
            }
          });
          results = results.slice(0, 8);
        }
      }
    } catch (_) {}
    if (requestId !== globalSearchRequest) return;

    if (!results.length) {
      searchStatus.textContent = `No search results found for “${searchInput.value.trim()}”. Try “verification”, “courses” or “support”.`;
      closeResults();
      return;
    }

    results.forEach(item => searchResults.append(makeResult(item)));
    searchResults.hidden = false;
    searchInput.setAttribute('aria-expanded', 'true');
    searchStatus.textContent = `${results.length} public suggestion${results.length === 1 ? '' : 's'} available.`;
  }

  searchInput.addEventListener('input', renderSearch);
  searchInput.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' && !searchResults.hidden) {
      event.preventDefault();
      searchResults.querySelector('a')?.focus();
    }
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !searchResults.hidden) {
      closeResults();
      searchStatus.textContent = '';
      searchInput.focus();
      return;
    }
    if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey &&
        !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) {
      event.preventDefault();
      searchInput.focus();
    }
  });
  document.addEventListener('click', event => {
    if (!event.target.closest('.platform-search, .search-results-wrap')) closeResults();
  });

  navToggle.addEventListener('click', () => {
    const expanded = navToggle.getAttribute('aria-expanded') === 'true';
    navToggle.setAttribute('aria-expanded', String(!expanded));
    navToggle.setAttribute('aria-label', expanded ? 'Open navigation menu' : 'Close navigation menu');
    navigation.classList.toggle('open', !expanded);
  });
  navigation.addEventListener('click', event => {
    if (event.target.closest('a')) {
      navToggle.setAttribute('aria-expanded', 'false');
      navToggle.setAttribute('aria-label', 'Open navigation menu');
      navigation.classList.remove('open');
    }
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && navigation.classList.contains('open')) {
      navToggle.setAttribute('aria-expanded', 'false');
      navToggle.setAttribute('aria-label', 'Open navigation menu');
      navigation.classList.remove('open');
      navToggle.focus();
    }
  });
  document.querySelector('#copyright-year').textContent = String(new Date().getFullYear());

  function addWorkspaceAction(label, href) {
    const link = document.createElement('a');
    link.href = href;
    link.textContent = label;
    workspaceActions.append(link);
  }

  function updateUnifiedNavigation(session) {
    if (!navigation) return;
    const roleNames = Array.isArray(session?.roles) ? session.roles.map(role => role.name) : [];
    const isAdmin = session?.userType === 'admin';
    const adminRole = session?.administrator?.role_name;
    const links = [
      ['Home', '/'],
      ['Services', '/services'],
      ['Academy', '/INFINITY-CREATORS/divisions/academy/index.html'],
      ['Profiles', '/members'],
      ['Verification', '/verify'],
      ['Support', '/support']
    ];
    if (session) {
      links.push(['Dashboard', isAdmin ? '/admin' : '/dashboard']);
      links.push(['Account', '/account']);
      links.push(['Notifications', '/account']);
    } else {
      links.push(['Login', '/login']);
      links.push(['Register', '/register']);
    }
    if (isAdmin) links.push(['Administration', '/admin']);
    if (adminRole === 'SUPER_ADMIN') links.push(['Owner Setup', '/admin']);
    navigation.replaceChildren();
    links.forEach(([label, url]) => {
      const link = document.createElement('a');
      link.href = url;
      link.textContent = label;
      if (url === '/' && window.location.pathname === '/') link.setAttribute('aria-current', 'page');
      navigation.append(link);
    });
  }

  async function loadWorkspace() {
    try {
      const response = await fetch('/api/auth/me', {
        headers: { Accept: 'application/json' },
        credentials: 'same-origin'
      });
      if (response.status === 401) {
        updateUnifiedNavigation(null);
        workspaceStatus.textContent = 'You’re browsing as a visitor. Public sections are open; sign in for account-specific tools.';
        addWorkspaceAction('Sign in', '/login');
        addWorkspaceAction('Create an account', '/register');
        return;
      }
      if (!response.ok) throw new Error('Your signed-in workspace could not be checked.');

      const session = await response.json();
      updateUnifiedNavigation(session);
      workspaceActions.replaceChildren();
      if (session.userType === 'admin' && session.administrator) {
        const role = session.administrator.role_name || 'Administrator';
        workspaceStatus.textContent = `${role} workspace. Available actions and data continue to be checked by the server.`;
        addWorkspaceAction('Open administration', '/admin');
        if (role === 'SUPER_ADMIN') addWorkspaceAction('Owner Setup', '/admin');
        return;
      }

      const roles = Array.isArray(session.roles) ? session.roles.map(role => role.name) : [];
      workspaceStatus.textContent = roles.length
        ? `Signed in with ${roles.join(', ')} access. Choose a workspace below.`
        : 'Signed in. Choose a workspace below.';
      addWorkspaceAction('My account', '/account');
      addWorkspaceAction('My workspace', '/dashboard');
      if (roles.includes('CUSTOMER')) {
        addWorkspaceAction('My orders', '/account');
        addWorkspaceAction('Request a service', '/service-order');
        addWorkspaceAction('Support tickets', '/support');
      }
      if (roles.includes('STUDENT')) {
        addWorkspaceAction('Student dashboard', '/INFINITY-CREATORS/divisions/academy/student-dashboard.html');
        addWorkspaceAction('Browse courses', '/INFINITY-CREATORS/divisions/academy/courses.html');
      }
      if (roles.includes('INSTRUCTOR')) {
        addWorkspaceAction('Academy', '/INFINITY-CREATORS/divisions/academy/index.html');
        addWorkspaceAction('Instructor directory', '/INFINITY-CREATORS/divisions/profiles/instructors.html');
      }
    } catch (error) {
      updateUnifiedNavigation(null);
      workspaceStatus.textContent = `${error.message} Public pages are still available.`;
      addWorkspaceAction('Sign in', '/login');
    }
  }

  async function loadPublicCatalogues() {
    const requests = [
      fetch('/api/academy/courses', { headers: { Accept: 'application/json' } }),
      fetch('/api/creative/catalogue', { headers: { Accept: 'application/json' } })
    ];
    const responses = await Promise.allSettled(requests.map(async request => {
      const response = await request;
      if (!response.ok) throw new Error('Public catalogue request failed.');
      return response.json();
    }));

    responses.forEach((result, indexNumber) => {
      if (result.status !== 'fulfilled') {
        cataloguesUnavailable = true;
        return;
      }
      const data = result.value;
      if (indexNumber === 0) {
        const courses = Array.isArray(data.courses) ? data.courses : [];
        courses.forEach(course => {
          if (!course || !course.slug || !(course.title || course.name)) return;
          catalogueItems.push({
            title: course.title || course.name,
            description: 'Published course · open the course learning page after sign-in',
            url: `/academy/learn/${encodeURIComponent(course.slug)}`,
            keywords: course.description || 'course learning academy'
          });
        });
      } else {
        const services = Array.isArray(data.services) ? data.services : [];
        services.forEach(service => {
          if (!service || !(service.name || service.title)) return;
          catalogueItems.push({
            title: service.name || service.title,
            description: 'Available service · view the current catalogue',
            url: '/services',
            keywords: service.description || service.category_name || 'creative business service'
          });
        });
      }
    });

    if (searchInput.value.trim()) renderSearch();
    if (cataloguesUnavailable) {
      searchStatus.textContent = 'Some live course or service suggestions are unavailable. You can still browse all platform sections.';
    }
  }

  loadWorkspace();
  loadPublicCatalogues().catch(() => {
    cataloguesUnavailable = true;
    if (!searchInput.value.trim()) {
      searchStatus.textContent = 'Live course and service suggestions are unavailable. You can still browse all platform sections.';
    }
  });
})();

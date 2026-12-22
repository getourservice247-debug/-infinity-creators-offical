(function () {
  const root = document.body.dataset.siteRoot || '.';
  const logo = '/logo/logo.png';
  const header = document.querySelector('[data-ic-header]');
  const footer = document.querySelector('[data-ic-footer]');

  if (header) {
    header.className = 'ic-header';
    header.innerHTML = `
      <a class="ic-brand" href="${root}/index.html" aria-label="Infinity Creators home">
        <img src="${logo}" alt="Infinity Creators">
        <span>INFINITY CREATORS<small>YOUR TASK, OUR DUTY.</small></span>
      </a>
      <button class="ic-menu" type="button" aria-expanded="false" aria-controls="ic-nav">Menu</button>
      <nav id="ic-nav" class="ic-nav" aria-label="Main organization navigation">
        <a href="${root}/index.html">Main Website</a>
        <a href="${root}/divisions/academy/index.html">Academy</a>
        <a href="${root}/divisions/verification/index.html">Verification</a>
        <a href="${root}/divisions/digital-services/index.html">Services</a>
        <a href="${root}/divisions/registration/index.html">Registration</a>
        <a href="${root}/divisions/profiles/index.html">Profiles</a>
        <a href="${root}/administration/index.html">Administration</a>
      </nav>`;
  }

  if (footer) {
    footer.className = 'ic-footer';
    footer.innerHTML = `
      <section><h2>INFINITY CREATORS</h2><p>Digital services, credentials, skills and professional solutions.</p></section>
      <section><h3>Organization</h3><a href="${root}/about.html">About</a><a href="${root}/contact.html">Contact</a><a href="${root}/departments.html">Departments</a></section>
      <section><h3>Access</h3><a href="${root}/divisions/verification/index.html">Verify a document</a><a href="${root}/account/login.html">Account login</a></section>
      <p class="ic-copy">&copy; ${new Date().getFullYear()} Infinity Creators. All rights reserved.</p>`;
  }

  document.querySelector('.ic-menu')?.addEventListener('click', event => {
    const nav = document.querySelector('.ic-nav');
    const open = nav.classList.toggle('open');
    event.currentTarget.setAttribute('aria-expanded', String(open));
  });

  fetch('/api/auth/me', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
    .then(response => response.ok ? response.json() : null)
    .then(session => {
      const nav = document.querySelector('#ic-nav');
      if (!nav) return;
      const roleNames = Array.isArray(session?.roles) ? session.roles.map(role => role.name) : [];
      const adminRole = session?.administrator?.role_name;
      const links = [
        ['Home', '/'],
        ['Verification', '/verify'],
        ['Services', '/services'],
        ['Academy', '/INFINITY-CREATORS/divisions/academy/index.html'],
        ['Profiles', '/members'],
        ['Support', '/support']
      ];
      if (session) {
        links.push(['Dashboard', session.userType === 'admin' ? '/admin' : '/dashboard']);
        links.push(['Account', '/account']);
        links.push(['Search', '/dashboard']);
      } else {
        links.push(['Login', '/login']);
      }
      if (session?.administrator) links.push(['Administration', '/admin']);
      if (adminRole === 'SUPER_ADMIN') links.push(['Owner Setup', '/admin']);
      nav.replaceChildren();
      links.forEach(([label, url]) => {
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.textContent = label;
        nav.append(anchor);
      });
    })
    .catch(() => {});
})();

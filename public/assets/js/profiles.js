(async () => {
  const root = document.getElementById('profilesContent');
  if (!root) return;
  const match = window.location.pathname.match(/^\/profiles\/([^/]+)$/);
  try {
    const path = match ? `/api/profiles/${encodeURIComponent(match[1])}` : '/api/profiles';
    const response = await fetch(path, { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error((await response.json()).error || 'Profile unavailable');
    const data = await response.json();
    if (data.profile) {
      const p = data.profile;
      root.innerHTML = `<article><h2>${p.fullName || p.full_name}</h2><p>@${p.username}</p><p>${p.biography || ''}</p>${p.employee ? `<p>${p.employee.position || ''} · ${p.employee.department || ''}</p>` : ''}</article>`;
      document.getElementById('profilePageTitle').textContent = p.fullName || p.full_name;
    } else {
      root.innerHTML = data.profiles.map(p => `<article><a href="/profiles/${encodeURIComponent(p.username)}"><strong>${p.full_name || p.fullName}</strong></a><p>@${p.username}</p></article>`).join('');
    }
  } catch (error) {
    root.textContent = error.message;
  }
})();

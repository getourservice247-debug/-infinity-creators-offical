(async () => {
  const root = document.getElementById('workspaceContent');
  if (!root) return;
  const match = window.location.pathname.match(/^\/workspace\/projects\/([^/]+)$/);
  try {
    const path = match ? `/api/workspace/projects/${encodeURIComponent(match[1])}` : '/api/workspace/projects';
    const response = await fetch(path, { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error((await response.json()).error || 'Workspace unavailable');
    const data = await response.json();
    if (data.project) {
      const p = data.project;
      root.innerHTML = `<article><h2>${p.title}</h2><p>${p.status} · ${p.progress_percent}%</p><h3>Tasks</h3>${data.tasks.map(t => `<article><strong>${t.title}</strong><ul>${(t.subtasks||[]).map(s => `<li>${s.title} — ${s.status}</li>`).join('')}</ul></article>`).join('')}<h3>Updates</h3>${data.updates.map(u => `<article><strong>${u.title}</strong><p>${u.body}</p></article>`).join('')}<h3>Comments</h3>${data.comments.map(c => `<p>${c.author_name || c.sender_type}: ${c.body}</p>`).join('')}</article>`;
      document.getElementById('workspaceTitle').textContent = p.title;
    } else {
      root.innerHTML = data.projects.map(p => `<article><a href="/workspace/projects/${p.id}"><strong>${p.title}</strong></a><p>${p.status} · ${p.progress_percent}%</p></article>`).join('');
    }
  } catch (error) {
    root.textContent = error.message;
  }
})();

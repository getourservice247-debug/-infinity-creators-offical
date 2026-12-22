(function () {
  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
  })[character]);
  const path = window.location.pathname;
  const content = document.querySelector('#experienceContent');
  const title = document.querySelector('#experienceTitle');
  const status = document.querySelector('#experienceStatus');

  async function api(route, options = {}) {
    const response = await fetch(route, { headers: { Accept: 'application/json', ...(options.headers || {}) }, ...options });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || 'Request failed');
    return body;
  }
  async function csrf() {
    return (await api('/api/auth/csrf')).csrfToken;
  }

  function formatDate(value) {
    if (!value) return '-';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
  }

  function statusLabel(status) {
    const labels = {
      SUBMITTED: 'Received',
      QUOTED: 'Quotation Prepared',
      APPROVED: 'Awaiting Payment',
      IN_PROGRESS: 'In Progress',
      QUALITY_REVIEW: 'Quality Assurance',
      REVISION_REQUESTED: 'Revision Requested',
      COMPLETED: 'Completed',
      DELIVERED: 'Delivered',
      CLOSED: 'Completed',
      CANCELLED: 'Cancelled',
      REJECTED: 'Cancelled',
      QUOTATION_REJECTED: 'Quotation Rejected'
    };
    return labels[String(status || '').toUpperCase()] || String(status || 'Unknown');
  }

  async function notifications() {
    title.textContent = 'Notifications';
    let page = 1;
    let search = '';
    let category = '';
    async function load() {
      const params = new URLSearchParams({ page: String(page), pageSize: '20' });
      if (search) params.set('search', search);
      if (category) params.set('category', category);
      const data = await api(`/api/notifications?${params}`);
      content.innerHTML = `
        <div class="customer-toolbar">
          <label>Search <input id="notificationSearch" type="search" value="${escapeHtml(search)}"></label>
          <label>Category <select id="notificationCategory"><option value="">All categories</option>${data.categories.map(value => `<option${value === category ? ' selected' : ''} value="${escapeHtml(value)}">${escapeHtml(value)}</option>`).join('')}</select></label>
          <button type="button" id="notificationReadAll">Mark all as read</button>
        </div>
        <p>${data.unread} unread · ${data.total} total</p>
        <div class="notification-list">${data.notifications.map(item => `
          <article class="customer-row ${item.is_read ? '' : 'unread'}">
            <strong>${escapeHtml(item.title)}</strong>
            <small>${escapeHtml(item.category)} · ${escapeHtml(formatDate(item.created_at))}</small>
            <p>${escapeHtml(item.message)}</p>
            ${item.relevant_url ? `<a class="button" href="${escapeHtml(item.relevant_url)}">Open</a>` : ''}
            ${item.is_read ? '' : `<button type="button" data-read="${item.id}">Mark read</button>`}
            <button type="button" data-delete="${item.id}">Delete</button>
          </article>`).join('') || '<p>No notifications.</p>'}
        </div>
        <div class="customer-toolbar"><button type="button" id="notificationPrev"${page <= 1 ? ' disabled' : ''}>Previous</button><span>Page ${page}</span><button type="button" id="notificationNext"${page * data.pageSize >= data.total ? ' disabled' : ''}>Next</button></div>`;
      document.querySelector('#notificationSearch').addEventListener('input', event => { search = event.currentTarget.value; clearTimeout(window.__notificationTimer); window.__notificationTimer = setTimeout(() => { page = 1; load().catch(showError); }, 250); });
      document.querySelector('#notificationCategory').addEventListener('change', event => { category = event.currentTarget.value; page = 1; load().catch(showError); });
      document.querySelector('#notificationReadAll').addEventListener('click', async () => { await api('/api/notifications/read-all', { method: 'POST', headers: { 'X-CSRF-Token': await csrf() } }); await load(); });
      document.querySelectorAll('[data-read]').forEach(button => button.addEventListener('click', async () => { await api(`/api/notifications/${button.dataset.read}/read`, { method: 'POST', headers: { 'X-CSRF-Token': await csrf() } }); await load(); }));
      document.querySelectorAll('[data-delete]').forEach(button => button.addEventListener('click', async () => { await api(`/api/notifications/${button.dataset.delete}`, { method: 'DELETE', headers: { 'X-CSRF-Token': await csrf() } }); await load(); }));
      document.querySelector('#notificationPrev').addEventListener('click', () => { page -= 1; load().catch(showError); });
      document.querySelector('#notificationNext').addEventListener('click', () => { page += 1; load().catch(showError); });
    }
    await load();
  }

  async function orders() {
    title.textContent = 'My Orders';
    const id = path.startsWith('/orders/') ? path.split('/').pop() : null;
    if (id) {
      const data = await api(`/api/recipient/experience/orders/${encodeURIComponent(id)}`);
      const order = data.order;
      content.innerHTML = `
        <article class="customer-detail">
          <h2>${escapeHtml(order.project_title)}</h2>
          <p><strong>${escapeHtml(order.order_number)}</strong> · ${escapeHtml(statusLabel(order.status))}</p>
          <p>Service: ${escapeHtml(data.service?.name || '-')} · Created ${escapeHtml(formatDate(order.created_at))}</p>
          <p>Requirements: ${escapeHtml(order.customer_requirements || 'No requirements supplied.')}</p>
          <h3>Quotation</h3>${data.quotations.map(q => `<p>${escapeHtml(q.quotation_number)} · ${escapeHtml(q.status)} · PKR ${(Number(q.total_minor || 0) / 100).toLocaleString()}</p>`).join('') || '<p>No quotation.</p>'}
          <h3>Progress timeline</h3><ol class="customer-timeline">${data.history.map(h => `<li><strong>${escapeHtml(h.new_status)}</strong><small>${escapeHtml(formatDate(h.created_at))} · ${escapeHtml(h.actor_name || 'System')} · ${escapeHtml(h.reason || h.customer_message || '')}</small></li>`).join('') || '<li>No status history.</li>'}</ol>
          <h3>Project</h3>${data.project ? `<p>${escapeHtml(data.project.status)} · ${Number(data.project.progress_percent || 0)}% complete</p><progress max="100" value="${Number(data.project.progress_percent || 0)}"></progress>` : '<p>No project created yet.</p>'}
          <h3>Payments</h3><div id="orderPaymentHistory"></div>
          <h3>Documents</h3>${data.documents.map(d => `<p><a href="/api/recipient/crm/orders/${order.id}/documents/${d.id}" target="_blank">${escapeHtml(d.original_filename)}</a></p>`).join('') || '<p>No order documents.</p>'}
        </article>`;
      window.renderPaymentHistory(document.querySelector('#orderPaymentHistory'), data.payments);
      return;
    }
    const data = await api('/api/recipient/experience/orders');
    content.innerHTML = `<div class="customer-grid">${data.orders.map(order => `
      <article class="customer-card"><h2>${escapeHtml(order.project_title)}</h2><p>${escapeHtml(order.order_number)} · ${escapeHtml(statusLabel(order.status))}</p><p>${escapeHtml(order.service_name || 'Service not specified')}</p><p>${Number(order.progress_percent || 0)}% project progress</p><a class="button" href="/orders/${order.id}">View order</a></article>`).join('') || '<p>No orders.</p>'}</div>`;
  }

  async function projects() {
    title.textContent = 'My Projects';
    const id = path.startsWith('/projects/') ? path.split('/').pop() : null;
    if (id) {
      const data = await api(`/api/recipient/experience/projects/${encodeURIComponent(id)}`);
      content.innerHTML = `
        <article class="customer-detail">
          <h2>${escapeHtml(data.project.title)}</h2><p>${escapeHtml(data.project.project_number)} · ${escapeHtml(data.project.status)} · ${Number(data.project.progress_percent || 0)}% complete</p>
          <progress max="100" value="${Number(data.project.progress_percent || 0)}"></progress>
          <h3>Milestones</h3><ul>${data.milestones.map(m => `<li>${escapeHtml(m.title)} · ${escapeHtml(m.status)} · ${escapeHtml(m.due_date || '-')}</li>`).join('') || '<li>No milestones.</li>'}</ul>
          <h3>Tasks</h3><ul>${data.tasks.map(t => `<li>${escapeHtml(t.title)} · ${escapeHtml(t.status)} · ${escapeHtml(t.due_date || '-')}</li>`).join('') || '<li>No tasks.</li>'}</ul>
          <h3>Updates</h3><ol class="customer-timeline">${data.updates.map(u => `<li><strong>${escapeHtml(u.new_status)}</strong><small>${escapeHtml(formatDate(u.created_at))} · ${escapeHtml(u.comment || '')}</small></li>`).join('') || '<li>No updates.</li>'}</ol>
          <h3>Deliveries</h3>${data.deliveries.map(d => `<p>Version ${d.version_number} · ${escapeHtml(d.status)} · ${escapeHtml(d.title)}</p>`).join('') || '<p>No deliveries.</p>'}
          <h3>Add a customer comment</h3><form id="projectCommentForm"><textarea name="body" required maxlength="20000"></textarea><button type="submit">Send comment</button><p id="projectCommentStatus" role="status"></p></form>
        </article>`;
      document.querySelector('#projectCommentForm').addEventListener('submit', async event => {
        event.preventDefault();
        try { await api(`/api/recipient/experience/projects/${id}/comments`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': await csrf() }, body: JSON.stringify(Object.fromEntries(new FormData(event.currentTarget))) }); document.querySelector('#projectCommentStatus').textContent = 'Comment added.'; event.currentTarget.reset(); }
        catch (error) { document.querySelector('#projectCommentStatus').textContent = error.message; }
      });
      return;
    }
    const data = await api('/api/recipient/experience/projects');
    content.innerHTML = `<div class="customer-grid">${data.projects.map(project => `<article class="customer-card"><h2>${escapeHtml(project.title)}</h2><p>${escapeHtml(project.project_number)} · ${escapeHtml(project.status)}</p><progress max="100" value="${Number(project.progress_percent || 0)}"></progress><p>${Number(project.progress_percent || 0)}% complete</p><a class="button" href="/projects/${project.id}">Open project</a></article>`).join('') || '<p>No projects.</p>'}</div>`;
  }

  async function messages() {
    title.textContent = 'Messages';
    const data = await api('/api/recipient/experience/messages');
    content.innerHTML = `
      <h2>Order conversations</h2><div class="customer-grid">${data.crm.map(conversation => `<article class="customer-card"><h3>${escapeHtml(conversation.project_title || conversation.subject)}</h3><p>${escapeHtml(conversation.order_number)} · ${conversation.unread_count} unread</p><button type="button" data-crm-conversation="${conversation.id}">Open</button></article>`).join('') || '<p>No order conversations.</p>'}</div>
      <h2>Support conversations</h2><div class="customer-grid">${data.support.map(ticket => `<article class="customer-card"><h3>${escapeHtml(ticket.subject)}</h3><p>${escapeHtml(ticket.ticket_number)} · ${escapeHtml(ticket.status)} · ${ticket.unread_count} unread</p><a class="button" href="/support">Open support</a></article>`).join('') || '<p>No support conversations.</p>'}</div>
      <section id="conversationDetail"></section>`;
    document.querySelectorAll('[data-crm-conversation]').forEach(button => button.addEventListener('click', async () => {
      const detail = await api(`/api/recipient/experience/messages/crm/${button.dataset.crmConversation}`);
      document.querySelector('#conversationDetail').innerHTML = `<article class="customer-detail"><h2>${escapeHtml(detail.conversation.project_title || detail.conversation.subject)}</h2>${detail.messages.map(message => `<p><strong>${escapeHtml(message.sender_type)}</strong><br>${escapeHtml(message.body)}<small>${escapeHtml(formatDate(message.created_at))}</small></p>`).join('') || '<p>No messages.</p>'}</article>`;
    }));
  }

  function showError(error) { status.textContent = error.message; }
  (async () => {
    try {
      if (path === '/notifications') await notifications();
      else if (path === '/my-orders' || path.startsWith('/orders/')) await orders();
      else if (path === '/my-projects' || path.startsWith('/projects/')) await projects();
      else if (path === '/messages') await messages();
      else await notifications();
    } catch (error) { showError(error); }
  })();
})();

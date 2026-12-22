(() => {
  const $ = selector => document.querySelector(selector);
  const status = $('#supportStatus');
  const ticketForm = $('#supportTicketForm');
  const complaintForm = $('#complaintForm');
  const ticketTable = $('#supportTickets');
  const ticketDetail = $('#ticketDetail');
  const complaintsPanel = $('#complaints');
  const complaintDetail = $('#complaintDetail');
  let csrfToken = '';
  let ticketPage = 1;
  let ticketSearchTimer;

  async function api(url, options = {}) {
    const response = await fetch(url, options);
    const type = response.headers.get('content-type') || '';
    const body = type.includes('json') ? await response.json() : await response.text();
    if (!response.ok) throw new Error(body.error || body || 'Request failed');
    return body;
  }

  function showMessage(message, isError = false) {
    status.textContent = message;
    status.dataset.error = String(isError);
  }

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function button(label, action, dataset = {}) {
    const node = element('button', label, 'action-button');
    node.type = 'button';
    Object.entries(dataset).forEach(([key, value]) => { node.dataset[key] = value; });
    node.addEventListener('click', action);
    return node;
  }

  function addOptions(select, values, placeholder) {
    select.replaceChildren();
    if (placeholder) {
      const option = element('option', placeholder);
      option.value = '';
      select.append(option);
    }
    values.forEach(value => {
      const option = element('option', value);
      option.value = value;
      select.append(option);
    });
  }

  async function loadOptions() {
    const options = await api('/api/support/options');
    addOptions(ticketForm.elements.category, options.categories);
    addOptions(ticketForm.elements.priority, options.priorities);
    addOptions(complaintForm.elements.category, options.complaintCategories);
  }

  async function loadAiDraft() {
    const draftId = new URLSearchParams(window.location.search).get('aiDraftId');
    if (!draftId) return;
    const { draft, ticket } = await api(`/api/ai/support-drafts/${encodeURIComponent(draftId)}`);
    if (ticket) {
      showMessage(`This AI-assisted request was already submitted as ${ticket.ticketNumber || ticket.ticket_number}.`);
      return;
    }
    ticketForm.elements.aiDraftId.value = draft.id;
    ticketForm.elements.subject.value = draft.subject;
    ticketForm.elements.description.value = draft.description;
    ticketForm.elements.category.value = draft.category;
    ticketForm.elements.priority.value = draft.priority;
    const confirmation = $('#aiDraftConfirmation');
    confirmation.hidden = false;
    confirmation.querySelector('input').required = true;
    showMessage('Review and edit the AI-assisted summary before selecting the confirmation box and submitting.');
  }

  async function loadReferences() {
    const data = await api('/api/support/references');
    const lists = [
      ['relatedOrderId', data.orders, item => `${item.order_number} · ${item.project_title} (${item.status})`],
      ['relatedCourseId', data.courses, item => `${item.title} (${item.status})`],
      ['relatedInvoiceId', data.invoices, item => `${item.invoice_number} (${item.status})`],
      ['relatedPaymentId', data.payments, item => `${item.transaction_id} (${item.status})`],
      ['relatedDocumentId', data.documents, item => `${item.document_number} · ${item.title} (${item.status})`]
    ];
    lists.forEach(([name, values, label]) => {
      const select = ticketForm.elements[name];
      select.replaceChildren();
      const none = element('option', 'None');
      none.value = '';
      select.append(none);
      values.forEach(item => {
        const option = element('option', label(item));
        option.value = String(item.id);
        select.append(option);
      });
    });
  }

  function addFileLink(list, label, href) {
    const item = element('li');
    const link = element('a', label);
    link.href = href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    item.append(link);
    list.append(item);
  }

  async function loadTickets(page = 1) {
    ticketPage = page;
    const params = new URLSearchParams({ page: String(page), pageSize: '25' });
    const query = $('#ticketSearch').value.trim();
    if (query) params.set('search', query);
    const data = await api(`/api/support/tickets?${params}`);
    ticketTable.replaceChildren();
    if (!data.tickets.length) {
      ticketTable.append(element('p', 'No support tickets found.'));
      return;
    }
    const table = element('table', null, 'document-table');
    const head = document.createElement('thead');
    const header = document.createElement('tr');
    ['Reference', 'Subject', 'Priority', 'Status', 'Activity'].forEach(text => header.append(element('th', text)));
    head.append(header);
    const body = document.createElement('tbody');
    data.tickets.forEach(ticket => {
      const row = document.createElement('tr');
      [ticket.ticket_number, ticket.subject, ticket.priority, ticket.status]
        .forEach(text => row.append(element('td', String(text ?? ''))));
      const activityCell = element('td');
      activityCell.append(element('span', ticket.unread_count
        ? `${ticket.unread_count} unread · ` : `${new Date(ticket.updated_at).toLocaleString()} · `));
      activityCell.append(button('Open', () => loadTicketDetail(ticket.id)));
      row.append(activityCell);
      body.append(row);
    });
    table.append(head, body);
    ticketTable.append(table);
    const paging = element('div', null, 'support-actions');
    const start = (data.page - 1) * data.pageSize;
    paging.append(element('span', `Showing ${data.total ? start + 1 : 0}–${Math.min(start + data.pageSize, data.total)} of ${data.total}`));
    if (data.page > 1) paging.append(button('Previous', () => loadTickets(data.page - 1)));
    if (start + data.pageSize < data.total) paging.append(button('Next', () => loadTickets(data.page + 1)));
    ticketTable.append(paging);
  }

  async function loadTicketDetail(id) {
    const data = await api(`/api/support/tickets/${id}`);
    const { ticket, messages, attachments, history } = data;
    ticketDetail.replaceChildren();
    ticketDetail.append(element('h3', `${ticket.ticket_number} · ${ticket.subject}`));
    ticketDetail.append(element('p', `${ticket.category} · ${ticket.priority} · ${ticket.status}`));
    ticketDetail.append(element('p', ticket.description));
    ticketDetail.append(element('h4', 'Conversation'));
    const conversation = element('div');
    messages.forEach(message => {
      const entry = element('article', null, 'support-message');
      entry.append(element('strong', `${message.author_name} · ${new Date(message.created_at).toLocaleString()}`));
      entry.append(element('p', message.message));
      conversation.append(entry);
    });
    attachments.filter(file => file.message_id === null).forEach(file => {
      const list = element('ul');
      const item = element('li');
      item.append(element('span', `${file.original_filename} (${file.byte_size} bytes) `));
      const link = element('a', 'Download');
      link.href = `/api/support/tickets/${ticket.id}/attachments/${file.id}`;
      item.append(link);
      if (!['RESOLVED', 'CLOSED'].includes(ticket.status)) {
        item.append(button('Delete', async () => {
          try {
            await api(`/api/support/tickets/${ticket.id}/attachments/${file.id}`, {
              method: 'DELETE', headers: { 'X-CSRF-Token': csrfToken }
            });
            await loadTicketDetail(ticket.id);
            showMessage('Attachment deleted.');
          } catch (error) { showMessage(error.message, true); }
        }));
      }
      list.append(item);
      conversation.append(list);
    });
    attachments.filter(file => file.message_id !== null).forEach(file => {
      const list = element('ul');
      addFileLink(list, file.original_filename, `/api/support/tickets/${ticket.id}/attachments/${file.id}`);
      conversation.append(list);
    });
    ticketDetail.append(conversation);
    const historyList = element('ul');
    history.forEach(entry => {
      historyList.append(element('li', `${entry.previous_status || 'Created'} → ${entry.new_status}: ${entry.comment || ''} · ${new Date(entry.created_at).toLocaleString()}`));
    });
    ticketDetail.append(element('h4', 'Status history'), historyList);
    if (!['RESOLVED', 'CLOSED'].includes(ticket.status)) {
      const form = element('form', null, 'admin-form support-detail');
      const label = element('label', 'Reply');
      const textarea = document.createElement('textarea');
      textarea.name = 'message';
      textarea.rows = 4;
      textarea.maxLength = 20000;
      label.append(textarea);
      const filesLabel = element('label', 'Attachments (up to 10 MB each)');
      const input = document.createElement('input');
      input.type = 'file';
      input.name = 'attachments';
      input.multiple = true;
      input.accept = '.pdf,.doc,.docx,.png,.jpg,.jpeg,.zip,.txt';
      filesLabel.append(input);
      const submit = element('button', 'Send reply', 'primary');
      submit.type = 'submit';
      form.append(label, filesLabel, submit);
      form.addEventListener('submit', async event => {
        event.preventDefault();
        try {
          const formData = new FormData(form);
          await api(`/api/support/tickets/${ticket.id}/messages`, {
            method: 'POST', headers: { 'X-CSRF-Token': csrfToken }, body: formData
          });
          showMessage('Reply sent.');
          await loadTicketDetail(ticket.id);
          await loadTickets(ticketPage);
        } catch (error) { showMessage(error.message, true); }
      });
      ticketDetail.append(form);
    } else {
      ticketDetail.append(button('Reopen ticket', async () => {
        const reason = window.prompt('Why would you like to reopen this ticket?');
        if (!reason) return;
        try {
          await api(`/api/support/tickets/${ticket.id}/reopen`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
            body: JSON.stringify({ reason })
          });
          showMessage('Ticket reopened.');
          await loadTicketDetail(ticket.id);
          await loadTickets(ticketPage);
        } catch (error) { showMessage(error.message, true); }
      }));
      const rating = element('select');
      rating.name = 'rating';
      [1, 2, 3, 4, 5].forEach(value => {
        const option = element('option', String(value));
        option.value = String(value);
        rating.append(option);
      });
      ticketDetail.append(rating, button('Submit rating', async () => {
        try {
          await api(`/api/support/tickets/${ticket.id}/rating`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
            body: JSON.stringify({ rating: Number(rating.value) })
          });
          showMessage('Thank you for your feedback.');
        } catch (error) { showMessage(error.message, true); }
      }));
    }
    ticketDetail.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  async function loadComplaints() {
    const data = await api('/api/support/complaints');
    complaintsPanel.replaceChildren();
    if (!data.complaints.length) {
      complaintsPanel.append(element('p', 'No complaints submitted.'));
      return;
    }
    const table = element('table', null, 'document-table');
    const head = document.createElement('thead');
    const row = document.createElement('tr');
    ['Reference', 'Category', 'Severity', 'Status', 'Updated', 'Actions'].forEach(text => row.append(element('th', text)));
    head.append(row);
    const body = document.createElement('tbody');
    data.complaints.forEach(complaint => {
      const tr = document.createElement('tr');
      [complaint.complaint_number, complaint.category, complaint.severity, complaint.status,
        new Date(complaint.updated_at || complaint.created_at).toLocaleString()]
        .forEach(text => tr.append(element('td', String(text ?? ''))));
      const actions = element('td');
      actions.append(button('History & evidence', () => loadComplaintDetail(complaint.id)));
      if (['RESOLVED', 'CLOSED', 'REJECTED'].includes(complaint.status)) {
        actions.append(button('Reopen', async () => {
          const reason = window.prompt('Reason for reopening');
          if (!reason) return;
          try {
            await api(`/api/support/complaints/${complaint.id}/reopen`, {
              method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
              body: JSON.stringify({ reason })
            });
            showMessage('Complaint reopened.');
            await loadComplaints();
          } catch (error) { showMessage(error.message, true); }
        }));
      }
      tr.append(actions);
      body.append(tr);
    });
    table.append(head, body);
    complaintsPanel.append(table);
  }

  async function loadComplaintDetail(id) {
    const [history, evidence] = await Promise.all([
      api(`/api/support/complaints/${id}/history`),
      api(`/api/support/complaints/${id}/evidence`)
    ]);
    complaintDetail.replaceChildren();
    complaintDetail.append(element('h3', `${history.complaint.complaintNumber} · ${history.complaint.status}`));
    complaintDetail.append(element('p', history.complaint.resolution || 'No final decision yet.'));
    complaintDetail.append(element('h4', 'Evidence'));
    const evidenceList = element('ul');
    evidence.evidence.forEach(file => {
      const item = element('li');
      item.append(element('span', `${file.original_filename} (${file.byte_size} bytes) `));
      const link = element('a', 'Download');
      link.href = `/api/support/complaints/${id}/evidence/${file.id}`;
      item.append(link);
      item.append(button('Delete', async () => {
        try {
          await api(`/api/support/complaints/${id}/evidence/${file.id}`, {
            method: 'DELETE', headers: { 'X-CSRF-Token': csrfToken }
          });
          await loadComplaintDetail(id);
          showMessage('Evidence deleted.');
        } catch (error) { showMessage(error.message, true); }
      }));
      evidenceList.append(item);
    });
    if (!evidence.evidence.length) evidenceList.append(element('li', 'No evidence uploaded.'));
    complaintDetail.append(evidenceList, element('h4', 'Customer-visible history'));
    const historyList = element('ul');
    history.updates.forEach(entry => historyList.append(element('li',
      `${entry.previous_status || 'Created'} → ${entry.new_status || '-'}: ${entry.message || ''} · ${new Date(entry.created_at).toLocaleString()}`)));
    complaintDetail.append(historyList);
  }

  ticketForm.addEventListener('submit', async event => {
    event.preventDefault();
    try {
      if (ticketForm.elements.aiDraftId.value && !ticketForm.elements.aiSummaryConfirmed.checked) {
        showMessage('Confirm that you reviewed the AI-assisted summary before submitting.', true);
        return;
      }
      const formData = new FormData(ticketForm);
      const result = await api('/api/support/tickets', {
        method: 'POST', headers: { 'X-CSRF-Token': csrfToken }, body: formData
      });
      showMessage(`${result.duplicate ? 'Ticket already submitted' : 'Ticket created'}: ${result.ticketNumber}`);
      ticketForm.reset();
      $('#aiDraftConfirmation').hidden = true;
      ticketForm.elements.aiSummaryConfirmed.required = false;
      if (new URLSearchParams(window.location.search).has('aiDraftId')) {
        window.history.replaceState({}, '', window.location.pathname);
      }
      await loadTickets();
    } catch (error) { showMessage(error.message, true); }
  });

  complaintForm.addEventListener('submit', async event => {
    event.preventDefault();
    try {
      const result = await api('/api/support/complaints', {
        method: 'POST', headers: { 'X-CSRF-Token': csrfToken }, body: new FormData(complaintForm)
      });
      showMessage(`Complaint submitted: ${result.complaintNumber}`);
      complaintForm.reset();
      await loadComplaints();
      await loadComplaintTickets();
    } catch (error) { showMessage(error.message, true); }
  });

  async function loadComplaintTickets() {
    const data = await api('/api/support/tickets?pageSize=100');
    const select = complaintForm.elements.ticketId;
    select.replaceChildren(element('option', 'None'));
    select.options[0].value = '';
    data.tickets.forEach(ticket => {
      const option = element('option', `${ticket.ticket_number} · ${ticket.subject}`);
      option.value = String(ticket.id);
      select.append(option);
    });
  }

  $('#ticketSearch').addEventListener('input', () => {
    window.clearTimeout(ticketSearchTimer);
    ticketSearchTimer = window.setTimeout(() => loadTickets().catch(error => showMessage(error.message, true)), 250);
  });

  $('#supportPreferences').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const payload = {
      ticketsEnabled: form.elements.ticketsEnabled.checked,
      complaintsEnabled: form.elements.complaintsEnabled.checked,
      assignmentsEnabled: form.elements.assignmentsEnabled.checked
    };
    try {
      await api('/api/support/preferences', {
        method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
        body: JSON.stringify(payload)
      });
      showMessage('Notification preferences saved.');
    } catch (error) { showMessage(error.message, true); }
  });

  async function loadPreferences() {
    const { preferences } = await api('/api/support/preferences');
    const form = $('#supportPreferences');
    form.elements.ticketsEnabled.checked = Boolean(preferences.tickets_enabled);
    form.elements.complaintsEnabled.checked = Boolean(preferences.complaints_enabled);
    form.elements.assignmentsEnabled.checked = Boolean(preferences.assignments_enabled);
  }

  async function initialize() {
    try {
      csrfToken = (await api('/api/auth/csrf')).csrfToken;
      await Promise.all([loadOptions(), loadReferences(), loadPreferences()]);
      await loadAiDraft();
      await Promise.all([loadTickets(), loadComplaints(), loadComplaintTickets()]);
    } catch (error) { showMessage(error.message, true); }
  }
  initialize();
})();

(() => {
  const $ = selector => document.querySelector(selector);
  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));
  let csrfToken = '';

  async function api(url, options = {}) {
    const response = await fetch(url, { credentials: 'same-origin', ...options });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body.error || 'Unable to load your documents');
    }
    return response.json();
  }

  async function loadDocuments() {
    const search = new URLSearchParams(new FormData($('#documentSearch')));
    try {
      const result = await api(`/api/recipient/vault/documents?${search}`);
      $('#customerDocuments').innerHTML = result.documents.length ? result.documents.map(document =>
        `<article><strong>${escapeHtml(document.title)}</strong>
        <p>${escapeHtml(document.category_name)}${document.status ? ` · ${escapeHtml(document.status)}` : ''}</p>
        <small>${escapeHtml(document.document_number || document.order_number || document.created_at)}</small>
        <a href="${escapeHtml(document.downloadUrl)}">Download</a></article>`
      ).join('') : '<p>No matching documents.</p>';
      if (!$('#documentsStatus').textContent.includes('uploaded')) $('#documentsStatus').textContent = '';
    } catch (error) {
      $('#documentsStatus').textContent = `${error.message}. Please sign in to view your documents.`;
    }
  }

  async function initialize() {
    try {
      const [csrf, categories] = await Promise.all([
        api('/api/auth/csrf'),
        api('/api/recipient/vault/categories')
      ]);
      csrfToken = csrf.csrfToken;
      const categoryOptions = categories.categories.map(category =>
        `<option value="${escapeHtml(category.id)}">${escapeHtml(category.name)}</option>`
      ).join('');
      $('#documentSearch [name="categoryId"]').insertAdjacentHTML('beforeend', categoryOptions);
      $('#documentUpload [name="categoryId"]').innerHTML = categoryOptions;
      await loadDocuments();
    } catch (error) {
      $('#documentsStatus').textContent = `${error.message}. Please sign in to view your documents.`;
    }
  }

  $('#documentSearch').addEventListener('submit', event => {
    event.preventDefault();
    loadDocuments();
  });
  $('#documentUpload').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    try {
      await api('/api/recipient/vault/documents', {
        method: 'POST',
        headers: { 'X-CSRF-Token': csrfToken },
        body: new FormData(form)
      });
      form.reset();
      $('#documentsStatus').textContent = 'Document uploaded securely.';
      await loadDocuments();
    } catch (error) {
      $('#documentsStatus').textContent = error.message;
    }
  });

  initialize();
})();

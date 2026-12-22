(() => {
  if (window.__infinityCreatorsAiLoaded) return;
  window.__infinityCreatorsAiLoaded = true;

  const pageMount = document.getElementById('aiAssistantPage');
  const floating = !pageMount;
  const codeBlocks = new WeakMap();
  let session = null;
  let csrfToken = '';
  let conversationId = '';
  let abortController = null;
  let lastFailed = null;
  let initialized = false;

  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#039;'
  }[character]));

  function make(tag, attributes = {}, text = '') {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attributes)) {
      if (key === 'className') node.className = value;
      else if (key.startsWith('data-')) node.setAttribute(key, value);
      else if (key === 'hidden' && value) node.hidden = true;
      else node.setAttribute(key, value);
    }
    if (text) node.textContent = text;
    return node;
  }

  function buildMarkup() {
    const root = document.createElement('div');
    root.className = floating ? 'ic-ai-root' : 'ic-ai-root ic-ai-full-page';
    root.innerHTML = `
      ${floating ? '<button class="ic-ai-widget-button" type="button" aria-expanded="false" aria-controls="icAiPanel">✦ <span>Ask AI</span></button>' : ''}
      <section id="icAiPanel" class="ic-ai-panel" ${floating ? 'hidden' : ''} aria-label="Infinity Creators AI Assistant">
        <header class="ic-ai-header">
          <div><h2>Infinity Creators AI Assistant</h2><p>Platform guidance, coding, and learning help</p></div>
          <div class="ic-ai-header-actions">
            ${floating ? '<a href="/ai-assistant" aria-label="Open full AI assistant">Full page</a>' : ''}
            ${floating ? '<button type="button" data-close aria-label="Close assistant">×</button>' : ''}
          </div>
        </header>
        <div class="ic-ai-toolbar">
          <select data-history aria-label="Conversation history"><option value="">Recent conversations</option></select>
          <button type="button" data-new>New conversation</button>
          <button type="button" data-rename disabled>Rename</button>
          <button type="button" data-delete disabled>Delete</button>
          <select data-language aria-label="Assistant response language">
            <option value="auto">Auto-detect language</option>
            <option value="en">English (primary)</option>
            <option value="roman-urdu">Roman Urdu (experimental)</option>
            <option value="urdu">اردو / Urdu (experimental)</option>
          </select>
        </div>
        <p class="ic-ai-language-note">Language quality depends on the configured model. English is the primary language; Roman Urdu and Urdu are experimental. Verify important translations.</p>
        <div class="ic-ai-messages" data-messages role="log" aria-live="polite" aria-relevant="additions text"></div>
        <div class="ic-ai-status" data-status role="status" aria-live="polite"></div>
        <button type="button" class="ic-ai-support-button" data-support hidden>Prepare a support ticket draft</button>
        <form class="ic-ai-compose" data-form>
          <textarea data-input rows="2" maxlength="6000" required aria-label="Message the AI Assistant" placeholder="Ask a question. Do not include passwords or private credentials."></textarea>
          <div class="ic-ai-compose-actions">
            <button type="submit" data-send>Send</button>
            <button type="button" data-stop hidden>Stop</button>
            <button type="button" data-retry hidden>Retry response</button>
          </div>
        </form>
      </section>
    `;
    return root;
  }

  const root = buildMarkup();
  const mount = pageMount || document.body;
  mount.append(root);
  const panel = root.querySelector('.ic-ai-panel');
  const messages = root.querySelector('[data-messages]');
  const status = root.querySelector('[data-status]');
  const input = root.querySelector('[data-input]');
  const sendButton = root.querySelector('[data-send]');
  const stopButton = root.querySelector('[data-stop]');
  const retryButton = root.querySelector('[data-retry]');
  const historySelect = root.querySelector('[data-history]');
  const deleteButton = root.querySelector('[data-delete]');
  const renameButton = root.querySelector('[data-rename]');
  const supportButton = root.querySelector('[data-support]');
  const languageSelect = root.querySelector('[data-language]');

  function setStatus(message, isError = false) {
    status.textContent = message;
    status.dataset.error = String(isError);
  }

  function pageContextPath() {
    const frame = document.getElementById('pageFrame');
    const current = pageMount
      ? new URLSearchParams(window.location.search).get('from') || '/'
      : frame?.getAttribute('src') || `${window.location.pathname}${window.location.search}`;
    try {
      const url = new URL(current, window.location.href);
      if (url.origin !== window.location.origin) return '/';
      return `${url.pathname}${url.search}`.slice(0, 300);
    } catch (error) {
      return '/';
    }
  }

  async function request(url, options = {}) {
    const response = await fetch(url, {
      credentials: 'same-origin',
      headers: { Accept: 'application/json', ...(options.headers || {}) },
      ...options
    });
    const type = response.headers.get('content-type') || '';
    const result = type.includes('application/json') ? await response.json() : await response.text();
    if (!response.ok) {
      const error = new Error(result.error || 'The assistant request could not be completed.');
      error.status = response.status;
      throw error;
    }
    return result;
  }

  function formatMessage(text, messageNode) {
    const escaped = escapeHtml(text);
    const blocks = [];
    let formatted = escaped.replace(/```([a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g, (match, language, code) => {
      const index = blocks.push(code.replace(/\n$/, '')) - 1;
      return `@@IC_CODE_${index}@@`;
    });
    formatted = formatted
      .replace(/`([^`\n]+)`/g, '<code>$1</code>')
      .replace(/\n/g, '<br>');
    formatted = formatted.replace(/@@IC_CODE_(\d+)@@/g, (match, indexText) => {
      const index = Number(indexText);
      const code = blocks[index] || '';
      return `<pre><code>${code}</code><button class="ic-ai-copy-code" type="button" data-copy-code="${index}">Copy</button></pre>`;
    });
    messageNode.innerHTML = formatted;
    codeBlocks.set(messageNode, blocks);
  }

  function appendSources(container, sources) {
    const valid = Array.isArray(sources) ? sources.filter(source => {
      if (!source || typeof source.title !== 'string' || typeof source.url !== 'string' || !source.url.startsWith('/')) return false;
      try { return new URL(source.url, window.location.origin).origin === window.location.origin; } catch (error) { return false; }
    }) : [];
    if (!valid.length) return;
    const list = make('div', { className: 'ic-ai-sources', 'aria-label': 'Answer sources' });
    for (const source of valid.slice(0, 8)) {
      const link = make('a', { href: source.url }, source.title);
      list.append(link);
    }
    container.append(list);
  }

  function appendMessage(message) {
    const item = make('article', { className: `ic-ai-message ${message.role === 'user' ? 'user' : 'assistant'}` });
    const body = make('div', { className: 'ic-ai-message-body' });
    formatMessage(message.content, body);
    item.append(body);
    if (message.role === 'assistant') {
      appendSources(item, message.sources);
      const meta = make('div', { className: 'ic-ai-message-meta' });
      meta.append(make('time', {}, message.createdAt ? new Date(message.createdAt).toLocaleTimeString() : new Date().toLocaleTimeString()));
      const copy = make('button', { type: 'button', 'data-copy-response': '' }, 'Copy response');
      meta.append(copy);
      item.append(meta);
    } else {
      item.append(make('time', { className: 'ic-ai-message-meta' }, message.createdAt ? new Date(message.createdAt).toLocaleTimeString() : new Date().toLocaleTimeString()));
    }
    messages.append(item);
    messages.scrollTop = messages.scrollHeight;
    return item;
  }

  function showWelcome(message = session?.welcomeMessage) {
    messages.replaceChildren();
    const empty = make('div', { className: 'ic-ai-empty' });
    empty.append(make('h3', {}, 'How can I help?'));
    empty.append(make('p', {}, message || "Hello! I'm Infinity Creators AI Assistant. I can help you navigate our platform, understand our services, explore courses, track your orders, and solve technical problems."));
    const suggestions = make('div', { className: 'ic-ai-suggestions' });
    [
      'How do I track an order?',
      'How do I find an Academy course?',
      'Explain the page I am viewing'
    ].forEach(question => suggestions.append(make('button', { type: 'button', 'data-suggestion': question }, question)));
    empty.append(suggestions);
    messages.append(empty);
  }

  function setBusy(busy) {
    sendButton.disabled = busy;
    input.disabled = busy;
    stopButton.hidden = !busy;
    retryButton.hidden = busy || !lastFailed;
    if (busy) setStatus('Thinking…');
  }

  async function ensureConversation() {
    if (conversationId) return conversationId;
    const result = await request('/api/ai/conversations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
      body: JSON.stringify({})
    });
    conversationId = result.conversation.id;
    deleteButton.disabled = false;
    renameButton.disabled = false;
    await loadHistory();
    historySelect.value = conversationId;
    return conversationId;
  }

  async function loadHistory() {
    const { conversations } = await request('/api/ai/conversations');
    historySelect.replaceChildren(make('option', { value: '' }, 'Recent conversations'));
    conversations.forEach(conversation => {
      historySelect.append(make('option', { value: conversation.id }, conversation.title || 'New conversation'));
    });
    if (conversationId && conversations.some(conversation => conversation.id === conversationId)) {
      historySelect.value = conversationId;
      deleteButton.disabled = false;
      renameButton.disabled = false;
    } else {
      historySelect.value = '';
      deleteButton.disabled = true;
      renameButton.disabled = true;
    }
  }

  async function openConversation(id) {
    const data = await request(`/api/ai/conversations/${encodeURIComponent(id)}/messages`);
    conversationId = data.conversation.id;
    messages.replaceChildren();
    if (!data.messages.length) showWelcome();
    else data.messages.forEach(appendMessage);
    historySelect.value = conversationId;
    deleteButton.disabled = false;
    renameButton.disabled = false;
    lastFailed = null;
    retryButton.hidden = true;
    setStatus('');
  }

  async function initialize() {
    if (initialized) return;
    initialized = true;
    try {
      session = await request('/api/ai/session');
      csrfToken = session.csrfToken;
      supportButton.hidden = !session.features?.supportEscalation;
      if (!session.enabled) {
        showWelcome(session.welcomeMessage);
        setStatus('The assistant is disabled by an administrator. The rest of the platform remains available.', true);
        input.disabled = true;
        sendButton.disabled = true;
        return;
      }
      await loadHistory();
      const firstConversation = historySelect.options[1]?.value;
      if (firstConversation) await openConversation(firstConversation);
      else showWelcome();
    } catch (error) {
      initialized = false;
      setStatus(`${error.message} You can still use the rest of the website.`, true);
      showWelcome();
    }
  }

  async function sendMessage(text, clientMessageId = null, isRetry = false) {
    const message = String(text || '').trim();
    if (!message || message.length > 6000) {
      setStatus('Enter a message up to 6,000 characters.', true);
      return;
    }
    if (!initialized) await initialize();
    if (!session?.enabled) return;
    try {
      await ensureConversation();
    } catch (error) {
      setStatus(error.message, true);
      return;
    }
    const id = clientMessageId || (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);
    if (!isRetry) {
      const empty = messages.querySelector('.ic-ai-empty');
      empty?.remove();
      appendMessage({ role: 'user', content: message });
    }
    setBusy(true);
    abortController = new AbortController();
    try {
      const result = await request('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
        body: JSON.stringify({
          conversationId,
          clientMessageId: id,
          message,
          language: languageSelect.value,
          pagePath: pageContextPath()
        }),
        signal: abortController.signal
      });
      appendMessage(result.message);
      if (result.redacted) setStatus('Credential-like text was redacted before storage and model processing.');
      else setStatus(result.message.responseMs ? `Answered in ${(result.message.responseMs / 1000).toFixed(1)} seconds.` : '');
      lastFailed = null;
      retryButton.hidden = true;
      await loadHistory();
    } catch (error) {
      lastFailed = { message, clientMessageId: id };
      retryButton.hidden = false;
      if (error.name === 'AbortError') setStatus('Generation stopped. Retry if you want to continue.', true);
      else setStatus(`${error.message} Your message is saved; retrying will not duplicate it.`, true);
    } finally {
      abortController = null;
      setBusy(false);
    }
  }

  root.querySelector('[data-form]').addEventListener('submit', event => {
    event.preventDefault();
    const value = input.value;
    if (!value.trim()) return;
    input.value = '';
    sendMessage(value);
  });
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      root.querySelector('[data-form]').requestSubmit();
    }
  });
  root.querySelector('[data-new]').addEventListener('click', async () => {
    abortController?.abort();
    conversationId = '';
    lastFailed = null;
    retryButton.hidden = true;
    deleteButton.disabled = true;
    renameButton.disabled = true;
    showWelcome();
    setStatus('');
    if (!initialized) await initialize();
  });
  historySelect.addEventListener('change', async () => {
    if (!historySelect.value) {
      conversationId = '';
      deleteButton.disabled = true;
      renameButton.disabled = true;
      showWelcome();
      return;
    }
    try { await openConversation(historySelect.value); } catch (error) { setStatus(error.message, true); }
  });
  deleteButton.addEventListener('click', async () => {
    if (!conversationId || !window.confirm('Delete this conversation and its messages?')) return;
    try {
      await request(`/api/ai/conversations/${encodeURIComponent(conversationId)}`, {
        method: 'DELETE', headers: { 'X-CSRF-Token': csrfToken }
      });
      conversationId = '';
      lastFailed = null;
      showWelcome();
      await loadHistory();
      setStatus('Conversation deleted.');
    } catch (error) { setStatus(error.message, true); }
  });
  renameButton.addEventListener('click', async () => {
    if (!conversationId) return;
    const currentTitle = historySelect.selectedOptions[0]?.textContent || 'New conversation';
    const title = window.prompt('Conversation name (up to 80 characters)', currentTitle);
    if (title === null) return;
    try {
      await request(`/api/ai/conversations/${encodeURIComponent(conversationId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
        body: JSON.stringify({ title })
      });
      await loadHistory();
      setStatus('Conversation renamed.');
    } catch (error) { setStatus(error.message, true); }
  });
  stopButton.addEventListener('click', async () => {
    if (!conversationId || !abortController) return;
    try {
      await request(`/api/ai/conversations/${encodeURIComponent(conversationId)}/stop`, {
        method: 'POST',
        headers: { 'X-CSRF-Token': csrfToken }
      });
    } catch (error) {
      setStatus(`${error.message} Stopping the browser request.`, true);
    }
    abortController?.abort();
  });
  retryButton.addEventListener('click', () => {
    if (lastFailed) sendMessage(lastFailed.message, lastFailed.clientMessageId, true);
  });
  supportButton.addEventListener('click', async () => {
    if (!conversationId) {
      setStatus('Send a message first so you can review a support summary.', true);
      return;
    }
    if (session?.userType !== 'RECIPIENT') {
      setStatus('Sign in to prepare a support ticket. No ticket has been created.', true);
      window.location.assign('/login');
      return;
    }
    if (!window.confirm('Prepare a support ticket draft from this conversation? You will review and explicitly submit it on the support page.')) return;
    supportButton.disabled = true;
    try {
      const result = await request('/api/ai/support-drafts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
        body: JSON.stringify({ conversationId })
      });
      window.location.assign(result.url);
    } catch (error) {
      setStatus(`${error.message} No support ticket was submitted.`, true);
      supportButton.disabled = false;
    }
  });

  messages.addEventListener('click', async event => {
    const copyResponse = event.target.closest('[data-copy-response]');
    const copyCode = event.target.closest('[data-copy-code]');
    const suggestion = event.target.closest('[data-suggestion]');
    try {
      if (copyResponse) {
        const content = copyResponse.closest('.ic-ai-message').querySelector('.ic-ai-message-body').innerText;
        await navigator.clipboard.writeText(content);
        setStatus('Response copied.');
      } else if (copyCode) {
        const blocks = codeBlocks.get(copyCode.closest('.ic-ai-message-body')) || [];
        await navigator.clipboard.writeText(blocks[Number(copyCode.dataset.copyCode)] || '');
        setStatus('Code copied.');
      } else if (suggestion) {
        input.value = suggestion.dataset.suggestion;
        root.querySelector('[data-form]').requestSubmit();
      }
    } catch (error) {
      setStatus('Copy is unavailable in this browser context.', true);
    }
  });

  if (floating) {
    const toggle = root.querySelector('.ic-ai-widget-button');
    toggle.addEventListener('click', async () => {
      panel.hidden = !panel.hidden;
      toggle.setAttribute('aria-expanded', String(!panel.hidden));
      if (!panel.hidden) {
        await initialize();
        input.focus();
      }
    });
    root.querySelector('[data-close]').addEventListener('click', () => {
      panel.hidden = true;
      toggle.setAttribute('aria-expanded', 'false');
      toggle.focus();
    });
  } else {
    initialize();
  }
})();

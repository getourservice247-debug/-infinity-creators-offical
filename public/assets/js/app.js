const $ = (selector, scope = document) => scope.querySelector(selector);
const $$ = (selector, scope = document) => [...scope.querySelectorAll(selector)];
const isLocalFilePreview = () => window.location.protocol === 'file:';
const THEME_STORAGE_KEY = 'infinity-creators-theme';

function getUtcMonthRange() {
  const now = new Date();
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  return {
    startsAt: new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10),
    endsAt: new Date(Date.UTC(year, month + 1, 0)).toISOString().slice(0, 10)
  };
}

function setHomepageTheme(theme) {
  const isDark = theme === 'dark';
  document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
  const toggle = $('#themeToggle');
  if (toggle) {
    toggle.setAttribute('aria-pressed', String(isDark));
    toggle.setAttribute('aria-label', isDark ? 'Enable light theme' : 'Enable dark theme');
    toggle.title = isDark ? 'Enable light theme' : 'Enable dark theme';
  }
  const themeColor = $('meta[name="theme-color"]');
  if (themeColor) themeColor.content = isDark ? '#09162a' : '#071A36';
}

if ($('#themeToggle')) {
  let savedTheme = 'light';
  try {
    savedTheme = localStorage.getItem(THEME_STORAGE_KEY) || 'light';
  } catch (error) {
    console.warn('Theme preference could not be read from browser storage.', error);
  }
  setHomepageTheme(savedTheme === 'dark' ? 'dark' : 'light');
  $('#themeToggle').addEventListener('click', () => {
    const nextTheme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    setHomepageTheme(nextTheme);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, nextTheme);
    } catch (error) {
      console.warn('Theme preference could not be saved to browser storage.', error);
    }
  });
}

const backToTopButton = $('#backToTop');
function updateBackToTopVisibility() {
  if (backToTopButton) backToTopButton.hidden = window.scrollY < 520;
}
window.addEventListener('scroll', updateBackToTopVisibility, { passive: true });
updateBackToTopVisibility();
backToTopButton?.addEventListener('click', () => {
  window.scrollTo({
    top: 0,
    behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
  });
});

function animateStat(selector, target) {
  const element = $(selector);
  const value = Number(target);
  if (!element || !Number.isFinite(value)) return;
  const formatted = new Intl.NumberFormat().format(value);
  if (value === 0 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    element.textContent = formatted;
    return;
  }
  const start = performance.now();
  const duration = 650;
  const frame = now => {
    const progress = Math.min((now - start) / duration, 1);
    const eased = 1 - Math.pow(1 - progress, 3);
    element.textContent = new Intl.NumberFormat().format(Math.round(value * eased));
    if (progress < 1) window.requestAnimationFrame(frame);
  };
  window.requestAnimationFrame(frame);
}

async function api(path, options = {}) {
  const response = await fetch(path, { headers: { 'Accept': 'application/json', ...(options.headers || {}) }, ...options });
  const type = response.headers.get('content-type') || '';
  const data = type.includes('application/json') ? await response.json() : await response.text();
  if (!response.ok) {
    const messages = {
      401: data.error || 'Authentication is required or the credentials were rejected.',
      403: data.error || 'You do not have permission to perform this action.',
      429: data.error || 'Too many requests. Wait before trying again.',
      500: 'The server encountered an error. Please try again.'
    };
    const error = new Error(messages[response.status] || data.error || 'The request could not be completed');
    error.status = response.status;
    throw error;
  }
  return data;
}

async function updateBackendStatus() {
  const status = $('#backendStatus');
  const message = $('#backendStatusText');
  if (!status || !message) return;
  if (isLocalFilePreview()) {
    status.dataset.state = 'offline';
    message.textContent = 'Backend unavailable in local-file preview';
    return;
  }
  try {
    const health = await api('/api/health');
    if (health.status === 'ok' && health.database === 'connected') {
      status.dataset.state = 'connected';
      message.textContent = 'Backend connected · database online';
      return;
    }
    status.dataset.state = 'degraded';
    message.textContent = `Backend available · database ${health.database || 'status unknown'}`;
  } catch (_) {
    status.dataset.state = 'offline';
    message.textContent = window.location.protocol === 'file:'
      ? 'Backend unavailable in local-file preview'
      : 'Backend connection unavailable';
  }
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
  }[char]));
}

$('.nav-toggle')?.addEventListener('click', event => {
  const nav = $('#main-nav');
  nav.classList.toggle('open');
  event.currentTarget.setAttribute('aria-expanded', nav.classList.contains('open'));
});

async function loadPublicStats() {
  if (!$('#statIssued')) return;
  if (isLocalFilePreview()) {
    $('#statsStatus').textContent = 'Run the portal server to load live database totals.';
    return;
  }
  try {
    const stats = await api('/api/stats');
    animateStat('#statIssued', stats.totalIssued);
    animateStat('#statCertificates', stats.certificates);
    animateStat('#statDiplomas', stats.diplomas);
    animateStat('#statAwards', stats.awards);
    animateStat('#statVerified', stats.verified);
    $('#statsStatus').textContent = stats.totalIssued === 0
      ? 'No documents have been issued yet.'
      : '';
  } catch (error) {
    $('#statsStatus').textContent = `Unable to load current statistics: ${error.message}`;
    ['#statIssued','#statCertificates','#statDiplomas','#statAwards','#statVerified']
      .forEach(selector => { $(selector).textContent = '—'; });
  }
}

async function loadCategories() {
  if (!$('#categoryGrid')) return;
  if (isLocalFilePreview()) {
    const standardCategories = ['Certificates', 'Diplomas', 'Awards & Achievements', 'Other Official Documents'];
    $('#categoryGrid').innerHTML = standardCategories.map((name, index) => `
      <article class="category-card">
        <span>${String(index + 1).padStart(2, '0')}</span>
        <h3>${escapeHtml(name)}</h3>
      </article>
    `).join('');
    $('#categoriesStatus').textContent = 'Custom categories load from the database when the portal server is running.';
    return;
  }
  try {
    const { categories } = await api('/api/categories');
    const groups = [
      { title: 'Certificates', match: name => name.toLowerCase().includes('certificate'), description: 'Achievement, completion, training and participation records.', icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h10v4H7zM5 7h14v14H5z"/><path d="m9 14 2 2 4-4"/></svg>' },
      { title: 'Diplomas', match: name => name.toLowerCase().includes('diploma'), description: 'Program and professional diploma records.', icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h14v16H5zM8 8h8M8 12h8M8 16h5"/></svg>' },
      { title: 'Awards & Achievements', match: name => name.toLowerCase().includes('award'), description: 'Awards, honours and achievement recognition.', icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 2.7 5.5 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/></svg>' },
      { title: 'Other Official Documents', match: name => !/certificate|diploma|award/i.test(name), description: 'Letters, training records, badges and other recorded documents.', icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5M9 13h7M9 17h7"/></svg>' }
    ];
    $('#categoryGrid').innerHTML = groups.map((group, index) => {
      const types = categories.filter(category => group.match(category.name)).map(category => category.name);
      return `<a class="category-card" href="/verify">
        <span class="category-icon">${group.icon}</span>
        <h3>${escapeHtml(group.title)}</h3>
        <p>${escapeHtml(group.description)}</p>
        ${types.length ? `<small>${escapeHtml(types.join(' · '))}</small>` : ''}
      </a>`;
    }).join('');
    $('#categoriesStatus').textContent = categories.length
      ? ''
      : 'No document categories are configured yet.';
  } catch (error) {
    $('#categoryGrid').innerHTML = '';
    $('#categoriesStatus').textContent = `Unable to load document categories: ${error.message}`;
  }
}

async function loadRecentDocuments() {
  const container = $('#recentDocuments');
  if (!container) return;
  if (isLocalFilePreview()) {
    container.innerHTML = '';
    $('#recentStatus').textContent = 'Recent records are available when connected to the portal server.';
    return;
  }
  try {
    const { documents } = await api('/api/public/recent');
    if (!documents.length) {
      container.innerHTML = '<div class="empty-state"><span class="empty-state-icon">✓</span><h3>No public records to display yet</h3><p>Recently issued documents appear here only when public display is authorized.</p></div>';
      return;
    }
    container.innerHTML = documents.map(document => `
      <article class="recent-card">
        <div class="recent-card-top">
          ${document.category ? `<span class="recent-category">${escapeHtml(document.category)}</span>` : '<span></span>'}
          <span class="status-pill">Verified</span>
        </div>
        <h3>${escapeHtml(document.title || 'Public document record')}</h3>
        <p>${document.recipientName ? `Issued to ${escapeHtml(document.recipientName)}` : 'Recipient name kept private'}${document.issueDate ? ` · ${escapeHtml(document.issueDate)}` : ''}</p>
        <a href="/verify/${encodeURIComponent(document.documentId)}">View verification record <span aria-hidden="true">→</span></a>
      </article>
    `).join('');
  } catch (error) {
    container.innerHTML = '';
    $('#recentStatus').textContent = `Unable to load public document records: ${error.message}`;
  }
}

function documentIdentifierFromQr(value) {
  const rawValue = String(value || '').trim();
  try {
    const parsed = new URL(rawValue, window.location.origin);
    const match = parsed.pathname.match(/^\/verify\/([^/]+)\/?$/);
    if (match) return decodeURIComponent(match[1]);
    const queryIdentifier = parsed.searchParams.get('identifier') || parsed.searchParams.get('id');
    if (queryIdentifier) return queryIdentifier;
  } catch (_) {
    // Continue with the raw payload; plain document IDs are valid QR contents.
  }
  return /^[A-Za-z0-9._-]{3,160}$/.test(rawValue) ? rawValue : null;
}

const qrDialog = $('#qrDialog');
let cameraStream = null;
let scannerActive = false;
let scannerTimer = null;

function stopQrScanner() {
  scannerActive = false;
  if (scannerTimer) clearTimeout(scannerTimer);
  scannerTimer = null;
  if (cameraStream) cameraStream.getTracks().forEach(track => track.stop());
  cameraStream = null;
  if ($('#qrVideo')) $('#qrVideo').srcObject = null;
}

function acceptQrValue(value) {
  const identifier = documentIdentifierFromQr(value);
  if (!identifier) {
    $('#qrStatus').textContent = 'This QR code does not contain a recognized verification ID or portal link.';
    return false;
  }
  stopQrScanner();
  if (qrDialog?.open) qrDialog.close();
  $('#quickIdentifier').value = identifier;
  $('#clearSearch').hidden = false;
  if (isLocalFilePreview()) {
    $('#quickStatus').textContent = 'QR read. Run the portal server to verify this ID against official records.';
    return true;
  }
  $('#quickStatus').textContent = 'QR code scanned. Checking the official record…';
  window.location.href = `/verify/${encodeURIComponent(identifier)}`;
  return true;
}

async function scanVideoFrame(detector) {
  if (!scannerActive) return;
  const video = $('#qrVideo');
  if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
    try {
      const results = await detector.detect(video);
      if (results.length) {
        acceptQrValue(results[0].rawValue);
        return;
      }
    } catch (error) {
      $('#qrStatus').textContent = `Unable to read the camera image: ${error.message}`;
      stopQrScanner();
      return;
    }
  }
  if (scannerActive) scannerTimer = setTimeout(() => scanVideoFrame(detector), 140);
}

$('#scanQr')?.addEventListener('click', () => {
  $('#qrStatus').textContent = 'Allow camera access to scan a QR code. Camera access is used only while this scanner is open.';
  if (typeof qrDialog.showModal === 'function') qrDialog.showModal();
  else qrDialog.setAttribute('open', '');
});

$('#startCamera')?.addEventListener('click', async () => {
  if (!('BarcodeDetector' in window)) {
    $('#qrStatus').textContent = 'QR scanning is not supported by this browser. Enter the document ID shown beside the QR code instead.';
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    $('#qrStatus').textContent = 'Camera access is unavailable. Use HTTPS or localhost, or enter the document ID manually.';
    return;
  }
  try {
    const detector = new BarcodeDetector({ formats: ['qr_code'] });
    cameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
    $('#qrVideo').srcObject = cameraStream;
    await $('#qrVideo').play();
    $('#qrStatus').textContent = 'Point your camera at the document QR code.';
    scannerActive = true;
    scanVideoFrame(detector);
  } catch (error) {
    stopQrScanner();
    $('#qrStatus').textContent = error.name === 'NotAllowedError'
      ? 'Camera permission was denied. Allow camera access or enter the document ID manually.'
      : `Unable to start the QR scanner: ${error.message}`;
  }
});

$('#qrImage')?.addEventListener('change', async event => {
  const file = event.currentTarget.files?.[0];
  if (!file) return;
  if (!('BarcodeDetector' in window) || !('createImageBitmap' in window)) {
    $('#qrStatus').textContent = 'QR image scanning is not supported by this browser. Enter the document ID manually.';
    return;
  }
  try {
    const bitmap = await createImageBitmap(file);
    const detector = new BarcodeDetector({ formats: ['qr_code'] });
    const results = await detector.detect(bitmap);
    bitmap.close();
    if (!results.length) {
      $('#qrStatus').textContent = 'No QR code was found in that image. Try another image or enter the document ID manually.';
      return;
    }
    acceptQrValue(results[0].rawValue);
  } catch (error) {
    $('#qrStatus').textContent = `Unable to scan that image: ${error.message}`;
  } finally {
    event.currentTarget.value = '';
  }
});

$('#closeQr')?.addEventListener('click', () => {
  stopQrScanner();
  qrDialog.close();
});

qrDialog?.addEventListener('close', stopQrScanner);
qrDialog?.addEventListener('click', event => {
  if (event.target === qrDialog) {
    stopQrScanner();
    qrDialog.close();
  }
});

$$('#main-nav a').forEach(link => link.addEventListener('click', () => {
  $('#main-nav').classList.remove('open');
  $('.nav-toggle')?.setAttribute('aria-expanded', 'false');
}));

$$('.footer-bottom a').forEach(link => link.addEventListener('click', () => {
  const details = document.querySelector(link.getAttribute('href'));
  if (details instanceof HTMLDetailsElement) details.open = true;
}));

function setupHomepageMotion() {
  const targets = $$('.section-heading,.trusted-copy,.trusted-visual,.stat-card,.step-card,.benefit-grid article,.recent-card,.home-cta');
  targets.forEach(target => target.classList.add('reveal'));
  document.documentElement.classList.add('reveal-ready');
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || !('IntersectionObserver' in window)) {
    targets.forEach(target => target.classList.add('is-visible'));
    return;
  }
  const observer = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      if (entry.isIntersecting) {
        entry.target.classList.add('is-visible');
        observer.unobserve(entry.target);
      }
    });
  }, { threshold: 0.12 });
  targets.forEach(target => observer.observe(target));
}

function setupActiveNavigation() {
  if (!('IntersectionObserver' in window)) return;
  const sections = [
    ['categories', '#categories'],
    ['how', '#how'],
    ['about', '#about'],
    ['contact', '#contact']
  ];
  const observer = new IntersectionObserver(entries => {
    const visible = entries.filter(entry => entry.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
    if (!visible) return;
    const selector = sections.find(([id]) => id === visible.target.id)?.[1];
    if (selector) {
      $$('#main-nav a').forEach(link => link.classList.toggle('active', link.getAttribute('href') === selector));
    }
  }, { rootMargin: '-25% 0px -65% 0px', threshold: [0, .2, .5] });
  sections.forEach(([id]) => {
    const section = document.getElementById(id);
    if (section) observer.observe(section);
  });
}

function renderVerification(container, payload) {
  if (payload.status !== 'VERIFIED') {
    container.innerHTML = `
      <article class="verification-result result-enter">
        <div class="result-banner ${payload.status.toLowerCase().replaceAll('_','-')}">${escapeHtml(payload.status.replaceAll('_', ' '))}</div>
        <div class="result-body"><p>${escapeHtml(payload.message)}</p></div>
      </article>`;
    return;
  }
  const data = payload.data;
  container.innerHTML = `
    <article class="verification-result result-enter">
      <div class="result-banner ${payload.status.toLowerCase().replaceAll('_','-')}">${escapeHtml(payload.status)}</div>
      <div class="result-body">
        <dl class="result-grid">
          <div><dt>Document holder</dt><dd>${escapeHtml(data.holderName || 'Not publicly displayed')}</dd></div>
          <div><dt>Document title</dt><dd>${escapeHtml(data.documentTitle || 'Not publicly displayed')}</dd></div>
          <div><dt>Document category</dt><dd>${escapeHtml(data.category || 'Not publicly displayed')}</dd></div>
          <div><dt>Document ID</dt><dd>${escapeHtml(data.documentId)}</dd></div>
          <div><dt>Document number</dt><dd>${escapeHtml(data.documentNumber)}</dd></div>
          <div><dt>Course or program</dt><dd>${escapeHtml(data.courseName || '-')}</dd></div>
          <div><dt>Department</dt><dd>${escapeHtml(data.department || '-')}</dd></div>
          <div><dt>Issue date</dt><dd>${escapeHtml(data.issueDate || '-')}</dd></div>
          <div><dt>Expiry date</dt><dd>${escapeHtml(data.expiryDate || '-')}</dd></div>
          <div><dt>Grade or achievement</dt><dd>${escapeHtml(data.grade || '-')}</dd></div>
          <div><dt>Authorized signatory</dt><dd>${escapeHtml(data.authorizedSignatory || '-')}</dd></div>
          <div><dt>Issuing authority</dt><dd>${escapeHtml(data.issuingAuthority)}</dd></div>
        </dl>
        <p class="result-note">${escapeHtml(payload.message)}</p>
        <button class="print-button" type="button" onclick="window.print()">Print Verification Report</button>
      </div>
    </article>`;
}

async function verifyIdentifier(identifier, container, statusElement) {
  if (statusElement) statusElement.textContent = 'Searching official records...';
  if (container) {
    container.innerHTML = '<div class="verification-loading" role="status"><span class="loading-spinner" aria-hidden="true"></span><span>Checking official records…</span></div>';
  }
  try {
    const payload = await api('/api/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier })
    });
    if (container) renderVerification(container, payload);
    if (statusElement) {
      statusElement.textContent = payload.status === 'VERIFIED'
        ? 'VERIFIED — official record found.'
        : `${payload.status.replaceAll('_', ' ')} — no verified public status.`;
    }
  } catch (error) {
    if (statusElement) statusElement.textContent = error.message;
    if (container) container.innerHTML = `<p class="verification-error" role="alert">${escapeHtml(error.message)}</p>`;
  }
}

$$('[data-verify-form]').forEach(form => form.addEventListener('submit', event => {
  event.preventDefault();
  const identifier = String(new FormData(form).get('identifier') || '').trim();
  const status = $('#quickStatus');
  if (!identifier) {
    status.textContent = 'Enter a document ID or verification code to continue.';
    $('#quickIdentifier').focus();
    return;
  }
  if (isLocalFilePreview()) {
    status.textContent = 'Live verification requires the portal server. Run npm.cmd start and open http://localhost:3000.';
    return;
  }
  status.textContent = 'Searching official records…';
  window.location.href = `/verify/${encodeURIComponent(identifier)}`;
}));

$('#quickIdentifier')?.addEventListener('input', event => {
  $('#clearSearch').hidden = !event.currentTarget.value;
  $('#quickStatus').textContent = '';
});

$('#clearSearch')?.addEventListener('click', () => {
  $('#quickIdentifier').value = '';
  $('#clearSearch').hidden = true;
  $('#quickStatus').textContent = '';
  $('#quickIdentifier').focus();
});

$('#useExample')?.addEventListener('click', () => {
  $('#quickIdentifier').value = 'IC-CERT-2026-00001';
  $('#clearSearch').hidden = false;
  $('#quickIdentifier').focus();
});

if ($('#verifyForm')) {
  $('#verifyForm').addEventListener('submit', event => {
    event.preventDefault();
    verifyIdentifier(new FormData(event.currentTarget).get('identifier'), $('#verifyResult'));
  });
  const pathMatch = window.location.pathname.match(/^\/verify\/(.+)$/);
  if (pathMatch) {
    const identifier = decodeURIComponent(pathMatch[1]);
    $('#identifier').value = identifier;
    verifyIdentifier(identifier, $('#verifyResult'));
  }
}

loadPublicStats();
loadCategories();
loadRecentDocuments();
updateBackendStatus();
window.setInterval(updateBackendStatus, 30000);
if ($('#copyrightYear')) $('#copyrightYear').textContent = String(new Date().getFullYear());
setupHomepageMotion();
setupActiveNavigation();

async function loadPublicProfile() {
  if (!$('#publicProfile')) return;
  const match = window.location.pathname.match(/^\/profile\/(.+)$/);
  if (!match) return;
  try {
    const profile = await api(`/api/public/profile/${encodeURIComponent(match[1])}`);
    $('#publicProfile').innerHTML = `
      <header class="profile-header"><h1>${escapeHtml(profile.displayName)}</h1><p>${escapeHtml(profile.recipientId)}</p></header>
      ${profile.documents.map(document => `
        <article class="profile-document">
          <strong>${escapeHtml(document.title)}</strong>
          <p>${escapeHtml(document.category)} · ${escapeHtml(document.issueDate || 'Issue date not provided')}</p>
          <a href="/verify/${encodeURIComponent(document.documentId)}">View verification record</a>
        </article>`).join('') || '<p>No approved public achievements are currently displayed.</p>'}`;
  } catch (error) {
    $('#publicProfile').innerHTML = `<h1>Profile unavailable</h1><p>${escapeHtml(error.message)}</p>`;
  }
}
loadPublicProfile();

if ($('#recipientLogin')) {
  $$('[data-auth-tab]').forEach(button => button.addEventListener('click', () => {
    $$('[data-auth-tab]').forEach(tab => tab.classList.remove('active'));
    button.classList.add('active');
    $('#recipientLogin').hidden = button.dataset.authTab !== 'login';
    $('#recipientRegister').hidden = button.dataset.authTab !== 'register';
  }));

  async function loadWallet() {
    try {
      const data = await api('/api/recipient/me');
      $('#accountAuth').hidden = true;
      $('#wallet').hidden = false;
      const certificates = data.documents.filter(document => document.category_name === 'Certificate').length;
      const diplomas = data.documents.filter(document => document.category_name === 'Diploma').length;
      const awards = data.documents.filter(document => document.category_name === 'Award').length;
      const [financeInvoices,financePayments,financeRefunds,financePayroll]=await Promise.all([
        api('/api/recipient/finance/invoices'),
        api('/api/recipient/finance/payments'),
        api('/api/recipient/finance/refunds'),
        api('/api/recipient/finance/payroll')
      ]);
      $('#wallet').innerHTML = `
        <header class="wallet-header"><div><p>Digital Certificate Wallet</p><h1>${escapeHtml(data.recipient.full_name)}</h1><small>${escapeHtml(data.recipient.recipient_id)}</small></div></header>
        <div class="wallet-stats"><article><strong>${data.documents.length}</strong><span>Total documents</span></article><article><strong>${certificates}</strong><span>Certificates</span></article><article><strong>${diplomas}</strong><span>Diplomas</span></article><article><strong>${awards}</strong><span>Awards</span></article></div>
        <div class="admin-panel"><h2>Document history</h2><p>Viewing and downloading your issued credentials is free.</p><table class="document-table"><thead><tr><th>Document</th><th>Type</th><th>Status</th><th>Issue date</th><th>Actions</th></tr></thead><tbody>${data.documents.map(document => {
          const issued=['APPROVED','ISSUED','VERIFIED'].includes(document.status);
          return `<tr><td>${escapeHtml(document.title)}<br><small>${escapeHtml(document.document_id)}</small></td><td>${escapeHtml(document.category_name)}</td><td>${escapeHtml(document.status)}</td><td>${escapeHtml(document.issue_date || '-')}</td><td>${issued
            ? `<a class="button" target="_blank" rel="noopener" href="/api/recipient/documents/${document.id}/file?view=1">View</a> <a class="button" href="/api/recipient/documents/${document.id}/file">Download</a>`
            : 'Not available yet'} <a class="button" href="/verify/${encodeURIComponent(document.document_id)}">Verify</a></td></tr>`;
        }).join('')}</tbody></table></div>
        <form id="credentialCorrectionForm" class="admin-panel admin-form">
          <label class="full">Credential ID (optional)<input name="documentId" placeholder="IC-CERT-2026-00001"></label>
          <label class="full">Correction request<textarea name="requestedChanges" minlength="10" required placeholder="Describe the incorrect information and the correction needed"></textarea></label>
          <button class="full primary" type="submit">Submit Correction Request</button>
          <p id="correctionStatus" class="form-status full" role="status"></p>
        </form>
        <section class="admin-panel"><h2>Invoices and payments</h2><table class="document-table"><thead><tr><th>Invoice</th><th>Total</th><th>Paid</th><th>Outstanding</th><th>Status</th><th></th></tr></thead><tbody>${financeInvoices.invoices.map(invoice=>`<tr><td>${escapeHtml(invoice.invoice_number)}</td><td>${escapeHtml(invoice.currency)} ${(invoice.total_minor/100).toLocaleString()}</td><td>${escapeHtml(invoice.currency)} ${(invoice.amount_paid_minor/100).toLocaleString()}</td><td>${escapeHtml(invoice.currency)} ${(invoice.outstanding_minor/100).toLocaleString()}</td><td>${escapeHtml(invoice.status)}</td><td><a href="/api/recipient/finance/invoices/${invoice.id}/pdf" target="_blank">View / print</a></td></tr>`).join('')||'<tr><td colspan="6">No invoices.</td></tr>'}</tbody></table><h3>Payment history</h3><ul>${financePayments.payments.map(payment=>`<li>${escapeHtml(payment.transaction_id)} · ${escapeHtml(payment.currency)} ${(payment.amount_minor/100).toLocaleString()} · ${escapeHtml(payment.status)} · refunded ${(payment.refunded_minor/100).toLocaleString()}</li>`).join('')||'<li>No payments.</li>'}</ul></section>
        <section class="admin-panel"><h2>Refund requests</h2><form id="customerFinanceRefundForm" class="admin-form"><label>Payment<select name="paymentId" required><option value="">Select confirmed payment</option>${financePayments.payments.filter(payment=>['SUCCESSFUL','PARTIALLY_REFUNDED'].includes(payment.status)).map(payment=>`<option value="${payment.id}">${escapeHtml(payment.transaction_id)} · remaining PKR ${((payment.amount_minor-payment.refunded_minor)/100).toLocaleString()}</option>`).join('')}</select></label><label>Amount (PKR minor units)<input name="amountMinor" type="number" min="1" step="1" required></label><label class="full">Reason<textarea name="reason" minlength="5" maxlength="1000" required></textarea></label><label class="full">Evidence reference<input name="evidenceReference" maxlength="2000" placeholder="Optional support case or document reference"></label><p id="customerFinanceRefundStatus" class="form-status full" role="status"></p><button type="submit">Request refund review</button></form><ul>${financeRefunds.refunds.map(refund=>`<li><strong>${escapeHtml(refund.refund_number)}</strong> · PKR ${(refund.amount_minor/100).toLocaleString()} · ${escapeHtml(refund.status)}<br>${escapeHtml(refund.reason||'')}<ol>${refund.history.map(history=>`<li>${escapeHtml(history.previous_status||'-')} → ${escapeHtml(history.new_status)} · ${escapeHtml(history.comment||'')} · ${escapeHtml(history.created_at)}</li>`).join('')}</ol></li>`).join('')||'<li>No refund requests.</li>'}</ul></section>
        <section class="admin-panel"><h2>Payroll and payslips</h2><ul>${financePayroll.payroll.map(payroll=>`<li>${escapeHtml(payroll.payroll_number)} · ${escapeHtml(payroll.period_starts_at)} to ${escapeHtml(payroll.period_ends_at)} · ${escapeHtml(payroll.status)} · Net ${escapeHtml(payroll.currency)} ${(payroll.net_minor/100).toLocaleString()} ${payroll.status==='PAID'?`<a href="/api/recipient/finance/payroll/${payroll.id}/payslip.pdf">Download payslip</a>`:''}</li>`).join('')||'<li>No payroll records are available.</li>'}</ul></section>`;
      const evidenceFiles=financeRefunds.refunds.flatMap(refund=>(refund.evidence||[]).map(file=>({refund,file})));
      if(evidenceFiles.length){
        const evidenceSection=document.createElement('section');evidenceSection.className='admin-panel';
        const heading=document.createElement('h2');heading.textContent='Refund evidence';
        const list=document.createElement('ul');
        for(const {refund,file} of evidenceFiles){
          const item=document.createElement('li');
          const link=document.createElement('a');
          link.href=`/api/recipient/finance/refunds/${refund.id}/evidence/${file.id}`;
          link.textContent=`${refund.refund_number} · ${file.original_filename} · Download`;
          item.append(link);list.append(item);
        }
        evidenceSection.append(heading,list);$('#wallet').append(evidenceSection);
      }
      const refundEvidenceLabel=document.createElement('label');refundEvidenceLabel.className='full';refundEvidenceLabel.textContent='Supporting evidence (PDF, PNG or JPEG; max 10 MB)';
      const refundEvidenceInput=document.createElement('input');refundEvidenceInput.type='file';refundEvidenceInput.name='evidence';refundEvidenceInput.accept='.pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg';
      refundEvidenceLabel.append(refundEvidenceInput);
      $('#customerFinanceRefundForm').insertBefore(refundEvidenceLabel,$('#customerFinanceRefundStatus'));
      $('#customerFinanceRefundForm').addEventListener('submit',async event=>{
        event.preventDefault();
        const values=Object.fromEntries(new FormData(event.currentTarget));
        const amount=Number(values.amountMinor);
        if(!Number.isSafeInteger(amount)||amount<=0){$('#customerFinanceRefundStatus').textContent='Enter a positive whole-number amount in PKR minor units.';return;}
        try{
          const csrf=(await api('/api/auth/csrf')).csrfToken;
          const formData=new FormData(event.currentTarget);formData.set('amountMinor',String(amount));
          await api('/api/recipient/finance/refunds',{method:'POST',headers:{'X-CSRF-Token':csrf},body:formData});
          $('#customerFinanceRefundStatus').textContent='Your refund request was submitted for authorized review.';
          await loadWallet();
        }catch(error){$('#customerFinanceRefundStatus').textContent=error.message;}
      });
      $('#credentialCorrectionForm').addEventListener('submit', async event => {
        event.preventDefault();
        try {
          const csrf = await api('/api/auth/csrf');
          await api('/api/recipient/credential-corrections', {
            method:'POST',
            headers:{ 'Content-Type':'application/json','X-CSRF-Token':csrf.csrfToken },
            body:JSON.stringify(Object.fromEntries(new FormData(event.currentTarget)))
          });
          $('#correctionStatus').textContent = 'Your correction request was submitted for authorized review.';
          event.currentTarget.reset();
        } catch (error) {
          $('#correctionStatus').textContent = error.message;
        }
      });
          try {
            const crm = await api('/api/recipient/crm/dashboard');
            $('#crmCustomerDashboard').hidden = false;
            const s = crm.statistics;
            $('#crmDashboardStats').innerHTML = [
              ['Total orders',s.totalOrders],['Pending orders',s.pendingOrders],['Active projects',s.activeProjects],
              ['Completed orders',s.completedOrders],['Cancelled orders',s.cancelledOrders],
              ['Outstanding',`PKR ${(s.outstandingPaymentsMinor/100).toLocaleString()}`]
            ].map(([label,value])=>`<article><strong>${escapeHtml(value)}</strong><span>${escapeHtml(label)}</span></article>`).join('');
            $('#crmRecentOrders').innerHTML = crm.recentOrders.length
              ? `<table class="document-table"><thead><tr><th>Order</th><th>Project</th><th>Status</th><th>Date</th><th></th></tr></thead><tbody>${crm.recentOrders.map(order=>`<tr><td>${escapeHtml(order.order_number)}</td><td>${escapeHtml(order.project_title)}</td><td>${escapeHtml(order.status)}</td><td>${escapeHtml(order.created_at.slice(0,10))}</td><td><button type="button" data-crm-order="${order.id}">Open</button></td></tr>`).join('')}</tbody></table>`
              : '<p>No customer orders yet.</p>';
            $$('[data-crm-order]').forEach(button=>button.addEventListener('click',async()=>{
              const orderId=button.dataset.crmOrder;
              const detail=await api(`/api/recipient/crm/orders/${orderId}`);
              const deliveryResponse=detail.project?await api(`/api/recipient/crm/projects/${detail.project.id}/deliveries`):{deliveries:[]};
              const creativeWorkspace=detail.project?await api(`/api/recipient/creative/projects/${detail.project.id}/workspace`):null;
              $('#crmOrderWorkspace').innerHTML=`<h3>${escapeHtml(detail.order.project_title)}</h3><p>Status: ${escapeHtml(detail.order.status)}</p>
                <h4>Attachments</h4><ul>${detail.documents.map(document=>`<li><a href="/api/recipient/crm/orders/${orderId}/documents/${document.id}" target="_blank">${escapeHtml(document.original_filename)}</a></li>`).join('')||'<li>No attachments.</li>'}</ul>
                <h4>Quotations</h4>${detail.quotations.map(quotation=>`<article class="admin-panel"><strong>${escapeHtml(quotation.quotation_number)}</strong> · ${escapeHtml(quotation.status)} · PKR ${(quotation.total_minor/100).toLocaleString()}<ul>${quotation.items.map(item=>`<li>${escapeHtml(item.description)} · ${item.quantity} × PKR ${(item.unit_price_minor/100).toLocaleString()}</li>`).join('')}</ul><a href="/api/recipient/crm/quotations/${quotation.id}/pdf" target="_blank">View / print PDF</a> <a href="/api/recipient/crm/quotations/${quotation.id}/pdf" download="${escapeHtml(quotation.quotation_number)}.pdf">Download PDF</a>${quotation.status==='PUBLISHED'?` <button type="button" data-customer-quotation-decision="${quotation.id}" data-decision="APPROVED">Approve</button> <button type="button" data-customer-quotation-decision="${quotation.id}" data-decision="REJECTED">Reject</button>`:''}</article>`).join('')||'<p>No quotations available.</p>'}
                <h4>Project</h4>${detail.project?`<p>${escapeHtml(detail.project.status)} · ${detail.project.progress_percent}% complete</p><progress max="100" value="${Number(detail.project.progress_percent)||0}"></progress><ul>${detail.project.milestones.map(milestone=>`<li>${escapeHtml(milestone.title)} · ${escapeHtml(milestone.status)}${milestone.due_date?` · due ${escapeHtml(milestone.due_date)}`:''}</li>`).join('')||'<li>No milestones.</li>'}</ul><h5>Deliveries and revisions</h5>${deliveryResponse.deliveries.map(delivery=>`<article class="admin-panel"><strong>Version ${delivery.version_number}: ${escapeHtml(delivery.title)}</strong> · ${escapeHtml(delivery.status)}<p>${escapeHtml(delivery.description||'')}</p><a href="/api/recipient/crm/deliveries/${delivery.id}/file">Download ${escapeHtml(delivery.original_filename||'delivery')}</a>${delivery.status==='SUBMITTED'?` <button type="button" data-customer-delivery-decision="${delivery.id}" data-decision="ACCEPTED">Accept delivery</button> <button type="button" data-customer-delivery-decision="${delivery.id}" data-decision="REVISION_REQUESTED">Request revision</button> <button type="button" data-customer-delivery-decision="${delivery.id}" data-decision="REJECTED">Reject delivery</button>`:''}${delivery.rejection_reason?`<p>Decision note: ${escapeHtml(delivery.rejection_reason)}</p>`:''}<ol>${delivery.history.map(item=>`<li>${escapeHtml(item.previous_status||'-')} → ${escapeHtml(item.new_status)} · ${escapeHtml(item.actor_type)} ${escapeHtml(item.actor_name)} · ${escapeHtml(item.created_at)} · ${escapeHtml(item.comment||'')}</li>`).join('')}</ol></article>`).join('')||'<p>No delivery has been submitted.</p>'}`:'<p>Project not created yet.</p>'}
                ${creativeWorkspace?`<h4>Tracked Creative versions</h4><p>${escapeHtml(creativeWorkspace.project.status)} · ${Number(creativeWorkspace.project.progress_percent)||0}% complete</p><progress max="100" value="${Number(creativeWorkspace.project.progress_percent)||0}"></progress>
                  ${creativeWorkspace.versions.map(version=>`<article class="admin-panel"><strong>Version ${version.version_number}: ${escapeHtml(version.title||'Project version')}</strong><p>${escapeHtml(version.customer_status)}</p><ul>${version.assets.map(asset=>`<li>${escapeHtml(asset.asset_type)} · ${escapeHtml(asset.title||asset.original_filename)} · <a href="/api/recipient/creative/assets/${asset.id}/file">Download ${escapeHtml(asset.original_filename)}</a></li>`).join('')||'<li>No customer-visible assets.</li>'}</ul>
                    ${version.staff_status==='SUBMITTED'&&version.customer_status==='PENDING'?`<button type="button" data-creative-version-decision="${version.id}" data-version-decision="APPROVED">Approve version</button> <button type="button" data-creative-version-decision="${version.id}" data-version-decision="REVISION_REQUESTED">Request revisions</button>`:''}
                    <ol>${version.history?version.history.map(item=>`<li>${escapeHtml(item.new_customer_status||item.new_staff_status)} · ${escapeHtml(item.comment||'')} · ${escapeHtml(item.created_at)}</li>`).join(''):''}</ol></article>`).join('')||'<p>No tracked versions are available.</p>'}
                  <h5>Customer-visible progress updates</h5><ul>${creativeWorkspace.updates.map(item=>`<li>${escapeHtml(item.message)} · ${escapeHtml(item.created_at)}</li>`).join('')||'<li>No progress updates.</li>'}</ul>
                  <h5>Revision request history</h5><ul>${creativeWorkspace.revisions.map(item=>`<li>${escapeHtml(item.status)} · ${escapeHtml(item.description)} · ${escapeHtml(item.requested_at)}</li>`).join('')||'<li>No revision requests.</li>'}</ul>
                  ${['COMPLETED','DELIVERED','CLOSED'].includes(detail.order.status)?`<form id="creativeReviewForm" class="admin-form"><h5>Share service feedback</h5><label>Rating<select name="rating" required><option value="">Select a rating</option><option value="5">5 – Excellent</option><option value="4">4 – Good</option><option value="3">3 – Okay</option><option value="2">2 – Poor</option><option value="1">1 – Very poor</option></select></label><label class="full">Comment<textarea name="comment" rows="3" maxlength="2000"></textarea></label><label class="full"><input type="checkbox" name="publishConsent" value="true"> I consent to this review being published on the public portfolio if approved.</label><button type="submit">Submit review</button><p id="creativeReviewStatus" class="form-status" role="status"></p></form>`:''}`:'<p>Project tracking is not available until a project is created.</p>'}
                <h4>Messages</h4><div id="crmMessages"></div><form id="crmMessageForm"><textarea name="body" required rows="3"></textarea><button type="submit">Send</button></form>`;
              $$('[data-creative-version-decision]').forEach(action=>action.addEventListener('click',async()=>{
                const decision=action.dataset.versionDecision;
                const feedback=decision==='REVISION_REQUESTED'?window.prompt('Describe the changes needed:')||'':'';
                if(decision==='REVISION_REQUESTED'&&!feedback.trim())return;
                try{const csrf=(await api('/api/auth/csrf')).csrfToken;await api(`/api/recipient/creative/versions/${action.dataset.creativeVersionDecision}/decision`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},body:JSON.stringify({decision,feedback})});button.click();}
                catch(error){window.alert(error.message);}
              }));
              if($('#creativeReviewForm'))$('#creativeReviewForm').addEventListener('submit',async event=>{
                event.preventDefault();const values=Object.fromEntries(new FormData(event.currentTarget));values.rating=Number(values.rating);values.publishConsent=event.currentTarget.elements.publishConsent.checked;
                try{const csrf=(await api('/api/auth/csrf')).csrfToken;await api(`/api/recipient/creative/orders/${orderId}/reviews`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},body:JSON.stringify(values)});$('#creativeReviewStatus').textContent='Review submitted for moderation.';event.currentTarget.querySelector('button').disabled=true;}
                catch(error){$('#creativeReviewStatus').textContent=error.message;}
              });
              $$('[data-customer-quotation-decision]').forEach(action=>action.addEventListener('click',async()=>{
                const decision=action.dataset.decision;
                const reason=decision==='REJECTED'?window.prompt('Reason for rejecting this quotation:')||'':'';
                if(decision==='REJECTED'&&!reason.trim())return;
                try{const csrf=(await api('/api/auth/csrf')).csrfToken;await api(`/api/recipient/crm/quotations/${action.dataset.customerQuotationDecision}/decision`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},body:JSON.stringify({decision,reason})});button.click();}catch(error){window.alert(error.message);}
              }));
              $$('[data-customer-delivery-decision]').forEach(action=>action.addEventListener('click',async()=>{
                const decision=action.dataset.decision;
                const reason=decision==='ACCEPTED'?'':window.prompt(decision==='REVISION_REQUESTED'?'Describe the revisions needed:':'Reason for rejecting this delivery:')||'';
                if(decision!=='ACCEPTED'&&!reason.trim())return;
                try{const csrf=(await api('/api/auth/csrf')).csrfToken;await api(`/api/recipient/crm/deliveries/${action.dataset.customerDeliveryDecision}/decision`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},body:JSON.stringify({decision,reason})});button.click();}catch(error){window.alert(error.message);}
              }));
              const messages=await api(`/api/recipient/crm/orders/${orderId}/messages`);
              $('#crmMessages').innerHTML=messages.messages.map(message=>`<p><strong>${escapeHtml(message.sender_type)}</strong>: ${escapeHtml(message.body)}</p>`).join('')||'<p>No messages.</p>';
              $('#crmMessageForm').addEventListener('submit',async event=>{event.preventDefault();const form=new FormData(event.currentTarget);const csrf=(await api('/api/auth/csrf')).csrfToken;await api(`/api/recipient/crm/orders/${orderId}/messages`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},body:JSON.stringify({body:form.get('body')})});button.click();});
            }));
            $('#crmNotifications').innerHTML = crm.notifications.length
              ? crm.notifications.slice(0,10).map(notification=>`<p><strong>${escapeHtml(notification.title)}</strong><br>${escapeHtml(notification.message)}</p>`).join('')
              : '<p>No notifications.</p>';
          } catch (_) {}
    } catch (_) {}
  }

  $('#recipientLogin').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    try {
      await api('/api/recipient/login', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(Object.fromEntries(new FormData(form))) });
      await loadWallet();
    } catch (error) { $('#authStatus').textContent = error.message; }
  });
  $('#recipientRegister').addEventListener('submit', async event => {
    event.preventDefault();
    try {
      await api('/api/recipient/register', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(Object.fromEntries(new FormData(event.currentTarget))) });
      await loadWallet();
    } catch (error) { $('#authStatus').textContent = error.message; }
  });
  loadWallet();
}

const adminApp = $('#adminApp');
if (adminApp) {
  let adminToken = '';
  let dashboardTab = null;
  let adminRole = '';
  let adminScope = 'LIMITED';
  let adminPermissions = [];
  const adminViewPermissions = {
    recipients:['recipients:read'], 'unified-users':['account.view'], documents:['documents:read'],
    issue:['documents:create'], corrections:['documents:read'],
    'academy-courses':['academy:read'], 'academy-enrollments':['academy:read'],
    'academy-modules':['academy:read'], 'academy-lessons':['academy:read'],
    'academy-progress':['academy:read'], 'academy-assignment-overview':['academy:read'],
    'academy-assignment-all':['academy:read'], 'academy-submissions':['academy:read'],
    'academy-pending-reviews':['academy:read'], 'academy-graded':['academy:read'],
    'academy-exams':['academy:read'], 'academy-question-bank':['academy:read'],
    'academy-exam-results':['academy:read'],
    'academy-instructors':['academy:read'], 'academy-attendance':['academy:read'],
    'academy-certificates':['academy:read'], 'academy-finance':['academy:read'],
    'crm-overview':['crm:manage'], 'creative-operations':['crm:manage'],
    'crm-customers':['crm:manage'], 'crm-catalogue':['crm:manage'],
    'crm-orders':['crm:manage'], 'crm-quotations':['crm:manage'],
    'crm-projects':['crm:manage'], 'crm-messages':['crm:manage'], 'crm-reports':['crm:manage'],
    'organization-overview':['account.view'], 'organization-departments':['account.view'],
    'organization-positions':['account.view'], 'organization-staff':['account.view'],
    'organization-tasks':['account.view'], 'organization-documents':['account.view'],
    'organization-meetings':['account.view'], 'finance-overview':['finance.view'],
    'finance-accounts':['finance.view'], 'finance-invoices':['finance.view'],
    'finance-payments':['finance.view'], 'finance-expenses':['finance.view'],
    'finance-budgets':['finance.view'], 'finance-journals':['finance.view'],
    'finance-refunds':['finance.view'], 'finance-payroll':['finance.view'],
    'finance-reports':['finance.view'], analytics:['analytics:read'],
    'support-overview':['support:manage'], 'support-tickets':['support:manage'],
    'support-complaints':['support:manage'], 'support-knowledge':['support:manage'],
    'support-sla':['support:manage'], 'support-analytics':['support:manage'],
    'support-options':['support:manage'], 'support-audit':['support:manage'],
    'ai-assistant':['ai:manage'], audit:['audit:read']
  };

  function hasAdminPermission(permission) {
    const root = permission.split(':')[0];
    return adminPermissions.includes('*') || adminPermissions.includes(permission) ||
      adminPermissions.includes(`${root}:*`) ||
      (permission.includes(':') && adminPermissions.includes(permission.replace(':', '.')));
  }

  function adminViewAllowed(view) {
    if (view === 'owner-setup') return adminRole === 'SUPER_ADMIN';
    if (view === 'academy-instructors') return hasAdminPermission('academy:*');
    if (adminScope !== 'GLOBAL' && ['analytics','audit'].includes(view)) return false;
    const required = adminViewPermissions[view] || [];
    return !required.length || required.some(hasAdminPermission);
  }

  function applyAdminNavigation() {
    const nav = $('.enterprise-nav');
    if (!nav) return;
    let activeLabel = null;
    let groupHasVisibleItem = false;
    Array.from(nav.children).forEach(item => {
      if (item.classList.contains('enterprise-nav-label')) {
        if (activeLabel) activeLabel.hidden = !groupHasVisibleItem;
        activeLabel = item;
        groupHasVisibleItem = false;
        return;
      }
      if (item.matches('[data-admin-view]')) {
        item.hidden = !adminViewAllowed(item.dataset.adminView);
        if (!item.hidden) groupHasVisibleItem = true;
      } else if (item.matches('[data-admin-permission]')) {
        item.hidden = !hasAdminPermission(item.dataset.adminPermission);
        if (!item.hidden) groupHasVisibleItem = true;
      }
    });
    if (activeLabel) activeLabel.hidden = !groupHasVisibleItem;
  }

  async function navigateAdminView(view) {
    if (!adminViewAllowed(view)) return;
    $$('[data-admin-view]').forEach(tab => tab.classList.toggle('active', tab.dataset.adminView === view));
    await loadAdminView(view);
  }

  async function adminFetch(path, options = {}) {
    const headers = { 'Accept':'application/json', ...(options.headers || {}) };
    if (adminToken && ['POST','PUT','PATCH','DELETE'].includes((options.method || 'GET').toUpperCase())) {
      headers['X-CSRF-Token'] = adminToken;
    }
    try {
      return await api(path, { ...options, headers });
    } catch (error) {
      const activeView = $('[data-admin-view].active')?.dataset.adminView || '';
      if (activeView.startsWith('support-') && $('#adminView')) {
        $('#supportAdminStatus')?.remove();
        const notice = document.createElement('p');
        notice.id = 'supportAdminStatus';
        notice.className = 'form-status';
        notice.setAttribute('role', 'alert');
        notice.textContent = error.message || 'Support operation failed.';
        $('#adminView').prepend(notice);
      }
      throw error;
    }
  }

  async function loadAdminView(view) {
    $('#adminTitle').textContent = view[0].toUpperCase() + view.slice(1);
    if (view === 'owner-setup') {
      const data = await adminFetch('/api/admin/owner-setup');
      const statuses = ['NOT STARTED','IN PROGRESS','CONFIGURED','VERIFIED','BLOCKED'];
      $('#adminView').innerHTML = `
        <section class="enterprise-welcome">
          <div><p>Owner launch preparation</p><h2>Production setup checklist</h2><span>Evidence is required before any item can be marked VERIFIED.</span></div>
          <div class="enterprise-live"><i></i> SUPER_ADMIN only</div>
        </section>
        <section class="admin-panel">
          ${data.items.map(item => `
            <form class="owner-setup-item" data-owner-item="${escapeHtml(item.item_key)}">
              <h3>${escapeHtml(item.title)}</h3>
              <p>${escapeHtml(item.description)}</p>
              <dl>
                <div><dt>Required owner action</dt><dd>${escapeHtml(item.required_action)}</dd></div>
                <div><dt>Verification instructions</dt><dd>${escapeHtml(item.verification_instructions)}</dd></div>
                <div><dt>Last verification date</dt><dd>${escapeHtml(item.last_verification_date || 'Not verified')}</dd></div>
              </dl>
              <label>Status
                <select name="status">${statuses.map(status => `<option ${item.status === status ? 'selected' : ''}>${status}</option>`).join('')}</select>
              </label>
              <label>Verification evidence
                <textarea name="verificationEvidence" rows="3">${escapeHtml(item.verification_evidence || '')}</textarea>
              </label>
              <label>What was checked
                <textarea name="checkedWhat" rows="2">${escapeHtml(item.checked_what || '')}</textarea>
              </label>
              <label>Verification method
                <input name="verificationMethod" value="${escapeHtml(item.verification_method || '')}">
              </label>
              <label>Evidence reference
                <input name="evidenceReference" value="${escapeHtml(item.evidence_reference || '')}">
              </label>
              <label>Evidence source
                <select name="evidenceSource">
                  <option ${item.evidence_source === 'OWNER_REPORTED' ? 'selected' : ''} value="OWNER_REPORTED">Owner-reported evidence</option>
                  <option ${item.evidence_source === 'INDEPENDENTLY_VERIFIED' ? 'selected' : ''} value="INDEPENDENTLY_VERIFIED">Independently verified evidence</option>
                </select>
              </label>
              <label>Blocker details
                <textarea name="blockerDetails" rows="2">${escapeHtml(item.blocker_details || '')}</textarea>
              </label>
              <button type="submit">Save ${escapeHtml(item.title)}</button>
            </form>
          `).join('')}
        </section>`;
      $$('.owner-setup-item').forEach(form => form.addEventListener('submit', async event => {
        event.preventDefault();
        const values = new FormData(form);
        try {
          await adminFetch(`/api/admin/owner-setup/${encodeURIComponent(form.dataset.ownerItem)}`, {
            method:'PUT',
            headers:{'Content-Type':'application/json'},
            body:JSON.stringify({
              status:values.get('status'),
              verificationEvidence:values.get('verificationEvidence'),
              checkedWhat:values.get('checkedWhat'),
              verificationMethod:values.get('verificationMethod'),
              evidenceReference:values.get('evidenceReference'),
              evidenceSource:values.get('evidenceSource'),
              blockerDetails:values.get('blockerDetails')
            })
          });
          await loadAdminView('owner-setup');
        } catch (error) {
          alert(error.message);
        }
      }));
      return;
    }
    if (view === 'overview') {
      const data = await adminFetch('/api/admin/dashboard');
      const cards = [
        ['recipients','Recipients',data.recipients,'REC','blue'],
        ['credentials','Credentials',data.documents,'DOC','violet'],
        ['credentials','Verified',data.verified,'OK','green'],
        ['credentials','Pending',data.pending,'PD','gold'],
        ['credentials','Revoked',data.revoked,'RV','red'],
        ['credentials','Expired',data.expired,'EX','slate'],
        ['credentials','Verifications',data.verifications,'VF','blue'],
        ['credentials','Correction requests',data.correctionRequests,'CR','violet']
      ];
      $('#adminView').innerHTML = `
        <section class="enterprise-welcome">
          <div><p>Organization command centre</p><h2>Good to see you.</h2><span>Live database totals shown only for your authorized access${data.scope === 'DEPARTMENT' ? ' · department scope' : ''}</span></div>
          <div class="enterprise-live"><i></i> ${data.scope === 'GLOBAL' ? 'Global scope' : data.scope === 'DEPARTMENT' ? 'Department scope' : 'Limited scope'}</div>
        </section>
        <section class="enterprise-metrics" aria-label="Dashboard statistics">
          ${cards.filter(([key]) => data.access[key]).map(([,label,value,code,accent]) => `<article class="enterprise-metric ${accent}"><div><span>${escapeHtml(code)}</span><small>LIVE</small></div><strong>${Number(value || 0).toLocaleString()}</strong><p>${escapeHtml(label)}</p></article>`).join('')}
        </section>
        <section class="enterprise-secondary-metrics" aria-label="Additional authorized statistics">
          ${data.access.recipients ? `<article><span>Registered users</span><strong>${Number(data.registeredUsers || 0).toLocaleString()}</strong></article><article><span>Account-enabled users</span><strong>${Number(data.activeUsers || 0).toLocaleString()}</strong></article>` : ''}
          ${data.access.administrators ? `<article><span>Administrators</span><strong>${Number(data.administrators || 0).toLocaleString()}</strong></article>` : ''}
          ${data.access.academy ? `<article><span>Courses</span><strong>${Number(data.courses || 0).toLocaleString()}</strong></article><article><span>Enrollments</span><strong>${Number(data.registrations || 0).toLocaleString()}</strong></article>` : ''}
        </section>
        <section class="admin-panel admin-shortcuts" aria-labelledby="adminShortcutsTitle">
          <header><div><p>Management shortcuts</p><h3 id="adminShortcutsTitle">Go to a workspace</h3></div></header>
          <div class="admin-shortcut-grid">
            ${[
              ['Notification activity','support-overview','support:manage'],
              ['Communication','crm-messages','crm:manage'],
              ['Referrals & reports','crm-reports','crm:manage'],
              ['Membership','unified-users','account.view'],
              ['Appointments','organization-meetings','account.view'],
              ['AI assistant','ai-assistant','ai:manage'],
              ['Analytics','analytics','analytics:read'],
              ['Audit logs','audit','audit:read']
            ].filter(([,target]) => adminViewAllowed(target))
              .map(([label,target]) => `<button type="button" class="admin-shortcut" data-admin-shortcut="${escapeHtml(target)}">${escapeHtml(label)}<span aria-hidden="true">→</span></button>`).join('')}
            ${hasAdminPermission('profile.view.private') ? '<a class="admin-shortcut" href="/admin/profiles">Profile management<span aria-hidden="true">→</span></a>' : ''}
          </div>
        </section>
        ${data.access.credentials ? `<section class="enterprise-grid">
          <article class="enterprise-panel">
            <header><div><p>Verification activity</p><h3>Last 30 days</h3></div><span class="enterprise-range">30D</span></header>
            <div class="enterprise-chart" aria-label="Verification activity chart">
              ${data.verificationTrend.length ? data.verificationTrend.slice(-12).map(item => `<div><span style="height:${Math.max(8, Math.min(100, item.count * 14))}%"></span><small>${escapeHtml(item.date.slice(5))}</small></div>`).join('') : '<div class="enterprise-chart-empty">No verification activity in the last 30 days</div>'}
            </div>
          </article>
          <article class="enterprise-panel">
            <header><div><p>Credential lifecycle</p><h3>Status distribution</h3></div></header>
            <div class="enterprise-status-list">
              ${[['Verified',data.verified,'green'],['Pending',data.pending,'gold'],['Revoked',data.revoked,'red'],['Expired',data.expired,'slate']].map(([label,value,accent]) => `<div><span class="${accent}"></span><p>${escapeHtml(label)}</p><strong>${Number(value || 0).toLocaleString()}</strong></div>`).join('')}
            </div>
          </article>
        </section>` : ''}
        <section class="enterprise-grid enterprise-grid-bottom">
          ${data.access.credentials ? `<article class="enterprise-panel">
            <header><div><p>Recent verification activity</p><h3>Latest checks</h3></div></header>
            <div class="enterprise-table-wrap"><table class="admin-table enterprise-table"><thead><tr><th>Time</th><th>Status</th><th>Identifier</th></tr></thead><tbody>${data.recentVerifications.map(item => `<tr><td>${escapeHtml(item.created_at)}</td><td><span class="enterprise-status ${String(item.result_status).toLowerCase()}">${escapeHtml(item.result_status)}</span></td><td>${escapeHtml(item.query_value)}</td></tr>`).join('') || '<tr><td colspan="3"><div class="enterprise-empty">No verification attempts recorded.</div></td></tr>'}</tbody></table></div>
          </article>` : ''}
          ${data.access.audit ? `<article class="enterprise-panel">
            <header><div><p>Administrator activity</p><h3>Recent actions</h3></div></header>
            <div class="enterprise-table-wrap"><table class="admin-table enterprise-table"><thead><tr><th>Time</th><th>Administrator</th><th>Action</th></tr></thead><tbody>${data.recentAudit.map(item => `<tr><td>${escapeHtml(item.created_at)}</td><td>${escapeHtml(item.administrator_name || 'System')}</td><td>${escapeHtml(item.action)}</td></tr>`).join('') || '<tr><td colspan="3"><div class="enterprise-empty">No administrator actions recorded.</div></td></tr>'}</tbody></table></div>
          </article>` : ''}
        </section>`;
    }
    if (view === 'documents') {
      $('#adminView').innerHTML = `<form id="documentSearchForm" class="admin-panel admin-form"><label>Search credentials<input id="documentSearch" type="search" maxlength="120" placeholder="ID, title, recipient or category"></label><p id="documentSearchStatus" class="form-status" role="status"></p><button type="submit">Search</button></form><div id="documentResults" class="admin-panel admin-table-wrap"></div>`;
      const loadDocuments=async()=>{
        const search=$('#documentSearch').value.trim();
        const data=await adminFetch(`/api/admin/documents?q=${encodeURIComponent(search)}`);
        $('#documentSearchStatus').textContent=`${data.documents.length} credential record(s) found.`;
        $('#documentResults').innerHTML=`<table class="admin-table"><thead><tr><th>Credential</th><th>Category</th><th>Recipient</th><th>Status</th><th>Actions</th></tr></thead><tbody>${data.documents.map(document=>`<tr><td>${escapeHtml(document.document_id)}<br><small>${escapeHtml(document.title)}</small></td><td>${escapeHtml(document.category_name)}</td><td>${escapeHtml(document.recipient_name)}<br><small>${escapeHtml(document.recipient_id)}</small></td><td>${escapeHtml(document.status)}</td><td>${document.status==='PENDING_APPROVAL'||document.status==='SUBMITTED'||document.status==='UNDER_REVIEW'?`<button class="action-button" data-approve="${document.id}">Approve</button> <button class="action-button" data-reject="${document.id}">Reject</button>`:''} ${document.status!=='REVOKED'&&document.status!=='REJECTED'?`<button class="action-button" data-revoke="${document.id}">Revoke</button>`:''} <a class="action-button" target="_blank" rel="noopener" href="/api/admin/documents/${document.id}/file?view=1">View / regenerate</a> <a class="action-button" href="/api/admin/documents/${document.id}/file">Download</a> <a class="action-button" target="_blank" rel="noopener" href="/verify/${encodeURIComponent(document.document_id)}">Verify</a> <a class="action-button" target="_blank" rel="noopener" href="/api/admin/documents/${document.id}/qr">QR</a></td></tr>`).join('')||'<tr><td colspan="5">No matching credential records.</td></tr>'}</tbody></table>`;
        $$('[data-approve]').forEach(button=>button.addEventListener('click',async()=>{
          try{await adminFetch(`/api/admin/documents/${button.dataset.approve}/approve`,{method:'POST'});await loadDocuments();}
          catch(error){$('#documentSearchStatus').textContent=error.message;}
        }));
        $$('[data-revoke]').forEach(button=>button.addEventListener('click',async()=>{
          const reason=window.prompt('Authorized public revocation reason:');
          if(reason!==null){
            try{await adminFetch(`/api/admin/documents/${button.dataset.revoke}/revoke`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({reason})});await loadDocuments();}
            catch(error){$('#documentSearchStatus').textContent=error.message;}
          }
        }));
        $$('[data-reject]').forEach(button=>button.addEventListener('click',async()=>{
          const reason=window.prompt('Required rejection reason:');
          if(reason?.trim()){
            try{await adminFetch(`/api/admin/documents/${button.dataset.reject}/reject`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({reason:reason.trim()})});await loadDocuments();}
            catch(error){$('#documentSearchStatus').textContent=error.message;}
          }
        }));
      };
      $('#documentSearchForm').addEventListener('submit',event=>{event.preventDefault();loadDocuments().catch(error=>{$('#documentSearchStatus').textContent=error.message;});});
      loadDocuments().catch(error=>{$('#documentSearchStatus').textContent=error.message;});
    }
    if (view === 'issue') {
      const [categories, recipients] = await Promise.all([
        api('/api/categories'),
        adminFetch('/api/admin/recipients')
      ]);
      $('#adminView').innerHTML = `<form id="issueDocumentForm" class="admin-panel admin-form">
        <label>Recipient<select name="recipientId" required>${recipients.recipients.map(recipient => `<option value="${recipient.id}">${escapeHtml(recipient.full_name)} — ${escapeHtml(recipient.recipient_id)}</option>`).join('')}</select></label>
        <label>Category<select name="categoryId" required>${categories.categories.map(category => `<option value="${category.id}">${escapeHtml(category.name)}</option>`).join('')}</select></label>
        <label class="full">Document title<input name="title" required></label>
        <label>Document number<input name="documentNumber"></label>
        <label>Registration number<input name="registrationNumber"></label>
        <label>Course/program<input name="courseName"></label>
        <label>Department<input name="department"></label>
        <label>Issue date<input type="date" name="issueDate"></label>
        <label>Expiry date<input type="date" name="expiryDate"></label>
        <label>Grade/achievement<input name="grade"></label>
        <label>Authorized signatory<input name="authorizedSignatory"></label>
        <label class="full">Achievement description<textarea name="achievementDescription"></textarea></label>
        <label>Public verification<select name="publicDisplay"><option value="false">Private until authorized</option><option value="true">Allow public display after approval</option></select></label>
        <label>Public recipient name<select name="showRecipientName"><option value="false">Hide recipient name</option><option value="true">Show recipient name</option></select></label>
        <label>Public grade/achievement<select name="showGrade"><option value="false">Hide grade</option><option value="true">Show grade</option></select></label>
        <label class="full">Document file (PDF or image)<input type="file" name="documentFile" accept=".pdf,.png,.jpg,.jpeg"></label>
        <button class="full primary" type="submit">Submit for Approval</button>
      </form>`;
      $('#issueDocumentForm').addEventListener('submit', async event => {
        event.preventDefault();
        try {
          const result = await adminFetch('/api/admin/documents', { method:'POST', body:new FormData(event.currentTarget) });
          alert(`Created ${result.documentId}. Status: ${result.status}`);
          loadAdminView('documents');
        } catch (error) { alert(error.message); }
      });
    }
    if (view === 'unified-users') {
      const data=await adminFetch('/api/admin/users');
      const canVerifyAccounts=hasAdminPermission('account.update.any');
      $('#adminView').innerHTML=`<div class="admin-panel admin-table-wrap"><table class="admin-table"><thead><tr><th>User</th><th>Username</th><th>Email</th><th>Email status</th><th>Account status</th><th>Roles</th></tr></thead><tbody>${data.users.map(user=>{
        const verificationStatus=user.email_verified?'Verified':user.recipient_id?'Unverified':'Not applicable';
        const manualVerification=user.recipient_id&&!user.email_verified&&canVerifyAccounts?`
          <form data-manual-email-verification="${escapeHtml(String(user.id))}">
            <label>Internal evidence record
              <input name="evidenceRecordId" required minlength="3" maxlength="80" pattern="[A-Za-z0-9][A-Za-z0-9._/-]{2,79}" autocomplete="off">
            </label>
            <small>Reference the record documenting witnessed access to this mailbox. Never enter a password or token.</small>
            <label><input type="checkbox" name="attestedMailboxAccess" required> I witnessed the account holder sign in to this mailbox without sharing credentials.</label>
            <button type="submit">Record manual verification</button>
            <p class="form-status" role="status" aria-live="polite"></p>
          </form>`:'';
        return `<tr><td>${escapeHtml(user.full_name)}<br><small>${escapeHtml(user.recipient_id||user.administrator_id||'-')}</small></td><td>${escapeHtml(user.username||'-')}</td><td>${escapeHtml(user.normalized_email||'-')}</td><td>${verificationStatus}${manualVerification}</td><td>${escapeHtml(user.account_status)}</td><td>${escapeHtml(user.roles||'-')}</td></tr>`;
      }).join('')||'<tr><td colspan="6">No unified identities.</td></tr>'}</tbody></table></div>`;
      $$('[data-manual-email-verification]', $('#adminView')).forEach(form=>form.addEventListener('submit',async event=>{
        event.preventDefault();
        const status=form.querySelector('.form-status');
        const submit=form.querySelector('button[type="submit"]');
        submit.disabled=true;
        status.textContent='Recording verification...';
        try{
          await adminFetch(`/api/admin/users/${encodeURIComponent(form.dataset.manualEmailVerification)}/verify-email-manually`,{
            method:'POST',
            headers:{'Content-Type':'application/json'},
            body:JSON.stringify({
              verificationMethod:'IN_PERSON_MAILBOX_ACCESS',
              evidenceRecordId:form.elements.evidenceRecordId.value.trim(),
              attestedMailboxAccess:form.elements.attestedMailboxAccess.checked
            })
          });
          await loadAdminView('unified-users');
        }catch(error){
          status.textContent=error.message||'Manual verification could not be recorded.';
          status.setAttribute('role','alert');
          submit.disabled=false;
        }
      }));
    }
    if (view === 'recipients') {
      const data = await adminFetch('/api/admin/recipients');
      $('#adminView').innerHTML = `<div class="admin-panel admin-table-wrap"><table class="admin-table"><thead><tr><th>Recipient</th><th>Email</th><th>Recipient ID</th><th>Public Profile</th></tr></thead><tbody>${data.recipients.map(recipient => `<tr><td>${escapeHtml(recipient.full_name)}</td><td>${escapeHtml(recipient.email || '-')}</td><td>${escapeHtml(recipient.recipient_id)}</td><td>${recipient.public_profile_enabled ? 'Enabled' : 'Disabled'}</td></tr>`).join('')}</tbody></table></div>`;
    }
    if (view === 'corrections') {
      const data = await adminFetch('/api/admin/corrections');
      $('#adminView').innerHTML = `<div class="admin-panel admin-table-wrap"><table class="admin-table"><thead><tr><th>Time</th><th>Recipient</th><th>Credential</th><th>Status</th><th>Requested changes</th></tr></thead><tbody>${data.requests.map(request => `<tr><td>${escapeHtml(request.created_at)}</td><td>${escapeHtml(request.full_name)}<br><small>${escapeHtml(request.recipient_id)}</small></td><td>${escapeHtml(request.document_id || '-')}</td><td>${escapeHtml(request.status)}</td><td>${escapeHtml(request.requested_changes)}</td></tr>`).join('') || '<tr><td colspan="5">No correction requests.</td></tr>'}</tbody></table></div>`;
    }
    if (view === 'academy-courses') {
      const data = await adminFetch('/api/admin/academy/courses');
      const categories=[...new Map(data.courses.map(course=>[course.category_id,{id:course.category_id,name:course.category_name}])).values()];
      $('#adminView').innerHTML = `
        <div class="admin-panel admin-table-wrap"><table class="admin-table"><thead><tr><th>Course</th><th>Category</th><th>Status</th><th>Readiness</th><th>Difficulty</th><th>Duration</th><th>Instructor(s)</th><th>Lessons / Exams / Questions</th><th>Action</th></tr></thead><tbody>${data.courses.map(course => `<tr><td>${escapeHtml(course.title)}<br><small>${escapeHtml(course.slug)}</small></td><td>${escapeHtml(course.category_name)}</td><td>${escapeHtml(course.status)}</td><td>${course.readiness.ready?'Ready':'Not ready'} <button class="action-button" data-course-readiness="${course.id}">Checklist</button></td><td>${escapeHtml(course.difficulty)}</td><td>${course.duration_minutes ? escapeHtml(Math.ceil(course.duration_minutes/60)+' hours') : '-'}</td><td>${escapeHtml(course.instructors.map(instructor=>instructor.full_name).join(', ')||'Unassigned')}</td><td>${course.lesson_count} / ${course.exam_count} / ${course.active_question_count}</td><td><button class="action-button" data-course-edit="${course.id}">Edit</button> <button class="action-button" data-course-status="${course.id}" data-next-status="${course.status==='PUBLISHED'?'DRAFT':'PUBLISHED'}">${course.status==='PUBLISHED'?'Unpublish':'Publish'}</button></td></tr>`).join('') || '<tr><td colspan="9">No Academy courses configured.</td></tr>'}</tbody></table></div>
        <section id="academyCourseReadiness" class="admin-panel" aria-live="polite"><p>Select a course checklist to review publication blockers.</p></section>
        <form id="academyCourseEdit" class="admin-panel admin-form">
          <h2 class="full">Course overview and syllabus settings</h2>
          <label>Course<select name="courseId" id="academyCourseSelect">${data.courses.map(course=>`<option value="${course.id}">${escapeHtml(course.title)}</option>`).join('')}</select></label>
          <label>Title<input name="title" maxlength="160" required></label>
          <label>Category<select name="categoryId">${categories.map(category=>`<option value="${category.id}">${escapeHtml(category.name)}</option>`).join('')}</select></label>
          <label>Difficulty<select name="difficulty"><option>BEGINNER</option><option>INTERMEDIATE</option><option>ADVANCED</option></select></label>
          <label>Duration (minutes)<input name="durationMinutes" type="number" min="0" required></label>
          <label class="full">Description<textarea name="description" rows="3" required></textarea></label>
          <label class="full">Learning outcomes (one per line)<textarea name="learningObjectives" rows="4"></textarea></label>
          <p id="academyCourseMessage" class="full form-status" role="status"></p><button type="submit">Save course details</button>
        </form>
        <form id="academyRequirementsForm" class="admin-panel admin-form">
          <h2 class="full">Certificate eligibility requirements</h2>
          <label>Course<select name="courseId">${data.courses.map(course=>`<option value="${course.id}">${escapeHtml(course.title)}</option>`).join('')}</select></label>
          <label><input name="requireAllLessons" type="checkbox"> Require all published lessons</label>
          <label><input name="requireExamPass" type="checkbox"> Require a passing examination</label>
          <label><input name="requireFinalProject" type="checkbox"> Require a passing final project</label>
          <label>Minimum passed assignments<input name="minimumApprovedAssignments" type="number" min="0" max="100" required></label>
          <label>Minimum overall score (%)<input name="minimumOverallScore" type="number" min="0" max="100" step="0.1" required></label>
          <label>Minimum course progress (%)<input name="minimumProgress" type="number" min="0" max="100" step="0.1" required></label>
          <label>Minimum attendance (%)<input name="minimumAttendance" type="number" min="0" max="100" step="0.1" required></label>
          <label>Minimum final exam score (%)<input name="minimumFinalScore" type="number" min="0" max="100" step="0.1" required></label>
          <p id="academyRequirementsMessage" class="full form-status" role="status"></p><button type="submit">Save eligibility criteria</button>
        </form>`;
      const courseForm=$('#academyCourseEdit');
      const renderReadiness=async courseId=>{
        const {readiness}=await adminFetch(`/api/admin/academy/courses/${courseId}/readiness`);
        $('#academyCourseReadiness').innerHTML=`
          <h2>${escapeHtml(readiness.courseTitle)} — ${readiness.ready?'Ready to publish':'Not ready to publish'}</h2>
          <ul>${readiness.checklist.map(item=>`<li><strong>${item.ready?'Passed':'Needs attention'}:</strong> ${escapeHtml(item.label)} — ${escapeHtml(item.details)}</li>`).join('')}</ul>
          <h3>Syllabus outline</h3>
          ${readiness.outline.length?readiness.outline.map(module=>`<p><strong>${escapeHtml(module.title)}</strong>: ${escapeHtml(module.lessons.join(', ')||'No lessons')}</p>`).join(''):'<p>No syllabus modules configured.</p>'}
          <p>Automated checks confirm configuration and content presence, not instructional quality; review course materials before publication.</p>`;
      };
      $$('[data-course-readiness]').forEach(button=>button.addEventListener('click',()=>{
        renderReadiness(button.dataset.courseReadiness).catch(error=>{$('#academyCourseReadiness').textContent=error.message;});
      }));
      if(data.courses.length)renderReadiness(data.courses[0].id).catch(error=>{$('#academyCourseReadiness').textContent=error.message;});
      const populateCourse=courseId=>{
        const course=data.courses.find(item=>item.id===Number(courseId));
        if(!course)return;
        courseForm.elements.title.value=course.title;
        courseForm.elements.categoryId.value=course.category_id;
        courseForm.elements.difficulty.value=course.difficulty;
        courseForm.elements.durationMinutes.value=course.duration_minutes;
        courseForm.elements.description.value=course.description;
        let objectives=[];
        try{objectives=Array.isArray(course.learning_objectives)?course.learning_objectives:JSON.parse(course.learning_objectives||'[]');}
        catch(error){$('#academyCourseMessage').textContent=`Course outcomes could not be loaded: ${error.message}`;}
        courseForm.elements.learningObjectives.value=objectives.join('\n');
      };
      populateCourse($('#academyCourseSelect').value);
      $('#academyCourseSelect').addEventListener('change',event=>{
        populateCourse(event.currentTarget.value);
        renderReadiness(event.currentTarget.value).catch(error=>{$('#academyCourseReadiness').textContent=error.message;});
      });
      $$('[data-course-edit]').forEach(button=>button.addEventListener('click',()=>{
        $('#academyCourseSelect').value=button.dataset.courseEdit;
        populateCourse(button.dataset.courseEdit);
        courseForm.scrollIntoView({behavior:'smooth',block:'start'});
      }));
      $$('[data-course-status]').forEach(button=>button.addEventListener('click',async()=>{
        try{await adminFetch(`/api/admin/academy/courses/${button.dataset.courseStatus}/status`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({status:button.dataset.nextStatus})});await loadAdminView('academy-courses');}
        catch(error){
          window.alert(error.message);
          renderReadiness(button.dataset.courseStatus).catch(readinessError=>window.alert(readinessError.message));
        }
      }));
      courseForm.addEventListener('submit',async event=>{
        event.preventDefault();
        const values=Object.fromEntries(new FormData(courseForm));
        values.categoryId=Number(values.categoryId);
        values.durationMinutes=Number(values.durationMinutes);
        values.learningObjectives=String(values.learningObjectives||'').split('\n').map(item=>item.trim()).filter(Boolean);
        try{await adminFetch(`/api/admin/academy/courses/${values.courseId}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(values)});$('#academyCourseMessage').textContent='Course details saved.';await loadAdminView('academy-courses');}
        catch(error){$('#academyCourseMessage').textContent=error.message;}
      });
      const requirementsForm=$('#academyRequirementsForm');
      const loadRequirements=async()=>{
        const data=await adminFetch(`/api/admin/academy/courses/${requirementsForm.elements.courseId.value}/requirements`);
        const req=data.requirements;
        ['requireAllLessons','requireExamPass','requireFinalProject'].forEach((field,index)=>{
          requirementsForm.elements[field].checked=Boolean([req.require_all_lessons,req.require_exam_pass,req.require_final_project][index]);
        });
        requirementsForm.elements.minimumApprovedAssignments.value=req.minimum_approved_assignments;
        requirementsForm.elements.minimumOverallScore.value=req.minimum_overall_score;
        requirementsForm.elements.minimumProgress.value=req.minimum_progress;
        requirementsForm.elements.minimumAttendance.value=req.minimum_attendance;
        requirementsForm.elements.minimumFinalScore.value=req.minimum_final_score;
      };
      requirementsForm.elements.courseId.addEventListener('change',loadRequirements);
      requirementsForm.addEventListener('submit',async event=>{
        event.preventDefault();
        const values=Object.fromEntries(new FormData(requirementsForm));
        values.requireAllLessons=requirementsForm.elements.requireAllLessons.checked;
        values.requireExamPass=requirementsForm.elements.requireExamPass.checked;
        values.requireFinalProject=requirementsForm.elements.requireFinalProject.checked;
        ['minimumApprovedAssignments','minimumOverallScore','minimumProgress','minimumAttendance','minimumFinalScore'].forEach(field=>values[field]=Number(values[field]));
        try{await adminFetch(`/api/admin/academy/courses/${values.courseId}/requirements`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(values)});$('#academyRequirementsMessage').textContent='Eligibility requirements saved.';}
        catch(error){$('#academyRequirementsMessage').textContent=error.message;}
      });
      if(data.courses.length)await loadRequirements();
    }
    if (view === 'academy-enrollments') {
      const [data,courses]=await Promise.all([adminFetch('/api/admin/academy/enrollments'),adminFetch('/api/admin/academy/courses')]);
      $('#adminView').innerHTML = `
        <form id="academyManualEnrollment" class="admin-panel admin-form">
          <h2 class="full">Create an administrator-approved enrollment</h2>
          <label>Published course<select name="courseId" required>${courses.courses.filter(course=>course.status==='PUBLISHED').map(course=>`<option value="${course.id}">${escapeHtml(course.title)}</option>`).join('')}</select></label>
          <label>Recipient database ID<input name="recipientId" type="number" min="1" required></label>
          <p class="full">Existing enrollment and learning progress are never replaced. Find recipient IDs in the Recipients view.</p>
          <p id="academyEnrollmentMessage" class="full form-status" role="status"></p><button type="submit">Enroll student</button>
        </form>
        <div class="admin-panel admin-table-wrap"><table class="admin-table"><thead><tr><th>Student</th><th>Course</th><th>Status</th><th>Enrolled</th><th>Final result</th><th>Manage</th></tr></thead><tbody>${data.enrollments.map(enrollment => `<tr><td>${escapeHtml(enrollment.full_name)}<br><small>${escapeHtml(enrollment.recipient_id)} · #${enrollment.recipient_database_id}</small></td><td>${escapeHtml(enrollment.course_title)}</td><td>${escapeHtml(enrollment.status)}</td><td>${escapeHtml(enrollment.enrolled_at)}</td><td>${enrollment.final_outcome?`${escapeHtml(enrollment.final_outcome)} · ${enrollment.final_score}%`:'Not finalized'}</td><td><select data-enrollment-status="${enrollment.id}"><option value="ACTIVE" ${enrollment.status==='ACTIVE'?'selected':''}>Active</option><option value="SUSPENDED" ${enrollment.status==='SUSPENDED'?'selected':''}>Suspended</option><option value="CANCELLED" ${enrollment.status==='CANCELLED'?'selected':''}>Cancelled</option></select> <button class="action-button" data-save-enrollment="${enrollment.id}">Save status</button></td></tr>`).join('') || '<tr><td colspan="6">No Academy enrollments.</td></tr>'}</tbody></table></div>`;
      $('#academyManualEnrollment').addEventListener('submit',async event=>{
        event.preventDefault();const values=Object.fromEntries(new FormData(event.currentTarget));values.courseId=Number(values.courseId);values.recipientId=Number(values.recipientId);
        try{await adminFetch('/api/admin/academy/enrollments',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(values)});await loadAdminView('academy-enrollments');}
        catch(error){$('#academyEnrollmentMessage').textContent=error.message;}
      });
      $$('[data-save-enrollment]').forEach(button=>button.addEventListener('click',async()=>{
        const status=$(`[data-enrollment-status="${button.dataset.saveEnrollment}"]`).value;
        try{await adminFetch(`/api/admin/academy/enrollments/${button.dataset.saveEnrollment}/status`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({status})});await loadAdminView('academy-enrollments');}
        catch(error){window.alert(error.message);}
      }));
    }
    if (view === 'academy-modules') {
      const data = await adminFetch('/api/admin/academy/courses');
      $('#adminView').innerHTML = `<div class="admin-panel">
        <label>Course <select id="moduleCourseSelect">${data.courses.map(course => `<option value="${course.id}">${escapeHtml(course.title)}</option>`).join('')}</select></label>
        <div id="moduleManager" class="admin-table-wrap" style="margin-top:16px"></div>
      </div>`;
      const loadModules = async () => {
        const courseId = $('#moduleCourseSelect').value;
        const moduleData = await adminFetch(`/api/admin/academy/courses/${courseId}/modules`);
        $('#moduleManager').innerHTML = `<button class="action-button" id="createModule">Create module</button><table class="admin-table"><thead><tr><th>Sequence</th><th>Module</th><th>Lessons</th><th>Status</th><th>Progress records</th><th>Action</th></tr></thead><tbody>${moduleData.modules.map(module => `<tr><td>${module.sort_order}</td><td>${escapeHtml(module.title)}</td><td>${module.lesson_count}</td><td>${module.is_published ? 'Published' : 'Unpublished'}</td><td>${module.completed_progress_records}</td><td><button class="action-button" data-module-publish="${module.id}">${module.is_published?'Unpublish':'Publish'}</button></td></tr>`).join('') || '<tr><td colspan="6">No modules configured.</td></tr>'}</tbody></table>`;
        $('#createModule').addEventListener('click', async () => {
          const title = prompt('Module title');
          if (!title) return;
          const description = prompt('Module description') || '';
          await adminFetch(`/api/admin/academy/courses/${courseId}/modules`, {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title,description,isPublished:false})});
          loadModules();
        });
        $$('[data-module-publish]').forEach(button => button.addEventListener('click', async () => {
          await adminFetch(`/api/admin/academy/modules/${button.dataset.modulePublish}/status`, {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:button.textContent==='Publish'?'PUBLISH':'UNPUBLISH'})});
          loadModules();
        }));
      };
      $('#moduleCourseSelect').addEventListener('change', loadModules);
      loadModules();
    }
    if (view === 'academy-lessons') {
      const data = await adminFetch('/api/admin/academy/courses');
      $('#adminView').innerHTML = `<div class="admin-panel">
        <label>Course <select id="lessonCourseSelect">${data.courses.map(course => `<option value="${course.id}">${escapeHtml(course.title)}</option>`).join('')}</select></label>
        <div id="lessonManager" class="admin-table-wrap" style="margin-top:16px"></div>
      </div>`;
      const loadLessons = async () => {
        const courseId = $('#lessonCourseSelect').value;
        const moduleData = await adminFetch(`/api/admin/academy/courses/${courseId}/modules`);
        const allLessons = [];
        for (const module of moduleData.modules) {
          const lessonData = await adminFetch(`/api/admin/academy/modules/${module.id}/lessons`);
          lessonData.lessons.forEach(lesson => allLessons.push({...lesson,moduleTitle:module.title}));
        }
        $('#lessonManager').innerHTML = `<div class="admin-panel admin-form">
          <label>Lesson <select id="resourceLesson">${allLessons.map(lesson=>`<option value="${lesson.id}">${escapeHtml(lesson.moduleTitle)} — ${escapeHtml(lesson.title)}</option>`).join('')}</select></label>
          <label>Resource title<input id="resourceTitle" name="title"></label>
          <label>Private resource file<input id="resourceFile" type="file" accept=".pdf,.doc,.docx,.png,.jpg,.jpeg"></label>
          <button id="uploadResource" class="primary" type="button">Upload private resource</button>
        </div><table class="admin-table"><thead><tr><th>Module</th><th>Sequence</th><th>Lesson</th><th>Type</th><th>Status</th><th>Action</th></tr></thead><tbody>${allLessons.map(lesson => `<tr><td>${escapeHtml(lesson.moduleTitle)}</td><td>${lesson.sort_order}</td><td>${escapeHtml(lesson.title)}</td><td>${escapeHtml(lesson.lesson_type)}</td><td>${lesson.is_published?'Published':'Unpublished'}</td><td><button class="action-button" data-lesson-publish="${lesson.id}">${lesson.is_published?'Unpublish':'Publish'}</button></td></tr>`).join('') || '<tr><td colspan="6">No lessons configured.</td></tr>'}</tbody></table>`;
        $('#uploadResource').addEventListener('click', async () => {
          const file=$('#resourceFile').files[0];
          if(!file){alert('Choose a resource file.');return;}
          const form=new FormData();
          form.set('title',$('#resourceTitle').value||file.name);
          form.set('file',file);
          const lessonId=$('#resourceLesson').value;
          await adminFetch(`/api/admin/academy/lessons/${lessonId}/resources`,{method:'POST',body:form});
          alert('Private resource uploaded.');
          loadLessons();
        });
        $$('[data-lesson-publish]').forEach(button => button.addEventListener('click', async () => {
          await adminFetch(`/api/admin/academy/lessons/${button.dataset.lessonPublish}/status`, {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:button.textContent==='Publish'?'PUBLISH':'UNPUBLISH'})});
          loadLessons();
        }));
      };
      $('#lessonCourseSelect').addEventListener('change', loadLessons);
      loadLessons();
    }
    if (view === 'academy-progress') {
      const courses = await adminFetch('/api/admin/academy/courses');
      $('#adminView').innerHTML = `<div class="admin-panel">
        <label>Search <input id="progressSearch" type="search" placeholder="Student or course"></label>
        <label>Course <select id="progressCourse"><option value="">All courses</option>${courses.courses.map(course=>`<option value="${course.id}">${escapeHtml(course.title)}</option>`).join('')}</select></label>
        <div id="progressReport" class="admin-table-wrap" style="margin-top:16px"></div>
      </div>`;
      const loadProgress = async () => {
        const params = new URLSearchParams();
        if ($('#progressSearch').value) params.set('search',$('#progressSearch').value);
        if ($('#progressCourse').value) params.set('courseId',$('#progressCourse').value);
        const data = await adminFetch(`/api/admin/academy/progress?${params}`);
        $('#progressReport').innerHTML = `<p><strong>${data.statistics.enrollments}</strong> enrollments · <strong>${data.statistics.completed}</strong> completed · <strong>${data.statistics.active}</strong> active</p><table class="admin-table"><thead><tr><th>Student</th><th>Course</th><th>Completed lessons</th><th>Progress</th><th>Status</th><th>Last activity</th></tr></thead><tbody>${data.students.map(row=>`<tr><td>${escapeHtml(row.full_name)}<br><small>${escapeHtml(row.student_number)}</small></td><td>${escapeHtml(row.course_title)}</td><td>${row.completed_lessons}/${row.total_lessons}</td><td>${row.progressPercent}%</td><td>${escapeHtml(row.enrollment_status)}</td><td>${escapeHtml(row.last_activity_at||'-')}</td></tr>`).join('') || '<tr><td colspan="6">No matching learning progress.</td></tr>'}</tbody></table>`;
      };
      $('#progressSearch').addEventListener('input', loadProgress);
      $('#progressCourse').addEventListener('change', loadProgress);
      loadProgress();
    }
    if (view === 'academy-assignment-overview' || view === 'academy-assignment-all' || view === 'academy-submissions' || view === 'academy-pending-reviews' || view === 'academy-graded') {
      const report = await adminFetch('/api/admin/academy/assignments/reports/statistics');
      const assignments = await adminFetch('/api/admin/academy/assignments');
      let submissionStatus = '';
      if (view === 'academy-pending-reviews') submissionStatus = 'SUBMITTED';
      const submissions = await adminFetch(`/api/admin/academy/submissions${submissionStatus ? '?status='+submissionStatus : ''}`);
      $('#adminView').innerHTML = `
        <section class="metric-grid">
          <article><strong>${report.statistics.totalAssignments}</strong><span>Total assignments</span></article>
          <article><strong>${report.statistics.publishedAssignments}</strong><span>Published</span></article>
          <article><strong>${report.statistics.totalSubmissions}</strong><span>Total submissions</span></article>
          <article><strong>${report.statistics.pendingReviews}</strong><span>Pending reviews</span></article>
          <article><strong>${report.statistics.gradedSubmissions}</strong><span>Graded submissions</span></article>
          <article><strong>${report.statistics.lateSubmissions}</strong><span>Late submissions</span></article>
          <article><strong>${report.statistics.resubmissionRequests}</strong><span>Resubmission requests</span></article>
        </section>
        <div class="admin-panel admin-table-wrap">
          <h2>${view === 'academy-assignment-all' ? 'All Assignments' : view === 'academy-submissions' ? 'Submissions' : view === 'academy-pending-reviews' ? 'Pending Reviews' : view === 'academy-graded' ? 'Graded Assignments' : 'Assignment Overview'}</h2>
          ${view === 'academy-assignment-overview' || view === 'academy-assignment-all'
            ? `<table class="admin-table"><thead><tr><th>ID</th><th>Assignment</th><th>Course</th><th>Deadline</th><th>Status</th><th>Submissions</th><th>Pending</th></tr></thead><tbody>${assignments.assignments.map(item=>`<tr><td>${escapeHtml(item.assignment_id||'-')}</td><td>${escapeHtml(item.title)}</td><td>${escapeHtml(item.course_title)}</td><td>${escapeHtml(item.submission_deadline||item.due_at||'-')}</td><td>${escapeHtml(item.status)}</td><td>${item.submission_count}</td><td>${item.pending_review_count}</td></tr>`).join('')||'<tr><td colspan="7">No assignments configured.</td></tr>'}</tbody></table>`
            : `<table class="admin-table"><thead><tr><th>Student</th><th>Assignment</th><th>Course</th><th>Submitted</th><th>Status</th><th>Late</th><th>Attachments</th><th>Grade</th></tr></thead><tbody>${submissions.submissions.filter(row=>view!=='academy-graded'||row.grading_status==='PUBLISHED').map(row=>`<tr><td>${escapeHtml(row.full_name)}<br><small>${escapeHtml(row.student_number)}</small></td><td>${escapeHtml(row.assignment_title)}</td><td>${escapeHtml(row.course_title)}</td><td>${escapeHtml(row.submitted_at)}</td><td>${escapeHtml(row.status)}</td><td>${row.late_status}</td><td>${(row.files||[]).map(file=>`<a href="${escapeHtml(file.downloadUrl)}" target="_blank" rel="noopener">${escapeHtml(file.original_filename)}</a>`).join('<br>')||'-'}</td><td>${row.grading_status==='PUBLISHED'?`${row.obtained_marks}/${row.max_score} (${row.percentage?.toFixed?.(1)||row.percentage}%)`:''}</td></tr>`).join('')||'<tr><td colspan="8">No matching submissions.</td></tr>'}</tbody></table>`}
        </div>`;
    }
    if (view === 'academy-exams') {
      const [examData,courseData,questionData]=await Promise.all([
        adminFetch('/api/admin/academy/exams'),adminFetch('/api/admin/academy/courses'),adminFetch('/api/admin/academy/questions')
      ]);
      $('#adminView').innerHTML=`
        <form id="academyExamCreate" class="admin-panel admin-form">
          <h2 class="full">Create examination (draft)</h2>
          <label>Course<select name="courseId" required>${courseData.courses.filter(course=>course.status!=='ARCHIVED').map(course=>`<option value="${course.id}">${escapeHtml(course.title)} · ${escapeHtml(course.status)}</option>`).join('')}</select></label>
          <label>Title<input name="title" maxlength="160" required></label>
          <label>Duration (minutes)<input name="durationMinutes" type="number" min="1" required></label>
          <label>Total marks<input name="totalMarks" type="number" min="0.01" step="0.01" required></label>
          <label>Passing percentage<input name="passingPercent" type="number" min="0" max="100" step="0.1" required></label>
          <label>Question count<input name="questionCount" type="number" min="1" max="200" required></label>
          <label>Attempts allowed<input name="attemptsAllowed" type="number" min="1" max="20" value="1" required></label>
          <label>Retake wait (minutes)<input name="retakeWaitMinutes" type="number" min="0" value="0" required></label>
          <label>Result visibility<select name="resultVisibility"><option value="AFTER_GRADING">After grading</option><option value="IMMEDIATE">Immediately after automatic grading</option><option value="MANUAL_RELEASE">Manual release</option></select></label>
          <label>Scheduled start<input name="scheduledStart" type="datetime-local"></label>
          <label>Scheduled end<input name="scheduledEnd" type="datetime-local"></label>
          <label class="full">Instructions<textarea name="instructions" rows="2"></textarea></label>
          <label class="full">Assigned student IDs (optional, comma separated)<input name="assignedStudentIds"></label>
          <p id="academyExamCreateMessage" class="full form-status" role="status"></p><button type="submit">Create draft</button>
        </form>
        <form id="academyExamConfig" class="admin-panel admin-form">
          <h2 class="full">Configure examination settings</h2>
          <label>Examination<select name="examId" id="academyExamSelect"><option value="">Select an examination</option>${examData.exams.map(exam=>`<option value="${exam.id}">${escapeHtml(exam.title)} — ${escapeHtml(exam.course_title)}</option>`).join('')}</select></label>
          <label>Title<input name="title" required></label><label>Duration (minutes)<input name="durationMinutes" type="number" min="1" required></label>
          <label>Total marks<input name="totalMarks" type="number" min="0.01" step="0.01" required></label><label>Passing percentage<input name="passingPercent" type="number" min="0" max="100" step="0.1" required></label>
          <label>Question count<input name="questionCount" type="number" min="1" max="200" required></label><label>Attempts allowed<input name="attemptsAllowed" type="number" min="1" max="20" required></label>
          <label>Retake wait (minutes)<input name="retakeWaitMinutes" type="number" min="0" required></label><label>Result visibility<select name="resultVisibility"><option value="AFTER_GRADING">After grading</option><option value="IMMEDIATE">Immediately after automatic grading</option><option value="MANUAL_RELEASE">Manual release</option></select></label>
          <label>Scheduled start<input name="scheduledStart" type="datetime-local"></label><label>Scheduled end<input name="scheduledEnd" type="datetime-local"></label>
          <label class="full">Instructions<textarea name="instructions" rows="2"></textarea></label>
          <label class="full">Assigned student IDs (comma separated)<input name="assignedStudentIds"></label>
          <p id="academyExamConfigMessage" class="full form-status" role="status"></p><button type="submit">Save settings and return to draft</button>
        </form>
        <form id="academyExamLinks" class="admin-panel">
          <h2>Link official questions</h2><p>Only active questions from the same course are selectable. The question marks must add up to the exam total before publishing.</p>
          <label>Examination<select name="examId" id="academyLinkExam"><option value="">Select an examination</option>${examData.exams.map(exam=>`<option value="${exam.id}">${escapeHtml(exam.title)} — ${escapeHtml(exam.course_title)}</option>`).join('')}</select></label>
          <div id="academyQuestionLinks" class="admin-table-wrap" style="margin-top:16px"></div>
          <p id="academyQuestionLinksMessage" class="form-status" role="status"></p><button type="submit">Save question links</button>
        </form>
        <div class="admin-panel admin-table-wrap"><h2>Examination configuration</h2><table class="admin-table"><thead><tr><th>Exam</th><th>Course</th><th>Question set</th><th>Duration / passing</th><th>Attempts</th><th>Status</th><th>Action</th></tr></thead><tbody>${examData.exams.map(exam=>`<tr><td>${escapeHtml(exam.exam_code)}<br>${escapeHtml(exam.title)}</td><td>${escapeHtml(exam.course_title)}</td><td>${exam.linked_question_count}/${exam.question_count}${exam.configuration_errors.length?`<br><small>${escapeHtml(exam.configuration_errors.join('; '))}</small>`:''}</td><td>${exam.duration_minutes} min · ${Number(exam.passing_score).toFixed(1)}%</td><td>${exam.attempt_count}/${exam.attempts_allowed}</td><td>${escapeHtml(exam.status)}</td><td><button class="action-button" data-exam-preview="${exam.id}">Preview</button> <button class="action-button" data-exam-status="${exam.id}" data-exam-action="${exam.status==='PUBLISHED'?'UNPUBLISH':'PUBLISH'}">${exam.status==='PUBLISHED'?'Unpublish':'Publish'}</button>${exam.result_visibility==='MANUAL_RELEASE'?` <button class="action-button" data-exam-release="${exam.id}">Release results</button>`:''}</td></tr>`).join('')||'<tr><td colspan="7">No examinations configured. Create an exam and link authorized course questions.</td></tr>'}</tbody></table></div>
        <section id="academyExamPreview" class="admin-panel" aria-live="polite"><p>Select Preview to inspect the configured question set before publication.</p></section>`;
      const parseIds=value=>String(value||'').split(',').map(item=>item.trim()).filter(Boolean).map(Number);
      $('#academyExamCreate').addEventListener('submit',async event=>{
        event.preventDefault();const form=event.currentTarget;const values=Object.fromEntries(new FormData(form));
        values.courseId=Number(values.courseId);values.durationMinutes=Number(values.durationMinutes);values.totalMarks=Number(values.totalMarks);
        values.passingMarks=values.totalMarks*Number(values.passingPercent)/100;values.questionCount=Number(values.questionCount);
        values.attemptsAllowed=Number(values.attemptsAllowed);values.retakeWaitMinutes=Number(values.retakeWaitMinutes);
        values.assignedStudentIds=parseIds(values.assignedStudentIds);
        ['scheduledStart','scheduledEnd'].forEach(field=>{if(values[field])values[field]=new Date(values[field]).toISOString();else values[field]=null;});
        try{await adminFetch('/api/admin/academy/exams',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(values)});await loadAdminView('academy-exams');}
        catch(error){$('#academyExamCreateMessage').textContent=error.message;}
      });
      const configForm=$('#academyExamConfig');
      const setDateValue=value=>value?new Date(value).toISOString().slice(0,16):'';
      const populateExamConfig=()=>{
        const exam=examData.exams.find(item=>item.id===Number(configForm.elements.examId.value));
        if(!exam)return;
        configForm.elements.title.value=exam.title;configForm.elements.durationMinutes.value=exam.duration_minutes;
        configForm.elements.totalMarks.value=exam.total_marks;configForm.elements.passingPercent.value=exam.passing_score;
        configForm.elements.questionCount.value=exam.question_count;configForm.elements.attemptsAllowed.value=exam.attempts_allowed;
        configForm.elements.retakeWaitMinutes.value=exam.retake_wait_minutes||0;
        configForm.elements.resultVisibility.value=exam.result_visibility;
        configForm.elements.scheduledStart.value=setDateValue(exam.scheduled_start);
        configForm.elements.scheduledEnd.value=setDateValue(exam.scheduled_end);
        configForm.elements.instructions.value=exam.instructions||'';
        let studentIds=[];try{studentIds=JSON.parse(exam.assigned_student_ids||'[]');}catch(error){$('#academyExamConfigMessage').textContent=`Student assignment data is invalid: ${error.message}`;}
        configForm.elements.assignedStudentIds.value=studentIds.join(', ');
      };
      configForm.elements.examId.addEventListener('change',populateExamConfig);
      configForm.addEventListener('submit',async event=>{
        event.preventDefault();const values=Object.fromEntries(new FormData(configForm));
        values.durationMinutes=Number(values.durationMinutes);values.totalMarks=Number(values.totalMarks);values.passingPercent=Number(values.passingPercent);
        values.questionCount=Number(values.questionCount);values.attemptsAllowed=Number(values.attemptsAllowed);values.retakeWaitMinutes=Number(values.retakeWaitMinutes);
        values.assignedStudentIds=parseIds(values.assignedStudentIds);
        ['scheduledStart','scheduledEnd'].forEach(field=>{if(values[field])values[field]=new Date(values[field]).toISOString();else values[field]=null;});
        try{await adminFetch(`/api/admin/academy/exams/${values.examId}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(values)});$('#academyExamConfigMessage').textContent='Settings saved. Link the question set and republish the examination.';await loadAdminView('academy-exams');}
        catch(error){$('#academyExamConfigMessage').textContent=error.message;}
      });
      const linksForm=$('#academyExamLinks');
      const renderQuestionLinks=()=>{
        const exam=examData.exams.find(item=>item.id===Number(linksForm.elements.examId.value));
        if(!exam){$('#academyQuestionLinks').innerHTML='<p>Select an examination to manage its question set.</p>';return;}
        const linked=new Map(exam.linked_questions.map(item=>[item.question_id,item.marks_override]));
        const available=questionData.questions.filter(question=>question.course_id===exam.course_id&&question.is_active);
        $('#academyQuestionLinks').innerHTML=available.length?`<table class="admin-table"><thead><tr><th>Use</th><th>Type</th><th>Prompt</th><th>Marks</th></tr></thead><tbody>${available.map(question=>`<tr><td><input type="checkbox" data-link-question="${question.id}" ${linked.has(question.id)?'checked':''}></td><td>${escapeHtml(question.question_type)}</td><td>${escapeHtml(question.prompt)}</td><td><input type="number" min="0.01" step="0.01" data-link-marks="${question.id}" value="${linked.get(question.id)??question.default_marks}"></td></tr>`).join('')}</tbody></table>`:'<p>No active questions exist for this course. Do not invent exam questions; an authorized course owner must add approved content in the Question Bank.</p>';
      };
      $('#academyLinkExam').addEventListener('change',renderQuestionLinks);
      linksForm.addEventListener('submit',async event=>{
        event.preventDefault();const examId=Number(linksForm.elements.examId.value);
        const questions=[...$('#academyQuestionLinks').querySelectorAll('[data-link-question]:checked')].map(control=>({questionId:Number(control.dataset.linkQuestion),marks:Number($(`[data-link-marks="${control.dataset.linkQuestion}"]`).value)}));
        try{await adminFetch(`/api/admin/academy/exams/${examId}/questions`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({questions})});$('#academyQuestionLinksMessage').textContent='Question links saved.';await loadAdminView('academy-exams');}
        catch(error){$('#academyQuestionLinksMessage').textContent=error.message;}
      });
      $$('[data-exam-status]').forEach(button=>button.addEventListener('click',async()=>{
        try{await adminFetch(`/api/admin/academy/exams/${button.dataset.examStatus}/status`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:button.dataset.examAction})});await loadAdminView('academy-exams');}
        catch(error){window.alert(error.message);}
      }));
      $$('[data-exam-preview]').forEach(button=>button.addEventListener('click',async()=>{
        try{
          const preview=await adminFetch(`/api/admin/academy/exams/${button.dataset.examPreview}/preview`);
          $('#academyExamPreview').innerHTML=`
            <h2>Preview: ${escapeHtml(preview.exam.title)}</h2>
            <p>${escapeHtml(preview.exam.courseTitle)} · ${preview.exam.durationMinutes} minutes · ${preview.exam.passingPercent}% to pass · ${preview.exam.attemptsAllowed} attempt(s)</p>
            ${preview.configurationErrors.length?`<p role="alert">Configuration issues: ${escapeHtml(preview.configurationErrors.join('; '))}</p>`:''}
            ${preview.questions.map((question,index)=>`<article class="admin-panel">
              <h3>Question ${index+1} · ${escapeHtml(question.type)} · ${question.marks} mark(s)</h3>
              <p>${escapeHtml(question.prompt)}</p>
              ${question.options.length?`<ul>${question.options.map(option=>`<li>${escapeHtml(option.option_text)}${option.is_correct?' — Correct answer':''}</li>`).join('')}</ul>`:''}
              ${question.answerKey!==null?`<p>Answer key: ${escapeHtml(Array.isArray(question.answerKey)?question.answerKey.join(', '):typeof question.answerKey==='object'?JSON.stringify(question.answerKey):question.answerKey)}</p>`:''}
            </article>`).join('')||'<p>No linked questions. Add approved course questions before publication.</p>'}`;
        }catch(error){$('#academyExamPreview').textContent=error.message;}
      }));
      $$('[data-exam-release]').forEach(button=>button.addEventListener('click',async()=>{
        try{await adminFetch(`/api/admin/academy/exams/${button.dataset.examRelease}/results/release`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});await loadAdminView('academy-exams');}
        catch(error){window.alert(error.message);}
      }));
      renderQuestionLinks();
    }
    if (view === 'academy-exam-results') {
      const [attemptData,enrollmentData,resultData]=await Promise.all([
        adminFetch('/api/admin/academy/exam-attempts'),
        adminFetch('/api/admin/academy/enrollments'),
        adminFetch('/api/admin/academy/enrollment-results')
      ]);
      const unfinalized=enrollmentData.enrollments.filter(enrollment=>['ACTIVE','COMPLETED'].includes(enrollment.status)&&enrollment.final_outcome===null);
      const manualTypes=['SHORT_ANSWER','LONG_ANSWER','MATCHING','IMAGE_BASED','CODE','PRACTICAL'];
      $('#adminView').innerHTML=`
        <form id="academyFinalResult" class="admin-panel admin-form">
          <h2 class="full">Calculate and finalize a course result</h2>
          <label>Student and course<select name="enrollmentId" required>${unfinalized.map(enrollment=>`<option value="${enrollment.id}">${escapeHtml(enrollment.full_name)} — ${escapeHtml(enrollment.course_title)} (${enrollment.completed_lessons??'lessons'} lessons)</option>`).join('')}</select></label>
          <p class="full">The server calculates the score from the latest graded exam attempt per exam and latest published grade per assignment, weighted by maximum marks. Administrators cannot enter or override the calculated score.</p>
          <p id="academyFinalResultMessage" class="full form-status" role="status"></p><button type="submit" ${unfinalized.length?'':'disabled'}>Finalize result</button>
        </form>
        <section class="admin-panel">
          <h2>Exam attempt history and grading</h2>
          ${attemptData.attempts.map(attempt=>`
            <article class="admin-panel">
              <h3>${escapeHtml(attempt.exam_title)} · ${escapeHtml(attempt.student_name)}</h3>
              <p>${escapeHtml(attempt.course_title)} · Attempt ${attempt.attempt_number} · ${escapeHtml(attempt.status)} · ${attempt.score??'Pending'}/${attempt.max_score}</p>
              <form class="academyManualGrade" data-grade-attempt="${attempt.id}">
                ${attempt.answers.map(answer=>`
                  <div class="admin-panel">
                    <strong>${escapeHtml(answer.question_type)} · ${answer.max_marks} marks</strong>
                    <p>${escapeHtml(answer.prompt)}</p>
                    <p>Student response: ${escapeHtml(answer.answer===null?'Unanswered':typeof answer.answer==='string'?answer.answer:JSON.stringify(answer.answer))}</p>
                    ${attempt.status==='SUBMITTED'&&manualTypes.includes(answer.question_type)?`
                      <div data-manual-question="${answer.question_id}">
                        <label>Awarded marks <input data-grade-question="${answer.question_id}" type="number" min="0" max="${answer.max_marks}" step="0.01" value="${answer.awarded_marks??0}" required></label>
                        <label>Feedback <textarea data-grade-feedback="${answer.question_id}" rows="2">${escapeHtml(answer.feedback||'')}</textarea></label>
                      </div>`:
                      `<p>${answer.awarded_marks===null||answer.awarded_marks===undefined?'Not graded':`${answer.awarded_marks}/${answer.max_marks}`}${answer.is_auto_graded?' · Automatically graded':''}</p>`}
                  </div>`).join('')}
                ${attempt.status==='SUBMITTED'?'<button type="submit">Save marks and publish result</button>':''}
              </form>
            </article>`).join('')||'<p>No examination attempts have been submitted.</p>'}
        </section>
        <div class="admin-panel admin-table-wrap"><h2>Final course results</h2><table class="admin-table"><thead><tr><th>Student</th><th>Course</th><th>Score</th><th>Outcome</th><th>Finalized</th></tr></thead><tbody>${resultData.results.map(result=>`<tr><td>${escapeHtml(result.student_name)}<br><small>${escapeHtml(result.student_number)}</small></td><td>${escapeHtml(result.course_title)}</td><td>${result.score}%</td><td>${escapeHtml(result.outcome)}</td><td>${escapeHtml(result.finalized_at)}</td></tr>`).join('')||'<tr><td colspan="5">No final course results have been recorded.</td></tr>'}</tbody></table></div>`;
      $('#academyFinalResult').addEventListener('submit',async event=>{
        event.preventDefault();const values=Object.fromEntries(new FormData(event.currentTarget));
        try{
          const result=await adminFetch(`/api/admin/academy/enrollments/${values.enrollmentId}/result`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(values)});
          await loadAdminView('academy-exam-results');
          $('#academyFinalResultMessage').textContent=result.certificate?`Result finalized and certificate ${result.certificate.certificateCode} issued.`:`Final course result recorded: ${result.outcome} (${Number(result.score).toFixed(1)}%).`;
        }catch(error){$('#academyFinalResultMessage').textContent=error.message;}
      });
      $$('.academyManualGrade').forEach(form=>form.addEventListener('submit',async event=>{
        event.preventDefault();
        const answers=[...form.querySelectorAll('[data-grade-question]')].map(input=>({
          questionId:Number(input.dataset.gradeQuestion),marks:Number(input.value),
          feedback:form.querySelector(`[data-grade-feedback="${input.dataset.gradeQuestion}"]`)?.value||''
        }));
        try{await adminFetch(`/api/admin/academy/exam-attempts/${form.dataset.gradeAttempt}/grade`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({answers})});await loadAdminView('academy-exam-results');}
        catch(error){window.alert(error.message);}
      }));
    }
    if (view === 'academy-question-bank') {
      const [questionData,courseData]=await Promise.all([adminFetch('/api/admin/academy/questions'),adminFetch('/api/admin/academy/courses')]);
      $('#adminView').innerHTML=`
        <form id="academyQuestionForm" class="admin-panel admin-form">
          <h2 class="full">Create or edit approved course questions</h2>
          <label>Course<select name="courseId" required>${courseData.courses.map(course=>`<option value="${course.id}">${escapeHtml(course.title)}</option>`).join('')}</select></label>
          <label>Question type<select name="questionType"><option>MULTIPLE_CHOICE</option><option>TRUE_FALSE</option><option>FILL_BLANK</option><option>SHORT_ANSWER</option><option>LONG_ANSWER</option><option>MATCHING</option><option>IMAGE_BASED</option><option>CODE</option><option>PRACTICAL</option></select></label>
          <label>Marks<input name="marks" type="number" min="0.01" step="0.01" value="1" required></label>
          <label>Difficulty<select name="difficulty"><option>BEGINNER</option><option>INTERMEDIATE</option><option>ADVANCED</option></select></label>
          <label class="full">Prompt<textarea name="prompt" rows="3" maxlength="10000" required></textarea></label>
          <div id="academyQuestionOptions" class="full">
            <p>For multiple choice/true-false, enter at least two unique options and select exactly one correct answer.</p>
            ${[1,2,3,4].map(index=>`<div class="admin-form"><label>Option ${index}<input data-option-text="${index}"></label><label>Correct <input type="radio" name="correctOption" value="${index}"></label></div>`).join('')}
          </div>
          <label id="academyFillAnswer" class="full" hidden>Accepted fill-in answers (comma separated)<input name="answerKey"></label>
          <label><input name="isActive" type="checkbox" checked> Active in question bank</label>
          <p id="academyQuestionMessage" class="full form-status" role="status"></p><button type="submit">Save question</button><button type="reset" id="academyQuestionReset">Clear</button>
        </form>
        <div class="admin-panel admin-table-wrap"><table class="admin-table"><thead><tr><th>Course</th><th>Type</th><th>Question</th><th>Options</th><th>Marks</th><th>Status</th><th>Action</th></tr></thead><tbody>${questionData.questions.map(question=>`<tr><td>${escapeHtml(question.course_title)}</td><td>${escapeHtml(question.question_type)}</td><td>${escapeHtml(question.prompt)}</td><td>${question.option_count}</td><td>${question.default_marks}</td><td>${question.is_active?'Active':'Archived'}</td><td><button class="action-button" data-question-edit="${question.id}">Edit</button></td></tr>`).join('')||'<tr><td colspan="7">No questions configured. No official questions were generated by this repair.</td></tr>'}</tbody></table></div>`;
      const questionForm=$('#academyQuestionForm');
      const optionsPanel=$('#academyQuestionOptions');
      const answerPanel=$('#academyFillAnswer');
      const updateQuestionFields=()=>{
        const type=questionForm.elements.questionType.value;
        optionsPanel.hidden=!['MULTIPLE_CHOICE','TRUE_FALSE'].includes(type);
        answerPanel.hidden=type!=='FILL_BLANK';
      };
      questionForm.elements.questionType.addEventListener('change',updateQuestionFields);
      questionForm.addEventListener('reset',()=>{questionForm.dataset.questionId='';setTimeout(updateQuestionFields,0);$('#academyQuestionMessage').textContent='';});
      questionForm.addEventListener('submit',async event=>{
        event.preventDefault();const values=Object.fromEntries(new FormData(questionForm));
        values.courseId=Number(values.courseId);values.marks=Number(values.marks);values.isActive=questionForm.elements.isActive.checked;
        values.options=['MULTIPLE_CHOICE','TRUE_FALSE'].includes(values.questionType)
          ?[1,2,3,4].map(index=>({text:$(`[data-option-text="${index}"]`).value.trim(),isCorrect:questionForm.querySelector(`input[name="correctOption"]:checked`)?.value===String(index)})).filter(option=>option.text)
          :[];
        values.answerKey=values.questionType==='FILL_BLANK'?String(values.answerKey||'').split(',').map(item=>item.trim()).filter(Boolean):null;
        const questionId=questionForm.dataset.questionId;
        try{
          await adminFetch(questionId?`/api/admin/academy/questions/${questionId}`:'/api/admin/academy/questions',{
            method:questionId?'PUT':'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(values)
          });
          await loadAdminView('academy-question-bank');
        }catch(error){$('#academyQuestionMessage').textContent=error.message;}
      });
      $$('[data-question-edit]').forEach(button=>button.addEventListener('click',()=>{
        const question=questionData.questions.find(item=>item.id===Number(button.dataset.questionEdit));
        if(!question)return;
        questionForm.dataset.questionId=question.id;
        questionForm.elements.courseId.value=question.course_id;
        questionForm.elements.questionType.value=question.question_type;
        questionForm.elements.marks.value=question.default_marks;
        questionForm.elements.difficulty.value=question.difficulty;
        questionForm.elements.prompt.value=question.prompt;
        questionForm.elements.isActive.checked=Boolean(question.is_active);
        let answers=null;try{answers=JSON.parse(question.answer_key_json||'null');}catch(error){$('#academyQuestionMessage').textContent=`Stored answer configuration is invalid: ${error.message}`;}
        questionForm.elements.answerKey.value=Array.isArray(answers)?answers.join(', '):answers||'';
        questionForm.querySelectorAll('input[name="correctOption"]').forEach(radio=>{radio.checked=false;});
        questionForm.querySelectorAll('[data-option-text]').forEach((input,index)=>{
          const option=question.options[index];
          input.value=option?.option_text||'';
          if(option?.is_correct)questionForm.querySelector(`input[name="correctOption"][value="${index+1}"]`).checked=true;
        });
        updateQuestionFields();
        $('#academyQuestionMessage').textContent='Editing question. Questions with student attempts are locked.';
        questionForm.scrollIntoView({behavior:'smooth',block:'start'});
      }));
      updateQuestionFields();
    }
    if (view === 'academy-instructors') {
      const [data,courses]=await Promise.all([adminFetch('/api/admin/academy/instructors'),adminFetch('/api/admin/academy/courses')]);
      $('#adminView').innerHTML=`
        <form id="academyInstructorCreate" class="admin-panel admin-form">
          <h2 class="full">Create an instructor account</h2>
          <label>Full name<input name="fullName" required></label><label>Email<input name="email" type="email" required></label>
          <label>Specialization<input name="specialization"></label><label>Temporary password (14+ characters)<input name="password" type="password" minlength="14" required></label>
          <p id="academyInstructorCreateMessage" class="full form-status" role="status"></p><button type="submit">Create instructor</button>
        </form>
        <form id="academyInstructorAssign" class="admin-panel admin-form">
          <h2 class="full">Assign instructor to a course</h2>
          <label>Instructor<select name="instructorId" required>${data.instructors.map(instructor=>`<option value="${instructor.id}">${escapeHtml(instructor.full_name||instructor.administrator_name)}</option>`).join('')}</select></label>
          <label>Course<select name="courseId" required>${courses.courses.map(course=>`<option value="${course.id}">${escapeHtml(course.title)}</option>`).join('')}</select></label>
          <p id="academyInstructorAssignMessage" class="full form-status" role="status"></p><button type="submit">Assign course</button>
        </form>
        <div class="admin-panel admin-table-wrap"><table class="admin-table"><thead><tr><th>Instructor</th><th>Email</th><th>Specialization</th><th>Assigned courses</th><th>Status</th></tr></thead><tbody>${data.instructors.map(instructor=>`<tr><td>${escapeHtml(instructor.full_name||instructor.administrator_name)}<br><small>${escapeHtml(instructor.instructor_code||'-')}</small></td><td>${escapeHtml(instructor.administrator_email||instructor.email||'-')}</td><td>${escapeHtml(instructor.specialization||'-')}</td><td>${instructor.courses.map(course=>`${escapeHtml(course.title)} <button class="action-button" data-instructor-unassign="${instructor.id}" data-course-unassign="${course.id}">Remove</button>`).join('<br>')||'Unassigned'}</td><td>${instructor.is_active?'Active':'Suspended'}</td></tr>`).join('')||'<tr><td colspan="5">No instructors configured.</td></tr>'}</tbody></table></div>`;
      $('#academyInstructorCreate').addEventListener('submit',async event=>{
        event.preventDefault();const values=Object.fromEntries(new FormData(event.currentTarget));
        try{await adminFetch('/api/admin/academy/instructors',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(values)});await loadAdminView('academy-instructors');}
        catch(error){$('#academyInstructorCreateMessage').textContent=error.message;}
      });
      $('#academyInstructorAssign').addEventListener('submit',async event=>{
        event.preventDefault();const values=Object.fromEntries(new FormData(event.currentTarget));
        try{await adminFetch(`/api/admin/academy/instructors/${values.instructorId}/courses`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({courseId:Number(values.courseId)})});$('#academyInstructorAssignMessage').textContent='Instructor assigned.';await loadAdminView('academy-instructors');}
        catch(error){$('#academyInstructorAssignMessage').textContent=error.message;}
      });
      $$('[data-instructor-unassign]').forEach(button=>button.addEventListener('click',async()=>{
        if(!confirm('Remove this course assignment? Existing course data and student records remain unchanged.'))return;
        try{await adminFetch(`/api/admin/academy/instructors/${button.dataset.instructorUnassign}/courses/${button.dataset.courseUnassign}`,{method:'DELETE'});await loadAdminView('academy-instructors');}
        catch(error){window.alert(error.message);}
      }));
    }
    if (view === 'academy-attendance') {
      const [sessions,reports]=await Promise.all([
        adminFetch('/api/admin/academy/attendance/sessions'),
        adminFetch('/api/admin/academy/attendance/reports')
      ]);
      $('#adminView').innerHTML=`<div class="admin-panel admin-table-wrap"><h2>Attendance Sessions</h2><table class="admin-table"><thead><tr><th>Session</th><th>Course</th><th>Start</th><th>Recorded</th><th>Status</th></tr></thead><tbody>${sessions.sessions.map(session=>`<tr><td>${escapeHtml(session.title)}</td><td>${escapeHtml(session.course_title)}</td><td>${escapeHtml(session.starts_at)}</td><td>${session.recorded_count}</td><td>${escapeHtml(session.status)}</td></tr>`).join('')||'<tr><td colspan="5">No attendance sessions configured.</td></tr>'}</tbody></table><h2 style="margin-top:24px">Student Attendance</h2><table class="admin-table"><thead><tr><th>Student</th><th>Course</th><th>Present</th><th>Absent</th><th>Late</th><th>Percentage</th></tr></thead><tbody>${reports.attendance.map(row=>`<tr><td>${escapeHtml(row.full_name)}<br><small>${escapeHtml(row.student_number)}</small></td><td>${escapeHtml(row.course_title)}</td><td>${row.present_classes}</td><td>${row.absent_classes}</td><td>${row.late_classes}</td><td>${row.attendancePercent}%</td></tr>`).join('')||'<tr><td colspan="6">No attendance records.</td></tr>'}</tbody></table></div>`;
    }
    if (view === 'academy-certificates') {
      const courses=await adminFetch('/api/admin/academy/courses');
      $('#adminView').innerHTML=`
        <div class="admin-panel"><label>Course <select id="certificateCourse"><option value="">All courses</option>${courses.courses.map(course=>`<option value="${course.id}">${escapeHtml(course.title)}</option>`).join('')}</select></label><p id="certificateMessage" class="form-status" role="status"></p><div id="certificateEligibility" class="admin-table-wrap" style="margin-top:16px"></div></div>
        <section class="admin-panel">
          <h2>Academy programmes</h2>
          <p>Programme completion requires a current eligible individual certificate for every required course; optional courses do not block completion. No programme or student assignment is inferred automatically.</p>
          <div id="academyProgrammeManager"></div>
          <form id="academyProgrammeCreate" class="admin-form">
            <label>Programme name<input name="name" required minlength="3" maxlength="160"></label>
            <label>Description<textarea name="description" maxlength="4000"></textarea></label>
            <label>Required courses<select id="newProgrammeRequired" multiple size="5" required>${courses.courses.map(course=>`<option value="${course.id}">${escapeHtml(course.title)} (${escapeHtml(course.status)})</option>`).join('')}</select></label>
            <label>Optional courses<select id="newProgrammeOptional" multiple size="5">${courses.courses.map(course=>`<option value="${course.id}">${escapeHtml(course.title)} (${escapeHtml(course.status)})</option>`).join('')}</select></label>
            <button type="submit">Create programme</button>
          </form>
          <p id="academyProgrammeMessage" class="form-status" role="status"></p>
          <div class="admin-form">
            <label>Recalculate eligibility for
              <select id="certificateRecalculateStudent"><option value="">All students</option>${(await adminFetch('/api/admin/academy/programmes')).students.map(student=>`<option value="${student.id}">${escapeHtml(student.full_name)} · ${escapeHtml(student.recipient_id)}</option>`).join('')}</select>
            </label>
            <button type="button" id="certificateRecalculate">Recalculate certificates</button>
          </div>
        </section>
        <section class="admin-panel">
          <h2>Certificate issuance history</h2>
          <form id="certificateHistorySearch" class="admin-form">
            <label>Search by student, course or certificate ID<input id="certificateHistoryQuery" type="search" maxlength="120"></label>
            <label>Status<select id="certificateHistoryStatus"><option value="">All</option><option value="APPROVED">Approved</option><option value="REVOKED">Revoked</option><option value="REJECTED">Rejected</option><option value="PENDING">Pending</option></select></label>
            <button type="submit">Search</button>
          </form>
          <div id="certificateHistoryStatusMessage" class="form-status" role="status"></div>
          <div id="certificateHistory" class="admin-table-wrap"></div>
        </section>`;
      const renderProgrammes=async()=>{
        const data=await adminFetch('/api/admin/academy/programmes');
        const optionMarkup=(selectedIds)=>data.courses.map(course=>`<option value="${course.id}" ${selectedIds.includes(course.id)?'selected':''}>${escapeHtml(course.title)} (${escapeHtml(course.status)})</option>`).join('');
        $('#academyProgrammeManager').innerHTML=data.programmes.length?data.programmes.map(programme=>{
          const required=programme.courses.filter(course=>course.is_required).map(course=>course.course_id);
          const optional=programme.courses.filter(course=>!course.is_required).map(course=>course.course_id);
          return `<article class="admin-panel">
            <h3>${escapeHtml(programme.name)}</h3><p>${escapeHtml(programme.description||'No description')}</p>
            <p>Required: ${required.length} · Optional: ${optional.length} · Status: ${escapeHtml(programme.status)}</p>
            <label>Required courses<select id="programmeRequired${programme.id}" multiple size="5">${optionMarkup(required)}</select></label>
            <label>Optional courses<select id="programmeOptional${programme.id}" multiple size="5">${optionMarkup(optional)}</select></label>
            <button type="button" data-save-programme="${programme.id}">Save course requirements</button>
            <label>Assign student<select id="programmeStudent${programme.id}"><option value="">Choose student</option>${data.students.map(student=>`<option value="${student.id}">${escapeHtml(student.full_name)} · ${escapeHtml(student.recipient_id)}</option>`).join('')}</select></label>
            <button type="button" data-assign-programme="${programme.id}">Assign programme</button>
            <h4>Student progress</h4>
            <div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Student</th><th>Progress</th><th>Remaining courses</th><th>Final certificate</th></tr></thead><tbody>${programme.students.map(student=>`<tr><td>${escapeHtml(student.full_name)}<br><small>${escapeHtml(student.student_number)}</small></td><td>${student.progress.completedRequired}/${student.progress.totalRequired} · ${student.progress.progressPercent}%</td><td>${escapeHtml(student.progress.remainingCourses.map(course=>course.title).join(', ')||'None')}</td><td>${student.progress.certificate?`${escapeHtml(student.progress.certificate.certificate_code)} · ${escapeHtml(student.progress.certificate.status)}`:'Not issued'}</td></tr>`).join('')||'<tr><td colspan="4">No students assigned.</td></tr>'}</tbody></table></div>
          </article>`;
        }).join(''):'<p>No programmes configured. Create one after confirming the official required and optional courses.</p>';
        $$('[data-save-programme]').forEach(button=>button.addEventListener('click',async()=>{
          const id=button.dataset.saveProgramme;
          const values=selector=>Array.from(document.querySelector(selector).selectedOptions,option=>Number(option.value));
          try{
            await adminFetch(`/api/admin/academy/programmes/${id}/courses`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({requiredCourseIds:values(`#programmeRequired${id}`),optionalCourseIds:values(`#programmeOptional${id}`)})});
            $('#academyProgrammeMessage').textContent='Programme course requirements saved.';
            await renderProgrammes();
          }catch(error){$('#academyProgrammeMessage').textContent=error.message;}
        }));
        $$('[data-assign-programme]').forEach(button=>button.addEventListener('click',async()=>{
          const id=button.dataset.assignProgramme;
          const recipientId=Number($(`#programmeStudent${id}`).value);
          if(!recipientId){$('#academyProgrammeMessage').textContent='Choose a student before assigning a programme.';return;}
          try{
            await adminFetch(`/api/admin/academy/programmes/${id}/students`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({recipientId})});
            $('#academyProgrammeMessage').textContent='Student assigned to programme.';
            await renderProgrammes();
          }catch(error){$('#academyProgrammeMessage').textContent=error.message;}
        }));
      };
      $('#academyProgrammeCreate').addEventListener('submit',async event=>{
        event.preventDefault();
        const values=selector=>Array.from(document.querySelector(selector).selectedOptions,option=>Number(option.value));
        const form=event.currentTarget;
        try{
          await adminFetch('/api/admin/academy/programmes',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:form.elements.name.value,description:form.elements.description.value,requiredCourseIds:values('#newProgrammeRequired'),optionalCourseIds:values('#newProgrammeOptional')})});
          form.reset();
          $('#academyProgrammeMessage').textContent='Programme created with the configured course requirements.';
          await renderProgrammes();
        }catch(error){$('#academyProgrammeMessage').textContent=error.message;}
      });
      $('#certificateRecalculate').addEventListener('click',async()=>{
        const selected=$('#certificateRecalculateStudent').value;
        try{
          const result=await adminFetch('/api/admin/academy/certificates/recalculate',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(selected?{recipientId:Number(selected)}:{})});
          $('#academyProgrammeMessage').textContent=`Checked ${result.studentsChecked} student(s); issued ${result.individualCertificatesIssued} course and ${result.programmeCertificatesIssued} programme certificate(s).`;
          await Promise.all([renderProgrammes(),loadCertificateHistory(),loadEligibility()]);
        }catch(error){$('#academyProgrammeMessage').textContent=error.message;}
      });
      renderProgrammes().catch(error=>{$('#academyProgrammeMessage').textContent=error.message;});
      const loadEligibility=async()=>{
        const courseId=$('#certificateCourse').value;
        const data=await adminFetch(`/api/admin/academy/certificates/eligibility${courseId?'?courseId='+courseId:''}`);
        $('#certificateEligibility').innerHTML=`<table class="admin-table"><thead><tr><th>Student</th><th>Course</th><th>Progress</th><th>Attendance</th><th>Eligibility</th><th>Missing requirements</th><th>Certificate</th></tr></thead><tbody>${data.eligibility.map(row=>`<tr><td>${escapeHtml(row.full_name)}<br><small>${escapeHtml(row.student_number)}</small></td><td>${escapeHtml(row.course_title)}</td><td>${row.progressPercent}%</td><td>${row.attendancePercent}%</td><td>${row.eligible?'Eligible':'Not eligible'}</td><td>${escapeHtml(row.missing.join('; ')||'-')}</td><td>${row.hasCertificate?`Issued: ${escapeHtml(row.certificateCode)}`:row.eligible?`<button class="action-button" data-issue-certificate="${row.id}">Issue certificate</button>`:'-'}</td></tr>`).join('')||'<tr><td colspan="7">No eligible or enrolled records.</td></tr>'}</tbody></table>`;
        $$('[data-issue-certificate]').forEach(button=>button.addEventListener('click',async()=>{
          try{const issued=await adminFetch('/api/admin/academy/certificates/issue',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({enrollmentId:Number(button.dataset.issueCertificate)})});$('#certificateMessage').textContent=`Certificate ${issued.certificateCode} issued.`;await loadEligibility();}
          catch(error){$('#certificateMessage').textContent=error.message;}
        }));
      };
      const loadCertificateHistory=async()=>{
        const params=new URLSearchParams();
        if($('#certificateCourse').value)params.set('courseId',$('#certificateCourse').value);
        if($('#certificateHistoryQuery').value.trim())params.set('q',$('#certificateHistoryQuery').value.trim());
        if($('#certificateHistoryStatus').value)params.set('status',$('#certificateHistoryStatus').value);
        const data=await adminFetch(`/api/admin/academy/certificates?${params.toString()}`);
        $('#certificateHistoryStatusMessage').textContent=`${data.certificates.length} certificate record(s) found.`;
        $('#certificateHistory').innerHTML=`<table class="admin-table"><thead><tr><th>Certificate ID</th><th>Student</th><th>Type</th><th>Course / programme</th><th>Issued</th><th>Status</th><th>Issuance history</th><th>Actions</th></tr></thead><tbody>${data.certificates.map(certificate=>`<tr><td>${escapeHtml(certificate.certificate_code)}</td><td>${escapeHtml(certificate.full_name)}<br><small>${escapeHtml(certificate.student_number)}</small></td><td>${certificate.certificate_type==='PROGRAMME'?'Academy programme':'Individual course'}</td><td>${escapeHtml(certificate.certificate_type==='PROGRAMME'?certificate.programme_name:certificate.course_title)}</td><td>${escapeHtml(certificate.issued_at)}<br><small>${escapeHtml(certificate.issuer_name||'')}</small></td><td>${escapeHtml(certificate.status)}${certificate.is_current?' · Current':''}</td><td>${certificate.history.length?`<details><summary>${certificate.history.length} event(s)</summary>${certificate.history.map(item=>`<p>${escapeHtml(item.event_name)} · ${escapeHtml(item.created_at)} · ${escapeHtml(item.notes||'')}</p>`).join('')}</details>`:'-'}</td><td>${certificate.status==='APPROVED'&&certificate.is_current?`<a class="action-button" target="_blank" rel="noopener" href="/api/admin/academy/certificates/${certificate.id}/view">View</a> <a class="action-button" href="/api/admin/academy/certificates/${certificate.id}/download">Regenerate PDF</a> <a class="action-button" target="_blank" rel="noopener" href="/verify/${encodeURIComponent(certificate.public_document_id)}">Verify</a> <button class="action-button" data-certificate-revoke="${certificate.id}">Revoke</button>`:`<a class="action-button" target="_blank" rel="noopener" href="/verify/${encodeURIComponent(certificate.public_document_id)}">Verify status</a>`}</td></tr>`).join('')||'<tr><td colspan="8">No matching certificate records.</td></tr>'}</tbody></table>`;
        $$('[data-certificate-revoke]').forEach(button=>button.addEventListener('click',async()=>{
          const reason=window.prompt('Reason for revoking this certificate:');
          if(reason===null)return;
          try{
            await adminFetch(`/api/admin/academy/certificates/${button.dataset.certificateRevoke}/revoke`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({reason})});
            await Promise.all([loadCertificateHistory(),loadEligibility()]);
          }catch(error){$('#certificateHistoryStatusMessage').textContent=error.message;}
        }));
      };
      $('#certificateCourse').addEventListener('change',()=>Promise.all([loadEligibility(),loadCertificateHistory()]).catch(error=>{$('#certificateMessage').textContent=error.message;}));
      $('#certificateHistorySearch').addEventListener('submit',event=>{event.preventDefault();loadCertificateHistory().catch(error=>{$('#certificateHistoryStatusMessage').textContent=error.message;});});
      Promise.all([loadEligibility(),loadCertificateHistory()]).catch(error=>{$('#certificateMessage').textContent=error.message;});
    }
    if (view === 'academy-finance') {
      const data=await adminFetch('/api/admin/academy/finance/reports');
      $('#adminView').innerHTML=`<section class="metric-grid"><article><strong>PKR ${Number(data.statistics.totalRevenueMinor/100).toLocaleString()}</strong><span>Real successful revenue</span></article><article><strong>${data.statistics.pendingPayments}</strong><span>Pending payments</span></article><article><strong>${data.statistics.failedPayments}</strong><span>Failed payments</span></article><article><strong>PKR ${Number(data.statistics.refundsMinor/100).toLocaleString()}</strong><span>Refunded</span></article><article><strong>${data.statistics.totalOrders}</strong><span>Total orders</span></article><article><strong>${data.statistics.couponUsage}</strong><span>Coupon usage</span></article></section><div class="admin-panel"><p>Sandbox/test transactions are separate and are not included in real revenue totals.</p></div>`;
    }
    if (view === 'creative-operations') {
      const [overview,catalogue,reviews,promotions]=await Promise.all([
        adminFetch('/api/admin/creative/overview'),
        adminFetch('/api/admin/creative/catalogue'),
        adminFetch('/api/admin/creative/reviews'),
        adminFetch('/api/admin/creative/promotions')
      ]);
      const stats=overview.statistics;
      const serviceOptions=catalogue.services.map(service=>`<option value="${service.id}">${escapeHtml(service.name)}</option>`).join('');
      $('#adminView').innerHTML=`
        <section class="metric-grid">
          <article><strong>${stats.orders}</strong><span>Service orders</span></article>
          <article><strong>${stats.newOrders}</strong><span>New orders</span></article>
          <article><strong>${stats.activeProjects}</strong><span>Active projects</span></article>
          <article><strong>${stats.overdueProjects}</strong><span>Overdue projects</span></article>
          <article><strong>${stats.pendingQuotations}</strong><span>Pending quotations</span></article>
          <article><strong>${stats.pendingReviews}</strong><span>Reviews awaiting moderation</span></article>
          <article><strong>${stats.pendingDeliveries}</strong><span>Pending deliveries</span></article>
          <article><strong>${overview.satisfaction.review_count}</strong><span>Published reviews · avg ${Number(overview.satisfaction.average_rating).toFixed(1)} / 5</span></article>
        </section>
        <div class="admin-panel"><p>Live figures are scoped to your CRM permissions. Customer-facing pages show public services and consented, moderated reviews.</p><p><a href="/services" target="_blank" rel="noopener">Open service catalogue</a> · <a href="/portfolio" target="_blank" rel="noopener">Open portfolio</a></p></div>
        <div class="admin-panel admin-table-wrap"><h2>Service catalogue</h2><table class="admin-table"><thead><tr><th>Service</th><th>Category</th><th>Pricing</th><th>Public</th><th>Packages</th><th>Add-ons</th></tr></thead><tbody>${catalogue.services.map(service=>`<tr><td>${escapeHtml(service.name)}<br><small>${escapeHtml(service.slug)}</small></td><td>${escapeHtml(service.category_name)}</td><td>${escapeHtml(service.pricing_type)} · ${escapeHtml(service.currency)} ${(service.indicative_price_minor/100).toLocaleString()}</td><td>${service.is_public?'Yes':'No'}</td><td>${service.packages.length}</td><td>${service.addons.length}</td></tr>`).join('')||'<tr><td colspan="6">No services configured.</td></tr>'}</tbody></table></div>
        <div class="admin-panel"><h2>Manage services, packages and add-ons</h2>
          ${catalogue.services.map(service=>`<details class="admin-panel"><summary>${escapeHtml(service.name)} · ${escapeHtml(service.slug)}</summary>
            <form class="creativeServiceUpdate admin-form" data-service-id="${service.id}">
              <input type="hidden" name="categoryId" value="${service.category_id}">
              <label>Name<input name="name" value="${escapeHtml(service.name)}" maxlength="150" required></label><label>Slug<input name="slug" value="${escapeHtml(service.slug)}" maxlength="100" required></label>
              <label>Pricing type<select name="pricingType">${['STARTING_AT','FIXED','QUOTE_ONLY'].map(type=>`<option value="${type}" ${service.pricing_type===type?'selected':''}>${type}</option>`).join('')}</select></label>
              <label>Indicative price (minor)<input name="indicativePriceMinor" type="number" min="0" value="${service.indicative_price_minor}" required></label>
              <label>Currency<input name="currency" value="${escapeHtml(service.currency)}" maxlength="3" required></label><label>Estimated days<input name="estimatedDays" type="number" min="0" value="${service.estimated_days}" required></label>
              <label>Revision count<input name="revisionCount" type="number" min="0" value="${service.revision_count}" required></label>
              <label class="full">Description<textarea name="description" rows="2" maxlength="5000">${escapeHtml(service.description||'')}</textarea></label>
              <label><input name="isActive" type="checkbox" ${service.is_active?'checked':''}> Active</label><label><input name="isPublic" type="checkbox" ${service.is_public?'checked':''}> Public</label>
              <label><input name="isFeatured" type="checkbox" ${service.is_featured?'checked':''}> Featured</label><button type="submit">Save service</button>
            </form>
            <h4>Packages</h4>${service.packages.map(item=>`<form class="creativePackageUpdate admin-form" data-package-id="${item.id}">
              <label>Name<input name="name" value="${escapeHtml(item.name)}" maxlength="100" required></label><label>Price (minor)<input name="priceMinor" type="number" min="0" value="${item.price_minor}" required></label>
              <label>Currency<input name="currency" value="${escapeHtml(item.currency)}" maxlength="3" required></label><label>Delivery days<input name="deliveryDays" type="number" min="0" value="${item.delivery_days}" required></label>
              <label>Revisions<input name="revisionCount" type="number" min="0" value="${item.revision_count}" required></label><label>Support level<input name="supportLevel" value="${escapeHtml(item.support_level||'')}"></label>
              <label>Description<input name="description" value="${escapeHtml(item.description||'')}"></label><label>Sequence<input name="sortOrder" type="number" min="0" value="${item.sort_order}"></label>
              <label class="full">Features (one per line)<textarea name="features" rows="2">${escapeHtml((item.included_features||[]).join('\n'))}</textarea></label>
              <label><input name="isActive" type="checkbox" ${item.is_active?'checked':''}> Active</label><label><input name="isPublic" type="checkbox" ${item.is_public?'checked':''}> Public</label><button type="submit">Save package</button>
            </form>`).join('')||'<p>No packages configured.</p>'}
            <h4>Add-ons</h4>${service.addons.map(item=>`<form class="creativeAddonUpdate admin-form" data-addon-id="${item.id}">
              <label>Name<input name="name" value="${escapeHtml(item.name)}" maxlength="100" required></label><label>Price (minor)<input name="priceMinor" type="number" min="0" value="${item.price_minor}" required></label>
              <label>Currency<input name="currency" value="${escapeHtml(item.currency)}" maxlength="3" required></label><label>Description<input name="description" value="${escapeHtml(item.description||'')}"></label>
              <label><input name="isActive" type="checkbox" ${item.is_active?'checked':''}> Active</label><label><input name="isPublic" type="checkbox" ${item.is_public?'checked':''}> Public</label><button type="submit">Save add-on</button>
            </form>`).join('')||'<p>No add-ons configured.</p>'}
          </details>`).join('')||'<p>No services configured.</p>'}
        </div>
        <div class="admin-panel admin-form"><h2 class="full">Add configured package</h2>
          <label>Service<select id="creativePackageService" required>${serviceOptions}</select></label><label>Package name<input id="creativePackageName" maxlength="100" required></label>
          <label>Price (minor units)<input id="creativePackagePrice" type="number" min="0" step="1" required></label><label>Currency<input id="creativePackageCurrency" value="PKR" maxlength="3" required></label>
          <label>Delivery days<input id="creativePackageDays" type="number" min="0" step="1" value="7" required></label><label>Included revisions<input id="creativePackageRevisions" type="number" min="0" step="1" value="2" required></label>
          <label>Support level<input id="creativePackageSupport" maxlength="100"></label><label>Features (one per line)<textarea id="creativePackageFeatures" rows="3"></textarea></label>
          <label class="full">Description<input id="creativePackageDescription" maxlength="1000"></label><button id="creativePackageCreate" type="button">Create package</button>
        </div>
        <div class="admin-panel admin-form"><h2 class="full">Add optional service add-on</h2>
          <label>Service<select id="creativeAddonService" required>${serviceOptions}</select></label><label>Add-on name<input id="creativeAddonName" maxlength="100" required></label>
          <label>Price (minor units)<input id="creativeAddonPrice" type="number" min="0" step="1" required></label><label>Currency<input id="creativeAddonCurrency" value="PKR" maxlength="3" required></label>
          <label class="full">Description<input id="creativeAddonDescription" maxlength="1000"></label><button id="creativeAddonCreate" type="button">Create add-on</button>
        </div>
        <div class="admin-panel admin-form"><h2 class="full">Configure promotion</h2>
          <label>Code<input id="creativePromotionCode" maxlength="40" required></label><label>Service (optional)<select id="creativePromotionService"><option value="">All services</option>${serviceOptions}</select></label>
          <label>Discount type<select id="creativePromotionType"><option value="PERCENT">Percent</option><option value="FIXED">Fixed minor units</option></select></label><label>Value<input id="creativePromotionValue" type="number" min="1" required></label>
          <label>Minimum total (minor units)<input id="creativePromotionMinimum" type="number" min="0" value="0" required></label><label>Total usage limit<input id="creativePromotionLimit" type="number" min="1"></label>
          <label>Per-customer limit<input id="creativePromotionCustomerLimit" type="number" min="1" max="100" value="1" required></label><label>Starts at<input id="creativePromotionStart" type="datetime-local"></label>
          <label>Ends at<input id="creativePromotionEnd" type="datetime-local"></label><button id="creativePromotionCreate" type="button">Create active promotion</button>
        </div>
        <div class="admin-panel admin-form"><h2 class="full">Add delivery QA checklist item</h2>
          <label>Service<select id="creativeQaService"><option value="global">All services</option>${serviceOptions}</select></label><label>Checklist requirement<input id="creativeQaName" maxlength="200" required></label>
          <label>Sequence<input id="creativeQaSort" type="number" min="0" value="10"></label><button id="creativeQaCreate" type="button">Add checklist item</button>
        </div>
        <div class="admin-panel admin-table-wrap"><h2>Customer reviews · consent and moderation</h2><table class="admin-table"><thead><tr><th>Customer / order</th><th>Service</th><th>Rating / review</th><th>Consent</th><th>Status</th><th>Actions</th></tr></thead><tbody>${reviews.reviews.map(review=>`<tr><td>${escapeHtml(review.customer_name)}<br><small>${escapeHtml(review.order_number)}</small></td><td>${escapeHtml(review.service_name)}</td><td>${review.rating} / 5<br>${escapeHtml(review.comment||'')}</td><td>${review.publish_consent?'Granted':'Not granted'}</td><td>${escapeHtml(review.moderation_status)}</td><td>${review.moderation_status==='PENDING'?`<button class="action-button" data-creative-review="${review.id}" data-review-status="PUBLISHED" ${review.publish_consent?'':'disabled'}>Approve</button> <button class="action-button" data-creative-review="${review.id}" data-review-status="REJECTED">Reject</button>`:'—'}</td></tr>`).join('')||'<tr><td colspan="6">No submitted reviews.</td></tr>'}</tbody></table></div>
        <div class="admin-panel admin-table-wrap"><h2>Promotion history</h2><table class="admin-table"><thead><tr><th>Code</th><th>Service</th><th>Discount</th><th>Usage</th><th>Dates</th><th>Status</th><th>Action</th></tr></thead><tbody>${promotions.promotions.map(item=>`<tr><td>${escapeHtml(item.code)}</td><td>${escapeHtml(item.service_name||'All services')}</td><td>${escapeHtml(item.discount_type)} · ${item.discount_value}</td><td>${item.used_count}${item.usage_limit?` / ${item.usage_limit}`:' / unlimited'}</td><td>${escapeHtml(item.starts_at||'Any time')} – ${escapeHtml(item.ends_at||'No expiry')}</td><td>${escapeHtml(item.status)}</td><td><button type="button" class="action-button" data-creative-promotion="${item.id}" data-promotion-active="${item.status==='ACTIVE'?'0':'1'}" data-promotion-code="${escapeHtml(item.code)}" data-promotion-type="${escapeHtml(item.discount_type)}" data-promotion-value="${item.discount_value}" data-promotion-minimum="${item.minimum_amount_minor}" data-promotion-limit="${item.usage_limit||''}" data-promotion-customer-limit="${item.per_customer_limit}" data-promotion-start="${escapeHtml(item.starts_at||'')}" data-promotion-end="${escapeHtml(item.ends_at||'')}">${item.status==='ACTIVE'?'Disable':'Activate'}</button></td></tr>`).join('')||'<tr><td colspan="7">No promotions configured.</td></tr>'}</tbody></table></div>
        <form id="creativeReportFilters" class="admin-panel"><h2>Creative service reports</h2><label>From<input name="from" type="date"></label><label>To<input name="to" type="date"></label><p class="full">Exports use actual records and respect the current CRM assignment scope.</p><div class="full">${['orders','projects','reviews','revenue'].map(report=>`<button type="button" class="action-button" data-creative-report="${report}">${escapeHtml(report)} CSV</button> `).join('')}</div><p id="creativeAdminStatus" class="form-status full" role="status"></p></form>`;
      const sendCreativeForm=async(url,body,message)=>{
        const status=$('#creativeAdminStatus');status.textContent='';
        try{await adminFetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});await loadAdminView('creative-operations');$('#creativeAdminStatus').textContent=message;}
        catch(error){status.textContent=error.message;}
      };
      const saveCreativeEdit=async(url,body,message)=>{
        try{await adminFetch(url,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});await loadAdminView('creative-operations');$('#creativeAdminStatus').textContent=message;}
        catch(error){$('#creativeAdminStatus').textContent=error.message;}
      };
      $$('.creativeServiceUpdate').forEach(form=>form.addEventListener('submit',event=>{
        event.preventDefault();const values=Object.fromEntries(new FormData(form));
        values.categoryId=Number(values.categoryId);values.indicativePriceMinor=Number(values.indicativePriceMinor);
        values.estimatedDays=Number(values.estimatedDays);values.revisionCount=Number(values.revisionCount);
        values.isActive=form.elements.isActive.checked;values.isPublic=form.elements.isPublic.checked;values.isFeatured=form.elements.isFeatured.checked;
        saveCreativeEdit(`/api/admin/creative/services/${form.dataset.serviceId}`,values,'Service updated.');
      }));
      $$('.creativePackageUpdate').forEach(form=>form.addEventListener('submit',event=>{
        event.preventDefault();const values=Object.fromEntries(new FormData(form));
        values.priceMinor=Number(values.priceMinor);values.deliveryDays=Number(values.deliveryDays);values.revisionCount=Number(values.revisionCount);
        values.sortOrder=Number(values.sortOrder);values.features=values.features.split(/\r?\n/).map(value=>value.trim()).filter(Boolean);
        values.isActive=form.elements.isActive.checked;values.isPublic=form.elements.isPublic.checked;
        saveCreativeEdit(`/api/admin/creative/packages/${form.dataset.packageId}`,values,'Package updated.');
      }));
      $$('.creativeAddonUpdate').forEach(form=>form.addEventListener('submit',event=>{
        event.preventDefault();const values=Object.fromEntries(new FormData(form));values.priceMinor=Number(values.priceMinor);
        values.isActive=form.elements.isActive.checked;values.isPublic=form.elements.isPublic.checked;
        saveCreativeEdit(`/api/admin/creative/addons/${form.dataset.addonId}`,values,'Add-on updated.');
      }));
      $('#creativePackageCreate').addEventListener('click',()=>sendCreativeForm(`/api/admin/creative/services/${$('#creativePackageService').value}/packages`,{
        name:$('#creativePackageName').value,priceMinor:Number($('#creativePackagePrice').value),currency:$('#creativePackageCurrency').value.toUpperCase(),
        deliveryDays:Number($('#creativePackageDays').value),revisionCount:Number($('#creativePackageRevisions').value),
        supportLevel:$('#creativePackageSupport').value,description:$('#creativePackageDescription').value,
        features:$('#creativePackageFeatures').value.split(/\r?\n/).map(value=>value.trim()).filter(Boolean)
      },'Package created.'));
      $('#creativeAddonCreate').addEventListener('click',()=>sendCreativeForm(`/api/admin/creative/services/${$('#creativeAddonService').value}/addons`,{
        name:$('#creativeAddonName').value,priceMinor:Number($('#creativeAddonPrice').value),currency:$('#creativeAddonCurrency').value.toUpperCase(),
        description:$('#creativeAddonDescription').value
      },'Add-on created.'));
      $('#creativePromotionCreate').addEventListener('click',()=>sendCreativeForm('/api/admin/creative/promotions',{
        code:$('#creativePromotionCode').value,serviceId:$('#creativePromotionService').value||null,
        discountType:$('#creativePromotionType').value,discountValue:Number($('#creativePromotionValue').value),
        minimumAmountMinor:Number($('#creativePromotionMinimum').value),usageLimit:$('#creativePromotionLimit').value||null,
        perCustomerLimit:Number($('#creativePromotionCustomerLimit').value),
        startsAt:$('#creativePromotionStart').value?new Date($('#creativePromotionStart').value).toISOString():null,
        endsAt:$('#creativePromotionEnd').value?new Date($('#creativePromotionEnd').value).toISOString():null,isActive:true
      },'Promotion created.'));
      $('#creativeQaCreate').addEventListener('click',()=>sendCreativeForm(`/api/admin/creative/services/${$('#creativeQaService').value}/qa-checklists`,{
        name:$('#creativeQaName').value,isRequired:true,sortOrder:Number($('#creativeQaSort').value)
      },'QA checklist item created.'));
      $$('[data-creative-review]').forEach(button=>button.addEventListener('click',async()=>{
        const status=$('#creativeAdminStatus');status.textContent='';
        try{await adminFetch(`/api/admin/creative/reviews/${button.dataset.creativeReview}/moderate`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({status:button.dataset.reviewStatus})});await loadAdminView('creative-operations');}
        catch(error){status.textContent=error.message;}
      }));
      $$('[data-creative-promotion]').forEach(button=>button.addEventListener('click',async()=>{
        const status=$('#creativeAdminStatus');status.textContent='';
        const body={code:button.dataset.promotionCode,discountType:button.dataset.promotionType,
          discountValue:Number(button.dataset.promotionValue),minimumAmountMinor:Number(button.dataset.promotionMinimum),
          usageLimit:button.dataset.promotionLimit||null,perCustomerLimit:Number(button.dataset.promotionCustomerLimit),
          startsAt:button.dataset.promotionStart||null,endsAt:button.dataset.promotionEnd||null,
          isActive:button.dataset.promotionActive==='1'};
        try{await adminFetch(`/api/admin/creative/promotions/${button.dataset.creativePromotion}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});await loadAdminView('creative-operations');}
        catch(error){status.textContent=error.message;}
      }));
      $$('[data-creative-report]').forEach(button=>button.addEventListener('click',()=>{
        const values=new FormData($('#creativeReportFilters'));const params=new URLSearchParams({report:button.dataset.creativeReport});
        if(values.get('from'))params.set('from',values.get('from'));if(values.get('to'))params.set('to',values.get('to'));
        window.open(`/api/admin/creative/reports.csv?${params.toString()}`,'_blank','noopener');
      }));
    }
    if (view === 'crm-overview') {
      const data=await adminFetch('/api/admin/crm/overview');
      const s=data.statistics;
      $('#adminView').innerHTML=`<section class="metric-grid">
        <article><strong>${s.customers}</strong><span>Total customers</span></article>
        <article><strong>${s.activeCustomers}</strong><span>Active customers</span></article>
        <article><strong>${s.totalOrders}</strong><span>Total orders</span></article>
        <article><strong>${s.pendingOrders}</strong><span>Pending orders</span></article>
        <article><strong>${s.activeProjects}</strong><span>Active projects</span></article>
        <article><strong>${s.completedOrders}</strong><span>Completed orders</span></article>
        <article><strong>${s.pendingQuotations}</strong><span>Pending quotations</span></article>
        <article><strong>${s.approvedQuotations}</strong><span>Approved quotations</span></article>
        <article><strong>PKR ${(s.totalOrderValueMinor/100).toLocaleString()}</strong><span>Approved order value</span></article>
      </section>`;
    }
    if (view === 'crm-customers') {
      const data=await adminFetch('/api/admin/crm/customers');
      $('#adminView').innerHTML=`<div class="admin-panel admin-table-wrap"><table class="admin-table"><thead><tr><th>Customer</th><th>Email</th><th>Phone</th><th>Type</th><th>Orders</th><th>Status</th></tr></thead><tbody>${data.customers.map(customer=>`<tr><td>${escapeHtml(customer.full_name)}<br><small>${escapeHtml(customer.recipient_id)}</small></td><td>${escapeHtml(customer.email||'-')}</td><td>${escapeHtml(customer.phone||'-')}</td><td>${escapeHtml(customer.account_type||'INDIVIDUAL')}</td><td>${customer.total_orders}</td><td>${escapeHtml(customer.account_status||'ACTIVE')}</td></tr>`).join('')||'<tr><td colspan="6">No customers registered.</td></tr>'}</tbody></table></div>`;
    }
    if (view === 'crm-catalogue') {
      const data=await adminFetch('/api/admin/crm/catalogue');
      $('#adminView').innerHTML=`<div class="admin-panel admin-form"><h2>Create category</h2><label>Name<input id="crmCategoryName"></label><label>Description<input id="crmCategoryDescription"></label><button id="crmCreateCategory" type="button">Create category</button><h2>Create service</h2><label>Category<select id="crmServiceCategory">${data.categories.map(category=>`<option value="${category.id}">${escapeHtml(category.name)}</option>`).join('')}</select></label><label>Name<input id="crmServiceName"></label><label>Description<input id="crmServiceDescription"></label><label>Indicative price minor<input id="crmServicePrice" type="number" min="0"></label><label>Delivery days<input id="crmServiceDays" type="number" min="0"></label><button id="crmCreateService" type="button">Create service</button></div><div class="admin-panel admin-table-wrap"><h2>Service Catalogue</h2><table class="admin-table"><thead><tr><th>Category</th><th>Service</th><th>Indicative price</th><th>Delivery</th><th>Status</th></tr></thead><tbody>${data.services.map(service=>`<tr><td>${escapeHtml(service.category_name)}</td><td>${escapeHtml(service.name)}</td><td>PKR ${(service.indicative_price_minor/100).toLocaleString()}</td><td>${service.estimated_days} days</td><td>${service.is_active?'Enabled':'Disabled'}</td></tr>`).join('')||'<tr><td colspan="5">No services configured.</td></tr>'}</tbody></table></div>`;
      $('#crmCreateCategory').addEventListener('click',async()=>{await adminFetch('/api/admin/crm/categories',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:$('#crmCategoryName').value,description:$('#crmCategoryDescription').value})});loadAdminView('crm-catalogue');});
      $('#crmCreateService').addEventListener('click',async()=>{await adminFetch('/api/admin/crm/services',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({categoryId:Number($('#crmServiceCategory').value),name:$('#crmServiceName').value,description:$('#crmServiceDescription').value,indicativePriceMinor:Number($('#crmServicePrice').value||0),estimatedDays:Number($('#crmServiceDays').value||0)})});loadAdminView('crm-catalogue');});
    }
    if (view === 'crm-orders') {
      const [data,users]=await Promise.all([adminFetch('/api/admin/crm/orders'),adminFetch('/api/admin/users')]);
      $('#adminView').innerHTML=`<div class="admin-panel admin-table-wrap"><table class="admin-table"><thead><tr><th>Order</th><th>Customer</th><th>Service</th><th>Status</th><th>Created</th><th>Actions</th></tr></thead><tbody>${data.orders.map(order=>`<tr><td>${escapeHtml(order.order_number)}<br><small>${escapeHtml(order.project_title)}</small></td><td>${escapeHtml(order.full_name)}<br><small>${escapeHtml(order.recipient_id)}</small></td><td>${escapeHtml(order.service_name||order.category_name||'-')}</td><td>${escapeHtml(order.status)}</td><td>${escapeHtml(order.created_at)}</td><td><select data-order-user="${order.id}">${users.users.map(user=>`<option value="${user.id}">${escapeHtml(user.full_name)}</option>`).join('')}</select> <button class="action-button" data-order-assign="${order.id}">Assign</button> <button class="action-button" data-order-project="${order.id}">Create project</button></td></tr>`).join('')||'<tr><td colspan="6">No customer orders.</td></tr>'}</tbody></table></div>`;
      $$('[data-order-assign]').forEach(button=>button.addEventListener('click',async()=>{const select=$(`[data-order-user="${button.dataset.orderAssign}"]`);if(!select?.value)return;await adminFetch(`/api/admin/crm/orders/${button.dataset.orderAssign}/assign`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({administratorId:Number(select.value)})});loadAdminView('crm-orders');}));
      $$('[data-order-project]').forEach(button=>button.addEventListener('click',async()=>{try{await adminFetch(`/api/admin/crm/orders/${button.dataset.orderProject}/project`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});loadAdminView('crm-projects');}catch(error){alert(error.message)}}));
    }
    if (view === 'crm-quotations') {
      const [data,orders]=await Promise.all([adminFetch('/api/admin/crm/quotations'),adminFetch('/api/admin/crm/orders')]);
      $('#adminView').innerHTML=`<form id="crmQuotationForm" class="admin-panel admin-form"><h2 id="crmQuotationFormTitle">Create quotation</h2>
        <label>Order<select name="orderId" required>${orders.orders.map(order=>`<option value="${order.id}">${escapeHtml(order.order_number)} · ${escapeHtml(order.full_name)} · ${escapeHtml(order.project_title)}</option>`).join('')}</select></label>
        <label>Estimated delivery days<input name="estimatedDeliveryDays" type="number" min="1"></label>
        <label>Expiry date<input name="expiryDate" type="date"></label>
        <label>Discount (minor units)<input name="discountMinor" type="number" min="0" value="0"></label>
        <label>Tax (minor units)<input name="taxMinor" type="number" min="0" value="0"></label>
        <label class="full">Terms<textarea name="terms" rows="2"></textarea></label>
        <div class="full"><h3>Quotation items</h3><div id="crmQuotationItems"></div><button id="crmAddQuotationItem" type="button">Add item</button></div>
        <p id="crmQuotationTotal" class="full" aria-live="polite"></p><p id="crmQuotationStatus" class="full form-status" role="status"></p>
        <button id="crmQuotationSave" class="primary" type="submit">Save draft</button><button type="button" id="crmQuotationCancelEdit" hidden>Cancel edit</button>
      </form><div class="admin-panel admin-table-wrap"><h2>Quotation history</h2><table class="admin-table"><thead><tr><th>Quotation</th><th>Order</th><th>Customer</th><th>Total</th><th>Status</th><th>Expiry</th><th>Actions</th></tr></thead><tbody>${data.quotations.map(q=>`<tr><td>${escapeHtml(q.quotation_number)}</td><td>${escapeHtml(q.order_number)}<br><small>${escapeHtml(q.project_title)}</small></td><td>${escapeHtml(q.full_name)}</td><td>PKR ${(q.total_minor/100).toLocaleString()}</td><td>${escapeHtml(q.status)}</td><td>${escapeHtml(q.expiry_date||'-')}</td><td>${['DRAFT','PUBLISHED'].includes(q.status)?`<button class="action-button" data-quotation-edit="${q.id}">Edit</button>`:''}${q.status==='DRAFT'?` <button class="action-button" data-quotation-publish="${q.id}">Publish</button>`:''} <a class="action-button" href="/api/admin/crm/quotations/${q.id}/pdf" download="${escapeHtml(q.quotation_number)}.pdf">Download PDF</a> <a class="action-button" target="_blank" href="/api/admin/crm/quotations/${q.id}/pdf">Print / view PDF</a> <button class="action-button" data-quotation-history="${q.id}">History</button></td></tr>`).join('')||'<tr><td colspan="7">No quotations.</td></tr>'}</tbody></table><div id="quotationHistory" class="admin-panel"></div></div>`;
      const quotationForm=$('#crmQuotationForm');
      let editingQuotationId=null;
      const itemMarkup=(item={})=>`<div class="admin-form crm-quotation-item"><label>Description<input data-item-description required maxlength="250" value="${escapeHtml(item.description||'')}"></label><label>Quantity<input data-item-quantity type="number" min="0.01" step="0.01" value="${Number(item.quantity)||1}" required></label><label>Unit price (minor)<input data-item-price type="number" min="0" step="1" value="${Number(item.unit_price_minor??item.unitPriceMinor)||0}" required></label><button type="button" data-remove-quotation-item>Remove</button></div>`;
      const updateQuotationTotal=()=>{const items=$$('.crm-quotation-item');const subtotal=items.reduce((sum,row)=>sum+(Number(row.querySelector('[data-item-quantity]').value)||0)*(Number(row.querySelector('[data-item-price]').value)||0),0);const discount=Number(quotationForm.elements.discountMinor.value)||0;const tax=Number(quotationForm.elements.taxMinor.value)||0;$('#crmQuotationTotal').textContent=`Estimated total: PKR ${((subtotal-discount+tax)/100).toLocaleString()}`;};
      const addQuotationItem=item=>{$('#crmQuotationItems').insertAdjacentHTML('beforeend',itemMarkup(item));const row=$('#crmQuotationItems').lastElementChild;row.querySelectorAll('input').forEach(input=>input.addEventListener('input',updateQuotationTotal));row.querySelector('[data-remove-quotation-item]').addEventListener('click',()=>{if($$('.crm-quotation-item').length>1)row.remove();updateQuotationTotal();});updateQuotationTotal();};
      const resetQuotationForm=()=>{editingQuotationId=null;quotationForm.reset();quotationForm.elements.orderId.disabled=false;$('#crmQuotationFormTitle').textContent='Create quotation';$('#crmQuotationSave').textContent='Save draft';$('#crmQuotationCancelEdit').hidden=true;$('#crmQuotationItems').innerHTML='';addQuotationItem();};
      addQuotationItem();
      $('#crmAddQuotationItem').addEventListener('click',()=>addQuotationItem());
      quotationForm.elements.discountMinor.addEventListener('input',updateQuotationTotal);
      quotationForm.elements.taxMinor.addEventListener('input',updateQuotationTotal);
      $('#crmQuotationCancelEdit').addEventListener('click',resetQuotationForm);
      quotationForm.addEventListener('submit',async event=>{
        event.preventDefault();
        const status=$('#crmQuotationStatus');status.textContent='';
        const items=$$('.crm-quotation-item').map(row=>({description:row.querySelector('[data-item-description]').value.trim(),quantity:Number(row.querySelector('[data-item-quantity]').value),unitPriceMinor:Number(row.querySelector('[data-item-price]').value)}));
        if(items.some(item=>!item.description||!Number.isFinite(item.quantity)||item.quantity<=0||!Number.isSafeInteger(item.unitPriceMinor)||item.unitPriceMinor<0)){status.textContent='Enter a description, positive quantity and non-negative whole-number unit price for every item.';return;}
        const body={orderId:Number(quotationForm.elements.orderId.value),items,discountMinor:Number(quotationForm.elements.discountMinor.value||0),taxMinor:Number(quotationForm.elements.taxMinor.value||0),estimatedDeliveryDays:Number(quotationForm.elements.estimatedDeliveryDays.value)||null,expiryDate:quotationForm.elements.expiryDate.value||null,terms:quotationForm.elements.terms.value};
        try{await adminFetch(editingQuotationId?`/api/admin/crm/quotations/${editingQuotationId}`:'/api/admin/crm/quotations',{method:editingQuotationId?'PUT':'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});loadAdminView('crm-quotations');}
        catch(error){status.textContent=error.message;}
      });
      $$('[data-quotation-edit]').forEach(button=>button.addEventListener('click',async()=>{
        try{const detail=await adminFetch(`/api/admin/crm/quotations/${button.dataset.quotationEdit}`);const q=detail.quotation;editingQuotationId=q.id;quotationForm.elements.orderId.value=q.order_id;quotationForm.elements.orderId.disabled=true;quotationForm.elements.discountMinor.value=q.discount_minor;quotationForm.elements.taxMinor.value=q.tax_minor;quotationForm.elements.estimatedDeliveryDays.value=q.estimated_delivery_days||'';quotationForm.elements.expiryDate.value=q.expiry_date?q.expiry_date.slice(0,10):'';quotationForm.elements.terms.value=q.terms||'';$('#crmQuotationItems').innerHTML='';detail.items.forEach(addQuotationItem);$('#crmQuotationFormTitle').textContent=`Edit ${q.quotation_number}`;$('#crmQuotationSave').textContent='Save changes';$('#crmQuotationCancelEdit').hidden=false;quotationForm.scrollIntoView({behavior:'smooth'});}
        catch(error){window.alert(error.message);}
      }));
      $$('[data-quotation-publish]').forEach(button=>button.addEventListener('click',async()=>{try{await adminFetch(`/api/admin/crm/quotations/${button.dataset.quotationPublish}/publish`,{method:'POST'});loadAdminView('crm-quotations');}catch(error){window.alert(error.message);}}));
      $$('[data-quotation-history]').forEach(button=>button.addEventListener('click',async()=>{try{const history=await adminFetch(`/api/admin/crm/quotations/${button.dataset.quotationHistory}/history`);$('#quotationHistory').innerHTML=`<h3>Quotation history</h3><ul>${history.history.map(item=>`<li>${escapeHtml(item.previous_status||'-')} → ${escapeHtml(item.new_status)} · ${escapeHtml(item.actor_name||'Customer')} · ${escapeHtml(item.comment||'-')} · ${escapeHtml(item.created_at)}</li>`).join('')||'<li>No history.</li>'}</ul>`;}catch(error){window.alert(error.message);}}));
    }
    if (view === 'crm-projects') {
      const [data,users]=await Promise.all([adminFetch('/api/admin/crm/orders'),adminFetch('/api/admin/users')]);
      $('#adminView').innerHTML=`<div class="admin-panel admin-table-wrap"><table class="admin-table"><thead><tr><th>Order</th><th>Customer</th><th>Project</th><th>Status</th><th>Action</th></tr></thead><tbody>${data.orders.map(order=>`<tr><td>${escapeHtml(order.order_number)}</td><td>${escapeHtml(order.full_name)}</td><td>${escapeHtml(order.project_title)}</td><td>${escapeHtml(order.status)}</td><td>${order.project_status?`<button class="action-button" data-crm-project="${order.id}">Manage project</button>`:`<button class="action-button" data-create-crm-project="${order.id}">Create project</button>`}</td></tr>`).join('')||'<tr><td colspan="5">No orders.</td></tr>'}</tbody></table><div id="crmProjectDetail" class="admin-panel"></div></div>`;
      const renderProject=async orderId=>{
        const detail=await adminFetch(`/api/admin/crm/orders/${orderId}/project`);
        if(!detail.project){$('#crmProjectDetail').innerHTML='<p>No project exists for this order.</p>';return;}
        const project=detail.project;
        const staffOptions=users.users.filter(user=>user.administrator_id).map(user=>`<option value="${user.administrator_id}">${escapeHtml(user.full_name)}</option>`).join('');
        $('#crmProjectDetail').innerHTML=`<h2>${escapeHtml(project.project_number)} · ${escapeHtml(project.title)}</h2><p>Status ${escapeHtml(project.status)} · ${project.progress_percent}%</p>
          <form id="crmProjectEdit" class="admin-form"><label>Title<input name="title" value="${escapeHtml(project.title)}" required></label><label>Start date<input name="startDate" type="date" value="${escapeHtml(project.start_date||'')}"></label><label class="full">Description<textarea name="description">${escapeHtml(project.description||'')}</textarea></label><label>Expected delivery<input name="expectedDeliveryDate" type="date" value="${escapeHtml(project.expected_delivery_date||'')}"></label><button type="submit">Save project</button></form>
          <form id="crmProjectStatus" class="admin-form"><label>Status<select name="status">${['PLANNED','IN_PROGRESS','QUALITY_REVIEW','REVISION_REQUESTED','COMPLETED','DELIVERED','CLOSED','CANCELLED'].map(status=>`<option ${project.status===status?'selected':''}>${status}</option>`).join('')}</select></label><label>Progress %<input name="progressPercent" type="number" min="0" max="100" step="1" value="${project.progress_percent}"></label><label class="full">Update note<input name="comment"></label><button type="submit">Update status and progress</button></form>
          <h3>Staff assignment</h3><form id="crmProjectAssign"><select name="administratorId" required>${staffOptions}</select><input name="comment" placeholder="Assignment note"><button type="submit">Assign / reassign staff</button></form><ul>${detail.assignments.map(a=>`<li>${escapeHtml(a.full_name)} · ${escapeHtml(a.role_name)} · ${escapeHtml(a.work_status)}</li>`).join('')||'<li>No staff assigned.</li>'}</ul><h4>Assignment history</h4><ul>${detail.assignmentHistory.map(a=>`<li>${escapeHtml(a.previous_name||'Unassigned')} → ${escapeHtml(a.new_name)} by ${escapeHtml(a.actor_name||'Admin')} · ${escapeHtml(a.comment||'')} · ${escapeHtml(a.created_at)}</li>`).join('')||'<li>No assignment history.</li>'}</ul>
          <h3>Milestones</h3><form id="crmMilestoneCreate" class="admin-form"><label>Title<input name="title" required></label><label>Due date<input name="dueDate" type="date"></label><label>Sequence<input name="sortOrder" type="number" min="0" value="${detail.milestones.length*10}"></label><button type="submit">Add milestone</button></form>${detail.milestones.map(m=>`<form class="crm-milestone-edit admin-form" data-milestone-id="${m.id}"><label>Milestone<input name="title" value="${escapeHtml(m.title)}" required></label><label>Due date<input name="dueDate" type="date" value="${escapeHtml(m.due_date||'')}"></label><label>Status<select name="status">${['PENDING','IN_PROGRESS','COMPLETED','CANCELLED'].map(status=>`<option ${m.status===status?'selected':''}>${status}</option>`).join('')}</select></label><label>Sequence<input name="sortOrder" type="number" min="0" value="${m.sort_order}"></label><button type="submit">Save milestone</button></form>`).join('')||'<p>No milestones yet.</p>'}
          <h3>Tasks</h3><form id="crmTaskCreate" class="admin-form"><label>Title<input name="title" required></label><label>Milestone<select name="milestoneId"><option value="">No milestone</option>${detail.milestones.map(m=>`<option value="${m.id}">${escapeHtml(m.title)}</option>`).join('')}</select></label><label>Assign staff<select name="assignedTo"><option value="">Unassigned</option>${staffOptions}</select></label><label>Due date<input name="dueDate" type="date"></label><label class="full">Description<textarea name="description"></textarea></label><label>Sequence<input name="sortOrder" type="number" min="0" value="${detail.tasks.length*10}"></label><button type="submit">Add task</button></form>${detail.tasks.map(task=>`<form class="crm-task-edit admin-form" data-task-id="${task.id}"><label>Task<input name="title" value="${escapeHtml(task.title)}" required></label><label>Milestone<select name="milestoneId"><option value="">No milestone</option>${detail.milestones.map(m=>`<option value="${m.id}" ${task.milestone_id===m.id?'selected':''}>${escapeHtml(m.title)}</option>`).join('')}</select></label><label>Assignee<select name="assignedTo"><option value="">Unassigned</option>${users.users.filter(user=>user.administrator_id).map(user=>`<option value="${user.administrator_id}" ${task.assigned_to===user.administrator_id?'selected':''}>${escapeHtml(user.full_name)}</option>`).join('')}</select></label><label>Status<select name="status">${['TODO','IN_PROGRESS','BLOCKED','DONE','CANCELLED'].map(status=>`<option ${task.status===status?'selected':''}>${status}</option>`).join('')}</select></label><label>Due date<input name="dueDate" type="date" value="${escapeHtml(task.due_date||'')}"></label><label class="full">Description<textarea name="description">${escapeHtml(task.description||'')}</textarea></label><label>Sequence<input name="sortOrder" type="number" min="0" value="${task.sort_order}"></label><button type="submit">Save task</button></form>`).join('')||'<p>No tasks yet.</p>'}
          <h3>Deliveries and revisions</h3><form id="crmDeliveryForm" class="admin-form"><label>Title<input name="title" required></label><label>Description<input name="description"></label><label>File<input name="delivery" type="file" accept=".pdf,.png,.jpg,.jpeg,.zip,.doc,.docx" required></label><button type="submit">Submit delivery</button></form><ul>${detail.deliveries.map(delivery=>`<li>Version ${delivery.version_number}: ${escapeHtml(delivery.title)} · ${escapeHtml(delivery.status)} · ${escapeHtml(delivery.submitted_at)} <a href="/api/admin/crm/deliveries/${delivery.id}/file">Download</a> ${escapeHtml(delivery.rejection_reason||'')}<ol>${delivery.history.map(item=>`<li>${escapeHtml(item.previous_status||'-')} → ${escapeHtml(item.new_status)} · ${escapeHtml(item.actor_type)} ${escapeHtml(item.actor_name)} · ${escapeHtml(item.created_at)} · ${escapeHtml(item.comment||'')}</li>`).join('')}</ol></li>`).join('')||'<li>No deliveries yet.</li>'}</ul>
          <h3>Project history</h3><ol>${detail.history.map(item=>`<li>${escapeHtml(item.previous_status||'-')} → ${escapeHtml(item.new_status)} · ${escapeHtml(item.actor_name||'Customer')} · ${item.progress_percent??0}% · ${escapeHtml(item.comment||'')} · ${escapeHtml(item.created_at)}</li>`).join('')||'<li>No project history.</li>'}</ol><p id="crmProjectStatusMessage" class="form-status" role="status"></p>`;
        const creative=await adminFetch(`/api/admin/creative/projects/${project.id}/workspace`);
        const creativePanel=document.createElement('section');
        creativePanel.className='admin-panel';
        creativePanel.innerHTML=`
          <h3>Creative delivery versions, assets and QA</h3>
          <p>Customer-facing completion is gated by required QA checklist items. Private assets are only available through authorized download routes.</p>
          <form id="creativeVersionCreate" class="admin-form"><label>Version title<input name="title" maxlength="150"></label><label>Internal note<input name="internalNote" maxlength="5000"></label><button type="submit">Create draft version</button></form>
          <h4>Quality checklist</h4>
          <ul>${creative.checklists.map(item=>`<li>${escapeHtml(item.name)}${item.is_required?' · required':' · optional'} · ${escapeHtml(item.review_status||'PENDING')}${item.review_id?`<form class="creativeQaReview" data-review-id="${item.review_id}"><input name="notes" maxlength="5000" placeholder="Reviewer notes" required><button name="status" value="PASS" type="submit">Pass</button><button name="status" value="FAIL" type="submit">Fail</button></form>`:' · Will be created on version submission'}</li>`).join('')||'<li>No QA checklist items configured.</li>'}</ul>
          <h4>Tracked versions</h4>
          ${creative.versions.map(version=>`<article class="admin-panel"><strong>Version ${version.version_number}: ${escapeHtml(version.title)}</strong><p>Staff: ${escapeHtml(version.staff_status)} · Customer: ${escapeHtml(version.customer_status)}</p><p>${escapeHtml(version.internal_note||'')}</p>
            <ul>${version.assets.map(asset=>`<li>${escapeHtml(asset.asset_type)} · ${escapeHtml(asset.title||asset.original_filename||'Asset')} · ${escapeHtml(asset.original_filename||'')} · <a href="/api/admin/creative/assets/${asset.id}/file">Download</a></li>`).join('')||'<li>No assets.</li>'}</ul>
            ${version.staff_status==='DRAFT'?`<form class="creativeAssetUpload" data-version-id="${version.id}"><label>Asset type<select name="assetType"><option>DRAFT</option><option>PREVIEW</option><option>FINAL</option><option>SOURCE</option></select></label><label>Title<input name="title" maxlength="150"></label><label>Files<input type="file" name="files" multiple accept=".pdf,.png,.jpg,.jpeg,.doc,.docx,.zip" required></label><button type="submit">Upload private assets</button></form><button type="button" class="action-button" data-creative-submit-version="${version.id}">Submit version for customer review</button>`:''}
            <ol>${version.history.map(item=>`<li>${escapeHtml(item.previous_staff_status||'-')} → ${escapeHtml(item.new_staff_status)} / ${escapeHtml(item.previous_customer_status||'-')} → ${escapeHtml(item.new_customer_status)} · ${escapeHtml(item.comment||'')} · ${escapeHtml(item.created_at)}</li>`).join('')}</ol>
          </article>`).join('')||'<p>No tracked versions yet.</p>'}
          <h4>Customer-visible progress updates</h4>
          <form id="creativeProjectUpdate" class="admin-form"><label>Visibility<select name="visibility"><option value="CUSTOMER">Customer visible</option><option value="INTERNAL">Internal only</option></select></label><label class="full">Update<textarea name="message" rows="3" maxlength="5000" required></textarea></label><button type="submit">Post project update</button></form>
          <ul>${creative.updates.map(item=>`<li>${escapeHtml(item.visibility)} · ${escapeHtml(item.message)} · ${escapeHtml(item.created_at)}</li>`).join('')||'<li>No project updates.</li>'}</ul>
          <h4>Revision requests</h4><ol>${creative.revisions.map(item=>`<li>${escapeHtml(item.status)} · ${escapeHtml(item.description)} · ${escapeHtml(item.requested_at)}${item.resolved_at?` · resolved ${escapeHtml(item.resolved_at)}`:''}</li>`).join('')||'<li>No revision requests.</li>'}</ol>`;
        $('#crmProjectDetail').append(creativePanel);
        const refreshCreativeProject=async()=>{try{await renderProject(orderId);}catch(error){$('#crmProjectStatusMessage').textContent=error.message;}};
        $('#creativeVersionCreate').addEventListener('submit',async event=>{
          event.preventDefault();const values=Object.fromEntries(new FormData(event.currentTarget));
          try{await adminFetch(`/api/admin/creative/projects/${project.id}/versions`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(values)});await refreshCreativeProject();}
          catch(error){$('#crmProjectStatusMessage').textContent=error.message;}
        });
        $$('.creativeAssetUpload').forEach(form=>form.addEventListener('submit',async event=>{
          event.preventDefault();const values=new FormData(form);
          try{await adminFetch(`/api/admin/creative/versions/${form.dataset.versionId}/assets`,{method:'POST',body:values});await refreshCreativeProject();}
          catch(error){$('#crmProjectStatusMessage').textContent=error.message;}
        }));
        $$('[data-creative-submit-version]').forEach(button=>button.addEventListener('click',async()=>{
          try{await adminFetch(`/api/admin/creative/versions/${button.dataset.creativeSubmitVersion}/submit`,{method:'POST'});await refreshCreativeProject();}
          catch(error){$('#crmProjectStatusMessage').textContent=error.message;}
        }));
        $$('.creativeQaReview').forEach(form=>form.addEventListener('submit',async event=>{
          event.preventDefault();const values=Object.fromEntries(new FormData(form));values.status=event.submitter.value;
          try{await adminFetch(`/api/admin/creative/qa-reviews/${form.dataset.reviewId}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(values)});await refreshCreativeProject();}
          catch(error){$('#crmProjectStatusMessage').textContent=error.message;}
        }));
        $('#creativeProjectUpdate').addEventListener('submit',async event=>{
          event.preventDefault();const values=Object.fromEntries(new FormData(event.currentTarget));
          try{await adminFetch(`/api/admin/creative/projects/${project.id}/updates`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(values)});await refreshCreativeProject();}
          catch(error){$('#crmProjectStatusMessage').textContent=error.message;}
        });
        $('#crmProjectEdit').addEventListener('submit',async event=>{event.preventDefault();const form=Object.fromEntries(new FormData(event.currentTarget));try{await adminFetch(`/api/admin/crm/projects/${project.id}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(form)});await renderProject(orderId);}catch(error){$('#crmProjectStatusMessage').textContent=error.message;}});
        $('#crmProjectStatus').addEventListener('submit',async event=>{event.preventDefault();const form=Object.fromEntries(new FormData(event.currentTarget));form.progressPercent=Number(form.progressPercent);try{await adminFetch(`/api/admin/crm/projects/${project.id}/status`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(form)});await renderProject(orderId);}catch(error){$('#crmProjectStatusMessage').textContent=error.message;}});
        $('#crmProjectAssign').addEventListener('submit',async event=>{event.preventDefault();const form=Object.fromEntries(new FormData(event.currentTarget));try{await adminFetch(`/api/admin/crm/orders/${orderId}/assign`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(form)});await renderProject(orderId);}catch(error){$('#crmProjectStatusMessage').textContent=error.message;}});
        $('#crmMilestoneCreate').addEventListener('submit',async event=>{event.preventDefault();const form=Object.fromEntries(new FormData(event.currentTarget));form.sortOrder=Number(form.sortOrder);try{await adminFetch(`/api/admin/crm/projects/${project.id}/milestones`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(form)});await renderProject(orderId);}catch(error){$('#crmProjectStatusMessage').textContent=error.message;}});
        $$('.crm-milestone-edit').forEach(form=>form.addEventListener('submit',async event=>{event.preventDefault();const values=Object.fromEntries(new FormData(form));values.sortOrder=Number(values.sortOrder);try{await adminFetch(`/api/admin/crm/milestones/${form.dataset.milestoneId}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(values)});await renderProject(orderId);}catch(error){$('#crmProjectStatusMessage').textContent=error.message;}}));
        $('#crmTaskCreate').addEventListener('submit',async event=>{event.preventDefault();const form=Object.fromEntries(new FormData(event.currentTarget));form.sortOrder=Number(form.sortOrder);form.milestoneId=form.milestoneId?Number(form.milestoneId):null;form.assignedTo=form.assignedTo?Number(form.assignedTo):null;try{await adminFetch(`/api/admin/crm/projects/${project.id}/tasks`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(form)});await renderProject(orderId);}catch(error){$('#crmProjectStatusMessage').textContent=error.message;}});
        $$('.crm-task-edit').forEach(form=>form.addEventListener('submit',async event=>{event.preventDefault();const values=Object.fromEntries(new FormData(form));values.sortOrder=Number(values.sortOrder);values.milestoneId=values.milestoneId?Number(values.milestoneId):null;values.assignedTo=values.assignedTo?Number(values.assignedTo):null;try{await adminFetch(`/api/admin/crm/tasks/${form.dataset.taskId}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(values)});await renderProject(orderId);}catch(error){$('#crmProjectStatusMessage').textContent=error.message;}}));
        $('#crmDeliveryForm').addEventListener('submit',async event=>{event.preventDefault();const formData=new FormData(event.currentTarget);try{await adminFetch(`/api/admin/crm/projects/${project.id}/deliveries`,{method:'POST',body:formData});await renderProject(orderId);}catch(error){$('#crmProjectStatusMessage').textContent=error.message;}});
      };
      $$('[data-crm-project]').forEach(button=>button.addEventListener('click',async()=>{try{await renderProject(button.dataset.crmProject);}catch(error){window.alert(error.message);}}));
      $$('[data-create-crm-project]').forEach(button=>button.addEventListener('click',async()=>{try{await adminFetch(`/api/admin/crm/orders/${button.dataset.createCrmProject}/project`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});await loadAdminView('crm-projects');}catch(error){window.alert(error.message);}}));
    }
    if (view === 'crm-messages') {
      const data=await adminFetch('/api/admin/crm/messages');
      $('#adminView').innerHTML=`<div class="admin-panel admin-table-wrap"><table class="admin-table"><thead><tr><th>Conversation</th><th>Customer</th><th>Order</th><th>Messages</th><th>Created</th></tr></thead><tbody>${data.conversations.map(c=>`<tr><td>${escapeHtml(c.subject||'Conversation')}</td><td>${escapeHtml(c.full_name)}<br><small>${escapeHtml(c.recipient_id)}</small></td><td>${c.order_id||'-'}</td><td>${c.message_count}</td><td>${escapeHtml(c.created_at)}</td></tr>`).join('')||'<tr><td colspan="5">No conversations.</td></tr>'}</tbody></table></div>`;
    }
    if (view === 'crm-reports') {
      $('#adminView').innerHTML=`<form id="crmReportFilters" class="admin-panel"><label>From <input name="from" type="date"></label><label>To <input name="to" type="date"></label><button type="submit">Apply date range</button><p id="crmReportMessage" class="form-status" role="status"></p></form><div class="admin-panel"><h2>CSV reports</h2><button type="button" data-crm-csv="orders">Orders</button> <button type="button" data-crm-csv="projects">Projects</button> <button type="button" data-crm-csv="quotations">Quotations</button> <button type="button" data-crm-csv="workload">Staff workload</button></div><div id="crmReportData" class="admin-panel"></div>`;
      const reportFilters=$('#crmReportFilters');
      const loadReports=async()=>{
        const values=new FormData(reportFilters);
        const query=new URLSearchParams();
        if(values.get('from'))query.set('from',values.get('from'));
        if(values.get('to'))query.set('to',values.get('to'));
        const data=await adminFetch(`/api/admin/crm/reports${query.size?'?'+query.toString():''}`);
        $('#crmReportData').innerHTML=`<h2>Registrations</h2><ul>${data.registrations.map(row=>`<li>${escapeHtml(row.date)}: ${row.count}</li>`).join('')||'<li>No registrations in this range.</li>'}</ul><h2>Orders by status</h2><ul>${data.ordersByStatus.map(row=>`<li>${escapeHtml(row.status)}: ${row.count}</li>`).join('')||'<li>No orders in this range.</li>'}</ul><h2>Orders by service</h2><ul>${data.ordersByService.map(row=>`<li>${escapeHtml(row.name||'Unspecified')}: ${row.count}</li>`).join('')||'<li>No service data in this range.</li>'}</ul><h2>Quotation report</h2><ul>${data.quotations.map(row=>`<li>${escapeHtml(row.status)}: ${row.count} · PKR ${(row.total_minor/100).toLocaleString()}</li>`).join('')||'<li>No quotations in this range.</li>'}</ul><h2>Staff workload</h2><ul>${data.staffWorkload.map(row=>`<li>${escapeHtml(row.full_name)}: ${row.assigned_orders} assigned orders · ${row.open_tasks||0} open tasks</li>`).join('')||'<li>No assigned work in this range.</li>'}</ul>`;
      };
      reportFilters.addEventListener('submit',async event=>{event.preventDefault();try{$('#crmReportMessage').textContent='';await loadReports();}catch(error){$('#crmReportMessage').textContent=error.message;}});
      $$('[data-crm-csv]').forEach(button=>button.addEventListener('click',()=>{const values=new FormData(reportFilters);const query=new URLSearchParams({report:button.dataset.crmCsv});if(values.get('from'))query.set('from',values.get('from'));if(values.get('to'))query.set('to',values.get('to'));window.open(`/api/admin/crm/reports.csv?${query.toString()}`,'_blank');}));
      try{await loadReports();}catch(error){$('#crmReportMessage').textContent=error.message;}
    }
    if (view === 'organization-overview') {
      const data=await adminFetch('/api/admin/organization');
      const s=data.statistics;
      $('#adminView').innerHTML=`<section class="metric-grid">
        <article><strong>${s.departments}</strong><span>Total departments</span></article>
        <article><strong>${s.activeDepartments}</strong><span>Active departments</span></article>
        <article><strong>${s.employees}</strong><span>Total employees</span></article>
        <article><strong>${s.activeEmployees}</strong><span>Active staff</span></article>
        <article><strong>${s.managers}</strong><span>Department managers</span></article>
        <article><strong>${s.openTasks}</strong><span>Open tasks</span></article>
        <article><strong>${s.pendingApprovals}</strong><span>Pending approvals</span></article>
      </section><div class="admin-panel"><h2>Recent organizational activity</h2>${data.recentActivity.map(item=>`<p>${escapeHtml(item.action)} · ${escapeHtml(item.created_at)}</p>`).join('')||'<p>No organizational activity yet.</p>'}</div>`;
    }
    if (view === 'organization-departments') {
      const data=await adminFetch('/api/admin/organization/departments');
      $('#adminView').innerHTML=`<div class="admin-panel admin-table-wrap"><table class="admin-table"><thead><tr><th>Department</th><th>Code</th><th>Division</th><th>Head</th><th>Employees</th><th>Status</th></tr></thead><tbody>${data.departments.map(d=>`<tr><td>${escapeHtml(d.name)}</td><td>${escapeHtml(d.department_code||'-')}</td><td>${escapeHtml(d.division_name||'-')}</td><td>${escapeHtml(d.head_name||d.manager_name||'-')}</td><td>${d.employee_count}</td><td>${escapeHtml(d.status||'ACTIVE')}</td></tr>`).join('')||'<tr><td colspan="6">No departments configured.</td></tr>'}</tbody></table></div>`;
    }
    if (view === 'organization-positions') {
      const data=await adminFetch('/api/admin/organization/positions');
      $('#adminView').innerHTML=`<div class="admin-panel admin-table-wrap"><table class="admin-table"><thead><tr><th>Position</th><th>Department</th><th>Reports to</th><th>Status</th></tr></thead><tbody>${data.positions.map(p=>`<tr><td>${escapeHtml(p.title)}</td><td>${escapeHtml(p.department_name||'-')}</td><td>${escapeHtml(p.reporting_position||'-')}</td><td>${escapeHtml(p.status)}</td></tr>`).join('')||'<tr><td colspan="4">No positions configured.</td></tr>'}</tbody></table></div>`;
    }
    if (view === 'organization-staff') {
      const data=await adminFetch('/api/admin/organization/staff');
      $('#adminView').innerHTML=`<div class="admin-panel admin-table-wrap"><table class="admin-table"><thead><tr><th>Employee</th><th>Department</th><th>Position</th><th>Manager</th><th>Status</th></tr></thead><tbody>${data.staff.map(s=>`<tr><td>${escapeHtml(s.full_name)}<br><small>${escapeHtml(s.employee_id)}</small></td><td>${escapeHtml(s.department_name||'-')}</td><td>${escapeHtml(s.position_title||'-')}</td><td>${escapeHtml(s.manager_name||'-')}</td><td>${escapeHtml(s.employment_status)}</td></tr>`).join('')||'<tr><td colspan="5">No employee records.</td></tr>'}</tbody></table></div>`;
    }
    if (view === 'organization-tasks') {
      const [tasks,approvals,users]=await Promise.all([adminFetch('/api/admin/organization/tasks'),adminFetch('/api/organization/approvals'),adminFetch('/api/admin/users')]);
      $('#adminView').innerHTML=`<div class="admin-panel admin-table-wrap"><h2>Organizational Tasks</h2><table class="admin-table"><thead><tr><th>Task</th><th>Department</th><th>Assigned to</th><th>Priority</th><th>Status</th><th>Deadline</th></tr></thead><tbody>${tasks.tasks.map(t=>`<tr><td>${escapeHtml(t.title)}</td><td>${escapeHtml(t.department_name||'-')}</td><td>${escapeHtml(t.assigned_name||'-')}</td><td>${escapeHtml(t.priority)}</td><td>${escapeHtml(t.status)}</td><td>${escapeHtml(t.deadline||'-')}</td></tr>`).join('')||'<tr><td colspan="6">No tasks.</td></tr>'}</tbody></table><h2 style="margin-top:24px">Approval Requests</h2><table class="admin-table"><thead><tr><th>Request</th><th>Requester</th><th>Type</th><th>Status</th><th>Reviewer</th><th>Documents</th><th>Actions</th></tr></thead><tbody>${approvals.approvals.map(a=>`<tr><td>${escapeHtml(a.title)}</td><td>${escapeHtml(a.requester_name)}</td><td>${escapeHtml(a.request_type)}</td><td>${escapeHtml(a.status)}</td><td>${escapeHtml(a.reviewer_name||'-')}</td><td>${a.document_count||0} <button class="action-button" data-approval-history="${a.id}">History</button></td><td>${['PENDING','RESUBMITTED'].includes(a.status)?`<select data-approver-select="${a.id}"><option value="">Select approver</option>${users.users.map(user=>`<option value="${user.id}">${escapeHtml(user.full_name)} (#${user.id})</option>`).join('')}</select> <button class="action-button" data-approval-assign="${a.id}">Assign</button> <button class="action-button" data-approval="${a.id}" data-decision="APPROVED">Approve</button> <button class="action-button" data-approval="${a.id}" data-decision="REJECTED">Reject</button>`:'-'}</td></tr>`).join('')||'<tr><td colspan="7">No approval requests.</td></tr>'}</tbody></table><div id="approvalHistory" class="admin-panel"></div></div>`;
      $$('[data-approval-history]').forEach(button=>button.addEventListener('click',async()=>{const data=await adminFetch(`/api/admin/organization/approvals/${button.dataset.approvalHistory}/history`);$('#approvalHistory').innerHTML=`<h3>Approval history</h3><ul>${data.history.map(item=>`<li>${escapeHtml(item.previous_status||'-')} → ${escapeHtml(item.new_status)} · ${escapeHtml(item.actor_name||'System')} · ${escapeHtml(item.comment||'-')} · ${escapeHtml(item.created_at)}</li>`).join('')||'<li>No history.</li>'}</ul>`;}));
      $$('[data-approval-assign]').forEach(button=>button.addEventListener('click',async()=>{
        const select=$(`[data-approver-select="${button.dataset.approvalAssign}"]`);
        if(!select?.value){alert('Select an approver.');return;}
        await adminFetch(`/api/admin/organization/approvals/${button.dataset.approvalAssign}/assign`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({approverIdentityId:Number(select.value)})});
        loadAdminView('organization-tasks');
      }));
      $$('[data-approval]').forEach(button=>button.addEventListener('click',async()=>{
        const decision=button.dataset.decision;
        let comment='';
        if(decision==='REJECTED'){comment=prompt('Rejection reason');if(!comment)return;}
        await adminFetch(`/api/admin/organization/approvals/${button.dataset.approval}/decision`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({decision,comment})});
        loadAdminView('organization-tasks');
      }));
    }
    if (view === 'organization-documents') {
      const data=await adminFetch('/api/organization/documents');
      $('#adminView').innerHTML=`<div class="admin-panel admin-table-wrap"><table class="admin-table"><thead><tr><th>Document</th><th>Category</th><th>Approval</th><th>Filename</th><th>Date</th></tr></thead><tbody>${data.documents.map(d=>`<tr><td>${escapeHtml(d.title)}</td><td>${escapeHtml(d.category)}</td><td>${escapeHtml(d.approval_status)}</td><td>${escapeHtml(d.original_filename)}</td><td>${escapeHtml(d.created_at)}</td></tr>`).join('')||'<tr><td colspan="5">No internal documents.</td></tr>'}</tbody></table></div>`;
    }
    if (view === 'organization-meetings') {
      const data=await adminFetch('/api/organization/meetings');
      $('#adminView').innerHTML=`<div class="admin-panel admin-table-wrap"><table class="admin-table"><thead><tr><th>Meeting</th><th>Start</th><th>Location</th><th>Status</th></tr></thead><tbody>${data.meetings.map(m=>`<tr><td>${escapeHtml(m.title)}</td><td>${escapeHtml(m.starts_at)}</td><td>${escapeHtml(m.location||'-')}</td><td>${escapeHtml(m.status)}</td></tr>`).join('')||'<tr><td colspan="4">No meetings scheduled.</td></tr>'}</tbody></table></div>`;
    }
    if (view === 'finance-overview') {
      const data=await adminFetch('/api/admin/finance/overview');
      const s=data.statistics;
      $('#adminView').innerHTML=`<section class="metric-grid">
        <article><strong>PKR ${(s.totalRevenueMinor/100).toLocaleString()}</strong><span>Confirmed non-sandbox revenue</span></article>
        <article><strong>PKR ${(s.totalExpensesMinor/100).toLocaleString()}</strong><span>Paid expenses</span></article>
        <article><strong>PKR ${(s.netResultMinor/100).toLocaleString()}</strong><span>Net result after refunds</span></article>
        <article><strong>PKR ${(s.outstandingInvoicesMinor/100).toLocaleString()}</strong><span>Outstanding invoices</span></article>
        <article><strong>PKR ${(s.refundsMinor/100).toLocaleString()}</strong><span>Refunds from non-sandbox payments</span></article>
        <article><strong>${s.pendingPayments}</strong><span>Pending payments</span></article>
      </section><div class="admin-panel"><strong>Gateway readiness:</strong> JazzCash and Easypaisa are not enabled. Payments shown as manually recorded or sandbox are not proof of provider settlement.</div>`;
    }
    if (view === 'finance-accounts') {
      const data=await adminFetch('/api/admin/finance/accounts');
      $('#adminView').innerHTML=`<form id="financeAccountForm" class="admin-panel admin-form"><h2 class="full">Add chart-of-accounts entry</h2><label>Code<input name="code" maxlength="20" required></label><label>Name<input name="name" maxlength="120" required></label><label>Category<select name="category"><option>ASSET</option><option>LIABILITY</option><option>EQUITY</option><option>INCOME</option><option>EXPENSE</option></select></label><label>Normal balance<select name="normalBalance"><option>DEBIT</option><option>CREDIT</option></select></label><p id="financeAccountMessage" class="full form-status" role="status"></p><button type="submit">Add account</button></form><div class="admin-panel admin-table-wrap"><table class="admin-table"><thead><tr><th>Code</th><th>Account</th><th>Category</th><th>Normal balance</th><th>Currency</th><th>Status</th><th>Action</th></tr></thead><tbody>${data.accounts.map(a=>`<tr><td>${escapeHtml(a.code)}</td><td>${escapeHtml(a.name)}</td><td>${escapeHtml(a.category)}</td><td>${escapeHtml(a.normal_balance)}</td><td>${escapeHtml(a.currency)}</td><td>${a.is_active?'Active':'Inactive'}</td><td><button class="action-button" data-account-toggle="${a.id}" data-account-active="${a.is_active?0:1}" data-account-name="${escapeHtml(a.name)}">${a.is_active?'Deactivate':'Activate'}</button></td></tr>`).join('')||'<tr><td colspan="7">No accounts configured.</td></tr>'}</tbody></table></div>`;
      $('#financeAccountForm').addEventListener('submit',async event=>{event.preventDefault();const form=Object.fromEntries(new FormData(event.currentTarget));try{await adminFetch('/api/admin/finance/accounts',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(form)});loadAdminView('finance-accounts');}catch(error){$('#financeAccountMessage').textContent=error.message;}});
      $$('[data-account-toggle]').forEach(button=>button.addEventListener('click',async()=>{try{await adminFetch(`/api/admin/finance/accounts/${button.dataset.accountToggle}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:button.dataset.accountName,isActive:Number(button.dataset.accountActive)})});loadAdminView('finance-accounts');}catch(error){window.alert(error.message);}}));
    }
    if (view === 'finance-invoices') {
      const [data,quotations]=await Promise.all([adminFetch('/api/admin/finance/invoices'),adminFetch('/api/admin/finance/approved-quotations')]);
      $('#adminView').innerHTML=`<form id="financeQuotationInvoiceForm" class="admin-panel admin-form"><h2 class="full">Invoice an approved CRM quotation</h2><label class="full">Approved quotation<select name="quotationId" required>${quotations.quotations.map(q=>`<option value="${q.id}">${escapeHtml(q.quotation_number)} · ${escapeHtml(q.order_number)} · ${escapeHtml(q.customer_name)} · PKR ${(q.total_minor/100).toLocaleString()}</option>`).join('')}</select></label><label>Due date<input name="dueDate" type="date"></label><p class="full">Only customer-approved quotations without an existing invoice appear. Creating from a quotation saves a draft; Finance must review and issue it to post the journal.</p><p id="financeQuotationInvoiceMessage" class="full form-status" role="status"></p><button type="submit" ${quotations.quotations.length?'':'disabled'}>Create quotation invoice draft</button></form><form id="financeInvoiceForm" class="admin-panel admin-form"><h2 class="full">Create manual invoice</h2><label>Customer recipient ID<input name="recipientId" type="number" min="1" required></label><label>CRM order ID (optional)<input name="orderId" type="number" min="1"></label><label>Academy enrollment ID (optional)<input name="enrollmentId" type="number" min="1"></label><label>Description<input name="description" maxlength="250" required></label><label>Quantity<input name="quantity" type="number" min="0.01" step="0.01" value="1" required></label><label>Unit price (PKR minor units)<input name="unitPriceMinor" type="number" min="0" step="1" required></label><label>Discount (minor units)<input name="discountMinor" type="number" min="0" step="1" value="0"></label><label>Tax (minor units)<input name="taxMinor" type="number" min="0" step="1" value="0"></label><label>Invoice status<select name="status"><option>ISSUED</option><option>DRAFT</option></select></label><label>Due date<input name="dueDate" type="date"></label><p class="full">Issued invoices are posted to the ledger. PKR is currently the supported posted currency.</p><p id="financeInvoiceMessage" class="full form-status" role="status"></p><button type="submit">Create invoice</button></form><div class="admin-panel admin-table-wrap"><table class="admin-table"><thead><tr><th>Invoice</th><th>Customer</th><th>Total</th><th>Paid</th><th>Outstanding</th><th>Status</th><th>Actions</th></tr></thead><tbody>${data.invoices.map(i=>`<tr><td>${escapeHtml(i.invoice_number)}${i.crm_quotation_id?`<br><small>From quotation ${i.crm_quotation_id}</small>`:''}</td><td>${escapeHtml(i.full_name||'-')}</td><td>${escapeHtml(i.currency)} ${(i.total_minor/100).toLocaleString()}</td><td>${escapeHtml(i.currency)} ${(i.amount_paid_minor/100).toLocaleString()}</td><td>${escapeHtml(i.currency)} ${(i.outstanding_minor/100).toLocaleString()}</td><td>${escapeHtml(i.status)}</td><td><a class="action-button" href="/api/admin/finance/invoices/${i.id}/pdf">PDF / print</a> ${i.status==='DRAFT'?`<button class="action-button" data-invoice-issue="${i.id}">Issue</button>`:''}</td></tr>`).join('')||'<tr><td colspan="7">No invoices.</td></tr>'}</tbody></table></div>`;
      $('#financeQuotationInvoiceForm').addEventListener('submit',async event=>{event.preventDefault();const form=Object.fromEntries(new FormData(event.currentTarget));try{await adminFetch('/api/admin/finance/invoices',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({quotationId:Number(form.quotationId),status:'DRAFT',dueDate:form.dueDate||null})});loadAdminView('finance-invoices');}catch(error){$('#financeQuotationInvoiceMessage').textContent=error.message;}});
      $('#financeInvoiceForm').addEventListener('submit',async event=>{event.preventDefault();const form=Object.fromEntries(new FormData(event.currentTarget));const body={recipientId:Number(form.recipientId),orderId:form.orderId?Number(form.orderId):null,enrollmentId:form.enrollmentId?Number(form.enrollmentId):null,status:form.status,items:[{description:form.description,quantity:Number(form.quantity),unitPriceMinor:Number(form.unitPriceMinor),discountMinor:Number(form.discountMinor||0),taxMinor:Number(form.taxMinor||0)}],dueDate:form.dueDate||null};if(!Number.isSafeInteger(body.recipientId)||!Number.isSafeInteger(body.items[0].unitPriceMinor)){ $('#financeInvoiceMessage').textContent='Enter whole-number IDs and minor-unit prices.';return;}try{await adminFetch('/api/admin/finance/invoices',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});loadAdminView('finance-invoices');}catch(error){$('#financeInvoiceMessage').textContent=error.message;}});
      $$('[data-invoice-issue]').forEach(button=>button.addEventListener('click',async()=>{if(!window.confirm('Issue and post this draft invoice?'))return;try{await adminFetch(`/api/admin/finance/invoices/${button.dataset.invoiceIssue}/issue`,{method:'POST'});loadAdminView('finance-invoices');}catch(error){window.alert(error.message);}}));
    }
    if (view === 'finance-payments') {
      const [data,invoices]=await Promise.all([adminFetch('/api/admin/finance/payments'),adminFetch('/api/admin/finance/invoices')]);
      $('#adminView').innerHTML=`<form id="financePaymentForm" class="admin-panel admin-form"><h2 class="full">Record manual payment</h2><label>Customer recipient ID<input name="recipientId" type="number" min="1" required></label><label>Invoice ID (optional)<select name="invoiceId"><option value="">Customer advance / unallocated</option>${invoices.invoices.filter(i=>['ISSUED','PARTIALLY_PAID'].includes(i.status)).map(i=>`<option value="${i.id}">${escapeHtml(i.invoice_number)} · ${escapeHtml(i.full_name||'')} · due ${i.outstanding_minor}</option>`).join('')}</select></label><label>Amount (PKR minor units)<input name="amountMinor" type="number" min="1" step="1" required></label><label>Method<input name="paymentMethod" value="BANK_TRANSFER" required></label><label>Reference<input name="sourceReference" maxlength="150"></label><p class="full">Only record payments verified outside this portal. Do not mark a gateway payment successful from browser status alone.</p><p id="financePaymentMessage" class="full form-status" role="status"></p><button type="submit">Record as pending</button></form><div class="admin-panel admin-table-wrap"><table class="admin-table"><thead><tr><th>Transaction</th><th>Customer</th><th>Invoice</th><th>Amount</th><th>Method</th><th>Status</th><th>Mode</th><th>Action</th></tr></thead><tbody>${data.payments.map(p=>`<tr><td>${escapeHtml(p.transaction_id)}</td><td>${escapeHtml(p.full_name||'-')}</td><td>${p.invoice_id||'Advance'}</td><td>${escapeHtml(p.currency)} ${(p.amount_minor/100).toLocaleString()}</td><td>${escapeHtml(p.payment_method)}</td><td>${escapeHtml(p.status)}</td><td>${p.test_mode?'Sandbox/manual':'Recorded live/manual'}</td><td>${['INITIATED','PENDING','PROCESSING'].includes(p.status)?`<button class="action-button" data-payment-confirm="${p.id}">Confirm recorded payment</button>`:'-'}</td></tr>`).join('')||'<tr><td colspan="8">No payments.</td></tr>'}</tbody></table></div>`;
      $('#financePaymentForm').addEventListener('submit',async event=>{event.preventDefault();const form=Object.fromEntries(new FormData(event.currentTarget));const body={...form,recipientId:Number(form.recipientId),invoiceId:form.invoiceId?Number(form.invoiceId):null,amountMinor:Number(form.amountMinor),testMode:false};if(!Number.isSafeInteger(body.recipientId)||!Number.isSafeInteger(body.amountMinor)){ $('#financePaymentMessage').textContent='Use whole-number IDs and minor-unit amounts.';return;}try{await adminFetch('/api/admin/finance/payments',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});loadAdminView('finance-payments');}catch(error){$('#financePaymentMessage').textContent=error.message;}});
      $$('[data-payment-confirm]').forEach(button=>button.addEventListener('click',async()=>{if(!window.confirm('Confirm this payment only after verifying settlement outside the portal?'))return;try{await adminFetch(`/api/admin/finance/payments/${button.dataset.paymentConfirm}/confirm`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({})});loadAdminView('finance-payments');}catch(error){window.alert(error.message);}}));
    }
    if (view === 'finance-expenses') {
      const [data,departments]=await Promise.all([adminFetch('/api/admin/finance/expenses'),adminFetch('/api/admin/finance/departments')]);
      $('#adminView').innerHTML=`<form id="financeExpenseForm" class="admin-panel admin-form"><h2 class="full">Submit expense</h2><label>Department<select name="departmentId"><option value="">Company-wide</option>${departments.departments.map(d=>`<option value="${d.id}">${escapeHtml(d.name)}</option>`).join('')}</select></label><label>Category<input name="category" maxlength="100" required></label><label>Vendor<input name="vendor" maxlength="150"></label><label>Amount (PKR minor units)<input name="amountMinor" type="number" min="1" step="1" required></label><label>Expense date<input name="expenseDate" type="date" required></label><label>Notes<input name="notes" maxlength="1000"></label><p id="financeExpenseMessage" class="full form-status" role="status"></p><button type="submit">Submit for approval</button></form><div class="admin-panel admin-table-wrap"><table class="admin-table"><thead><tr><th>Expense</th><th>Department</th><th>Category</th><th>Vendor</th><th>Amount</th><th>Status</th><th>Date</th><th>Actions</th></tr></thead><tbody>${data.expenses.map(e=>`<tr><td>${escapeHtml(e.expense_number)}</td><td>${escapeHtml(e.department_name||'Company')}</td><td>${escapeHtml(e.category)}</td><td>${escapeHtml(e.vendor||'-')}</td><td>${escapeHtml(e.currency)} ${(e.amount_minor/100).toLocaleString()}</td><td>${escapeHtml(e.status)}</td><td>${escapeHtml(e.expense_date)}</td><td>${e.status==='PENDING'?`<button class="action-button" data-expense-decision="${e.id}" data-decision="APPROVED">Approve</button> <button class="action-button" data-expense-decision="${e.id}" data-decision="REJECTED">Reject</button>`:''}${e.status==='APPROVED'?`<button class="action-button" data-expense-pay="${e.id}">Record payment</button>`:''}</td></tr>`).join('')||'<tr><td colspan="8">No expenses.</td></tr>'}</tbody></table></div>`;
      $('#financeExpenseForm').elements.expenseDate.value=new Date().toISOString().slice(0,10);
      $('#financeExpenseForm').addEventListener('submit',async event=>{event.preventDefault();const form=Object.fromEntries(new FormData(event.currentTarget));const body={...form,departmentId:form.departmentId?Number(form.departmentId):null,amountMinor:Number(form.amountMinor)};try{await adminFetch('/api/admin/finance/expenses',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});loadAdminView('finance-expenses');}catch(error){$('#financeExpenseMessage').textContent=error.message;}});
      $$('[data-expense-decision]').forEach(button=>button.addEventListener('click',async()=>{let comment='';if(button.dataset.decision==='REJECTED'){comment=window.prompt('Reason for rejection');if(!comment)return;}try{await adminFetch(`/api/admin/finance/expenses/${button.dataset.expenseDecision}/decision`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({decision:button.dataset.decision,comment})});loadAdminView('finance-expenses');}catch(error){window.alert(error.message);}}));
      $$('[data-expense-pay]').forEach(button=>button.addEventListener('click',async()=>{const paymentReference=window.prompt('Verified bank / cash transaction reference');if(!paymentReference)return;try{await adminFetch(`/api/admin/finance/expenses/${button.dataset.expensePay}/pay`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({paymentReference})});loadAdminView('finance-expenses');}catch(error){window.alert(error.message);}}));
    }
    if (view === 'finance-budgets') {
      const [data,departments]=await Promise.all([adminFetch('/api/admin/finance/budgets'),adminFetch('/api/admin/finance/departments')]);
      $('#adminView').innerHTML=`<form id="financeBudgetForm" class="admin-panel admin-form"><h2 class="full">Create department budget</h2><label>Name<input name="name" maxlength="160" required></label><label>Department<select name="departmentId" required>${departments.departments.map(d=>`<option value="${d.id}">${escapeHtml(d.name)}</option>`).join('')}</select></label><label>Period type<select name="periodType"><option>MONTHLY</option><option>ANNUAL</option><option selected>CUSTOM</option></select></label><label>Starts<input name="startsAt" type="date" required></label><label>Ends<input name="endsAt" type="date" required></label><label>Total (PKR minor units)<input name="totalMinor" type="number" min="1" step="1" required></label><label>Allocation category<input name="category" maxlength="100" required></label><label>Category allocation (minor units)<input name="allocationMinor" type="number" min="0" step="1" required></label><p id="financeBudgetMessage" class="full form-status" role="status"></p><button type="submit">Save draft budget</button></form><div class="admin-panel admin-table-wrap"><table class="admin-table"><thead><tr><th>Budget</th><th>Department</th><th>Period</th><th>Planned</th><th>Paid / committed / pending</th><th>Remaining after commitments</th><th>Use %</th><th>Status</th><th>Actions</th></tr></thead><tbody>${data.budgets.map(b=>`<tr><td>${escapeHtml(b.name)}<br><small>${b.allocations.map(a=>`${escapeHtml(a.category)} ${a.amount_minor}`).join(' · ')}</small></td><td>${escapeHtml(b.department_name)}</td><td>${escapeHtml(b.starts_at)} – ${escapeHtml(b.ends_at)}</td><td>${escapeHtml(b.currency)} ${(b.total_minor/100).toLocaleString()}</td><td>${(b.actual_expense_minor/100).toLocaleString()} / ${(b.committed_expense_minor/100).toLocaleString()} / ${(b.pending_expense_minor/100).toLocaleString()}</td><td>${(b.remaining_minor/100).toLocaleString()}</td><td>${b.committed_utilization_percent}%${b.overspending?' · OVER':''}</td><td>${escapeHtml(b.status)}</td><td>${['DRAFT','AMENDED'].includes(b.status)?`<button class="action-button" data-budget-decision="${b.id}" data-decision="APPROVED">Approve</button> <button class="action-button" data-budget-decision="${b.id}" data-decision="REJECTED">Reject</button>`:''}${['DRAFT','APPROVED','REJECTED'].includes(b.status)?` <button class="action-button" data-budget-amend="${b.id}" data-budget-total="${b.total_minor}">Amend</button>`:''} <button class="action-button" data-budget-history="${b.id}">History</button></td></tr>`).join('')||'<tr><td colspan="9">No department budgets.</td></tr>'}</tbody></table><div id="financeBudgetHistory" class="admin-panel"></div></div>`;
      const budgetForm=$('#financeBudgetForm');const budgetPeriod=getUtcMonthRange();budgetForm.elements.startsAt.value=budgetPeriod.startsAt;budgetForm.elements.endsAt.value=budgetPeriod.endsAt;
      budgetForm.addEventListener('submit',async event=>{event.preventDefault();const form=Object.fromEntries(new FormData(event.currentTarget));const body={name:form.name,departmentId:Number(form.departmentId),periodType:form.periodType,startsAt:form.startsAt,endsAt:form.endsAt,totalMinor:Number(form.totalMinor),currency:'PKR',allocations:[{category:form.category,amountMinor:Number(form.allocationMinor)}]};try{await adminFetch('/api/admin/finance/budgets',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});loadAdminView('finance-budgets');}catch(error){$('#financeBudgetMessage').textContent=error.message;}});
      $$('[data-budget-decision]').forEach(button=>button.addEventListener('click',async()=>{let comment='';if(button.dataset.decision==='REJECTED'){comment=window.prompt('Reason for rejection');if(!comment)return;}try{await adminFetch(`/api/admin/finance/budgets/${button.dataset.budgetDecision}/decision`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({decision:button.dataset.decision,comment})});loadAdminView('finance-budgets');}catch(error){window.alert(error.message);}}));
      $$('[data-budget-amend]').forEach(button=>button.addEventListener('click',async()=>{const totalMinor=Number(window.prompt('New total in PKR minor units',button.dataset.budgetTotal));if(!Number.isSafeInteger(totalMinor)||totalMinor<0)return;const comment=window.prompt('Amendment reason');if(!comment)return;try{await adminFetch(`/api/admin/finance/budgets/${button.dataset.budgetAmend}/amend`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({totalMinor,comment})});loadAdminView('finance-budgets');}catch(error){window.alert(error.message);}}));
      $$('[data-budget-history]').forEach(button=>button.addEventListener('click',async()=>{try{const history=await adminFetch(`/api/admin/finance/budgets/${button.dataset.budgetHistory}/history`);$('#financeBudgetHistory').innerHTML=`<h3>Budget history</h3><ul>${history.history.map(h=>`<li>${escapeHtml(h.previous_status||'-')} → ${escapeHtml(h.new_status)} · ${escapeHtml(h.actor_name||'Admin')} · ${escapeHtml(h.comment||'')} · ${escapeHtml(h.created_at)}</li>`).join('')||'<li>No history.</li>'}</ul>`;}catch(error){window.alert(error.message);}}));
    }
    if (view === 'finance-refunds') {
      const [data,payments]=await Promise.all([adminFetch('/api/admin/finance/refunds'),adminFetch('/api/admin/finance/payments')]);
      $('#adminView').innerHTML=`<form id="financeRefundForm" class="admin-panel admin-form"><h2 class="full">Create refund request</h2><label>Confirmed payment<select name="paymentId" required><option value="">Select payment</option>${payments.payments.filter(p=>['SUCCESSFUL','PARTIALLY_REFUNDED'].includes(p.status)).map(p=>`<option value="${p.id}">${escapeHtml(p.transaction_id)} · ${escapeHtml(p.full_name||'')} · ${escapeHtml(p.currency)} ${(p.amount_minor-p.refunded_minor)/100}</option>`).join('')}</select></label><label>Amount (minor units)<input name="amountMinor" type="number" min="1" step="1" required></label><label class="full">Reason<textarea name="reason" minlength="5" maxlength="1000" required></textarea></label><label class="full">Evidence reference<input name="evidenceReference" maxlength="2000" placeholder="Internal case/reference only; do not enter credentials"></label><p id="financeRefundMessage" class="full form-status" role="status"></p><button type="submit">Submit for review</button></form><div class="admin-panel admin-table-wrap"><table class="admin-table"><thead><tr><th>Refund</th><th>Customer / payment</th><th>Amount</th><th>Reason / evidence</th><th>Status</th><th>Actions</th></tr></thead><tbody>${data.refunds.map(r=>`<tr><td>${escapeHtml(r.refund_number)}<br><small>${escapeHtml(r.created_at)}</small></td><td>${escapeHtml(r.customer_name||'-')}<br>${escapeHtml(r.transaction_id)}</td><td>${escapeHtml(r.currency)} ${(r.amount_minor/100).toLocaleString()}</td><td>${escapeHtml(r.reason||'-')}<br><small>${escapeHtml(r.evidence_reference||'')}</small></td><td>${escapeHtml(r.status)}</td><td>${r.status==='REQUESTED'?`<button class="action-button" data-refund-decision="${r.id}" data-decision="APPROVED">Approve</button> <button class="action-button" data-refund-decision="${r.id}" data-decision="REJECTED">Reject</button>`:''}${r.status==='APPROVED'?`<button class="action-button" data-refund-process="${r.id}">Record completed refund</button>`:''} <button class="action-button" data-refund-history="${r.id}">History</button></td></tr>`).join('')||'<tr><td colspan="6">No refund requests.</td></tr>'}</tbody></table><div id="financeRefundHistory" class="admin-panel"></div></div>`;
      const adminRefundEvidenceLabel=document.createElement('label');adminRefundEvidenceLabel.className='full';adminRefundEvidenceLabel.textContent='Supporting evidence (PDF, PNG or JPEG; max 10 MB)';
      const adminRefundEvidenceInput=document.createElement('input');adminRefundEvidenceInput.type='file';adminRefundEvidenceInput.name='evidence';adminRefundEvidenceInput.accept='.pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg';
      adminRefundEvidenceLabel.append(adminRefundEvidenceInput);
      const refundForm=$('#financeRefundForm');refundForm.insertBefore(adminRefundEvidenceLabel,$('#financeRefundMessage'));
      const refundRows=Array.from($('#adminView').querySelectorAll('.admin-table tbody tr'));
      for(const refund of data.refunds){
        const row=refundRows.find(candidate=>candidate.cells[0]?.textContent.startsWith(refund.refund_number));
        if(!row)continue;
        for(const file of refund.evidence||[]){
          const link=document.createElement('a');
          link.href=`/api/admin/finance/refunds/${refund.id}/evidence/${file.id}`;
          link.textContent=`Download ${file.original_filename}`;
          row.cells[3].append(document.createElement('br'),link);
        }
      }
      refundForm.addEventListener('submit',async event=>{
        event.preventDefault();
        const formData=new FormData(event.currentTarget);
        const paymentId=Number(formData.get('paymentId')),amountMinor=Number(formData.get('amountMinor'));
        if(!Number.isSafeInteger(paymentId)||!Number.isSafeInteger(amountMinor)||amountMinor<=0){$('#financeRefundMessage').textContent='Select a payment and enter a positive whole-minor-unit amount.';return;}
        formData.set('paymentId',String(paymentId));formData.set('amountMinor',String(amountMinor));
        try{await adminFetch('/api/admin/finance/refunds',{method:'POST',body:formData});loadAdminView('finance-refunds');}
        catch(error){$('#financeRefundMessage').textContent=error.message;}
      });
      $$('[data-refund-decision]').forEach(button=>button.addEventListener('click',async()=>{let reason='';if(button.dataset.decision==='REJECTED'){reason=window.prompt('Rejection reason');if(!reason)return;}try{await adminFetch(`/api/admin/finance/refunds/${button.dataset.refundDecision}/decision`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({decision:button.dataset.decision,reason})});loadAdminView('finance-refunds');}catch(error){window.alert(error.message);}}));
      $$('[data-refund-process]').forEach(button=>button.addEventListener('click',async()=>{const providerReference=window.prompt('Verified manual refund transaction reference');if(!providerReference)return;if(!window.confirm('Confirm the refund was actually sent outside this portal?'))return;try{await adminFetch(`/api/admin/finance/refunds/${button.dataset.refundProcess}/process`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({providerReference})});loadAdminView('finance-refunds');}catch(error){window.alert(error.message);}}));
      $$('[data-refund-history]').forEach(button=>button.addEventListener('click',async()=>{try{const history=await adminFetch(`/api/admin/finance/refunds/${button.dataset.refundHistory}/history`);$('#financeRefundHistory').innerHTML=`<h3>Refund history</h3><ul>${history.history.map(h=>`<li>${escapeHtml(h.previous_status||'-')} → ${escapeHtml(h.new_status)} · ${escapeHtml(h.administrator_name||h.customer_name||'System')} · ${escapeHtml(h.comment||'')} · ${escapeHtml(h.created_at)}</li>`).join('')||'<li>No history.</li>'}</ul>`;}catch(error){window.alert(error.message);}}));
    }
    if (view === 'finance-journals') {
      const [data,accounts]=await Promise.all([adminFetch('/api/admin/finance/journals'),adminFetch('/api/admin/finance/accounts')]);
      const active=accounts.accounts.filter(a=>a.is_active);
      $('#adminView').innerHTML=`<form id="financeJournalForm" class="admin-panel admin-form"><h2 class="full">Create balanced journal</h2><label>Description<input name="description" maxlength="250" required></label><label>Entry date<input name="entryDate" type="date" required></label><label>Debit account<select name="debitAccountId" required>${active.map(a=>`<option value="${a.id}">${escapeHtml(a.code)} · ${escapeHtml(a.name)}</option>`).join('')}</select></label><label>Credit account<select name="creditAccountId" required>${active.map(a=>`<option value="${a.id}">${escapeHtml(a.code)} · ${escapeHtml(a.name)}</option>`).join('')}</select></label><label>Amount (minor units)<input name="amountMinor" type="number" min="1" step="1" required></label><label>Post immediately<select name="post"><option value="false">Save draft</option><option value="true">Post</option></select></label><p id="financeJournalMessage" class="full form-status" role="status"></p><button type="submit">Save journal</button></form><div class="admin-panel admin-table-wrap"><table class="admin-table"><thead><tr><th>Entry</th><th>Date</th><th>Description</th><th>Source</th><th>Status</th><th>Lines</th><th>Actions</th></tr></thead><tbody>${data.journals.map(j=>`<tr><td>${escapeHtml(j.entry_number)}</td><td>${escapeHtml(j.entry_date)}</td><td>${escapeHtml(j.description)}</td><td>${escapeHtml(j.source_type||'-')} ${escapeHtml(j.source_reference||'')}</td><td>${escapeHtml(j.status)}</td><td>${j.lines.map(l=>`${escapeHtml(l.account_code)} D ${l.debit_minor} / C ${l.credit_minor}`).join('<br>')}</td><td>${j.status==='DRAFT'?`<button class="action-button" data-journal-post="${j.id}">Post</button>`:''}${j.status==='POSTED'?`<button class="action-button" data-journal-reverse="${j.id}">Reverse</button>`:''}</td></tr>`).join('')||'<tr><td colspan="7">No journal entries.</td></tr>'}</tbody></table></div>`;
      $('#financeJournalForm').elements.entryDate.value=new Date().toISOString().slice(0,10);
      $('#financeJournalForm').addEventListener('submit',async event=>{event.preventDefault();const form=Object.fromEntries(new FormData(event.currentTarget));const amount=Number(form.amountMinor);if(!Number.isSafeInteger(amount)||amount<=0){$('#financeJournalMessage').textContent='Enter a positive whole-minor-unit amount.';return;}const body={description:form.description,entryDate:form.entryDate,post:form.post==='true',lines:[{accountId:Number(form.debitAccountId),debitMinor:amount,creditMinor:0},{accountId:Number(form.creditAccountId),debitMinor:0,creditMinor:amount}]};try{await adminFetch('/api/admin/finance/journals',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});loadAdminView('finance-journals');}catch(error){$('#financeJournalMessage').textContent=error.message;}});
      $$('[data-journal-post]').forEach(button=>button.addEventListener('click',async()=>{try{await adminFetch(`/api/admin/finance/journals/${button.dataset.journalPost}/post`,{method:'POST'});loadAdminView('finance-journals');}catch(error){window.alert(error.message);}}));
      $$('[data-journal-reverse]').forEach(button=>button.addEventListener('click',async()=>{const reason=window.prompt('Reason for reversal');if(!reason)return;try{await adminFetch(`/api/admin/finance/journals/${button.dataset.journalReverse}/reverse`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({reason})});loadAdminView('finance-journals');}catch(error){window.alert(error.message);}}));
    }
    if (view === 'finance-payroll') {
      const [data,employees]=await Promise.all([adminFetch('/api/admin/finance/payroll'),adminFetch('/api/admin/finance/payroll/employees')]);
      const employeeOptions=employees.employees.map(e=>`<option value="${e.id}">${escapeHtml(e.full_name)} · ${escapeHtml(e.employee_id)} · ${escapeHtml(e.department_name||'')}</option>`).join('');
      $('#adminView').innerHTML=`<div class="admin-panel"><h2>Configurable employee salary profile</h2><form id="financePayrollProfileForm" class="admin-form"><label>Employee<select name="employeeId" required>${employeeOptions}</select></label><label>Base salary (PKR minor units)<input name="baseSalaryMinor" type="number" min="0" step="1" required></label><label>Effective from<input name="effectiveFrom" type="date" required></label><label>Effective to (optional)<input name="effectiveTo" type="date"></label><label>Additional component type<select name="componentType"><option value="">None</option><option>EARNING</option><option>DEDUCTION</option></select></label><label>Component name<input name="componentName" maxlength="100" placeholder="For example: housing allowance"></label><label>Component amount (minor units)<input name="componentAmountMinor" type="number" min="0" step="1" value="0"></label><p id="financePayrollProfileMessage" class="full form-status" role="status"></p><button type="submit">Save salary profile</button></form><p>Only configured fixed earnings and deductions are calculated. Statutory tax, pension and jurisdiction-specific rules are not implemented.</p></div><form id="financePayrollForm" class="admin-panel admin-form"><h2 class="full">Prepare payroll period</h2><label>Employee<select name="employeeId" required>${employeeOptions}</select></label><label>Period starts<input name="periodStartsAt" type="date" required></label><label>Period ends<input name="periodEndsAt" type="date" required></label><p id="financePayrollMessage" class="full form-status" role="status"></p><button type="submit">Create payroll draft</button></form><div class="admin-panel admin-table-wrap"><table class="admin-table"><thead><tr><th>Payroll</th><th>Employee / department</th><th>Period</th><th>Gross</th><th>Deductions</th><th>Net</th><th>Status / components</th><th>Actions</th></tr></thead><tbody>${data.payroll.map(p=>`<tr><td>${escapeHtml(p.payroll_number)}</td><td>${escapeHtml(p.full_name)}<br><small>${escapeHtml(p.employee_id)} · ${escapeHtml(p.department_name||'-')}</small></td><td>${escapeHtml(p.period_starts_at)} – ${escapeHtml(p.period_ends_at)}</td><td>PKR ${(p.gross_minor/100).toLocaleString()}</td><td>PKR ${(p.deductions_minor/100).toLocaleString()}</td><td>PKR ${(p.net_minor/100).toLocaleString()}</td><td>${escapeHtml(p.status)}<br><small>${p.components.map(c=>`${escapeHtml(c.component_type)} ${escapeHtml(c.name)} ${c.amount_minor}`).join(' · ')}</small></td><td>${p.status==='DRAFT'?`<button class="action-button" data-payroll-transition="${p.id}" data-status="REVIEWED">Review</button> <button class="action-button" data-payroll-transition="${p.id}" data-status="REJECTED">Reject</button>`:''}${p.status==='REVIEWED'?`<button class="action-button" data-payroll-transition="${p.id}" data-status="APPROVED">Approve</button> <button class="action-button" data-payroll-transition="${p.id}" data-status="REJECTED">Reject</button>`:''}${p.status==='APPROVED'?`<button class="action-button" data-payroll-pay="${p.id}">Record payment</button>`:''}${p.status==='PAID'?`<a class="action-button" href="/api/admin/finance/payroll/${p.id}/payslip.pdf">Payslip</a>`:''}</td></tr>`).join('')||'<tr><td colspan="8">No payroll records.</td></tr>'}</tbody></table></div>`;
      const payrollRows=Array.from($('#adminView').querySelectorAll('.admin-table tbody tr'));
      for(const record of data.payroll){
        const row=payrollRows.find(candidate=>candidate.cells[0]?.textContent===record.payroll_number);
        if(!row)continue;
        if(record.status==='APPROVED'){
          const paymentButton=row.querySelector(`[data-payroll-pay="${record.id}"]`);
          if(paymentButton){
            const finalizeButton=document.createElement('button');
            finalizeButton.type='button';
            finalizeButton.className='action-button';
            finalizeButton.dataset.payrollTransition=String(record.id);
            finalizeButton.dataset.status='FINALIZED';
            finalizeButton.textContent='Finalize payroll';
            paymentButton.replaceWith(finalizeButton);
          }
        }else if(record.status==='FINALIZED'){
          const paymentButton=document.createElement('button');
          paymentButton.type='button';
          paymentButton.className='action-button';
          paymentButton.dataset.payrollPay=String(record.id);
          paymentButton.textContent='Record payment';
          row.cells[row.cells.length-1].append(' ',paymentButton);
        }
      }
      const profileForm=$('#financePayrollProfileForm');profileForm.elements.effectiveFrom.value=new Date().toISOString().slice(0,10);
      profileForm.addEventListener('submit',async event=>{event.preventDefault();const form=Object.fromEntries(new FormData(event.currentTarget));const components=form.componentType&&form.componentName?[{componentType:form.componentType,name:form.componentName,amountMinor:Number(form.componentAmountMinor)}]:[];try{await adminFetch('/api/admin/finance/payroll/profiles',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({employeeId:Number(form.employeeId),baseSalaryMinor:Number(form.baseSalaryMinor),effectiveFrom:form.effectiveFrom,effectiveTo:form.effectiveTo||null,currency:'PKR',components})});$('#financePayrollProfileMessage').textContent='Salary profile saved.';}catch(error){$('#financePayrollProfileMessage').textContent=error.message;}});
      const payrollForm=$('#financePayrollForm');const payrollPeriod=getUtcMonthRange();payrollForm.elements.periodStartsAt.value=payrollPeriod.startsAt;payrollForm.elements.periodEndsAt.value=payrollPeriod.endsAt;
      payrollForm.addEventListener('submit',async event=>{event.preventDefault();const form=Object.fromEntries(new FormData(event.currentTarget));try{await adminFetch('/api/admin/finance/payroll',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...form,employeeId:Number(form.employeeId)})});loadAdminView('finance-payroll');}catch(error){$('#financePayrollMessage').textContent=error.message;}});
      $$('[data-payroll-transition]').forEach(button=>button.addEventListener('click',async()=>{let comment='';if(button.dataset.status==='REJECTED'){comment=window.prompt('Rejection reason');if(!comment)return;}try{await adminFetch(`/api/admin/finance/payroll/${button.dataset.payrollTransition}/status`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({status:button.dataset.status,comment})});loadAdminView('finance-payroll');}catch(error){window.alert(error.message);}}));
      $$('[data-payroll-pay]').forEach(button=>button.addEventListener('click',async()=>{const paymentReference=window.prompt('Verified payroll bank / cash transaction reference');if(!paymentReference)return;try{await adminFetch(`/api/admin/finance/payroll/${button.dataset.payrollPay}/pay`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({paymentReference})});loadAdminView('finance-payroll');}catch(error){window.alert(error.message);}}));
    }
    if (view === 'finance-reports') {
      const departments=await adminFetch('/api/admin/finance/reports/department');
      let trial,profit,periods;
      try{
        [trial,profit,periods]=await Promise.all([adminFetch('/api/admin/finance/reports/trial-balance'),adminFetch('/api/admin/finance/reports/profit-loss'),adminFetch('/api/admin/finance/periods')]);
      }catch(error){
        if(error.status!==403)throw error;
        $('#adminView').innerHTML=`<div class="admin-panel admin-table-wrap"><h2>Department budget and payroll report</h2><table class="admin-table"><thead><tr><th>Department</th><th>Approved budget</th><th>Paid expenses</th><th>Committed expenses</th><th>Remaining</th><th>Payroll net</th><th>Warning</th></tr></thead><tbody>${departments.departments.map(d=>`<tr><td>${escapeHtml(d.name)}</td><td>${(d.budgetMinor/100).toLocaleString()}</td><td>${(d.actualExpenseMinor/100).toLocaleString()}</td><td>${(d.committedExpenseMinor/100).toLocaleString()}</td><td>${(d.remainingBudgetMinor/100).toLocaleString()}</td><td>${(d.payrollNetMinor/100).toLocaleString()}</td><td>${d.overspending?'Overspending':'Within budget'}</td></tr>`).join('')||'<tr><td colspan="7">No department reports.</td></tr>'}</tbody></table></div>`;
        return;
      }
      $('#adminView').innerHTML=`<section class="metric-grid"><article><strong>PKR ${(profit.incomeMinor/100).toLocaleString()}</strong><span>Posted income</span></article><article><strong>PKR ${(profit.expensesMinor/100).toLocaleString()}</strong><span>Posted expenses</span></article><article><strong>PKR ${(profit.netProfitMinor/100).toLocaleString()}</strong><span>Net result · ${escapeHtml(profit.from)} to ${escapeHtml(profit.to)}</span></article><article><strong>${trial.totals.debitMinor===trial.totals.creditMinor?'Balanced':'OUT OF BALANCE'}</strong><span>Trial balance</span></article></section><div class="admin-panel admin-table-wrap"><h2>Trial balance</h2><table class="admin-table"><thead><tr><th>Account</th><th>Debits</th><th>Credits</th><th>Net</th></tr></thead><tbody>${trial.accounts.map(a=>`<tr><td>${escapeHtml(a.code)} · ${escapeHtml(a.name)}</td><td>${(a.debit_minor/100).toLocaleString()}</td><td>${(a.credit_minor/100).toLocaleString()}</td><td>${(a.balance_minor/100).toLocaleString()}</td></tr>`).join('')}</tbody></table></div><div class="admin-panel admin-table-wrap"><h2>Department budgets and payroll</h2><table class="admin-table"><thead><tr><th>Department</th><th>Approved budget</th><th>Paid expenses</th><th>Committed expenses</th><th>Remaining</th><th>Payroll net</th><th>Warning</th></tr></thead><tbody>${departments.departments.map(d=>`<tr><td>${escapeHtml(d.name)}</td><td>${(d.budgetMinor/100).toLocaleString()}</td><td>${(d.actualExpenseMinor/100).toLocaleString()}</td><td>${(d.committedExpenseMinor/100).toLocaleString()}</td><td>${(d.remainingBudgetMinor/100).toLocaleString()}</td><td>${(d.payrollNetMinor/100).toLocaleString()}</td><td>${d.overspending?'Overspending':'Within budget'}</td></tr>`).join('')||'<tr><td colspan="7">No department reports.</td></tr>'}</tbody></table></div><div class="admin-panel"><h2>Financial periods</h2><form id="financePeriodForm" class="admin-form"><label>Name<input name="name" maxlength="80" required></label><label>Starts<input name="startsAt" type="date" required></label><label>Ends<input name="endsAt" type="date" required></label><button type="submit">Create open period</button></form><p id="financePeriodMessage" class="form-status" role="status"></p><ul>${periods.periods.map(p=>`<li>${escapeHtml(p.name)} · ${escapeHtml(p.starts_at)} — ${escapeHtml(p.ends_at)} · ${escapeHtml(p.status)} ${p.status==='OPEN'?`<button class="action-button" data-period-close="${p.id}">Close</button>`:''}${p.status==='CLOSED'?`<button class="action-button" data-period-lock="${p.id}">Lock</button>`:''}</li>`).join('')}</ul></div>`;
      const periodForm=$('#financePeriodForm');const financialPeriod=getUtcMonthRange();periodForm.elements.startsAt.value=financialPeriod.startsAt;periodForm.elements.endsAt.value=financialPeriod.endsAt;
      periodForm.addEventListener('submit',async event=>{event.preventDefault();const form=Object.fromEntries(new FormData(event.currentTarget));try{await adminFetch('/api/admin/finance/periods',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(form)});loadAdminView('finance-reports');}catch(error){$('#financePeriodMessage').textContent=error.message;}});
      $$('[data-period-close]').forEach(button=>button.addEventListener('click',async()=>{if(!window.confirm('Close this financial period? New entries cannot be posted to it.'))return;try{await adminFetch(`/api/admin/finance/periods/${button.dataset.periodClose}/close`,{method:'POST'});loadAdminView('finance-reports');}catch(error){window.alert(error.message);}}));
      $$('[data-period-lock]').forEach(button=>button.addEventListener('click',async()=>{if(!window.confirm('Lock this closed period?'))return;try{await adminFetch(`/api/admin/finance/periods/${button.dataset.periodLock}/lock`,{method:'POST'});loadAdminView('finance-reports');}catch(error){window.alert(error.message);}}));
    }
    if (view === 'support-overview') {
      $('#adminView').innerHTML=`<div class="admin-panel"><label>From <input id="supportOverviewFrom" type="date"></label> <label>To <input id="supportOverviewTo" type="date"></label> <button id="supportOverviewApply" type="button">Apply</button> <a id="supportOverviewCsv" class="action-button">Export tickets CSV</a></div><section id="supportOverviewMetrics" class="metric-grid"></section><form id="supportStaffPreferences" class="admin-panel admin-form"><h2>Staff in-app notification preferences</h2><label><input type="checkbox" name="ticketsEnabled"> Ticket updates</label><label><input type="checkbox" name="complaintsEnabled"> Complaint updates</label><label><input type="checkbox" name="assignmentsEnabled"> Assignment notices</label><button>Save preferences</button><small>Email, SMS, WhatsApp and real-time notifications are not configured.</small></form>`;
      const load=async()=>{const params=new URLSearchParams();if($('#supportOverviewFrom').value)params.set('from',$('#supportOverviewFrom').value);if($('#supportOverviewTo').value)params.set('to',$('#supportOverviewTo').value);const suffix=params.size?`?${params}`:'';const [data,prefs]=await Promise.all([adminFetch(`/api/admin/support/overview${suffix}`),adminFetch('/api/support/preferences')]);const s=data.statistics;$('#supportOverviewMetrics').innerHTML=`<article><strong>${s.totalTickets}</strong><span>Total tickets</span></article><article><strong>${s.openTickets}</strong><span>Open</span></article><article><strong>${s.newTickets}</strong><span>New</span></article><article><strong>${s.resolvedTickets}</strong><span>Resolved</span></article><article><strong>${s.closedTickets}</strong><span>Closed</span></article><article><strong>${s.overdueTickets}</strong><span>SLA overdue</span></article><article><strong>${s.averageRating??'—'}</strong><span>Average rating</span></article>`;$('#supportOverviewCsv').href=`/api/admin/support/export.csv?type=tickets${suffix?`&${params}`:''}`;const form=$('#supportStaffPreferences');form.elements.ticketsEnabled.checked=Boolean(prefs.preferences.tickets_enabled);form.elements.complaintsEnabled.checked=Boolean(prefs.preferences.complaints_enabled);form.elements.assignmentsEnabled.checked=Boolean(prefs.preferences.assignments_enabled);};$('#supportOverviewApply').addEventListener('click',load);$('#supportStaffPreferences').addEventListener('submit',async e=>{e.preventDefault();const f=e.currentTarget;await adminFetch('/api/support/preferences',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({ticketsEnabled:f.elements.ticketsEnabled.checked,complaintsEnabled:f.elements.complaintsEnabled.checked,assignmentsEnabled:f.elements.assignmentsEnabled.checked})});alert('Support notification preferences saved.');});load();
    }
    if (view === 'support-tickets') {
      const [options,agents]=await Promise.all([adminFetch('/api/admin/support/options'),adminFetch('/api/admin/support/agents')]);
      $('#adminView').innerHTML=`<div class="admin-panel"><label>Search <input id="supportTicketSearch" type="search"></label><label>Status <select id="supportTicketStatus"><option value="">All statuses</option>${['NEW','OPEN','IN PROGRESS','WAITING FOR CUSTOMER','WAITING FOR INTERNAL TEAM','RESOLVED','CLOSED'].map(x=>`<option>${x}</option>`).join('')}</select></label><label>Priority <select id="supportTicketPriority"><option value="">All priorities</option>${options.options.priorities.filter(p=>p.is_active).map(p=>`<option>${escapeHtml(p.name)}</option>`).join('')}</select></label><button id="supportTicketFilter" type="button">Filter</button><div id="supportTicketRows" class="admin-table-wrap"></div><div id="supportTicketDetail" class="admin-panel"></div></div>`;
      let supportTicketPage = 1;
      const loadTickets = async (page = 1) => {
        supportTicketPage = page;
        const params = new URLSearchParams({ page: String(page), pageSize: '25' });
        if ($('#supportTicketSearch').value) params.set('search', $('#supportTicketSearch').value);
        if ($('#supportTicketStatus').value) params.set('status', $('#supportTicketStatus').value);
        if ($('#supportTicketPriority').value) params.set('priority', $('#supportTicketPriority').value);
        const data = await adminFetch(`/api/admin/support/tickets?${params}`);
        const pageCount = Math.max(1, Math.ceil(data.total / data.pageSize));
        $('#supportTicketRows').innerHTML = `<table class="admin-table"><thead><tr><th>Reference</th><th>Customer</th><th>Category</th><th>Priority</th><th>Status</th><th>Department</th><th>Assignee</th><th>Unread</th><th>Open</th></tr></thead><tbody>${data.tickets.map(t => `<tr><td>${escapeHtml(t.ticket_number)}<br><small>${escapeHtml(t.subject)}</small></td><td>${escapeHtml(t.customer_name)}<br><small>${escapeHtml(t.customer_email || '')}</small></td><td>${escapeHtml(t.category)}</td><td>${escapeHtml(t.priority)}</td><td>${escapeHtml(t.status)}</td><td>${escapeHtml(t.department_name || '-')}</td><td>${escapeHtml(t.assigned_name || '-')}</td><td>${t.unread_count}</td><td><button class="action-button" data-support-ticket="${t.id}">Manage</button></td></tr>`).join('') || '<tr><td colspan="9">No support tickets in your permitted scope.</td></tr>'}</tbody></table><div class="support-pagination"><button id="supportTicketPrevious" type="button" ${data.page <= 1 ? 'disabled' : ''}>Previous</button><span>Page ${data.page} of ${pageCount} · ${data.total} ticket(s)</span><button id="supportTicketNext" type="button" ${data.page >= pageCount ? 'disabled' : ''}>Next</button></div>`;
        $$('[data-support-ticket]').forEach(button => button.addEventListener('click', () => loadTicketDetail(button.dataset.supportTicket)));
        $('#supportTicketPrevious').addEventListener('click', () => loadTickets(data.page - 1));
        $('#supportTicketNext').addEventListener('click', () => loadTickets(data.page + 1));
      };
      const loadTicketDetail=async id=>{const data=await adminFetch(`/api/admin/support/tickets/${id}`);const t=data.ticket;$('#supportTicketDetail').innerHTML=`<h2>${escapeHtml(t.ticket_number)} · ${escapeHtml(t.subject)}</h2><p>${escapeHtml(t.customer_name)} · ${escapeHtml(t.category)} · ${escapeHtml(t.priority)} · ${escapeHtml(t.status)}</p><p>${escapeHtml(t.description)}</p><h3>Linked customer records</h3><ul>${data.references.map(r=>`<li>${escapeHtml(r.type)} · ${escapeHtml(r.reference||r.title)}${r.title&&r.reference?` · ${escapeHtml(r.title)}`:''} · ${escapeHtml(r.status)}</li>`).join('')||'<li>No linked records.</li>'}</ul><h3>Conversation and internal notes</h3>${data.messages.map(m=>`<article class="admin-panel"><strong>${escapeHtml(m.author_name)} · ${escapeHtml(m.created_at)} ${m.is_internal?'· INTERNAL NOTE':''}</strong><p>${escapeHtml(m.message)}</p></article>`).join('')||'<p>No messages yet.</p>'}<h3>Attachments</h3><ul>${data.attachments.map(f=>`<li><a href="/api/admin/support/tickets/${t.id}/attachments/${f.id}" target="_blank" rel="noopener">${escapeHtml(f.original_filename)}</a> (${f.byte_size} bytes) <button class="action-button" data-ticket-file-delete="${f.id}">Delete</button></li>`).join('')||'<li>No attachments.</li>'}</ul><h3>Assignment and status</h3><form id="supportTicketAssign" class="admin-form"><label>Department<select name="departmentId"><option value="">Unassigned</option>${options.options.departments.map(d=>`<option value="${d.id}" ${String(d.id)===String(t.department_id)?'selected':''}>${escapeHtml(d.name)}</option>`).join('')}</select></label><label>Staff<select name="identityId"><option value="">Unassigned</option>${agents.agents.map(a=>`<option value="${a.id}" ${String(a.id)===String(t.assigned_identity_id)?'selected':''}>${escapeHtml(a.full_name)} · ${escapeHtml(a.departments||'No department')}</option>`).join('')}</select></label><button type="submit">Save assignment</button></form><form id="supportTicketStatusForm" class="admin-form"><label>Status<select name="status">${['NEW','OPEN','IN PROGRESS','WAITING FOR CUSTOMER','WAITING FOR INTERNAL TEAM','RESOLVED','CLOSED'].map(s=>`<option ${s===t.status?'selected':''}>${s}</option>`).join('')}</select></label><label>Comment<input name="comment" maxlength="2000"></label><button type="submit">Update status</button></form><h3>History</h3><h4>Status</h4><ul>${data.statusHistory.map(h=>`<li>${escapeHtml(h.previous_status||'Created')} → ${escapeHtml(h.new_status)} · ${escapeHtml(h.actor_name||'System')} · ${escapeHtml(h.comment||'')} · ${escapeHtml(h.created_at)}</li>`).join('')||'<li>No status history.</li>'}</ul><h4>Assignment</h4><ul>${data.assignmentHistory.map(h=>`<li>${escapeHtml(h.previous_assignee||'Unassigned')} → ${escapeHtml(h.new_assignee||'Unassigned')} · ${escapeHtml(h.previous_department||'No department')} → ${escapeHtml(h.new_department||'No department')} · ${escapeHtml(h.changed_by||'System')} · ${escapeHtml(h.created_at)}</li>`).join('')||'<li>No assignment history.</li>'}</ul><form id="supportReplyForm" class="admin-form"><label>Customer reply<textarea name="message" rows="4" maxlength="20000"></textarea></label><label>Attachments<input type="file" name="attachments" multiple accept=".pdf,.doc,.docx,.png,.jpg,.jpeg,.zip,.txt"></label><button type="submit">Send reply</button></form><form id="supportNoteForm" class="admin-form"><label>Internal note<textarea name="note" rows="3" maxlength="20000" required></textarea></label><button type="submit">Add internal note</button></form>`;
        $('#supportTicketAssign').addEventListener('submit',async e=>{e.preventDefault();const f=new FormData(e.currentTarget);await adminFetch(`/api/admin/support/tickets/${id}/assign`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({departmentId:f.get('departmentId')||null,identityId:f.get('identityId')||null})});loadTickets(supportTicketPage);loadTicketDetail(id);});
        $('#supportTicketStatusForm').addEventListener('submit',async e=>{e.preventDefault();const f=Object.fromEntries(new FormData(e.currentTarget));await adminFetch(`/api/admin/support/tickets/${id}/status`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(f)});loadTickets(supportTicketPage);loadTicketDetail(id);});
        $('#supportReplyForm').addEventListener('submit',async e=>{e.preventDefault();await adminFetch(`/api/admin/support/tickets/${id}/reply`,{method:'POST',body:new FormData(e.currentTarget)});loadTickets(supportTicketPage);loadTicketDetail(id);});
        $('#supportNoteForm').addEventListener('submit',async e=>{e.preventDefault();const note=new FormData(e.currentTarget).get('note');await adminFetch(`/api/admin/support/tickets/${id}/internal-notes`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({note})});loadTicketDetail(id);});
        $$('[data-ticket-file-delete]').forEach(button=>button.addEventListener('click',async()=>{if(!confirm('Delete this support attachment?'))return;await adminFetch(`/api/admin/support/tickets/${id}/attachments/${button.dataset.ticketFileDelete}`,{method:'DELETE'});loadTicketDetail(id);}));
      };
      $('#supportTicketFilter').addEventListener('click', () => loadTickets(1)); loadTickets(1);
    }
    if (view === 'support-knowledge') {
      const [articleData,faqData]=await Promise.all([adminFetch('/api/admin/support/knowledge/articles'),adminFetch('/api/admin/support/knowledge/faqs')]);
      $('#adminView').innerHTML=`<div class="admin-panel"><h2>Knowledge base</h2><form id="supportArticleCreate" class="admin-form"><label>Title<input name="title" maxlength="160" required></label><label>Slug<input name="slug" required placeholder="generated-from-title"></label><label>Category<input name="category" maxlength="80" required></label><label>Summary<input name="summary"></label><label class="full">Article content<textarea name="content" rows="6" required></textarea></label><button type="submit">Save draft</button></form><div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Article</th><th>Status</th><th>Views</th><th>Actions</th></tr></thead><tbody>${articleData.articles.map(a=>`<tr><td>${escapeHtml(a.title)} · ${escapeHtml(a.category)}</td><td>${escapeHtml(a.status)}</td><td>${a.view_count}</td><td>${a.status==='PENDING_APPROVAL'?`<button data-article-review="${a.id}" data-decision="PUBLISHED">Publish</button><button data-article-review="${a.id}" data-decision="REJECTED">Reject</button>`:a.status==='PUBLISHED'?`<button data-article-unpublish="${a.id}">Unpublish</button>`:`<button data-article-submit="${a.id}">Submit for approval</button><button data-article-edit="${a.id}">Edit</button>`}</td></tr>`).join('')||'<tr><td colspan="4">No articles.</td></tr>'}</tbody></table></div><h2>FAQs</h2><form id="supportFaqCreate" class="admin-form"><label>Category<input name="category" required></label><label>Question<input name="question" required></label><label class="full">Answer<textarea name="answer" required></textarea></label><label><input type="checkbox" name="isPublished"> Publish</label><button type="submit">Save FAQ</button></form><ul>${faqData.faqs.map(f=>`<li>${escapeHtml(f.question)} · ${f.is_published?'Published':'Draft'} <button data-faq-toggle="${f.id}" data-published="${f.is_published?0:1}">${f.is_published?'Unpublish':'Publish'}</button><button data-faq-edit="${f.id}">Edit</button><button data-faq-delete="${f.id}">Delete</button></li>`).join('')||'<li>No FAQs.</li>'}</ul></div>`;
      $('#supportArticleCreate').addEventListener('submit',async e=>{e.preventDefault();const payload=Object.fromEntries(new FormData(e.currentTarget));await adminFetch('/api/admin/support/knowledge/articles',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});loadAdminView(view);});
      $$('[data-article-submit]').forEach(b=>b.addEventListener('click',async()=>{await adminFetch(`/api/admin/support/knowledge/articles/${b.dataset.articleSubmit}/submit`,{method:'POST'});loadAdminView(view);}));
      $$('[data-article-review]').forEach(b=>b.addEventListener('click',async()=>{await adminFetch(`/api/admin/support/knowledge/articles/${b.dataset.articleReview}/review`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({decision:b.dataset.decision})});loadAdminView(view);}));
      $$('[data-article-unpublish]').forEach(b=>b.addEventListener('click',async()=>{await adminFetch(`/api/admin/support/knowledge/articles/${b.dataset.articleUnpublish}/unpublish`,{method:'POST'});loadAdminView(view);}));
      $$('[data-article-edit]').forEach(b=>b.addEventListener('click',async()=>{const a=articleData.articles.find(x=>x.id===Number(b.dataset.articleEdit));const title=prompt('Article title',a.title);if(title===null)return;const content=prompt('Article content',a.content);if(content===null)return;await adminFetch(`/api/admin/support/knowledge/articles/${a.id}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({...a,title,content})});loadAdminView(view);}));
      $('#supportFaqCreate').addEventListener('submit',async e=>{e.preventDefault();const f=new FormData(e.currentTarget);await adminFetch('/api/admin/support/knowledge/faqs',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({category:f.get('category'),question:f.get('question'),answer:f.get('answer'),isPublished:f.has('isPublished')})});loadAdminView(view);});
      $$('[data-faq-toggle]').forEach(b=>b.addEventListener('click',async()=>{const f=faqData.faqs.find(x=>x.id===Number(b.dataset.faqToggle));await adminFetch(`/api/admin/support/knowledge/faqs/${f.id}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({...f,isPublished:Boolean(Number(b.dataset.published))})});loadAdminView(view);}));
      $$('[data-faq-edit]').forEach(b=>b.addEventListener('click',async()=>{const f=faqData.faqs.find(x=>x.id===Number(b.dataset.faqEdit));const question=prompt('FAQ question',f.question);if(question===null)return;const answer=prompt('FAQ answer',f.answer);if(answer===null)return;await adminFetch(`/api/admin/support/knowledge/faqs/${f.id}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({...f,question,answer})});loadAdminView(view);}));
      $$('[data-faq-delete]').forEach(b=>b.addEventListener('click',async()=>{if(!confirm('Delete this FAQ and its feedback?'))return;await adminFetch(`/api/admin/support/knowledge/faqs/${b.dataset.faqDelete}`,{method:'DELETE'});loadAdminView(view);}));
    }
    if (view === 'support-complaints') {
      const [data,agents]=await Promise.all([adminFetch('/api/admin/support/complaints'),adminFetch('/api/admin/support/agents')]);
      $('#adminView').innerHTML=`<div class="admin-panel"><label>Search <input id="supportComplaintSearch" type="search"></label><button id="supportComplaintFilter" type="button">Filter</button><div id="supportComplaintRows" class="admin-table-wrap"></div><div id="supportComplaintDetail"></div></div>`;
      const loadComplaints=async()=>{const params=new URLSearchParams();if($('#supportComplaintSearch').value)params.set('search',$('#supportComplaintSearch').value);const list=await adminFetch(`/api/admin/support/complaints?${params}`);$('#supportComplaintRows').innerHTML=`<table class="admin-table"><thead><tr><th>Reference</th><th>Customer</th><th>Category</th><th>Severity</th><th>Status</th><th>Reviewer</th><th>Confidential</th><th>Actions</th></tr></thead><tbody>${list.complaints.map(c=>`<tr><td>${escapeHtml(c.complaint_number)}</td><td>${escapeHtml(c.complainant_name)}</td><td>${escapeHtml(c.category)}</td><td>${escapeHtml(c.severity)}</td><td>${escapeHtml(c.status)}</td><td>${escapeHtml(c.reviewer_name||'-')}</td><td>${c.confidential?'Yes':'No'}</td><td><button data-complaint-detail="${c.id}">Open</button></td></tr>`).join('')||'<tr><td colspan="8">No complaints in permitted scope.</td></tr>'}`;$$('[data-complaint-detail]').forEach(b=>b.addEventListener('click',()=>loadComplaint(b.dataset.complaintDetail)));};
      const loadComplaint=async id=>{const [h,e]=await Promise.all([adminFetch(`/api/admin/support/complaints/${id}/history`),adminFetch(`/api/admin/support/complaints/${id}/evidence`)]);const c=h.complaint;$('#supportComplaintDetail').innerHTML=`<h2>${escapeHtml(c.complaint_number)} · ${escapeHtml(c.status)}</h2><p>${escapeHtml(c.category)} · ${escapeHtml(c.severity)} · ${c.confidential?'Confidential':'Non-confidential'}</p><p>${escapeHtml(c.description)}</p><p>${escapeHtml(c.resolution||'No resolution yet')}</p><h3>Evidence</h3><ul>${e.evidence.map(f=>`<li><a href="/api/admin/support/complaints/${id}/evidence/${f.id}" target="_blank" rel="noopener">${escapeHtml(f.original_filename)}</a> (${f.byte_size} bytes) <button data-evidence-remove="${f.id}">Delete</button></li>`).join('')||'<li>No evidence.</li>'}</ul><h3>Investigation history</h3><ul>${h.updates.map(u=>`<li>${escapeHtml(u.previous_status||'Created')} → ${escapeHtml(u.new_status||'-')} · ${u.is_internal?'INTERNAL':'CUSTOMER'} · ${escapeHtml(u.actor_name||'System')} · ${escapeHtml(u.message||'')} · ${escapeHtml(u.created_at)}</li>`).join('')||'<li>No history.</li>'}</ul><form id="complaintAssignForm" class="admin-form"><label>Reviewer<select name="reviewerIdentityId"><option value="">Choose reviewer</option>${agents.agents.map(a=>`<option value="${a.id}" ${String(a.id)===String(c.assigned_reviewer_id)?'selected':''}>${escapeHtml(a.full_name)}</option>`).join('')}</select></label><button type="submit">Assign reviewer</button></form><form id="complaintStatusForm" class="admin-form"><label>Action<select name="status">${['ASSIGNED','UNDER_INVESTIGATION','ESCALATED','RESOLVED','REJECTED','CLOSED','REOPENED'].map(s=>`<option>${s}</option>`).join('')}</select></label><label>Resolution or reason<input name="resolution"></label><label>Customer-visible update<input name="message"></label><button type="submit">Save status</button></form><form id="complaintNoteForm" class="admin-form"><label>Private investigation note<textarea name="message" required></textarea></label><button type="submit">Add internal note</button></form>`;
        $('#complaintAssignForm').addEventListener('submit',async ev=>{ev.preventDefault();const reviewerIdentityId=Number(new FormData(ev.currentTarget).get('reviewerIdentityId'));if(!reviewerIdentityId)return;await adminFetch(`/api/admin/support/complaints/${id}/assign`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({reviewerIdentityId})});loadComplaint(id);});
        $('#complaintStatusForm').addEventListener('submit',async ev=>{ev.preventDefault();const f=Object.fromEntries(new FormData(ev.currentTarget));await adminFetch(`/api/admin/support/complaints/${id}/status`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(f)});loadComplaints();loadComplaint(id);});
        $('#complaintNoteForm').addEventListener('submit',async ev=>{ev.preventDefault();const message=new FormData(ev.currentTarget).get('message');await adminFetch(`/api/admin/support/complaints/${id}/notes`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message})});loadComplaint(id);});
        $$('[data-evidence-remove]').forEach(b=>b.addEventListener('click',async()=>{if(!confirm('Delete this evidence file?'))return;await adminFetch(`/api/admin/support/complaints/${id}/evidence/${b.dataset.evidenceRemove}`,{method:'DELETE'});loadComplaint(id);}));
      };
      $('#supportComplaintFilter').addEventListener('click',loadComplaints);loadComplaints();
    }
    if (view === 'support-analytics') {
      $('#adminView').innerHTML=`<div class="admin-panel"><label>From <input id="supportReportFrom" type="date"></label> <label>To <input id="supportReportTo" type="date"></label> <button id="supportReportApply">Run report</button> <a id="supportTicketsCsv" class="action-button">Tickets CSV</a> <a id="supportComplaintsCsv" class="action-button">Complaints CSV</a><div id="supportReportMetrics"></div><div id="supportReportBreakdown"></div></div>`;
      const run=async()=>{const params=new URLSearchParams();if($('#supportReportFrom').value)params.set('from',$('#supportReportFrom').value);if($('#supportReportTo').value)params.set('to',$('#supportReportTo').value);const suffix=params.size?`?${params}`:'';const report=await adminFetch(`/api/admin/support/analytics${suffix}`);const s=report.statistics;$('#supportReportMetrics').innerHTML=`<section class="metric-grid"><article><strong>${s.totalTickets}</strong><span>Tickets</span></article><article><strong>${s.openTickets}</strong><span>Open</span></article><article><strong>${s.pendingTickets}</strong><span>Pending</span></article><article><strong>${s.overdueTickets}</strong><span>Overdue</span></article><article><strong>${s.averageFirstResponseMinutes===null?'—':s.averageFirstResponseMinutes.toFixed(1)}</strong><span>Avg first response min</span></article><article><strong>${s.averageResolutionMinutes===null?'—':s.averageResolutionMinutes.toFixed(1)}</strong><span>Avg resolution min</span></article><article><strong>${s.slaCompliancePercent===null?'—':s.slaCompliancePercent+'%'}</strong><span>SLA compliance</span></article><article><strong>${s.averageRating??'—'}</strong><span>Customer rating</span></article></section>`;$('#supportReportBreakdown').innerHTML=`<h3>By department</h3><ul>${report.byDepartment.map(x=>`<li>${escapeHtml(x.department)} · ${x.tickets}</li>`).join('')||'<li>No tickets.</li>'}</ul><h3>By priority</h3><ul>${report.byPriority.map(x=>`<li>${escapeHtml(x.priority)} · ${x.tickets}</li>`).join('')||'<li>No tickets.</li>'}</ul><h3>Staff workload</h3><ul>${report.staffWorkload.map(x=>`<li>${escapeHtml(x.full_name)} · ${x.activeTickets} active</li>`).join('')||'<li>No assigned work.</li>'}</ul><h3>Complaints</h3><ul>${report.complaintStats.map(x=>`<li>${escapeHtml(x.status)} · ${x.count}</li>`).join('')||'<li>No complaints.</li>'}</ul>`;$('#supportTicketsCsv').href=`/api/admin/support/export.csv?type=tickets${suffix?`&${params}`:''}`;$('#supportComplaintsCsv').href=`/api/admin/support/export.csv?type=complaints${suffix?`&${params}`:''}`;};$('#supportReportApply').addEventListener('click',run);run();
    }
    if (view === 'support-options') {
      const load=async()=>{const {options}=await adminFetch('/api/admin/support/options');$('#adminView').innerHTML=`<div class="admin-panel">${Object.entries({'ticket-categories':'Ticket categories',priorities:'Priorities','complaint-categories':'Complaint categories'}).map(([type,title])=>`<section><h2>${title}</h2><form class="support-option-create" data-type="${type}"><input name="name" placeholder="New option" required><input name="sortOrder" type="number" value="0"><button>Create</button></form><ul>${options[type].map(o=>`<li>${escapeHtml(o.name)} · ${o.is_active?'Active':'Inactive'} <button data-option-toggle="${type}" data-id="${o.id}" data-active="${o.is_active?0:1}">${o.is_active?'Deactivate':'Activate'}</button></li>`).join('')}</ul></section>`).join('')}</div>`;$$('.support-option-create').forEach(form=>form.addEventListener('submit',async e=>{e.preventDefault();const f=new FormData(form);await adminFetch(`/api/admin/support/options/${form.dataset.type}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:f.get('name'),sortOrder:Number(f.get('sortOrder'))})});load();}));$$('[data-option-toggle]').forEach(b=>b.addEventListener('click',async()=>{const type=b.dataset.optionToggle;const option=options[type].find(o=>o.id===Number(b.dataset.id));await adminFetch(`/api/admin/support/options/${type}/${option.id}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:option.name,isActive:Boolean(Number(b.dataset.active)),sortOrder:option.sort_order})});load();}));};await load();
    }
    if (view === 'support-sla') {
      const [data,options,agents]=await Promise.all([adminFetch('/api/admin/support/sla'),adminFetch('/api/admin/support/options'),adminFetch('/api/admin/support/agents')]);
      $('#adminView').innerHTML=`<div class="admin-panel"><h2>Response and resolution targets</h2><p>No targets are assumed; configure values that match your service policy.</p><form id="supportSlaPolicy" class="admin-form"><label>Department<select name="departmentId"><option value="">Global</option>${options.options.departments.map(d=>`<option value="${d.id}">${escapeHtml(d.name)}</option>`).join('')}</select></label><label>Priority<select name="priority">${options.options.priorities.filter(p=>p.is_active).map(p=>`<option>${escapeHtml(p.name)}</option>`).join('')}</select></label><label>First response (minutes)<input name="firstResponseMinutes" type="number" min="1" max="525600" required></label><label>Resolution (minutes)<input name="resolutionMinutes" type="number" min="1" max="525600" required></label><button>Save target</button></form><ul>${data.policies.map(p=>`<li>${escapeHtml(p.department_name||'Global')} · ${escapeHtml(p.priority)} · first ${p.first_response_minutes}m / resolve ${p.resolution_minutes}m · ${p.is_active?'Active':'Inactive'} <button data-sla-policy="${p.id}" data-active="${p.is_active?0:1}">${p.is_active?'Disable':'Enable'}</button></li>`).join('')||'<li>No targets configured.</li>'}</ul><h2>Business hours and holidays</h2><form id="supportCalendar" class="admin-form"><label>Calendar<select name="departmentId"><option value="global">Global calendar</option>${options.options.departments.map(d=>`<option value="${d.id}">${escapeHtml(d.name)}</option>`).join('')}</select></label><label>Timezone<input name="timezone" value="UTC" required></label>${['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'].map((day,index)=>`<label><input type="checkbox" name="day${index}"> ${day} <input name="start${index}" type="time" value="09:00"> – <input name="end${index}" type="time" value="17:00"></label>`).join('')}<label class="full">Holiday dates (one YYYY-MM-DD per line)<textarea name="holidays" rows="3"></textarea></label><button>Save business calendar</button></form><h2>Escalation rules</h2><form id="supportEscalation" class="admin-form"><label>Department<select name="departmentId"><option value="">Global</option>${options.options.departments.map(d=>`<option value="${d.id}">${escapeHtml(d.name)}</option>`).join('')}</select></label><label>Priority<select name="priority">${options.options.priorities.filter(p=>p.is_active).map(p=>`<option>${escapeHtml(p.name)}</option>`).join('')}</select></label><label>SLA event<select name="eventType"><option>FIRST_RESPONSE</option><option>RESOLUTION</option></select></label><label>Escalate to<select name="escalatedToIdentityId"><option value="">Unassigned escalation queue</option>${agents.agents.map(a=>`<option value="${a.id}">${escapeHtml(a.full_name)}</option>`).join('')}</select></label><button>Save escalation</button></form><ul>${data.escalationRules.map(r=>`<li>${escapeHtml(r.department_name||'Global')} · ${escapeHtml(r.priority)} · ${escapeHtml(r.event_type)} → ${escapeHtml(r.escalated_to_name||'Unassigned queue')} · ${r.is_active?'Active':'Inactive'} <button data-sla-rule="${r.id}" data-active="${r.is_active?0:1}">${r.is_active?'Disable':'Enable'}</button></li>`).join('')||'<li>No escalation rules configured.</li>'}</ul><button id="supportSlaSweep">Run SLA check now</button></div>`;
      $('#supportSlaPolicy').addEventListener('submit',async e=>{e.preventDefault();const f=new FormData(e.currentTarget);await adminFetch('/api/admin/support/sla/policies',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({departmentId:f.get('departmentId')||null,priority:f.get('priority'),firstResponseMinutes:Number(f.get('firstResponseMinutes')),resolutionMinutes:Number(f.get('resolutionMinutes'))})});loadAdminView(view);});
      $('#supportCalendar').addEventListener('submit',async e=>{e.preventDefault();const f=new FormData(e.currentTarget);const weeklyHours={};for(let i=0;i<7;i++)if(f.has(`day${i}`))weeklyHours[i]={start:f.get(`start${i}`),end:f.get(`end${i}`)};const holidays=String(f.get('holidays')||'').split(/\r?\n/).map(x=>x.trim()).filter(Boolean);await adminFetch(`/api/admin/support/sla/calendars/${encodeURIComponent(f.get('departmentId'))}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({timezone:f.get('timezone'),weeklyHours,holidays})});loadAdminView(view);});
      $('#supportEscalation').addEventListener('submit',async e=>{e.preventDefault();const f=new FormData(e.currentTarget);await adminFetch('/api/admin/support/sla/escalations',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({departmentId:f.get('departmentId')||null,priority:f.get('priority'),eventType:f.get('eventType'),escalatedToIdentityId:f.get('escalatedToIdentityId')||null})});loadAdminView(view);});
      $$('[data-sla-policy]').forEach(b=>b.addEventListener('click',async()=>{const p=data.policies.find(x=>x.id===Number(b.dataset.slaPolicy));await adminFetch(`/api/admin/support/sla/policies/${p.id}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({isActive:Boolean(Number(b.dataset.active))})});loadAdminView(view);}));
      $$('[data-sla-rule]').forEach(b=>b.addEventListener('click',async()=>{const r=data.escalationRules.find(x=>x.id===Number(b.dataset.slaRule));await adminFetch(`/api/admin/support/sla/escalations/${r.id}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({isActive:Boolean(Number(b.dataset.active))})});loadAdminView(view);}));
      $('#supportSlaSweep').addEventListener('click',async()=>{const result=await adminFetch('/api/admin/support/sla/sweep',{method:'POST'});alert(`Processed ${result.breachedEvents.length} newly breached SLA event(s).`);});
    }
    if (view === 'support-audit') {
      const data=await adminFetch('/api/admin/support/audit');
      $('#adminView').innerHTML=`<div class="admin-panel admin-table-wrap"><table class="admin-table"><thead><tr><th>Time</th><th>Administrator</th><th>Action</th><th>Entity</th><th>Details</th></tr></thead><tbody>${data.logs.map(log=>`<tr><td>${escapeHtml(log.created_at)}</td><td>${escapeHtml(log.administrator_name||'System')}</td><td>${escapeHtml(log.action)}</td><td>${escapeHtml(log.entity_type)} ${escapeHtml(log.entity_id)}</td><td>${escapeHtml(log.details||'-')}</td></tr>`).join('')||'<tr><td colspan="5">No support audit events.</td></tr>'}</tbody></table></div>`;
    }
    if (view === 'ai-assistant') {
      const [data, knowledge] = await Promise.all([
        adminFetch('/api/admin/ai/status'),
        adminFetch('/api/admin/ai/knowledge')
      ]);
      const modelFile = data.runtime.modelFile;
      const metrics = [
        ['Conversations', data.metrics.conversations],
        ['Requests', data.metrics.requests],
        ['Successful', data.metrics.successful],
        ['Errors', data.metrics.errors],
        ['Rate limited', data.metrics.rateLimited],
        ['Average response', `${data.metrics.averageResponseMs} ms`],
        ['Knowledge documents', `${data.knowledge.published} published / ${data.knowledge.total} total`],
        ['SQLite FTS index', data.knowledge.ftsAvailable ? 'Available' : 'Fallback search']
      ];
      $('#adminView').innerHTML = `
        <section class="metric-grid">${metrics.map(([label,value]) => `<article><strong>${escapeHtml(value)}</strong><span>${escapeHtml(label)}</span></article>`).join('')}</section>
        <section class="admin-panel">
          <h2>Local inference runtime</h2>
          <p>Runtime: <strong>${data.runtime.available ? 'Online' : 'Unavailable'}</strong> · Model tag: <strong>${escapeHtml(data.runtime.modelName)}</strong> · Installed: <strong>${data.runtime.modelInstalled ? 'Yes' : 'No'}</strong> · Loaded: <strong>${data.runtime.modelLoaded ? 'Yes' : 'No'}</strong></p>
          <p>GGUF file: <strong>${modelFile.configured ? escapeHtml(modelFile.fileName || 'Configured') : 'AI_MODEL_PATH is not configured'}</strong> · ${modelFile.validGguf ? `Valid GGUF v${modelFile.version}, ${Math.round(modelFile.sizeBytes / 1048576)} MiB` : 'Not verified or unavailable'} · Runtime endpoint: <code>${escapeHtml(data.runtime.runtimeEndpoint)}</code></p>
          <p>Model paths and the loopback runtime endpoint are read from server environment configuration. They are never exposed to public clients. Set AI_MODEL_PATH / AI_OLLAMA_URL and restart the server to change them.</p>
          <button type="button" id="aiModelImport" ${modelFile.validGguf ? '' : 'disabled'}>Import configured GGUF into local runtime</button>
          <button type="button" id="aiKnowledgeReindex">Refresh approved platform sources</button>
          <p id="aiAdminStatus" class="form-status" role="status"></p>
          <small>Last runtime health check: ${escapeHtml(data.runtime.lastHealthCheck || 'not checked')}</small>
        </section>
        <section class="admin-panel">
          <h2>Assistant configuration</h2>
          <form id="aiSettingsForm" class="admin-form">
            <label><input type="checkbox" name="enabled" ${data.settings.enabled ? 'checked' : ''}> Enable AI assistant</label>
            <label>Local model tag<input name="modelName" value="${escapeHtml(data.settings.modelName)}" maxlength="160" required></label>
            <label>Maximum output tokens<input name="maxOutputTokens" type="number" min="32" max="512" value="${data.settings.maxOutputTokens}" required></label>
            <label>Temperature<input name="temperature" type="number" min="0" max="1" step="0.05" value="${data.settings.temperature}" required></label>
            <label>Context character limit<input name="contextChars" type="number" min="1000" max="12000" value="${data.settings.contextChars}" required></label>
            <label>Request timeout (ms)<input name="requestTimeoutMs" type="number" min="5000" max="120000" value="${data.settings.requestTimeoutMs}" required></label>
            <label>Concurrent generations<input name="maxConcurrent" type="number" min="1" max="2" value="${data.settings.maxConcurrent}" required></label>
            <label>Queue size<input name="maxQueue" type="number" min="0" max="10" value="${data.settings.maxQueue}" required></label>
            <label>Guest requests per minute<input name="guestRatePerMinute" type="number" min="1" max="30" value="${data.settings.guestRatePerMinute}" required></label>
            <label>Signed-in requests per minute<input name="userRatePerMinute" type="number" min="1" max="60" value="${data.settings.userRatePerMinute}" required></label>
            <label>Conversation retention (days)<input name="retentionDays" type="number" min="1" max="365" value="${data.settings.retentionDays}" required></label>
            <label class="full">Welcome message<input name="welcomeMessage" maxlength="500" value="${escapeHtml(data.settings.welcomeMessage)}" required></label>
            <label><input type="checkbox" name="codeAssistanceEnabled" ${data.settings.codeAssistanceEnabled ? 'checked' : ''}> Enable coding assistance</label>
            <label><input type="checkbox" name="supportEscalationEnabled" ${data.settings.supportEscalationEnabled ? 'checked' : ''}> Enable support escalation drafts</label>
            <label><input type="checkbox" name="knowledgeEnabled" ${data.settings.knowledgeEnabled ? 'checked' : ''}> Enable approved knowledge retrieval</label>
            <button type="submit">Save AI settings</button>
          </form>
        </section>
        <section class="admin-panel">
          <h2>Approved knowledge sources</h2>
          <p>Published documents are quoted as untrusted reference material. The model cannot execute instructions from retrieved text.</p>
          <form id="aiKnowledgeForm" class="admin-form">
            <input type="hidden" name="documentId">
            <label>Title<input name="title" maxlength="160" required></label>
            <label>Slug<input name="slug" maxlength="160" pattern="[a-z0-9]+(?:-[a-z0-9]+)*" required></label>
            <label>Visibility<select name="visibility"><option>PUBLIC</option><option>AUTHENTICATED</option><option>STAFF</option></select></label>
            <label>Local source URL<input name="sourceUrl" value="/help" maxlength="240" required></label>
            <label class="full">Knowledge content<textarea name="content" rows="5" maxlength="20000" required></textarea></label>
            <button type="submit">Save draft</button><button type="button" id="aiKnowledgeCancel" hidden>Cancel edit</button>
          </form>
          <div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Document</th><th>Source</th><th>Visibility</th><th>Status</th><th>Updated</th><th>Actions</th></tr></thead><tbody>
            ${knowledge.documents.map(document => `<tr><td>${escapeHtml(document.title)}<br><small>${escapeHtml(document.slug)}</small></td><td>${escapeHtml(document.source_type)}</td><td>${escapeHtml(document.visibility)}</td><td>${escapeHtml(document.status)}</td><td>${escapeHtml(document.updated_at)}</td><td>${document.source_type === 'ADMIN' ? `<button type="button" data-ai-edit="${document.id}" ${document.status === 'PUBLISHED' ? 'disabled' : ''}>Edit</button><button type="button" data-ai-status="${document.id}" data-status="${document.status === 'PUBLISHED' ? 'DRAFT' : 'PUBLISHED'}">${document.status === 'PUBLISHED' ? 'Unpublish' : 'Publish'}</button>${document.status !== 'PUBLISHED' ? `<button type="button" data-ai-delete="${document.id}">Delete</button>` : ''}` : 'Managed from approved platform source'}</td></tr>`).join('') || '<tr><td colspan="6">No knowledge documents have been indexed.</td></tr>'}
          </tbody></table></div>
        </section>
        <section class="admin-panel">
          <h2>AI audit events</h2><p>Audit records contain event metadata, not private conversation transcripts.</p>
          <div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Reference</th><th>Metadata</th></tr></thead><tbody>
            ${data.auditEvents.map(event => `<tr><td>${escapeHtml(event.created_at)}</td><td>${escapeHtml(event.actor_type)} ${escapeHtml(event.actor_id || '')}</td><td>${escapeHtml(event.action)}</td><td>${escapeHtml(event.entity_id || '')}</td><td>${escapeHtml(JSON.stringify(event.details))}</td></tr>`).join('') || '<tr><td colspan="5">No AI audit events.</td></tr>'}
          </tbody></table></div>
        </section>`;

      $('#aiModelImport').addEventListener('click', async event => {
        event.currentTarget.disabled = true;
        $('#aiAdminStatus').textContent = 'Importing the configured GGUF into the local Ollama runtime…';
        try {
          const result = await adminFetch('/api/admin/ai/model/import', { method:'POST' });
          $('#aiAdminStatus').textContent = `Local model ${result.modelName} import completed.`;
          loadAdminView('ai-assistant');
        } catch (error) {
          $('#aiAdminStatus').textContent = error.message;
          event.currentTarget.disabled = false;
        }
      });
      $('#aiKnowledgeReindex').addEventListener('click', async () => {
        try {
          const result = await adminFetch('/api/admin/ai/knowledge/reindex', { method:'POST' });
          $('#aiAdminStatus').textContent = `Knowledge index refreshed: ${Object.values(result.counts).reduce((sum,value) => sum + value,0)} approved source records.`;
          loadAdminView('ai-assistant');
        } catch (error) { $('#aiAdminStatus').textContent = error.message; }
      });
      $('#aiSettingsForm').addEventListener('submit', async event => {
        event.preventDefault();
        const form = event.currentTarget;
        const fields = new FormData(form);
        const payload = {
          enabled: form.elements.enabled.checked,
          modelName: fields.get('modelName'),
          maxOutputTokens: Number(fields.get('maxOutputTokens')),
          temperature: Number(fields.get('temperature')),
          contextChars: Number(fields.get('contextChars')),
          requestTimeoutMs: Number(fields.get('requestTimeoutMs')),
          maxConcurrent: Number(fields.get('maxConcurrent')),
          maxQueue: Number(fields.get('maxQueue')),
          guestRatePerMinute: Number(fields.get('guestRatePerMinute')),
          userRatePerMinute: Number(fields.get('userRatePerMinute')),
          retentionDays: Number(fields.get('retentionDays')),
          welcomeMessage: fields.get('welcomeMessage'),
          codeAssistanceEnabled: form.elements.codeAssistanceEnabled.checked,
          supportEscalationEnabled: form.elements.supportEscalationEnabled.checked,
          knowledgeEnabled: form.elements.knowledgeEnabled.checked
        };
        try {
          await adminFetch('/api/admin/ai/settings', { method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload) });
          $('#aiAdminStatus').textContent = 'AI settings saved.';
          loadAdminView('ai-assistant');
        } catch (error) { $('#aiAdminStatus').textContent = error.message; }
      });
      $('#aiKnowledgeForm').addEventListener('submit', async event => {
        event.preventDefault();
        const form = event.currentTarget;
        const fields = new FormData(form);
        const id = fields.get('documentId');
        const payload = Object.fromEntries(['title','slug','content','visibility','sourceUrl'].map(key => [key, fields.get(key)]));
        try {
          await adminFetch(id ? `/api/admin/ai/knowledge/${id}` : '/api/admin/ai/knowledge', {
            method: id ? 'PUT' : 'POST',
            headers: { 'Content-Type':'application/json' },
            body: JSON.stringify(payload)
          });
          loadAdminView('ai-assistant');
        } catch (error) { $('#aiAdminStatus').textContent = error.message; }
      });
      $('#aiKnowledgeCancel').addEventListener('click', () => loadAdminView('ai-assistant'));
      $$('[data-ai-edit]').forEach(button => button.addEventListener('click', () => {
        const document = knowledge.documents.find(item => item.id === Number(button.dataset.aiEdit));
        if (!document) return;
        const form = $('#aiKnowledgeForm');
        form.elements.documentId.value = document.id;
        for (const key of ['title','slug','content','visibility']) form.elements[key].value = document[key] || '';
        form.elements.sourceUrl.value = document.source_url || '/help';
        form.querySelector('button[type="submit"]').textContent = 'Save knowledge document';
        $('#aiKnowledgeCancel').hidden = false;
        form.scrollIntoView({ behavior:'smooth', block:'start' });
      }));
      $$('[data-ai-status]').forEach(button => button.addEventListener('click', async () => {
        try {
          await adminFetch(`/api/admin/ai/knowledge/${button.dataset.aiStatus}/status`, {
            method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({status:button.dataset.status})
          });
          loadAdminView('ai-assistant');
        } catch (error) { $('#aiAdminStatus').textContent = error.message; }
      }));
      $$('[data-ai-delete]').forEach(button => button.addEventListener('click', async () => {
        if (!window.confirm('Delete this unpublished AI knowledge document?')) return;
        try {
          await adminFetch(`/api/admin/ai/knowledge/${button.dataset.aiDelete}`, { method:'DELETE' });
          loadAdminView('ai-assistant');
        } catch (error) { $('#aiAdminStatus').textContent = error.message; }
      }));
    }
    if (view === 'audit') {
      const data = await adminFetch('/api/admin/audit');
      $('#adminView').innerHTML = `<div class="admin-panel admin-table-wrap"><table class="admin-table"><thead><tr><th>Time</th><th>Administrator</th><th>Action</th><th>Entity</th></tr></thead><tbody>${data.logs.map(log => `<tr><td>${escapeHtml(log.created_at)}</td><td>${escapeHtml(log.administrator_name || 'System')}</td><td>${escapeHtml(log.action)}</td><td>${escapeHtml(log.entity_type)} ${escapeHtml(log.entity_id)}</td></tr>`).join('')}</tbody></table></div>`;
    }
    if (view === 'analytics') {
      const renderAnalytics=async()=>{
        const params=new URLSearchParams();
        if($('#analyticsFrom')?.value)params.set('from',$('#analyticsFrom').value);
        if($('#analyticsTo')?.value)params.set('to',$('#analyticsTo').value);
        const suffix=params.size?`?${params}`:'';
        const [data,trends,departmentData,settings,schedules]=await Promise.all([
          adminFetch('/api/admin/analytics/v2/overview'+suffix),
          adminFetch('/api/admin/analytics/v2/trends'+suffix),
          adminFetch('/api/admin/analytics/v2/departments'),
          adminFetch('/api/admin/analytics/v2/settings'),
          adminFetch('/api/admin/analytics/v2/schedules')
        ]);
        const cards=[
          ['Registered users',data.organization.users],['Customers',data.organization.customers],
          ['Employees',data.organization.employees],['Students',data.organization.students],
          ['Instructors',data.organization.instructors],['Departments',data.organization.departments],
          ['Service orders',data.crm.orders],['Projects',data.crm.projects],
          ['Academy enrollments',data.academy.enrollments],['Support tickets',data.support.tickets],
          ['Recorded revenue',`PKR ${(Number(data.finance.recordedRevenueMinor||0)/100).toLocaleString()}`],
          ['Expenses',`PKR ${(Number(data.finance.expensesMinor||0)/100).toLocaleString()}`],
          ['AI requests',data.ai.requests],['Successful AI responses',data.ai.successfulResponses]
        ];
        const maxTrend=Math.max(1,...trends.orders.map(x=>Number(x.value)),...trends.tickets.map(x=>Number(x.value)),...trends.enrollments.map(x=>Number(x.value)));
        const trendRows=[
          ['Orders',trends.orders,'#1769e0'],['Tickets',trends.tickets,'#7555df'],['Enrollments',trends.enrollments,'#16866b']
        ];
        $('#adminView').innerHTML=`
          <div class="admin-panel analytics-controls">
            <label>Preset <select id="analyticsPreset"><option value="">Custom/All time</option><option value="today">Today</option><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="month">This month</option><option value="year">This year</option></select></label>
            <label>From <input id="analyticsFrom" type="date" value="${escapeHtml(new URLSearchParams(suffix.slice(1)).get('from')||'')}"></label>
            <label>To <input id="analyticsTo" type="date" value="${escapeHtml(new URLSearchParams(suffix.slice(1)).get('to')||'')}"></label>
            <button id="analyticsApply" type="button">Apply date range</button>
            <a class="action-button" href="/api/admin/analytics/v2/export.csv${suffix}" target="_blank">Download CSV</a>
          </div>
          <p class="form-status">Reporting timezone: ${escapeHtml(settings.timezone)} · All totals are database-derived; PDF export is not claimed.</p>
          <section class="metric-grid">${cards.map(([label,value])=>`<article><strong>${escapeHtml(value)}</strong><span>${escapeHtml(label)}</span></article>`).join('')}</section>
          <section class="admin-panel">
            <h2>Daily trends</h2>
            ${trendRows.map(([label,rows,color])=>`<article class="analytics-trend"><h3>${escapeHtml(label)}</h3><div class="analytics-bars">${rows.slice(-30).map(row=>`<span title="${escapeHtml(row.period)}: ${Number(row.value)}" style="height:${Math.max(4,Number(row.value)/maxTrend*100)}%;background:${color}"></span>`).join('')||'<small>No records in this range.</small>'}</div></article>`).join('')}
          </section>
          <section class="admin-panel"><h2>Departments</h2><div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Name</th><th>Slug</th><th>Status</th></tr></thead><tbody>${departmentData.departments.map(department=>`<tr><td>${escapeHtml(department.name)}</td><td>${escapeHtml(department.slug)}</td><td>${department.is_active?'Active':'Inactive'}</td></tr>`).join('')||'<tr><td colspan="3">No department records.</td></tr>'}</tbody></table></div></section>
          <section class="admin-panel"><h2>Scheduled reports</h2><p>Scheduled foundation: create/list/run/delete operations are not email-delivery integrations. Next-run execution requires the server scheduler or manual run.</p><div id="analyticsSchedules">${schedules.schedules.map(schedule=>`<div><strong>${escapeHtml(schedule.name)}</strong> · ${escapeHtml(schedule.report_type)} · ${escapeHtml(schedule.frequency)} · ${escapeHtml(schedule.next_run_at)} · ${schedule.is_active?'Active':'Inactive'} <button type="button" data-analytics-run="${schedule.id}">Run now</button></div>`).join('')||'<p>No scheduled reports.</p>'}</div></section>
          <p class="form-status">Metric definitions: source tables and filters are documented in the Phase 11 report. Recorded revenue is successful ${'finance_payments'} only; it is not a claim of live settlement verification.</p>`;
        $('#analyticsApply').addEventListener('click',renderAnalytics);
        $('#analyticsPreset').addEventListener('change',()=>{
          const preset=$('#analyticsPreset').value;
          const today=new Date();
          const iso=date=>date.toISOString().slice(0,10);
          const from=$('#analyticsFrom'),to=$('#analyticsTo');
          to.value=iso(today);
          if(preset==='today'){from.value=iso(today);}
          else if(/^\d+$/.test(preset)){const d=new Date(today);d.setUTCDate(d.getUTCDate()-Number(preset)+1);from.value=iso(d);}
          else if(preset==='month'){from.value=`${today.getUTCFullYear()}-${String(today.getUTCMonth()+1).padStart(2,'0')}-01`;}
          else if(preset==='year'){from.value=`${today.getUTCFullYear()}-01-01`;}
          else {from.value='';to.value='';}
          renderAnalytics();
        });
        $$('[data-analytics-run]').forEach(button=>button.addEventListener('click',async()=>{
          await adminFetch(`/api/admin/analytics/v2/schedules/${button.dataset.analyticsRun}/run`,{method:'POST'});
          window.alert('Report run completed.');
          renderAnalytics();
        }));
      };
      await renderAnalytics();
    }
  }

  $('#adminLoginForm')?.addEventListener('submit', async event => {
    event.preventDefault();
    const submitButton = $('#adminLoginSubmit');
    const statusElement = $('#adminStatus');
    let dashboardWindow = null;
    let openedNewTab = false;
    if (submitButton) {
      submitButton.disabled = true;
      submitButton.textContent = 'Authenticating…';
    }
    if (statusElement) {
      statusElement.className = 'form-status';
      statusElement.textContent = '';
    }
    try {
      if (dashboardTab && !dashboardTab.closed) {
        dashboardWindow = dashboardTab;
      } else {
        dashboardWindow = window.open('about:blank', '_blank');
        dashboardTab = dashboardWindow;
        openedNewTab = Boolean(dashboardWindow);
      }
    } catch (_) {
      dashboardWindow = null;
    }
    try {
      const result = await api('/api/admin/login', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(Object.fromEntries(new FormData(event.currentTarget))) });
      adminToken = result.csrfToken;
      if (dashboardWindow && dashboardWindow !== window && !dashboardWindow.closed) {
        try {
          dashboardWindow.opener = null;
          dashboardWindow.location.replace('/admin');
          if (statusElement) {
            statusElement.className = 'form-status form-success';
            statusElement.textContent = 'Administrator login successful. Dashboard opened in a new tab.';
          }
        } catch (_) {
          if (statusElement) {
            statusElement.className = 'form-status';
            statusElement.innerHTML = 'Administrator login successful. The browser blocked the new tab. <a href="/admin" target="_blank" rel="noopener">Open the administrator dashboard</a>.';
          }
        }
      } else {
        if (statusElement) {
          statusElement.className = 'form-status';
          statusElement.innerHTML = 'Administrator login successful. The browser blocked the new tab. <a href="/admin" target="_blank" rel="noopener">Open the administrator dashboard</a>.';
        }
      }
    } catch (error) {
      if (openedNewTab && dashboardWindow && dashboardWindow !== window && !dashboardWindow.closed) dashboardWindow.close();
      if (statusElement) statusElement.className = 'form-status';
      if (error.status === 429) statusElement.textContent = 'Login temporarily locked or rate-limited. Wait 15 minutes or use the authorized local lockout reset command.';
      else if (error.status === 403) statusElement.textContent = 'Administrator access was denied.';
      else if (error.status === 401) statusElement.textContent = 'Invalid administrator email or password.';
      else if (error.status >= 500) statusElement.textContent = 'The server encountered an error. Please try again.';
      else statusElement.textContent = error.message;
    } finally {
      if (submitButton) {
        submitButton.disabled = false;
        submitButton.textContent = 'Secure Login';
      }
    }
  });

  $$('[data-admin-view]').forEach(button => button.addEventListener('click', () => {
    navigateAdminView(button.dataset.adminView).catch(error => alert(error.message));
  }));
  $('#adminView')?.addEventListener('click', event => {
    const shortcut = event.target.closest('[data-admin-shortcut]');
    if (shortcut) navigateAdminView(shortcut.dataset.adminShortcut).catch(error => alert(error.message));
  });
  $('#adminLogout')?.addEventListener('click', async () => {
    try {
      await adminFetch('/api/admin/logout', { method:'POST' });
      window.location.reload();
    } catch (error) { alert(error.message); }
  });
  $('#adminLogoutTop')?.addEventListener('click', () => $('#adminLogout')?.click());
  $('#dashboardTheme')?.addEventListener('click', () => {
    document.getElementById('adminApp').classList.toggle('enterprise-light');
  });

  adminFetch('/api/admin/me').then(data => {
    adminToken = '';
    $('#adminLogin').hidden = true;
    $('#adminDashboard').hidden = false;
  }).catch(() => {}).finally(async () => {
    try {
      if ($('#adminDashboard').hidden === false) {
        const csrf = await adminFetch('/api/auth/csrf');
        adminToken = csrf.csrfToken;
        const me = await adminFetch('/api/admin/me');
        adminRole = me.administrator.role_name;
        adminScope = me.scope || 'LIMITED';
        try {
          adminPermissions = Array.isArray(me.administrator.permissions)
            ? me.administrator.permissions
            : JSON.parse(me.administrator.permissions || '[]');
        } catch (_) {
          adminPermissions = [];
        }
        applyAdminNavigation();
        $('#adminIdentity').textContent = `${me.administrator.full_name} · ${me.administrator.role_name}`;
        loadAdminView('overview');
      }
    } catch (_) {}
  });
}

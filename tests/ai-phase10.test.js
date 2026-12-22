const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const bcrypt = require('bcryptjs');

const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-phase10-'));
process.env.NODE_ENV = 'test';
process.env.APP_URL = 'http://127.0.0.1';
process.env.DATABASE_PATH = path.join(temporaryDirectory, 'phase10-isolated.db');
process.env.UPLOAD_DIR = path.join(temporaryDirectory, 'uploads');

let app;
let db;
let fakeRuntime;
let portalServer;
let lastPromptMessages = [];
let uploadedBlobBytes = 0;
let createdModelRequest = null;

function listen(server) {
  return new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
}

function close(server) {
  return new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

function cookieHeader(response) {
  const setCookies = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [response.headers.get('set-cookie') || ''];
  return setCookies.map(cookie => cookie.split(';')[0]).filter(Boolean).join('; ');
}

async function jsonRequest(port, url, options = {}) {
  return fetch(`http://127.0.0.1:${port}${url}`, options);
}

test('Phase 10 admin management, isolated inference, ownership and escalation draft', async t => {
  fakeRuntime = http.createServer(async (req, res) => {
    if (req.method === 'HEAD' && req.url.startsWith('/api/blobs/')) {
      res.statusCode = 404;
      return res.end();
    }
    if (req.method === 'POST' && req.url.startsWith('/api/blobs/')) {
      for await (const chunk of req) uploadedBlobBytes += chunk.length;
      res.statusCode = 201;
      return res.end();
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/version') return res.end(JSON.stringify({ version: 'test-runtime' }));
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'infinity-creators-qwen2.5-coder:1.5b' }] }));
    if (req.url === '/api/ps') return res.end(JSON.stringify({ models: [] }));
    if (req.url === '/api/chat') {
      lastPromptMessages = JSON.parse(body).messages;
      return res.end(JSON.stringify({
        message: { role: 'assistant', content: 'Study the approved course guide and review the lesson objectives.' },
        prompt_eval_count: 21,
        eval_count: 14
      }));
    }
    if (req.url === '/api/create') {
      createdModelRequest = JSON.parse(body);
      return res.end(JSON.stringify({ status: 'success' }));
    }
    res.statusCode = 404;
    return res.end(JSON.stringify({ error: 'unknown fake runtime route' }));
  });
  await listen(fakeRuntime);
  process.env.AI_OLLAMA_URL = `http://127.0.0.1:${fakeRuntime.address().port}`;

  app = require('../src/app');
  ({ db } = require('../src/db/database'));
  portalServer = app.listen(0);
  await new Promise(resolve => portalServer.once('listening', resolve));
  const port = portalServer.address().port;
  const suffix = `${process.pid}-${Date.now()}`;
  const request = (url, options) => jsonRequest(port, url, options);

  t.after(async () => {
    await close(portalServer);
    await close(fakeRuntime);
    db.close();
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
    delete process.env.AI_OLLAMA_URL;
    delete process.env.AI_MODEL_PATH;
  });

  const superAdminRole = db.prepare("SELECT id FROM roles WHERE name='SUPER_ADMIN'").get();
  const adminEmail = `phase10-admin-${suffix}@example.test`;
  const adminPassword = `Phase10-${suffix}-Password!`;
  db.prepare('INSERT INTO administrators (full_name,email,password_hash,role_id,is_active) VALUES (?,?,?,?,1)')
    .run('Phase 10 Test Admin', adminEmail, await bcrypt.hash(adminPassword, 8), superAdminRole.id);
  const login = await request('/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: adminEmail, password: adminPassword })
  });
  assert.equal(login.status, 200);
  const adminCookie = cookieHeader(login);
  const csrfResponse = await request('/api/auth/csrf', { headers: { Cookie: adminCookie } });
  const adminCsrf = (await csrfResponse.json()).csrfToken;
  const adminHeaders = {
    'Content-Type': 'application/json',
    'X-CSRF-Token': adminCsrf,
    Cookie: adminCookie
  };
  const adminPost = (url, body, method = 'POST') => request(url, {
    method,
    headers: adminHeaders,
    body: JSON.stringify(body)
  });

  const adminPage = await request('/admin');
  assert.equal(adminPage.status, 200);
  const adminHtml = await adminPage.text();
  assert.match(adminHtml, /data-admin-view="ai-assistant"/);
  assert.match(adminHtml, /ai-assistant\.js/);
  assert.match(adminHtml, /ai-assistant\.css/);
  const publicPage = await request('/services');
  assert.match(await publicPage.text(), /ai-assistant\.js/);

  const statusResponse = await request('/api/admin/ai/status', { headers: { Cookie: adminCookie } });
  assert.equal(statusResponse.status, 200);
  const status = await statusResponse.json();
  assert.equal(status.runtime.available, true);
  assert.equal(status.runtime.modelInstalled, true);
  assert.equal(status.metrics.requests, 0);

  const modelPath = path.join(temporaryDirectory, 'phase10-test-model.gguf');
  const modelHeader = Buffer.alloc(24);
  modelHeader.write('GGUF', 0, 'ascii');
  modelHeader.writeUInt32LE(3, 4);
  modelHeader.writeBigUInt64LE(339n, 8);
  modelHeader.writeBigUInt64LE(26n, 16);
  fs.writeFileSync(modelPath, modelHeader);
  fs.truncateSync(modelPath, 64 * 1024 * 1024);
  process.env.AI_MODEL_PATH = modelPath;
  const importModel = await adminPost('/api/admin/ai/model/import', {});
  assert.equal(importModel.status, 200);
  assert.equal(uploadedBlobBytes, 64 * 1024 * 1024);
  assert.equal(createdModelRequest.model, status.settings.modelName);
  assert.equal(createdModelRequest.files['phase10-test-model.gguf'].startsWith('sha256:'), true);
  assert.equal(fs.existsSync(modelPath), true);

  const csrfDenied = await request('/api/admin/ai/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ welcomeMessage: 'Updated test welcome' })
  });
  assert.equal(csrfDenied.status, 403);
  const updateSettings = await adminPost('/api/admin/ai/settings', { welcomeMessage: 'Welcome to the isolated learning assistant.' }, 'PUT');
  assert.equal(updateSettings.status, 200);

  const createKnowledge = await adminPost('/api/admin/ai/knowledge', {
    title: 'Phase 10 Learning Guide',
    slug: `phase10-learning-guide-${suffix}`,
    content: 'The quartz curriculum uses clear lesson objectives, short practice activities, and review questions.',
    visibility: 'PUBLIC',
    sourceUrl: '/help'
  });
  assert.equal(createKnowledge.status, 201);
  const documentId = (await createKnowledge.json()).documentId;
  const publishKnowledge = await adminPost(`/api/admin/ai/knowledge/${documentId}/status`, { status: 'PUBLISHED' });
  assert.equal(publishKnowledge.status, 200);
  const { queryKnowledge } = require('../src/ai/service');
  assert.equal(queryKnowledge(db, 'quartz curriculum', 'GUEST').some(document => document.title === 'Phase 10 Learning Guide'), true);

  const guestSessionResponse = await request('/api/ai/session');
  const guestCookie = cookieHeader(guestSessionResponse);
  const guestSession = await guestSessionResponse.json();
  const createConversation = await request('/api/ai/conversations', {
    method: 'POST',
    headers: { Cookie: guestCookie, 'X-CSRF-Token': guestSession.csrfToken, 'Content-Type': 'application/json' },
    body: '{}'
  });
  assert.equal(createConversation.status, 201);
  const conversationId = (await createConversation.json()).conversation.id;
  const missingCsrf = await request('/api/ai/chat', {
    method: 'POST',
    headers: { Cookie: guestCookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ conversationId, clientMessageId: `missing-${suffix}`, message: 'How do I study the curriculum?' })
  });
  assert.equal(missingCsrf.status, 401);

  const chat = await request('/api/ai/chat', {
    method: 'POST',
    headers: { Cookie: guestCookie, 'X-CSRF-Token': guestSession.csrfToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ conversationId, clientMessageId: `valid-${suffix}`, message: 'How do I study the quartz curriculum?' })
  });
  assert.equal(chat.status, 200);
  assert.match((await chat.json()).message.content, /lesson objectives/);
  assert.equal(lastPromptMessages.some(message => message.content.includes('quartz curriculum')), true);

  const otherGuestResponse = await request('/api/ai/session');
  const otherGuestCookie = cookieHeader(otherGuestResponse);
  const otherGuest = await otherGuestResponse.json();
  const deniedConversation = await request(`/api/ai/conversations/${conversationId}/messages`, {
    headers: { Cookie: otherGuestCookie }
  });
  assert.equal(deniedConversation.status, 404);
  assert.ok(otherGuest.csrfToken);

  const password = `Phase10-Student-${suffix}!`;
  const register = await request('/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: 'Phase 10 Student',
      username: `phase10-student-${suffix}`,
      email: `phase10-student-${suffix}@example.test`,
      password,
      confirmPassword: password,
      country: 'Pakistan',
      city: 'Lahore',
      accountType: 'STUDENT'
    })
  });
  assert.equal(register.status, 201);
  const studentCookie = cookieHeader(register);
  const studentAdminStatus = await request('/api/admin/ai/status', { headers: { Cookie: studentCookie } });
  assert.equal(studentAdminStatus.status, 401);
  const studentCsrfResponse = await request('/api/auth/csrf', { headers: { Cookie: studentCookie } });
  const studentCsrf = (await studentCsrfResponse.json()).csrfToken;
  const studentAssistantSession = await request('/api/ai/session', { headers: { Cookie: studentCookie } });
  const studentAssistant = await studentAssistantSession.json();
  const studentConversation = await request('/api/ai/conversations', {
    method: 'POST',
    headers: { Cookie: studentCookie, 'X-CSRF-Token': studentCsrf, 'Content-Type': 'application/json' },
    body: '{}'
  });
  assert.equal(studentConversation.status, 201);
  const studentConversationId = (await studentConversation.json()).conversation.id;
  const draftResponse = await request('/api/ai/support-drafts', {
    method: 'POST',
    headers: { Cookie: studentCookie, 'X-CSRF-Token': studentAssistant.csrfToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ conversationId: studentConversationId })
  });
  assert.equal(draftResponse.status, 400);
  const studentChat = await request('/api/ai/chat', {
    method: 'POST',
    headers: { Cookie: studentCookie, 'X-CSRF-Token': studentAssistant.csrfToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ conversationId: studentConversationId, clientMessageId: `student-${suffix}`, message: 'I need help using the course lessons.' })
  });
  assert.equal(studentChat.status, 200);
  const supportDraft = await request('/api/ai/support-drafts', {
    method: 'POST',
    headers: { Cookie: studentCookie, 'X-CSRF-Token': studentAssistant.csrfToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ conversationId: studentConversationId })
  });
  assert.equal(supportDraft.status, 201);
  const draft = await supportDraft.json();
  const duplicateDraft = await request('/api/ai/support-drafts', {
    method: 'POST',
    headers: { Cookie: studentCookie, 'X-CSRF-Token': studentAssistant.csrfToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ conversationId: studentConversationId })
  });
  assert.equal(duplicateDraft.status, 200);
  assert.equal((await duplicateDraft.json()).draftId, draft.draftId);
  const studentDraft = await request(`/api/ai/support-drafts/${draft.draftId}`, { headers: { Cookie: studentCookie } });
  assert.equal(studentDraft.status, 200);
});

const fs = require('node:fs');
const path = require('node:path');

function isPostgresDatabase(db) {
  return Boolean(db && typeof db.query === 'function');
}

function toPostgresPlaceholders(sql) {
  let index = 0;
  return sql.replace(/\?/g, () => `$${++index}`);
}

function sqliteAll(db, sql, params = []) {
  return db.prepare(sql).all(...params);
}

function sqliteOne(db, sql, params = []) {
  return db.prepare(sql).get(...params);
}

function sqliteRun(db, sql, params = []) {
  return db.prepare(sql).run(...params);
}

async function dbAll(db, sql, params = []) {
  if (isPostgresDatabase(db)) {
    const result = await db.query(toPostgresPlaceholders(sql), params);
    return result.rows;
  }
  return sqliteAll(db, sql, params);
}

async function dbOne(db, sql, params = []) {
  if (isPostgresDatabase(db)) {
    const result = await db.query(toPostgresPlaceholders(sql), params);
    return result.rows[0] || undefined;
  }
  return sqliteOne(db, sql, params);
}

async function dbRun(db, sql, params = []) {
  if (isPostgresDatabase(db)) {
    return db.query(toPostgresPlaceholders(sql), params);
  }
  return sqliteRun(db, sql, params);
}

const WELCOME_MESSAGE = "Hello! I'm Infinity Creators AI Assistant. I can help you navigate our platform, understand our services, explore courses, track your orders, and solve technical problems.";
const DEFAULT_DOCUMENTS = [
  {
    slug: 'platform-overview',
    title: 'Infinity Creators platform overview',
    content: 'Infinity Creators provides credential verification, a Skills Academy, creative and business services, customer accounts, finance workflows, and customer support. Use the platform navigation to open each division. The assistant explains platform workflows but does not approve official records or perform financial actions.',
    sourceUrl: '/'
  },
  {
    slug: 'account-registration',
    title: 'Registration and account access',
    content: 'Create a customer or student account from the Registration pages, then sign in through the account login page. Use Forgot Password if access is lost. Account and dashboard pages require authentication. Do not share passwords or session codes in chat.',
    sourceUrl: '/register'
  },
  {
    slug: 'service-order-process',
    title: 'Creative service orders and quotations',
    content: 'Browse active services and their configured packages at /services. Sign in before submitting a request at /service-order. The order form shows the configured package and add-on price. If a custom quote is needed, staff prepare a quotation for customer review. Only an authorized person can approve it; the assistant cannot create or approve an official quotation.',
    sourceUrl: '/services'
  },
  {
    slug: 'payments-and-refunds',
    title: 'Payments and refunds',
    content: 'Review invoices and payment history from your authenticated account. Payment status must be read from the account record. Refund requests require the configured Finance review and approval process. The assistant cannot confirm a payment, approve a refund, or change any financial record.',
    sourceUrl: '/account'
  },
  {
    slug: 'verification-and-certificates',
    title: 'Verification and certificates',
    content: 'Use the Verification page to check a credential with its public verification reference. Only published verification information is shown publicly. Account holders can find their own credentials in their account. The assistant cannot issue, approve, revoke, or alter certificates and cannot provide examination answer keys.',
    sourceUrl: '/verify'
  },
  {
    slug: 'academy-course-learning',
    title: 'Skills Academy courses and learning',
    content: 'Browse published courses in the Skills Academy. Enrolled students use the student dashboard to continue from their last lesson, open published course modules, submit assignments, and view released results. Course progress and assignment details are private to the enrolled student. The assistant cannot change grades or reveal another student’s information.',
    sourceUrl: '/INFINITY-CREATORS/divisions/academy/index.html'
  },
  {
    slug: 'customer-support',
    title: 'Customer support and complaints',
    content: 'Sign in and open /support to create or follow a support ticket, add a reply, submit a complaint, and review customer-visible updates. Internal staff notes are not customer-visible. An AI-generated ticket summary is only a draft; review and explicitly confirm it on the support form before submission. For urgent matters, use the existing support process.',
    sourceUrl: '/support'
  },
  {
    slug: 'platform-navigation',
    title: 'Platform navigation',
    content: 'The main Infinity Creators website controller provides navigation to the organization homepage, Verification Division, Skills Academy, registration, account pages, service catalogue, customer support, and administration. Public pages explain general workflows. Sign in for private customer or student records.',
    sourceUrl: '/'
  }
];

function readSettings(db) {
  if (isPostgresDatabase(db)) {
    return (async () => {
      const rows = await dbAll(db, 'SELECT key,value FROM ai_settings');
      return buildSettings(rows);
    })();
  }
  const rows = sqliteAll(db, 'SELECT key,value FROM ai_settings');
  return buildSettings(rows);
}

function buildSettings(rows) {
  const values = Object.fromEntries(rows.map(row => [row.key, row.value]));
  const numberSetting = (key, fallback, min, max) => {
    const value = Number(values[key]);
    return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
  };
  const boolSetting = (key, fallback = false) => values[key] === undefined ? fallback : values[key] === 'true';
  return {
    enabled: boolSetting('enabled', true),
    modelName: values.modelName || process.env.AI_MODEL_NAME || 'infinity-creators-qwen2.5-coder:1.5b',
    maxOutputTokens: numberSetting('maxOutputTokens', 256, 32, 512),
    temperature: numberSetting('temperature', 0.3, 0, 1),
    contextChars: numberSetting('contextChars', 7000, 1000, 12000),
    requestTimeoutMs: numberSetting('requestTimeoutMs', 90000, 5000, 120000),
    maxConcurrent: numberSetting('maxConcurrent', 1, 1, 2),
    maxQueue: numberSetting('maxQueue', 3, 0, 10),
    guestRatePerMinute: numberSetting('guestRatePerMinute', 4, 1, 30),
    userRatePerMinute: numberSetting('userRatePerMinute', 12, 1, 60),
    retentionDays: numberSetting('retentionDays', 90, 1, 365),
    welcomeMessage: values.welcomeMessage || WELCOME_MESSAGE,
    codeAssistanceEnabled: boolSetting('codeAssistanceEnabled', true),
    supportEscalationEnabled: boolSetting('supportEscalationEnabled', true),
    knowledgeEnabled: boolSetting('knowledgeEnabled', true)
  };
}

async function upsertDocument(db, document) {
  const existing = await dbOne(db,
    'SELECT id,title,content,source_url,visibility,status FROM ai_knowledge_documents WHERE source_type=? AND source_key=?',
    [document.sourceType, document.sourceKey]);
  if (!existing) {
    await dbRun(db, `
      INSERT INTO ai_knowledge_documents
        (slug,title,content,source_type,source_key,source_url,visibility,status,updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [document.slug, document.title, document.content, document.sourceType, document.sourceKey,
      document.sourceUrl, document.visibility || 'PUBLIC', document.status || 'PUBLISHED', new Date().toISOString()]);
    return;
  }
  if (existing.title !== document.title || existing.content !== document.content
      || existing.source_url !== document.sourceUrl || existing.visibility !== (document.visibility || 'PUBLIC')
      || existing.status !== (document.status || 'PUBLISHED')) {
    await dbRun(db, `
      UPDATE ai_knowledge_documents
      SET slug=?,title=?,content=?,source_url=?,visibility=?,status=?,updated_at=?
      WHERE id=?
    `, [document.slug, document.title, document.content, document.sourceUrl,
      document.visibility || 'PUBLIC', document.status || 'PUBLISHED', new Date().toISOString(), existing.id]);
  }
}

function plainText(value, maxLength = 4000) {
  return String(value || '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function formatMinorAmount(amount, currency) {
  const value = Number(amount);
  if (!Number.isSafeInteger(value) || value < 0) return `configured ${currency} amount`;
  return `${currency} ${(value / 100).toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

async function syncKnowledgeIndex(db) {
  for (const document of DEFAULT_DOCUMENTS) {
    await upsertDocument(db, {
      ...document,
      sourceType: 'PLATFORM',
      sourceKey: document.slug,
      visibility: 'PUBLIC',
      status: 'PUBLISHED'
    });
  }

  const articles = await dbAll(db, `
    SELECT id,title,slug,category,summary,content
    FROM help_articles WHERE status='PUBLISHED'
    ORDER BY updated_at DESC,id DESC LIMIT 300
  `);
  for (const article of articles) {
    await upsertDocument(db, {
      slug: `help-${article.slug}`,
      title: article.title,
      content: `${article.category}. ${article.summary || ''} ${plainText(article.content)}`,
      sourceType: 'HELP_ARTICLE',
      sourceKey: `help:${article.id}`,
      sourceUrl: `/help?article=${encodeURIComponent(article.slug)}`,
      visibility: 'PUBLIC',
      status: 'PUBLISHED'
    });
  }
  await dbRun(db, `
    UPDATE ai_knowledge_documents SET status='ARCHIVED',updated_at=?
    WHERE source_type='HELP_ARTICLE' AND status='PUBLISHED'
      AND source_key NOT IN (SELECT 'help:' || id FROM help_articles WHERE status='PUBLISHED')
  `, [new Date().toISOString()]);

  const faqs = await dbAll(db, `
    SELECT id,category,question,answer FROM support_faqs
    WHERE is_published=1 ORDER BY sort_order,question LIMIT 500
  `);
  for (const faq of faqs) {
    await upsertDocument(db, {
      slug: `faq-${faq.id}`,
      title: faq.question,
      content: `${faq.category}. ${plainText(faq.answer, 3000)}`,
      sourceType: 'FAQ',
      sourceKey: `faq:${faq.id}`,
      sourceUrl: '/help',
      visibility: 'PUBLIC',
      status: 'PUBLISHED'
    });
  }
  await dbRun(db, `
    UPDATE ai_knowledge_documents SET status='ARCHIVED',updated_at=?
    WHERE source_type='FAQ' AND status='PUBLISHED'
      AND source_key NOT IN (SELECT 'faq:' || id FROM support_faqs WHERE is_published=1)
  `, [new Date().toISOString()]);

  const services = await dbAll(db, `
    SELECT id,name,slug,description,currency,pricing_type,indicative_price_minor,estimated_days
    FROM crm_services WHERE is_active=1 AND is_public=1 ORDER BY name LIMIT 200
  `);
  const serviceIds = services.map(service => service.id);
  const packagesByService = new Map();
  const addonsByService = new Map();
  if (serviceIds.length) {
    const marks = serviceIds.map(() => '?').join(',');
    for (const item of await dbAll(db, `
      SELECT service_id,name,description,price_minor,currency,delivery_days,included_features
      FROM service_packages WHERE service_id IN (${marks}) AND is_active=1 AND is_public=1
      ORDER BY sort_order,name
    `, serviceIds)) {
      if (!packagesByService.has(item.service_id)) packagesByService.set(item.service_id, []);
      packagesByService.get(item.service_id).push(item);
    }
    for (const item of await dbAll(db, `
      SELECT service_id,name,description,price_minor,currency
      FROM service_addons WHERE service_id IN (${marks}) AND is_active=1 AND is_public=1
      ORDER BY name
    `, serviceIds)) {
      if (!addonsByService.has(item.service_id)) addonsByService.set(item.service_id, []);
      addonsByService.get(item.service_id).push(item);
    }
  }
  for (const service of services) {
    const packages = packagesByService.get(service.id) || [];
    const addons = addonsByService.get(service.id) || [];
    const packageText = packages.map(item => {
      let features = [];
      try { features = JSON.parse(item.included_features || '[]'); } catch (error) {}
      return `Package ${item.name}: ${plainText(item.description, 700)} Price ${formatMinorAmount(item.price_minor, item.currency)}; delivery ${item.delivery_days} days. Features: ${features.map(feature => plainText(feature, 150)).join(', ')}.`;
    }).join(' ');
    const addonText = addons.map(item => `Add-on ${item.name}: ${plainText(item.description, 500)} Price ${formatMinorAmount(item.price_minor, item.currency)}.`).join(' ');
    await upsertDocument(db, {
      slug: `service-${service.slug}`,
      title: service.name,
      content: `${plainText(service.description, 1800)} Pricing type: ${service.pricing_type}. Starting price: ${formatMinorAmount(service.indicative_price_minor, service.currency)}. Estimated duration: ${service.estimated_days} days. ${packageText} ${addonText}`,
      sourceType: 'SERVICE',
      sourceKey: `service:${service.id}`,
      sourceUrl: `/service-order?service=${encodeURIComponent(service.slug)}`,
      visibility: 'PUBLIC',
      status: 'PUBLISHED'
    });
  }
  await dbRun(db, `
    UPDATE ai_knowledge_documents SET status='ARCHIVED',updated_at=?
    WHERE source_type='SERVICE' AND status='PUBLISHED'
      AND source_key NOT IN (
        SELECT 'service:' || id FROM crm_services WHERE is_active=1 AND is_public=1
      )
  `, [new Date().toISOString()]);

  const courses = await dbAll(db, `
    SELECT id,slug,title,description,difficulty,duration_minutes,access_type,price_minor,currency
    FROM academy_courses WHERE status='PUBLISHED' ORDER BY title LIMIT 300
  `);
  for (const course of courses) {
    await upsertDocument(db, {
      slug: `course-${course.slug}`,
      title: course.title,
      content: `${plainText(course.description, 2000)} Difficulty: ${course.difficulty}. Duration: ${course.duration_minutes} minutes. Access type: ${course.access_type}. Published course record; enrollment and progress are private and are only retrieved for the signed-in student.`,
      sourceType: 'COURSE',
      sourceKey: `course:${course.id}`,
      sourceUrl: `/academy/learn/${encodeURIComponent(course.slug)}`,
      visibility: 'PUBLIC',
      status: 'PUBLISHED'
    });
  }
  await dbRun(db, `
    UPDATE ai_knowledge_documents SET status='ARCHIVED',updated_at=?
    WHERE source_type='COURSE' AND status='PUBLISHED'
      AND source_key NOT IN (SELECT 'course:' || id FROM academy_courses WHERE status='PUBLISHED')
  `, [new Date().toISOString()]);

  return {
    platform: DEFAULT_DOCUMENTS.length,
    helpArticles: articles.length,
    faqs: faqs.length,
    services: services.length,
    courses: courses.length
  };
}

function queryKnowledge(db, query, ownerType, enabled = true, limit = 5) {
  if (!enabled) return [];
  const terms = [...new Set((String(query).toLocaleLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || []).slice(0, 8))];
  if (!terms.length) return [];
  const visibility = ownerType === 'ADMIN'
    ? ['PUBLIC', 'AUTHENTICATED', 'STAFF']
    : ownerType === 'RECIPIENT' ? ['PUBLIC', 'AUTHENTICATED'] : ['PUBLIC'];
  if (isPostgresDatabase(db)) {
    return (async () => {
      const visibilityPlaceholders = visibility.map((_, index) => `$${index + 2}`).join(',');
      const result = await db.query(`
        SELECT d.title,d.content,d.source_url AS "sourceUrl",d.visibility
        FROM ai_knowledge_documents d
        WHERE d.status='PUBLISHED'
          AND d.visibility IN (${visibilityPlaceholders})
          AND d.search_vector @@ plainto_tsquery('english',$1)
        ORDER BY ts_rank_cd(d.search_vector,plainto_tsquery('english',$1)) DESC,
                 d.updated_at DESC
        LIMIT $${visibility.length + 2}
      `, [terms.join(' '), ...visibility, limit]);
      return result.rows;
    })();
  }
  const placeholders = visibility.map(() => '?').join(',');
  const ftsQuery = terms.map(term => `"${term.replace(/"/g, '""')}"`).join(' OR ');
  try {
    return sqliteAll(db, `
      SELECT d.title,d.content,d.source_url AS sourceUrl,d.visibility
      FROM ai_knowledge_fts f JOIN ai_knowledge_documents d ON d.id=f.rowid
      WHERE ai_knowledge_fts MATCH ? AND d.status='PUBLISHED' AND d.visibility IN (${placeholders})
      ORDER BY bm25(ai_knowledge_fts) LIMIT ?
    `, [ftsQuery, ...visibility, limit]);
  } catch (error) {
    if (!/ai_knowledge_fts|no such table|fts5/i.test(String(error.message))) throw error;
    const clauses = terms.map(() => '(lower(d.title) LIKE ? OR lower(d.content) LIKE ?)').join(' OR ');
    const params = terms.flatMap(term => [`%${term}%`, `%${term}%`]);
    return sqliteAll(db, `
      SELECT d.title,d.content,d.source_url AS sourceUrl,d.visibility FROM ai_knowledge_documents d
      WHERE d.status='PUBLISHED' AND d.visibility IN (${placeholders}) AND (${clauses})
      ORDER BY d.updated_at DESC LIMIT ?
    `, [...visibility, ...params, limit]);
  }
}

function safeRuntimeBaseUrl(value = process.env.AI_OLLAMA_URL || 'http://127.0.0.1:11434') {
  let url;
  try { url = new URL(value); } catch (error) {
    const failure = new Error('AI runtime URL is invalid');
    failure.code = 'AI_RUNTIME_CONFIG_INVALID';
    throw failure;
  }
  if (!['http:', 'https:'].includes(url.protocol)
      || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      || url.username || url.password || url.search || url.hash) {
    const failure = new Error('AI runtime must use a loopback URL without credentials');
    failure.code = 'AI_RUNTIME_CONFIG_INVALID';
    throw failure;
  }
  return url.toString().replace(/\/+$/, '');
}

function modelFileStatus(modelPath = process.env.AI_MODEL_PATH, projectRoot = process.cwd()) {
  if (!modelPath) return { configured: false, exists: false, validGguf: false, fileName: null, sizeBytes: 0 };
  const resolved = path.resolve(modelPath);
  const publicRoot = path.resolve(projectRoot, 'public') + path.sep;
  if (resolved.toLowerCase().startsWith(publicRoot.toLowerCase())) {
    return { configured: true, exists: false, validGguf: false, fileName: path.basename(resolved), sizeBytes: 0 };
  }
  try {
    const stat = fs.statSync(resolved);
    if (!stat.isFile()) return { configured: true, exists: false, validGguf: false, fileName: path.basename(resolved), sizeBytes: 0 };
    const fd = fs.openSync(resolved, 'r');
    let header;
    try {
      header = Buffer.alloc(24);
      if (fs.readSync(fd, header, 0, header.length, 0) !== header.length) {
        return { configured: true, exists: true, validGguf: false, fileName: path.basename(resolved), sizeBytes: stat.size };
      }
    } finally { fs.closeSync(fd); }
    const validGguf = header.toString('ascii', 0, 4) === 'GGUF'
      && [2, 3].includes(header.readUInt32LE(4))
      && header.readBigUInt64LE(8) > 0n
      && header.readBigUInt64LE(16) > 0n
      && stat.size >= 64 * 1024 * 1024;
    return {
      configured: true,
      exists: true,
      validGguf,
      format: validGguf ? 'GGUF' : null,
      version: validGguf ? header.readUInt32LE(4) : null,
      tensorCount: validGguf ? Number(header.readBigUInt64LE(8)) : 0,
      metadataCount: validGguf ? Number(header.readBigUInt64LE(16)) : 0,
      fileName: path.basename(resolved),
      sizeBytes: stat.size
    };
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'EACCES') {
      return { configured: true, exists: false, validGguf: false, fileName: path.basename(resolved), sizeBytes: 0 };
    }
    throw error;
  }
}

async function fetchRuntimeJson(pathname, options = {}, timeoutMs = 5000) {
  const baseUrl = safeRuntimeBaseUrl();
  const response = await fetch(`${baseUrl}${pathname}`, {
    ...options,
    signal: options.signal || AbortSignal.timeout(timeoutMs)
  });
  if (!response.ok) {
    const error = new Error('Local AI runtime returned an unsuccessful response');
    error.code = 'AI_RUNTIME_HTTP_ERROR';
    error.status = response.status;
    throw error;
  }
  return response.json();
}

async function runtimeStatus(modelName, projectRoot) {
  const file = modelFileStatus(process.env.AI_MODEL_PATH, projectRoot);
  try {
    const [version, tags, running] = await Promise.all([
      fetchRuntimeJson('/api/version'),
      fetchRuntimeJson('/api/tags'),
      fetchRuntimeJson('/api/ps')
    ]);
    const installedModels = Array.isArray(tags.models) ? tags.models : [];
    const isInstalled = installedModels.some(model => model.name === modelName || model.model === modelName);
    const activeModels = Array.isArray(running.models) ? running.models : [];
    return {
      available: true,
      version: String(version.version || 'unknown').slice(0, 50),
      modelName,
      modelInstalled: isInstalled,
      modelLoaded: activeModels.some(model => model.name === modelName || model.model === modelName),
      modelFile: file,
      runtimeEndpoint: safeRuntimeBaseUrl(),
      lastHealthCheck: new Date().toISOString()
    };
  } catch (error) {
    return {
      available: false,
      version: null,
      modelName,
      modelInstalled: false,
      modelLoaded: false,
      modelFile: file,
      runtimeEndpoint: (() => { try { return safeRuntimeBaseUrl(); } catch (configError) { return 'invalid loopback configuration'; } })(),
      lastHealthCheck: new Date().toISOString(),
      errorCode: error.code || 'AI_RUNTIME_UNAVAILABLE'
    };
  }
}

async function infer(messages, settings, signal) {
  const response = await fetchRuntimeJson('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify({
      model: settings.modelName,
      messages,
      stream: false,
      keep_alive: '5m',
      options: {
        temperature: settings.temperature,
        num_ctx: Math.min(4096, settings.contextChars),
        num_predict: settings.maxOutputTokens
      }
    }),
    signal
  }, settings.requestTimeoutMs);
  const content = response.message?.content;
  if (typeof content !== 'string' || !content.trim()) {
    const error = new Error('Local AI runtime returned no assistant text');
    error.code = 'AI_RUNTIME_INVALID_RESPONSE';
    throw error;
  }
  return {
    content: content.trim().slice(0, 16000),
    promptTokens: Number.isSafeInteger(response.prompt_eval_count) ? response.prompt_eval_count : null,
    completionTokens: Number.isSafeInteger(response.eval_count) ? response.eval_count : null
  };
}

module.exports = {
  DEFAULT_DOCUMENTS,
  WELCOME_MESSAGE,
  formatMinorAmount,
  infer,
  modelFileStatus,
  plainText,
  queryKnowledge,
  readSettings,
  runtimeStatus,
  safeRuntimeBaseUrl,
  syncKnowledgeIndex
};

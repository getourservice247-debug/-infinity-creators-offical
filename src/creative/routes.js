const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const fileTypes = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.zip': 'application/zip'
};
const assetTypes = new Set(['REFERENCE', 'SOURCE', 'DRAFT', 'PREVIEW', 'FINAL']);

function registerCreativeRoutes(app, deps) {
  const {
    db, projectRoot, uploadStorage, requireSession, requireCsrf, requirePermission,
    requireCrmOrderScope, memoryUpload, unifiedIdentity, audit,
    notifyUnifiedRecipient, validCrmFileSignature, safeDownloadFilename, safeJson,
    canManageAllCrm
  } = deps;

  const parseArray = value => {
    if (Array.isArray(value)) return value;
    if (typeof value !== 'string') return [];
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };
  const booleanValue = (value, fallback = false) => {
    if (value === undefined || value === null || value === '') return fallback;
    return value === true || value === 1 || value === '1' || value === 'true';
  };
  const slugify = value => String(value || '').trim().toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 100);
  const validMoney = value => Number.isSafeInteger(Number(value)) && Number(value) >= 0;
  const validDate = value => !value || (/^\d{4}-\d{2}-\d{2}$/.test(String(value)) &&
    Number.isFinite(Date.parse(`${value}T00:00:00Z`)) &&
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value);
  const now = () => new Date().toISOString();
  const serviceIdentity = async req => (await unifiedIdentity(req))?.id || null;

  const postgres = Boolean(db && typeof db.query === 'function' && typeof db.transaction === 'function');

  function toSqlite(sql) {
    return sql
      .replace(/\$(\d+)/g, '?')
      .replace(/=\s*(TRUE|FALSE)\b/gi, (_match, value) => `=${value.toUpperCase() === 'TRUE' ? '1' : '0'}`)
      .replace(/\b(TRUE|FALSE)\b/gi, (_match, value) => value.toUpperCase() === 'TRUE' ? '1' : '0');
  }

  function numberPlaceholders(sql) {
    let index = 0;
    return sql.replace(/\?/g, () => `$${++index}`);
  }

  function postgresSql(sql) {
    return numberPlaceholders(sql
      .replace(/=\s*(TRUE|FALSE)\b/gi, (_match, value) => `= ${value.toUpperCase()}`)
      .replace(/\bIS\s+(TRUE|FALSE)\b/gi, (_match, value) => `IS ${value.toUpperCase()}`));
  }

  async function all(client, sql, params = []) {
    if (postgres) {
      const result = await client.query(postgresSql(sql), params);
      return result.rows || [];
    }
    return client.prepare(toSqlite(sql)).all(...params);
  }

  async function get(client, sql, params = []) {
    if (postgres) {
      const result = await client.query(postgresSql(sql), params);
      return result.rows?.[0] || null;
    }
    return client.prepare(toSqlite(sql)).get(...params) || null;
  }

  async function run(client, sql, params = []) {
    if (postgres) return client.query(postgresSql(sql), params);
    return client.prepare(toSqlite(sql)).run(...params);
  }

  async function insertReturning(client, sql, params = []) {
    if (postgres) {
      const statement = `${sql.replace(/;\s*$/, '')} RETURNING id`;
      const result = await client.query(postgresSql(statement), params);
      return Number(result.rows?.[0]?.id);
    }
    const result = await run(client, sql, params);
    return Number(result.lastInsertRowid);
  }

  async function transaction(work) {
    if (postgres) return db.transaction(async client => work(client));
    beginImmediate();
    try {
      const result = await work(db);
      commitImmediate();
      return result;
    } catch (error) {
      rollbackImmediate();
      throw error;
    }
  }

  function beginImmediate() {
    if (!postgres) db.exec('BEGIN IMMEDIATE');
  }
  function commitImmediate() {
    if (!postgres) db.exec('COMMIT');
  }
  function rollbackImmediate() {
    if (!postgres) db.exec('ROLLBACK');
  }

  async function record(action, entityType, entityId, actorIdentityId, details = null) {
    await run(db, `
      INSERT INTO service_audit_history (entity_type,entity_id,action,actor_identity_id,details)
      VALUES (?, ?, ?, ?, ?)
    `, [entityType, entityId || null, action, actorIdentityId || null, details ? JSON.stringify(details) : null]);
  }

  function projectScope(projectId) {
    return requireCrmOrderScope(req => projectId(req));
  }

  async function servicePackages(serviceId, publicOnly = true) {
    const rows = await all(db, `
      SELECT id,service_id,name,description,price_minor,currency,delivery_days,revision_count,
        included_features,support_level,is_active,is_public,sort_order
      FROM service_packages
      WHERE service_id=? AND (?=0 OR is_active=1) AND (?=0 OR is_public=1)
      ORDER BY sort_order,name,id
    `, [serviceId, publicOnly ? 1 : 0, publicOnly ? 1 : 0]);
    return rows.map(row => ({
      ...row,
      included_features: parseArray(row.included_features)
    }));
  }

  async function serviceDetails(service, publicOnly = true) {
    const [addons, requirementsList] = await Promise.all([
      all(db, `
        SELECT id,service_id,name,description,price_minor,currency,is_active,is_public
        FROM service_addons
        WHERE service_id=? AND (?=0 OR is_active=1) AND (?=0 OR is_public=1)
        ORDER BY name,id
      `, [service.id, publicOnly ? 1 : 0, publicOnly ? 1 : 0]),
      all(db, `
        SELECT id,service_id,name,requirement_type,is_required,sort_order
        FROM service_requirements WHERE service_id=? ORDER BY sort_order,name
      `, [service.id])
    ]);
    return {
      ...service,
      requirements: parseArray(service.requirements_json),
      portfolio: parseArray(service.portfolio_json),
      packages: service.pricing_type === 'QUOTE_ONLY' && publicOnly ? [] : await servicePackages(service.id, publicOnly),
      addons,
      requirementsList
    };
  }

  function normalizeRequirements(value) {
    const items = parseArray(value);
    if (items.length > 50 || items.some(item => typeof item !== 'string' || !item.trim() || item.length > 300)) return null;
    return [...new Set(items.map(item => item.trim()))];
  }

  function validateUpload(file) {
    const extension = path.extname(file.originalname).toLowerCase();
    return Boolean(fileTypes[extension] && file.mimetype === fileTypes[extension] &&
      file.size <= 25 * 1024 * 1024 && validCrmFileSignature(extension, file.buffer));
  }

  function storeAsset(file, projectId, versionId, assetType, title, identityId) {
    const extension = path.extname(file.originalname).toLowerCase();
    const stored = uploadStorage.writePrivateFile('service-assets', file.buffer, extension);
    const storageKey = stored.storageKey;
    const filePath = stored.filePath;
    return {
      storageKey, filePath, projectId, versionId, assetType, title, identityId,
      originalFilename: safeDownloadFilename(file.originalname),
      mimeType: file.mimetype,
      byteSize: file.size,
      sha256Hash: crypto.createHash('sha256').update(file.buffer).digest('hex')
    };
  }

  function csvCell(value) {
    const text = String(value ?? '');
    return `"${text.replace(/"/g, '""')}"`;
  }

  app.get('/api/creative/catalogue', async (req, res) => {
    const search = String(req.query.search || '').trim().slice(0, 100);
    const categorySlug = String(req.query.category || '').trim().slice(0, 100);
    const serviceRows = await all(db, `
      SELECT s.*,c.name AS category_name,c.slug AS category_slug
      FROM crm_services s JOIN crm_service_categories c ON c.id=s.category_id
      WHERE s.is_active=1 AND s.is_public=1 AND c.is_active=1
        AND (?='' OR c.slug=?)
        AND (?='' OR s.name LIKE ? OR COALESCE(s.description,'') LIKE ?)
      ORDER BY s.is_featured DESC,c.sort_order,s.name
    `, [categorySlug, categorySlug, search, `%${search}%`, `%${search}%`]);
    const services = [];
    for (const service of serviceRows) services.push(await serviceDetails(service));
    const categories = await all(db, `
      SELECT c.id,c.name,c.slug,c.description,c.sort_order
      FROM crm_service_categories c
      WHERE c.is_active=1 AND EXISTS (
        SELECT 1 FROM crm_services s WHERE s.category_id=c.id AND s.is_active=1 AND s.is_public=1
      )
      ORDER BY c.sort_order,c.name
    `, []);
    res.json({ categories, services });
  });

  app.get('/api/creative/services/:slug', async (req, res) => {
    const service = await get(db, `
      SELECT s.*,c.name AS category_name,c.slug AS category_slug
      FROM crm_services s JOIN crm_service_categories c ON c.id=s.category_id
      WHERE s.slug=? AND s.is_active=1 AND s.is_public=1 AND c.is_active=1
    `, [String(req.params.slug).slice(0, 100)]);
    if (!service) return res.status(404).json({ error: 'Service not found' });
    const reviews = await get(db, `
      SELECT rating,comment,created_at FROM service_customer_reviews
      WHERE service_id=? AND moderation_status='PUBLISHED' AND publish_consent=1
      ORDER BY created_at DESC LIMIT 20
    `, [service.id]);
    res.json({ service: await serviceDetails(service), reviews });
  });

  app.get('/api/creative/portfolio', async (req, res) => {
    const projects = await all(db, `
      SELECT r.rating,r.comment,r.created_at,s.name AS service_name,s.slug AS service_slug
      FROM service_customer_reviews r JOIN crm_services s ON s.id=r.service_id
      WHERE r.moderation_status='PUBLISHED' AND r.publish_consent=1
        AND s.is_active=1 AND s.is_public=1
      ORDER BY r.created_at DESC LIMIT 100
    `, []);
    res.json({ projects });
  });

  app.get('/api/admin/creative/catalogue', requireSession('admin'), requirePermission('crm:manage'), async (req, res) => {
    const categories = await all(db, 'SELECT * FROM crm_service_categories ORDER BY sort_order,name');
    const serviceRows = await all(db, `
      SELECT s.*,c.name AS category_name,c.slug AS category_slug
      FROM crm_services s JOIN crm_service_categories c ON c.id=s.category_id
      ORDER BY c.sort_order,s.name
    `);
    const services = [];
    for (const service of serviceRows) services.push(await serviceDetails(service, false));
    res.json({ categories, services });
  });

  app.post('/api/admin/creative/categories', requireSession('admin'), requirePermission('crm:manage'), requireCsrf, async (req, res) => {
    const name = String(req.body.name || '').trim();
    const slug = slugify(req.body.slug || name);
    if (!name || name.length > 100 || !slug) return res.status(400).json({ error: 'Valid category name and slug are required' });
    const description = String(req.body.description || '').trim();
    if (description.length > 1000) return res.status(400).json({ error: 'Category description is too long' });
    try {
      const result = await insertReturning(db, `
        INSERT INTO crm_service_categories (name,slug,description,sort_order,is_active)
        VALUES (?, ?, ?, ?, 1)
      `, [name, slug, description, Number(req.body.sortOrder || 0)]);
      await record('category.create', 'SERVICE_CATEGORY', result, await serviceIdentity(req), { name });
      res.status(201).json({ ok: true, categoryId: result });
    } catch (error) {
      if (error.code === 'ERR_SQLITE_CONSTRAINT_UNIQUE') return res.status(409).json({ error: 'Category name or slug already exists' });
      throw error;
    }
  });

  app.put('/api/admin/creative/categories/:id', requireSession('admin'), requirePermission('crm:manage'), requireCsrf, async (req, res) => {
    const category = await get(db, 'SELECT * FROM crm_service_categories WHERE id=?', [req.params.id]);
    if (!category) return res.status(404).json({ error: 'Category not found' });
    const name = String(req.body.name || '').trim();
    const slug = slugify(req.body.slug || name);
    if (!name || name.length > 100 || !slug) return res.status(400).json({ error: 'Valid category name and slug are required' });
    try {
      await run(db, `
        UPDATE crm_service_categories SET name=?,slug=?,description=?,sort_order=?,is_active=? WHERE id=?
      `, [name, slug, String(req.body.description || '').trim(), Number(req.body.sortOrder || 0),
        booleanValue(req.body.isActive, Boolean(category.is_active)) ? 1 : 0, category.id]);
      await record('category.update', 'SERVICE_CATEGORY', category.id, await serviceIdentity(req), { name });
      res.json({ ok: true, categoryId: category.id });
    } catch (error) {
      if (error.code === 'ERR_SQLITE_CONSTRAINT_UNIQUE') return res.status(409).json({ error: 'Category name or slug already exists' });
      throw error;
    }
  });

  app.post('/api/admin/creative/services', requireSession('admin'), requirePermission('crm:manage'), requireCsrf, async (req, res) => {
    const categoryId = Number(req.body.categoryId);
    const category = await get(db, 'SELECT id FROM crm_service_categories WHERE id=?', [categoryId]);
    const name = String(req.body.name || '').trim();
    const slug = slugify(req.body.slug || name);
    const description = String(req.body.description || '').trim();
    const price = Number(req.body.indicativePriceMinor ?? 0);
    const days = Number(req.body.estimatedDays ?? 0);
    const revisions = Number(req.body.revisionCount ?? 0);
    const currency = String(req.body.currency || 'PKR').toUpperCase();
    const pricingType = String(req.body.pricingType || 'STARTING_AT').toUpperCase();
    const requirements = normalizeRequirements(req.body.requirements);
    if (!category || !name || name.length > 150 || !slug || description.length > 5000 ||
        !validMoney(price) || !Number.isSafeInteger(days) || days < 0 ||
        !Number.isSafeInteger(revisions) || revisions < 0 ||
        !/^[A-Z]{3}$/.test(currency) || !['FIXED', 'STARTING_AT', 'QUOTE_ONLY'].includes(pricingType) || !requirements) {
      return res.status(400).json({ error: 'Service details are invalid' });
    }
    try {
      const result = await insertReturning(db, `
        INSERT INTO crm_services (
          category_id,name,slug,description,indicative_price_minor,currency,pricing_type,
          estimated_days,revision_count,requirements_json,is_active,is_public,is_featured
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
      `, [categoryId, name, slug, description, price, currency, pricingType, days, revisions,
        JSON.stringify(requirements), booleanValue(req.body.isPublic, true) ? 1 : 0,
        booleanValue(req.body.isFeatured) ? 1 : 0]);
      await record('service.create', 'SERVICE', result, await serviceIdentity(req), { slug });
      res.status(201).json({ ok: true, serviceId: result });
    } catch (error) {
      if (error.code === 'ERR_SQLITE_CONSTRAINT_UNIQUE') return res.status(409).json({ error: 'Service name or slug already exists' });
      throw error;
    }
  });

  app.put('/api/admin/creative/services/:id', requireSession('admin'), requirePermission('crm:manage'), requireCsrf, async (req, res) => {
    const current = await get(db, 'SELECT * FROM crm_services WHERE id=?', [req.params.id]);
    if (!current) return res.status(404).json({ error: 'Service not found' });
    const categoryId = Number(req.body.categoryId ?? current.category_id);
    const name = String(req.body.name ?? current.name).trim();
    const slug = slugify(req.body.slug ?? current.slug);
    const description = String(req.body.description ?? current.description ?? '').trim();
    const price = Number(req.body.indicativePriceMinor ?? current.indicative_price_minor);
    const days = Number(req.body.estimatedDays ?? current.estimated_days);
    const revisions = Number(req.body.revisionCount ?? current.revision_count);
    const currency = String(req.body.currency ?? current.currency ?? 'PKR').toUpperCase();
    const pricingType = String(req.body.pricingType ?? current.pricing_type ?? 'STARTING_AT').toUpperCase();
    const requirements = req.body.requirements === undefined ? parseArray(current.requirements_json) : normalizeRequirements(req.body.requirements);
    const category = await get(db, 'SELECT id FROM crm_service_categories WHERE id=?', [categoryId]);
    if (!category || !name || name.length > 150 || !slug || description.length > 5000 ||
        !validMoney(price) || !Number.isSafeInteger(days) || days < 0 ||
        !Number.isSafeInteger(revisions) || revisions < 0 ||
        !/^[A-Z]{3}$/.test(currency) || !['FIXED', 'STARTING_AT', 'QUOTE_ONLY'].includes(pricingType) || !requirements) {
      return res.status(400).json({ error: 'Service details are invalid' });
    }
    try {
      await run(db, `
        UPDATE crm_services SET category_id=?,name=?,slug=?,description=?,indicative_price_minor=?,
          currency=?,pricing_type=?,estimated_days=?,revision_count=?,requirements_json=?,
          image_url=?,portfolio_json=?,is_active=?,is_public=?,is_featured=?,updated_at=?
        WHERE id=?
      `, [categoryId, name, slug, description, price, currency, pricingType, days, revisions,
        JSON.stringify(requirements), req.body.imageUrl ?? current.image_url,
        req.body.portfolio === undefined ? current.portfolio_json : JSON.stringify(parseArray(req.body.portfolio)),
        booleanValue(req.body.isActive, Boolean(current.is_active)) ? 1 : 0,
        booleanValue(req.body.isPublic, Boolean(current.is_public)) ? 1 : 0,
        booleanValue(req.body.isFeatured, Boolean(current.is_featured)) ? 1 : 0,
        now(), current.id]);
      await record('service.update', 'SERVICE', current.id, await serviceIdentity(req), { slug, isPublic: booleanValue(req.body.isPublic, Boolean(current.is_public)) });
      res.json({ ok: true, serviceId: current.id });
    } catch (error) {
      if (error.code === 'ERR_SQLITE_CONSTRAINT_UNIQUE') return res.status(409).json({ error: 'Service slug already exists' });
      throw error;
    }
  });

  app.get('/api/services/packages', async (req, res) => {
    const serviceId = req.query.serviceId ? Number(req.query.serviceId) : null;
    if (serviceId !== null && !Number.isSafeInteger(serviceId)) return res.status(400).json({ error: 'Invalid service id' });
    const packages = await all(db, `
      SELECT p.*,s.name AS service_name,s.slug AS service_slug
      FROM service_packages p JOIN crm_services s ON s.id=p.service_id
      WHERE p.is_active=1 AND p.is_public=1 AND s.is_active=1 AND s.is_public=1
        AND (? IS NULL OR p.service_id=?)
      ORDER BY p.sort_order,p.name
    `, [serviceId, serviceId]);
    res.json({ packages: packages.map(item => ({ ...item, included_features: parseArray(item.included_features) })) });
  });

  app.post('/api/admin/creative/services/:serviceId/packages', requireSession('admin'), requirePermission('crm:manage'), requireCsrf, async (req, res) => {
    const serviceId = Number(req.params.serviceId);
    const service = await get(db, 'SELECT id,currency FROM crm_services WHERE id=?', [serviceId]);
    if (!service) return res.status(404).json({ error: 'Service not found' });
    const name = String(req.body.name || '').trim();
    const price = Number(req.body.priceMinor);
    const days = Number(req.body.deliveryDays);
    const revisions = Number(req.body.revisionCount);
    const currency = String(req.body.currency || 'PKR').toUpperCase();
    const features = parseArray(req.body.features);
    if (!name || name.length > 100 || !validMoney(price) || !Number.isSafeInteger(days) || days < 0 ||
        !Number.isSafeInteger(revisions) || revisions < 0 || !/^[A-Z]{3}$/.test(currency) || currency !== service.currency ||
        features.length > 50 || features.some(value => typeof value !== 'string' || value.length > 300)) {
      return res.status(400).json({ error: 'Package configuration is invalid' });
    }
    try {
      const result = await insertReturning(db, `
        INSERT INTO service_packages
          (service_id,name,description,price_minor,currency,delivery_days,revision_count,
           included_features,support_level,is_active,is_public,sort_order)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
      `, [serviceId, name, String(req.body.description || '').trim(), price, currency, days, revisions,
        JSON.stringify(features), String(req.body.supportLevel || '').trim(),
        booleanValue(req.body.isPublic, true) ? 1 : 0, Number(req.body.sortOrder || 0)]);
      await run(db, 'UPDATE service_packages SET revision_count=? WHERE id=?', [revisions, result]);
      await record('package.create', 'SERVICE_PACKAGE', result, await serviceIdentity(req), { serviceId, name });
      res.status(201).json({ ok: true, packageId: result });
    } catch (error) {
      if (error.code === 'ERR_SQLITE_CONSTRAINT_UNIQUE') return res.status(409).json({ error: 'Package name already exists for this service' });
      throw error;
    }
  });

  app.put('/api/admin/creative/packages/:id', requireSession('admin'), requirePermission('crm:manage'), requireCsrf, async (req, res) => {
    const item = await get(db, 'SELECT * FROM service_packages WHERE id=?', [req.params.id]);
    if (!item) return res.status(404).json({ error: 'Package not found' });
    const service = await get(db, 'SELECT currency FROM crm_services WHERE id=?', [item.service_id]);
    const name = String(req.body.name ?? item.name).trim();
    const price = Number(req.body.priceMinor ?? item.price_minor);
    const days = Number(req.body.deliveryDays ?? item.delivery_days);
    const revisions = Number(req.body.revisionCount ?? item.revision_count);
    const currency = String(req.body.currency ?? item.currency).toUpperCase();
    const features = req.body.features === undefined ? parseArray(item.included_features) : parseArray(req.body.features);
    if (!name || name.length > 100 || !validMoney(price) || !Number.isSafeInteger(days) || days < 0 ||
        !Number.isSafeInteger(revisions) || revisions < 0 || !/^[A-Z]{3}$/.test(currency) || currency !== service.currency ||
        features.length > 50 || features.some(value => typeof value !== 'string' || value.length > 300)) {
      return res.status(400).json({ error: 'Package configuration is invalid' });
    }
    try {
      await run(db, `
        UPDATE service_packages SET name=?,description=?,price_minor=?,currency=?,delivery_days=?,
          revision_count=?,included_features=?,support_level=?,is_active=?,is_public=?,sort_order=?
        WHERE id=?
      `, [name, String(req.body.description ?? item.description ?? '').trim(), price, currency, days, revisions,
        JSON.stringify(features), String(req.body.supportLevel ?? item.support_level ?? '').trim(),
        booleanValue(req.body.isActive, Boolean(item.is_active)) ? 1 : 0,
        booleanValue(req.body.isPublic, Boolean(item.is_public)) ? 1 : 0,
        Number(req.body.sortOrder ?? item.sort_order), item.id]);
      await record('package.update', 'SERVICE_PACKAGE', item.id, await serviceIdentity(req), { name, isActive: booleanValue(req.body.isActive, Boolean(item.is_active)) });
      res.json({ ok: true, packageId: item.id });
    } catch (error) {
      if (error.code === 'ERR_SQLITE_CONSTRAINT_UNIQUE') return res.status(409).json({ error: 'Package name already exists for this service' });
      throw error;
    }
  });

  app.post('/api/admin/creative/services/:serviceId/addons', requireSession('admin'), requirePermission('crm:manage'), requireCsrf, async (req, res) => {
    const serviceId = Number(req.params.serviceId);
    const name = String(req.body.name || '').trim();
    const price = Number(req.body.priceMinor);
    const currency = String(req.body.currency || 'PKR').toUpperCase();
    const service = await get(db, 'SELECT id,currency FROM crm_services WHERE id=?', [serviceId]);
    if (!service || !name || name.length > 100 || !validMoney(price) ||
        !/^[A-Z]{3}$/.test(currency) || currency !== service.currency) {
      return res.status(400).json({ error: 'Add-on configuration is invalid' });
    }
    try {
      const result = await insertReturning(db, `
        INSERT INTO service_addons (service_id,name,description,price_minor,currency,is_active,is_public)
        VALUES (?, ?, ?, ?, ?, 1, ?)
      `, [serviceId, name, String(req.body.description || '').trim(), price, currency,
        booleanValue(req.body.isPublic, true) ? 1 : 0]);
      await record('addon.create', 'SERVICE_ADDON', Number(result), await serviceIdentity(req), { serviceId, name });
      res.status(201).json({ ok: true, addonId: Number(result) });
    } catch (error) {
      if (error.code === 'ERR_SQLITE_CONSTRAINT_UNIQUE') return res.status(409).json({ error: 'Add-on name already exists for this service' });
      throw error;
    }
  });

  app.put('/api/admin/creative/addons/:id', requireSession('admin'), requirePermission('crm:manage'), requireCsrf, async (req, res) => {
    const addon = await get(db, 'SELECT * FROM service_addons WHERE id=?', [req.params.id]);
    if (!addon) return res.status(404).json({ error: 'Add-on not found' });
    const service = await get(db, 'SELECT currency FROM crm_services WHERE id=?', [addon.service_id]);
    const name = String(req.body.name ?? addon.name).trim();
    const price = Number(req.body.priceMinor ?? addon.price_minor);
    const currency = String(req.body.currency ?? addon.currency).toUpperCase();
    if (!name || name.length > 100 || !validMoney(price) || !/^[A-Z]{3}$/.test(currency) || currency !== service.currency) {
      return res.status(400).json({ error: 'Add-on configuration is invalid' });
    }
    try {
      await run(db, `
        UPDATE service_addons SET name=?,description=?,price_minor=?,currency=?,is_active=?,is_public=? WHERE id=?
      `, [name, String(req.body.description ?? addon.description ?? '').trim(), price, currency,
        booleanValue(req.body.isActive, Boolean(addon.is_active)) ? 1 : 0,
        booleanValue(req.body.isPublic, Boolean(addon.is_public)) ? 1 : 0, addon.id]);
      await record('addon.update', 'SERVICE_ADDON', addon.id, await serviceIdentity(req), { name });
      res.json({ ok: true, addonId: addon.id });
    } catch (error) {
      if (error.code === 'ERR_SQLITE_CONSTRAINT_UNIQUE') return res.status(409).json({ error: 'Add-on name already exists for this service' });
      throw error;
    }
  });

  app.get('/api/admin/creative/promotions', requireSession('admin'), requirePermission('crm:manage'), async (req, res) => {
    res.json({ promotions: await run(db, `
      SELECT p.*,s.name AS service_name FROM service_promotions p
      LEFT JOIN crm_services s ON s.id=p.service_id ORDER BY p.created_at DESC
    `, []) });
  });

  app.post('/api/admin/creative/promotions', requireSession('admin'), requirePermission('crm:manage'), requireCsrf, async (req, res) => {
    const code = String(req.body.code || '').trim().toUpperCase();
    const serviceId = req.body.serviceId ? Number(req.body.serviceId) : null;
    const type = String(req.body.discountType || '').toUpperCase();
    const value = Number(req.body.discountValue);
    const limit = req.body.usageLimit === '' || req.body.usageLimit === undefined ? null : Number(req.body.usageLimit);
    const perCustomerLimit = Number(req.body.perCustomerLimit ?? 1);
    if (!/^[A-Z0-9_-]{3,40}$/.test(code) || (serviceId && !(await get(db, 'SELECT id FROM crm_services WHERE id=?', [serviceId]))) ||
        !['PERCENT', 'FIXED'].includes(type) || !Number.isSafeInteger(value) ||
        (type === 'PERCENT' ? value < 1 || value > 100 : value < 1) ||
        !validMoney(Number(req.body.minimumAmountMinor ?? 0)) ||
        (limit !== null && (!Number.isSafeInteger(limit) || limit < 1)) ||
        !Number.isSafeInteger(perCustomerLimit) || perCustomerLimit < 1 || perCustomerLimit > 100) {
      return res.status(400).json({ error: 'Promotion configuration is invalid' });
    }
    const startsAt = req.body.startsAt ? String(req.body.startsAt) : null;
    const endsAt = req.body.endsAt ? String(req.body.endsAt) : null;
    if ((startsAt && !Number.isFinite(Date.parse(startsAt))) || (endsAt && !Number.isFinite(Date.parse(endsAt))) ||
        (startsAt && endsAt && startsAt > endsAt)) return res.status(400).json({ error: 'Promotion dates are invalid' });
    try {
      const result = await insertReturning(db, `
        INSERT INTO service_promotions
          (code,service_id,discount_type,discount_value,minimum_amount_minor,usage_limit,per_customer_limit,starts_at,ends_at,status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `, [code, serviceId, type, value, Number(req.body.minimumAmountMinor || 0), limit, perCustomerLimit,
        startsAt, endsAt, booleanValue(req.body.isActive, true) ? 'ACTIVE' : 'DRAFT']);
      await record('promotion.create', 'SERVICE_PROMOTION', result, await serviceIdentity(req), { code });
      res.status(201).json({ ok: true, promotionId: result });
    } catch (error) {
      if (error.code === 'ERR_SQLITE_CONSTRAINT_UNIQUE') return res.status(409).json({ error: 'Promotion code already exists' });
      throw error;
    }
  });

  app.put('/api/admin/creative/promotions/:id', requireSession('admin'), requirePermission('crm:manage'), requireCsrf, async (req, res) => {
    const current = await get(db, 'SELECT * FROM service_promotions WHERE id=?', [req.params.id]);
    if (!current) return res.status(404).json({ error: 'Promotion not found' });
    const hasUses = Boolean(await get(db, 'SELECT 1 FROM service_promotion_uses WHERE promotion_id=? LIMIT 1', [current.id]));
    const code = String(req.body.code ?? current.code).trim().toUpperCase();
    const type = String(req.body.discountType ?? current.discount_type).toUpperCase();
    const value = Number(req.body.discountValue ?? current.discount_value);
    const limit = req.body.usageLimit === '' || req.body.usageLimit === null
      ? null
      : Number(req.body.usageLimit ?? current.usage_limit);
    const perCustomerLimit = Number(req.body.perCustomerLimit ?? current.per_customer_limit);
    const minimum = Number(req.body.minimumAmountMinor ?? current.minimum_amount_minor);
    const startsAt = req.body.startsAt ?? current.starts_at;
    const endsAt = req.body.endsAt ?? current.ends_at;
    const status = booleanValue(req.body.isActive, current.status === 'ACTIVE') ? 'ACTIVE' : 'DRAFT';
    if (!/^[A-Z0-9_-]{3,40}$/.test(code) || !['PERCENT', 'FIXED'].includes(type) ||
        !Number.isSafeInteger(value) || (type === 'PERCENT' ? value < 1 || value > 100 : value < 1) ||
        !validMoney(minimum) ||
        (limit !== null && (!Number.isSafeInteger(limit) || limit < 1)) ||
        !Number.isSafeInteger(perCustomerLimit) || perCustomerLimit < 1 || perCustomerLimit > 100 ||
        (startsAt && !Number.isFinite(Date.parse(startsAt))) || (endsAt && !Number.isFinite(Date.parse(endsAt))) ||
        (startsAt && endsAt && startsAt > endsAt)) {
      return res.status(400).json({ error: 'Promotion configuration is invalid' });
    }
    if (hasUses && (code !== current.code || type !== current.discount_type || value !== current.discount_value ||
        minimum !== current.minimum_amount_minor || limit !== current.usage_limit ||
        perCustomerLimit !== current.per_customer_limit || startsAt !== current.starts_at || endsAt !== current.ends_at)) {
      return res.status(409).json({ error: 'A used promotion cannot have its value or scope changed; disable it and create a replacement' });
    }
    try {
      await run(db, `
        UPDATE service_promotions SET code=?,discount_type=?,discount_value=?,minimum_amount_minor=?,
          usage_limit=?,per_customer_limit=?,starts_at=?,ends_at=?,status=? WHERE id=?
      `, [code, type, value, minimum, limit, perCustomerLimit, startsAt, endsAt, status, current.id]);
      await record('promotion.update', 'SERVICE_PROMOTION', current.id, await serviceIdentity(req), { code });
      res.json({ ok: true, promotionId: current.id });
    } catch (error) {
      if (error.code === 'ERR_SQLITE_CONSTRAINT_UNIQUE') return res.status(409).json({ error: 'Promotion code already exists' });
      throw error;
    }
  });

  app.post('/api/creative/orders', requireSession('recipient'), requireCsrf, memoryUpload.array('files', 5), async (req, res) => {
    const recipientId = req.session.userId;
    const idempotencyKey = String(req.get('Idempotency-Key') || '').trim();
    if (idempotencyKey.length > 120) return res.status(400).json({ error: 'Idempotency key is too long' });
    if (idempotencyKey) {
      const prior = await get(db, 'SELECT id,order_number,status FROM crm_orders WHERE recipient_id=? AND idempotency_key=?',
        [recipientId, idempotencyKey]);
      if (prior) return res.json({ ok: true, duplicate: true, orderId: prior.id, orderNumber: prior.order_number, status: prior.status });
    }

    const title = String(req.body.projectTitle || '').trim();
    const description = String(req.body.projectDescription || '').trim();
    const requirementsText = String(req.body.customerRequirements || '').trim();
    const priority = String(req.body.priority || 'NORMAL').toUpperCase();
    const serviceId = Number(req.body.serviceId);
    const service = await get(db, `
      SELECT * FROM crm_services WHERE id=? AND is_active=1 AND is_public=1
    `, [serviceId ?? null]);
    if (!service || !title || title.length > 180 || !description || description.length > 20000 ||
        requirementsText.length > 20000 || !['LOW','NORMAL','HIGH','URGENT'].includes(priority)) {
      return res.status(400).json({ error: 'A public service, project title, valid project description and supported priority are required' });
    }

    const packageId = req.body.packageId ? Number(req.body.packageId) : null;
    const packageRow = packageId ? await get(db, `
      SELECT * FROM service_packages
      WHERE id=? AND service_id=? AND is_active=1 AND is_public=1
    `, [packageId, service.id]) : null;
    if (packageId && !packageRow) return res.status(400).json({ error: 'Selected package is not available for this service' });
    if (service.pricing_type === 'QUOTE_ONLY' && packageRow) return res.status(400).json({ error: 'This service requires a custom quotation' });
    if (packageRow && packageRow.currency !== service.currency) return res.status(409).json({ error: 'Package currency does not match the service currency' });

    let selectedAddons;
    try {
      selectedAddons = parseArray(req.body.addonIds).map(Number);
      if (typeof req.body.addonIds === 'string' && req.body.addonIds.trim().startsWith('[')) selectedAddons = JSON.parse(req.body.addonIds).map(Number);
    } catch {
      return res.status(400).json({ error: 'Selected add-ons are invalid' });
    }
    if (selectedAddons.length > 20 || selectedAddons.some(id => !Number.isSafeInteger(id)) ||
        new Set(selectedAddons).size !== selectedAddons.length) return res.status(400).json({ error: 'Selected add-ons are invalid' });
    const addons = [];
    for (const id of selectedAddons) {
      addons.push(await get(db, `
        SELECT * FROM service_addons WHERE id=? AND service_id=? AND is_active=1 AND is_public=1
      `, [id, service.id]));
    }
    if (addons.some(item => !item)) return res.status(400).json({ error: 'One or more selected add-ons are unavailable' });
    if (addons.some(item => item.currency !== (packageRow?.currency || service.currency))) {
      return res.status(409).json({ error: 'Add-on currency does not match the order currency' });
    }
    if ((req.files || []).some(file => file.size > 10 * 1024 * 1024 || !validateUpload(file))) {
      return res.status(400).json({ error: 'Order files must be permitted, valid and no larger than 10 MB each' });
    }

    const subtotal = (packageRow ? Number(packageRow.price_minor) : 0) +
      addons.reduce((sum, item) => sum + Number(item.price_minor), 0);
    if (!Number.isSafeInteger(subtotal)) return res.status(400).json({ error: 'Order price exceeds the supported minor-unit range' });
    let discount = 0;
    let promotion = null;
    const promotionCode = String(req.body.promotionCode || '').trim().toUpperCase();
    if (promotionCode) {
      promotion = await get(db, 'SELECT * FROM service_promotions WHERE code=? AND status=\'ACTIVE\'', [promotionCode]);
      const currentTime = now();
      if (!promotion || (promotion.service_id && promotion.service_id !== service.id) ||
          (promotion.starts_at && promotion.starts_at > currentTime) || (promotion.ends_at && promotion.ends_at < currentTime) ||
          subtotal < promotion.minimum_amount_minor || subtotal <= 0) return res.status(400).json({ error: 'Promotion is invalid or unavailable for this order' });
      const uses = (await get(db, 'SELECT COUNT(*) AS count FROM service_promotion_uses WHERE promotion_id=?', [promotion.id])).count;
      const customerUses = (await get(db, 'SELECT COUNT(*) AS count FROM service_promotion_uses WHERE promotion_id=? AND recipient_id=?', [promotion.id, recipientId])).count;
      if ((promotion.usage_limit && uses >= promotion.usage_limit) || customerUses >= promotion.per_customer_limit) {
        return res.status(409).json({ error: 'Promotion usage limit has been reached' });
      }
      if (promotion.discount_type === 'PERCENT') {
        if (!Number.isSafeInteger(promotion.discount_value) || promotion.discount_value < 1 || promotion.discount_value > 100) {
          return res.status(409).json({ error: 'Promotion configuration is invalid' });
        }
        discount = Number((BigInt(subtotal) * BigInt(promotion.discount_value)) / 100n);
      } else {
        if (!Number.isSafeInteger(promotion.discount_value) || promotion.discount_value < 1) return res.status(409).json({ error: 'Promotion configuration is invalid' });
        discount = Math.min(subtotal, promotion.discount_value);
      }
    }
    const activeDuplicate = await get(db, `
      SELECT id,order_number,status FROM crm_orders
      WHERE recipient_id=? AND project_title=?
        AND status NOT IN ('CANCELLED','REJECTED','COMPLETED','CLOSED')
    `, [recipientId, title]);
    if (activeDuplicate) return res.status(409).json({ error: 'An active order with this project title already exists', orderId: activeDuplicate.id });
    if (req.body.expectedDeliveryDate && !validDate(req.body.expectedDeliveryDate)) {
      return res.status(400).json({ error: 'Expected delivery date is invalid' });
    }

    const createdFiles = [];
    let orderId;
    const orderNumber = `IC-ORD-${new Date().getFullYear()}-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    try {
      for (const file of req.files || []) {
        const extension = path.extname(file.originalname).toLowerCase();
        const stored = uploadStorage.writePrivateFile('crm-uploads', file.buffer, extension);
        createdFiles.push({ file, key: stored.storageKey, filePath: stored.filePath });
      }
      beginImmediate();
      if (idempotencyKey) {
        const duplicate = await get(db, 'SELECT id,order_number,status FROM crm_orders WHERE recipient_id=? AND idempotency_key=?',
          [recipientId, idempotencyKey]);
        if (duplicate) {
          rollbackImmediate();
          createdFiles.forEach(item => fs.rmSync(item.filePath, { force: true }));
          return res.json({ ok: true, duplicate: true, orderId: duplicate.id, orderNumber: duplicate.order_number, status: duplicate.status });
        }
      }
      if (promotion) {
        const currentPromotion = await get(db, `
          SELECT p.status,p.service_id,p.discount_type,p.discount_value,p.minimum_amount_minor,
            p.usage_limit,p.per_customer_limit,p.starts_at,p.ends_at,
            (SELECT COUNT(*) FROM service_promotion_uses u WHERE u.promotion_id=p.id) AS uses,
            (SELECT COUNT(*) FROM service_promotion_uses u WHERE u.promotion_id=p.id AND u.recipient_id=?) AS customer_uses
          FROM service_promotions p WHERE p.id=?
        `, [recipientId, promotion.id]);
        const currentTime = now();
        if (!currentPromotion || currentPromotion.status !== 'ACTIVE' ||
            (currentPromotion.service_id && currentPromotion.service_id !== service.id) ||
            currentPromotion.discount_type !== promotion.discount_type ||
            currentPromotion.discount_value !== promotion.discount_value ||
            currentPromotion.minimum_amount_minor !== promotion.minimum_amount_minor ||
            subtotal < currentPromotion.minimum_amount_minor ||
            (currentPromotion.starts_at && currentPromotion.starts_at > currentTime) ||
            (currentPromotion.ends_at && currentPromotion.ends_at < currentTime) ||
            (currentPromotion.usage_limit && currentPromotion.uses >= currentPromotion.usage_limit) ||
            currentPromotion.customer_uses >= currentPromotion.per_customer_limit) {
          rollbackImmediate();
          createdFiles.forEach(item => fs.rmSync(item.filePath, { force: true }));
          return res.status(409).json({ error: 'Promotion usage limit has been reached' });
        }
      }
      const concurrentDuplicate = await get(db, `
        SELECT id FROM crm_orders WHERE recipient_id=? AND project_title=?
          AND status NOT IN ('CANCELLED','REJECTED','COMPLETED','CLOSED')
      `, [recipientId, title]);
      if (concurrentDuplicate) {
        rollbackImmediate();
        createdFiles.forEach(item => fs.rmSync(item.filePath, { force: true }));
        return res.status(409).json({ error: 'An active order with this project title already exists', orderId: concurrentDuplicate.id });
      }
      const orderResult = await insertReturning(db, `
        INSERT INTO crm_orders (
          order_number,recipient_id,category_id,service_id,service_package_id,promotion_id,
          project_title,project_description,customer_requirements,reference_links,preferred_style,
          expected_delivery_date,budget_minor,discount_minor,currency,quote_requested,additional_notes,
          selected_addons_json,priority,status,idempotency_key
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SUBMITTED', ?)
      `, [orderNumber, recipientId, service.category_id, service.id, packageRow?.id || null,
        promotion?.id || null, title, description, requirementsText, String(req.body.referenceLinks || '').slice(0, 2000),
        String(req.body.preferredStyle || '').slice(0, 200), req.body.expectedDeliveryDate || null,
        subtotal - discount, discount, packageRow?.currency || service.currency || 'PKR',
        packageRow ? 0 : 1, String(req.body.additionalNotes || '').trim().slice(0, 5000),
        JSON.stringify(selectedAddons), priority,
        idempotencyKey || null]);
      orderId = orderResult;
      await run(db, `
        INSERT INTO crm_order_status_history (order_id,previous_status,new_status,reason,customer_message)
        VALUES (?, NULL, 'SUBMITTED', 'Service order submitted', 'Customer submitted a service order')
      `, [orderId]);
      if (packageRow) {
        await run(db, `
          INSERT INTO crm_order_items (order_id,description,quantity,unit_price_minor,total_minor)
          VALUES (?, ?, 1, ?, ?)
        `, [orderId, `${service.name} — ${packageRow.name}`, packageRow.price_minor, packageRow.price_minor]);
      }
      for (const addon of addons) {
        await run(db, `
          INSERT INTO crm_order_items (order_id,description,quantity,unit_price_minor,total_minor)
          VALUES (?, ?, 1, ?, ?)
        `, [orderId, `${service.name} add-on — ${addon.name}`, addon.price_minor, addon.price_minor]);
      }
      for (const item of createdFiles) {
        await run(db, `
          INSERT INTO crm_customer_documents
            (recipient_id,order_id,original_filename,storage_key,mime_type,byte_size,sha256_hash,uploaded_by_type,uploaded_by_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'CUSTOMER', ?)
        `, [recipientId, orderId, safeDownloadFilename(item.file.originalname), item.key,
          item.file.mimetype, item.file.size, crypto.createHash('sha256').update(item.file.buffer).digest('hex'), recipientId]);
      }
      if (promotion) {
        await run(db, 'INSERT INTO service_promotion_uses (promotion_id,recipient_id,order_id,discount_minor) VALUES (?, ?, ?, ?)',
          [promotion.id, recipientId, orderId, discount]);
        await run(db, 'UPDATE service_promotions SET used_count=used_count+1 WHERE id=?', [promotion.id]);
      }
      await record('order.create', 'CRM_ORDER', orderId, await serviceIdentity(req), { serviceId: service.id, packageId: packageRow?.id || null, discountMinor: discount });
      await audit(null, 'creative.order.create', 'CRM_ORDER', orderId, req, { serviceId: service.id, packageId: packageRow?.id || null });
      commitImmediate();
      res.status(201).json({ ok: true, orderId, orderNumber, status: 'SUBMITTED', totalMinor: subtotal - discount, currency: packageRow?.currency || service.currency || 'PKR' });
    } catch (error) {
      try { rollbackImmediate(); } catch {}
      createdFiles.forEach(item => fs.rmSync(item.filePath, { force: true }));
      if (error.code === 'ERR_SQLITE_CONSTRAINT_UNIQUE' && idempotencyKey) {
        const duplicate = await get(db, 'SELECT id,order_number,status FROM crm_orders WHERE recipient_id=? AND idempotency_key=?',
          [recipientId, idempotencyKey]);
        if (duplicate) return res.json({ ok: true, duplicate: true, orderId: duplicate.id, orderNumber: duplicate.order_number, status: duplicate.status });
      }
      if (error.code === 'ERR_SQLITE_CONSTRAINT_UNIQUE') return res.status(409).json({ error: 'Order already exists or was submitted concurrently' });
      if (error.status) return res.status(error.status).json({ error: error.message });
      throw error;
    }
  });

  app.get('/api/admin/creative/projects/:projectId/workspace', requireSession('admin'), requirePermission('crm:manage'),
    projectScope(req => req.params.projectId), async (req, res) => {
      const project = await get(db, `
        SELECT p.*,o.order_number,o.recipient_id,o.service_id,o.service_package_id,o.project_title AS order_title,
          r.full_name AS customer_name,s.name AS service_name
        FROM crm_projects p JOIN crm_orders o ON o.id=p.order_id
        JOIN recipients r ON r.id=o.recipient_id LEFT JOIN crm_services s ON s.id=o.service_id
        WHERE p.id=?
      `, [req.params.projectId]);
      if (!project) return res.status(404).json({ error: 'Project not found' });
      const versionRows = await all(db, 'SELECT * FROM service_project_versions WHERE project_id=? ORDER BY version_number DESC', [project.id]);
      const versions = [];
      for (const version of versionRows) {
        versions.push({
          ...version,
          assets: await all(db, 'SELECT * FROM service_project_assets WHERE version_id=? ORDER BY created_at,id', [version.id]),
          history: await all(db, 'SELECT * FROM service_project_version_history WHERE version_id=? ORDER BY created_at,id', [version.id])
        });
      }
      const checklists = await all(db, `
        SELECT c.*,r.id AS review_id,r.status AS review_status,r.notes AS review_notes,
          r.reviewer_identity_id,r.reviewed_at
        FROM service_quality_checklists c
        LEFT JOIN service_quality_reviews r ON r.checklist_id=c.id AND r.project_id=?
        WHERE c.service_id IS NULL OR c.service_id=?
        ORDER BY c.sort_order,c.name
      `, [project.id, project.service_id]);
      res.json({
        project, versions, checklists,
        revisions: await all(db, 'SELECT * FROM service_revision_requests WHERE project_id=? ORDER BY requested_at DESC,id DESC', [project.id]),
        updates: await all(db, 'SELECT * FROM service_project_updates WHERE project_id=? ORDER BY created_at DESC,id DESC LIMIT 100', [project.id]),
        delivery: await get(db, 'SELECT * FROM service_delivery_records WHERE project_id=?', [project.id]) || null
      });
    });

  app.get('/api/recipient/creative/projects/:projectId/workspace', requireSession('recipient'), async (req, res) => {
    const project = await get(db, `
      SELECT p.id,p.project_number,p.title,p.description,p.status,p.progress_percent,p.start_date,p.expected_delivery_date,
        o.order_number,o.project_title AS order_title,s.name AS service_name
      FROM crm_projects p JOIN crm_orders o ON o.id=p.order_id
      LEFT JOIN crm_services s ON s.id=o.service_id
      WHERE p.id=? AND o.recipient_id=?
    `, [req.params.projectId, req.session.userId]);
    if (!project) return res.status(404).json({ error: 'Project not found' });
    const versionRows = await all(db, `
      SELECT id,project_id,version_number,title,customer_feedback,staff_status,customer_status,submitted_at,approved_at
      FROM service_project_versions WHERE project_id=? AND staff_status IN ('SUBMITTED','APPROVED')
      ORDER BY version_number DESC
    `, [project.id]);
    const versions = [];
    for (const version of versionRows) {
      versions.push({
        ...version,
        assets: await all(db, `
        SELECT id,version_id,asset_type,title,original_filename,mime_type,byte_size,created_at
        FROM service_project_assets WHERE version_id=? AND asset_type IN ('PREVIEW','FINAL')
        ORDER BY created_at,id
        `, [version.id])
      });
    }
    res.json({
      project, versions,
      revisions: await all(db, `
        SELECT id,version_id,description,status,requested_at,resolved_at
        FROM service_revision_requests WHERE project_id=? AND requester_identity_id=?
        ORDER BY requested_at DESC,id DESC
      `, [project.id, await serviceIdentity(req)]),
      updates: await all(db, `
        SELECT id,message,created_at FROM service_project_updates
        WHERE project_id=? AND visibility='CUSTOMER' ORDER BY created_at DESC,id DESC LIMIT 100
      `, [project.id])
    });
  });

  app.post('/api/admin/creative/projects/:projectId/versions', requireSession('admin'), requirePermission('crm:manage'),
    projectScope(req => req.params.projectId), requireCsrf, async (req, res) => {
      const project = await get(db, 'SELECT * FROM crm_projects WHERE id=?', [req.params.projectId]);
      if (!project) return res.status(404).json({ error: 'Project not found' });
      const latest = await get(db, 'SELECT * FROM service_project_versions WHERE project_id=? ORDER BY version_number DESC LIMIT 1', [project.id]);
      if (latest && latest.customer_status !== 'REVISION_REQUESTED') {
        return res.status(409).json({ error: 'A new version is allowed only after the customer requests revisions' });
      }
      const title = String(req.body.title || '').trim();
      const internalNote = String(req.body.internalNote || '').trim();
      if (title.length > 150 || internalNote.length > 5000) return res.status(400).json({ error: 'Version details are too long' });
      const nextRow = await get(db, 'SELECT COALESCE(MAX(version_number),0)+1 AS next FROM service_project_versions WHERE project_id=?', [project.id]);
      const next = Number(nextRow.next);
      beginImmediate();
      try {
        const versionId = await insertReturning(db, `
          INSERT INTO service_project_versions (project_id,version_number,title,internal_note,staff_status,customer_status)
          VALUES (?, ?, ?, ?, 'DRAFT', 'PENDING')
        `, [project.id, next, title || `Version ${next}`, internalNote]);
        await run(db, `
          INSERT INTO service_project_version_history
            (version_id,previous_staff_status,new_staff_status,previous_customer_status,new_customer_status,actor_identity_id,comment)
          VALUES (?, NULL, 'DRAFT', NULL, 'PENDING', ?, 'Version created')
        `, [versionId, await serviceIdentity(req)]);
          const order = await get(db, 'SELECT service_id FROM crm_orders WHERE id=?', [project.order_id]);
          const checklists = await all(db, `
            SELECT id FROM service_quality_checklists
            WHERE is_required=1 AND (service_id IS NULL OR service_id=?)
          `, [order?.service_id]);
          for (const checklist of checklists) {
            const existing = await get(db, 'SELECT * FROM service_quality_reviews WHERE project_id=? AND checklist_id=?',
              [project.id, checklist.id]);
            if (existing) {
              if (existing.status !== 'PENDING') {
                await all(db, `
                  INSERT INTO service_quality_review_history (review_id,previous_status,new_status,reviewer_identity_id,notes)
                  VALUES (?, ?, 'PENDING', ?, 'Checklist reset for a new delivery version')
                `, [existing.id, existing.status, await serviceIdentity(req)]);
              }
              await run(db, `
                UPDATE service_quality_reviews SET status='PENDING',notes=NULL,reviewer_identity_id=NULL,reviewed_at=NULL
                WHERE id=?
              `, [existing.id]);
            } else {
              await run(db, `
                INSERT INTO service_quality_reviews (project_id,checklist_id,status) VALUES (?, ?, 'PENDING')
              `, [project.id, checklist.id]);
            }
          }
        await record('version.create', 'SERVICE_PROJECT_VERSION', versionId, await serviceIdentity(req), { projectId: project.id });
        commitImmediate();
        res.status(201).json({ ok: true, versionId, versionNumber: next });
      } catch (error) {
        rollbackImmediate();
        throw error;
      }
    });

  app.post('/api/admin/creative/versions/:versionId/assets', requireSession('admin'), requirePermission('crm:manage'),
    requireCrmOrderScope(req => Number(req.params.versionId)), requireCsrf, memoryUpload.array('files', 5), async (req, res) => {
      const version = await get(db, 'SELECT * FROM service_project_versions WHERE id=?', [req.params.versionId]);
      if (!version) return res.status(404).json({ error: 'Version not found' });
      if (version.staff_status !== 'DRAFT') return res.status(409).json({ error: 'Assets can only be added to a draft version' });
      const files = req.files || [];
      if (!files.length || files.some(file => !validateUpload(file))) return res.status(400).json({ error: 'One or more files are invalid or exceed 25 MB' });
      const assetType = String(req.body.assetType || 'DRAFT').toUpperCase();
      if (!assetTypes.has(assetType)) return res.status(400).json({ error: 'Invalid asset type' });
      const title = String(req.body.title || '').trim().slice(0, 150);
      const actor = await serviceIdentity(req);
      const stored = [];
      try {
        for (const file of files) stored.push(storeAsset(file, version.project_id, version.id, assetType, title, actor));
        const assetIds = await transaction(async client => {
          const ids = [];
          for (const item of stored) {
            const assetId = await insertReturning(client, `
              INSERT INTO service_project_assets
                (project_id,version_id,asset_type,title,original_filename,storage_key,mime_type,byte_size,sha256_hash,uploaded_by,is_final)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `, [item.projectId, item.versionId, item.assetType, item.title || null,
              item.originalFilename, item.storageKey, item.mimeType, item.byteSize, item.sha256Hash,
              item.identityId, item.assetType === 'FINAL' ? 1 : 0]);
            ids.push(Number(assetId));
          }
          await run(client, `
            INSERT INTO service_audit_history (entity_type,entity_id,action,actor_identity_id,details)
            VALUES (?, ?, ?, ?, ?)
          `, ['SERVICE_PROJECT_VERSION', version.id, 'version.assets.upload', actor, JSON.stringify({ assetCount: ids.length })]);
          return ids;
        });
        res.status(201).json({ ok: true, assetIds });
      } catch (error) {
        try { rollbackImmediate(); } catch {}
        stored.forEach(item => fs.rmSync(item.filePath, { force: true }));
        throw error;
      }
    });

  app.get('/api/admin/creative/assets/:assetId/file', requireSession('admin'), requirePermission('crm:manage'),
    requireCrmOrderScope(req => Number(req.params.assetId)), async (req, res) => {
      const asset = await get(db, 'SELECT * FROM service_project_assets WHERE id=?', [req.params.assetId]);
      if (!asset) return res.status(404).json({ error: 'Asset not found' });
      const filePath = uploadStorage.existingStoredPath('service-assets', asset.storage_key, ['.pdf','.png','.jpg','.jpeg','.doc','.docx','.zip']);
      if (!filePath) return res.status(404).json({ error: 'Asset file not found' });
      if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Asset file not found' });
      res.set('Cache-Control', 'private, no-store');
      res.set('X-Content-Type-Options', 'nosniff');
      res.type(asset.mime_type);
      res.set('Content-Disposition', `attachment; filename="${safeDownloadFilename(asset.original_filename).replace(/["\\]/g, '_')}"`);
      return res.send(await fs.promises.readFile(filePath));
    });

  app.get('/api/recipient/creative/assets/:assetId/file', requireSession('recipient'), async (req, res) => {
    const asset = await get(db, `
      SELECT a.*,v.customer_status,o.recipient_id
      FROM service_project_assets a JOIN service_project_versions v ON v.id=a.version_id
      JOIN crm_projects p ON p.id=a.project_id JOIN crm_orders o ON o.id=p.order_id
      WHERE a.id=? AND o.recipient_id=?
        AND a.asset_type IN ('PREVIEW','FINAL')
        AND (a.asset_type='PREVIEW' OR v.customer_status='APPROVED')
    `, [req.params.assetId, req.session.userId]);
    if (!asset) return res.status(404).json({ error: 'Asset not found' });
    const filePath = uploadStorage.existingStoredPath('service-assets', asset.storage_key, ['.pdf','.png','.jpg','.jpeg','.doc','.docx','.zip']);
    if (!filePath) return res.status(404).json({ error: 'Asset file not found' });
    if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Asset file not found' });
    res.set('Cache-Control', 'private, no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    res.type(asset.mime_type);
    res.set('Content-Disposition', `attachment; filename="${safeDownloadFilename(asset.original_filename).replace(/["\\]/g, '_')}"`);
    return res.send(await fs.promises.readFile(filePath));
  });

  app.post('/api/admin/creative/versions/:versionId/submit', requireSession('admin'), requirePermission('crm:manage'),
    requireCrmOrderScope(req => Number(req.params.versionId)), requireCsrf, async (req, res) => {
      const version = await get(db, 'SELECT * FROM service_project_versions WHERE id=?', [req.params.versionId]);
      if (!version) return res.status(404).json({ error: 'Version not found' });
      if (version.staff_status !== 'DRAFT') return res.status(409).json({ error: 'Only draft versions can be submitted' });
      const previewCount = (await get(db, `
        SELECT COUNT(*) AS count FROM service_project_assets
        WHERE version_id=? AND asset_type IN ('DRAFT','PREVIEW')
      `, [version.id]))?.count;
      if (!previewCount) return res.status(409).json({ error: 'Upload a draft or preview asset before submitting this version' });
      const identityId = await serviceIdentity(req);
      const submittedAt = now();
      try {
        await transaction(async client => {
          const project = await get(client, 'SELECT order_id FROM crm_projects WHERE id=?', [version.project_id]);
          const serviceId = await get(client, 'SELECT service_id FROM crm_orders WHERE id=?', [project.order_id])?.service_id;
          const requiredChecklists = serviceId
            ? await all(client, `
                SELECT id FROM service_quality_checklists
                WHERE is_required=1 AND (service_id IS NULL OR service_id=?)
              `, [serviceId])
            : await all(client, `
                SELECT id FROM service_quality_checklists
                WHERE is_required=1 AND service_id IS NULL
              `);
          for (const checklist of requiredChecklists) {
            await run(client, `
              INSERT INTO service_quality_reviews (project_id,checklist_id,status)
              VALUES (?, ?, 'PENDING') ON CONFLICT(project_id,checklist_id) DO NOTHING
            `, [version.project_id, checklist.id]);
          }
          const incompleteQuality = serviceId
            ? (await get(client, `
                SELECT COUNT(*) AS count FROM service_quality_checklists c
                LEFT JOIN service_quality_reviews r ON r.checklist_id=c.id AND r.project_id=?
                WHERE c.is_required=1 AND (c.service_id IS NULL OR c.service_id=?)
                  AND COALESCE(r.status,'PENDING')!='PASS'
              `, [version.project_id, serviceId]))?.count
            : (await get(client, `
                SELECT COUNT(*) AS count FROM service_quality_checklists c
                LEFT JOIN service_quality_reviews r ON r.checklist_id=c.id AND r.project_id=?
                WHERE c.is_required=1 AND c.service_id IS NULL
                  AND COALESCE(r.status,'PENDING')!='PASS'
              `, [version.project_id]))?.count;
          if (Number(incompleteQuality) > 0) {
            throw Object.assign(new Error('Incomplete QA'), { qaIncomplete: true });
          }
          const changed = await run(client, `
            UPDATE service_project_versions
            SET staff_status='SUBMITTED',submitted_at=?,submitted_by=?
            WHERE id=? AND staff_status='DRAFT'
          `, [submittedAt, identityId, version.id]);
          const changedCount = postgres ? Number(changed.rowCount || 0) : Number(changed.changes || 0);
          if (changedCount !== 1) throw Object.assign(new Error('Version already submitted'), { alreadySubmitted: true });
        await run(client, `
          INSERT INTO service_project_version_history
            (version_id,previous_staff_status,new_staff_status,previous_customer_status,new_customer_status,actor_identity_id,comment)
          VALUES (?, 'DRAFT', 'SUBMITTED', ?, 'PENDING', ?, 'Version submitted for customer review')
        `, [version.id, version.customer_status, identityId]);
        const recipientRow = await get(client, 'SELECT recipient_id FROM crm_orders WHERE id=?', [project.order_id]);
        const recipientId = recipientRow.recipient_id;
        await run(client, `
          INSERT INTO service_delivery_records (project_id,version_id,delivered_by,delivered_at,status)
          VALUES (?, ?, ?, ?, 'SUBMITTED')
          ON CONFLICT(project_id) DO UPDATE SET version_id=excluded.version_id,delivered_by=excluded.delivered_by,
            delivered_at=excluded.delivered_at,customer_approved_at=NULL,status='SUBMITTED'
        `, [version.project_id, version.id, identityId, submittedAt]);
        await notifyUnifiedRecipient(recipientId, 'CREATIVE', 'Project draft ready', `A project draft is ready for your review.`, '/account');
        await run(client, `
          INSERT INTO service_audit_history (entity_type,entity_id,action,actor_identity_id,details)
          VALUES (?, ?, ?, ?, ?)
        `, ['SERVICE_PROJECT_VERSION', version.id, 'version.submit', identityId, JSON.stringify({ projectId: version.project_id })]);
        });
        res.json({ ok: true, status: 'SUBMITTED' });
      } catch (error) {
        if (error.qaIncomplete) return res.status(409).json({ error: 'Complete all required QA checklist items before submitting this version to the customer' });
        if (error.alreadySubmitted) return res.status(409).json({ error: 'Version was already submitted' });
        throw error;
      }
    });

  app.post('/api/recipient/creative/versions/:versionId/decision', requireSession('recipient'), requireCsrf, async (req, res) => {
    const version = await get(db, `
      SELECT v.*,p.order_id,p.id AS project_id,p.status AS project_status,o.recipient_id,o.service_package_id
      FROM service_project_versions v JOIN crm_projects p ON p.id=v.project_id
      JOIN crm_orders o ON o.id=p.order_id WHERE v.id=? AND o.recipient_id=?
    `, [req.params.versionId, req.session.userId]);
    if (!version) return res.status(404).json({ error: 'Version not found' });
    if (version.staff_status !== 'SUBMITTED' || version.customer_status !== 'PENDING') {
      return res.status(409).json({ error: 'Version is not awaiting a customer decision' });
    }
    const decision = String(req.body.decision || '').toUpperCase();
    const feedback = String(req.body.feedback || '').trim();
    if (!['APPROVED', 'REVISION_REQUESTED'].includes(decision) ||
        (decision === 'REVISION_REQUESTED' && (!feedback || feedback.length > 5000))) {
      return res.status(400).json({ error: 'Select a valid decision and provide revision details when requesting changes' });
    }
    if (decision === 'REVISION_REQUESTED' && version.service_package_id) {
      const allowanceRow = await get(db, 'SELECT revision_count FROM service_packages WHERE id=?', [version.service_package_id]);
      const allowance = Number(allowanceRow?.revision_count ?? 0);
      const used = (await get(db, `
        SELECT COUNT(*) AS count FROM service_revision_requests
        WHERE project_id=? AND status IN ('REQUESTED','RESOLVED')
      `, [version.project_id]))?.count || 0;
      if (used >= allowance) return res.status(409).json({ error: 'Included revisions are exhausted; request an approved additional-revision quotation' });
    }
    const identityId = await serviceIdentity(req);
    const changedAt = now();
    try {
      await transaction(async client => {
        const changed = await run(client, `
          UPDATE service_project_versions SET customer_status=?,customer_feedback=?,approved_at=?
          WHERE id=? AND staff_status='SUBMITTED' AND customer_status='PENDING'
        `, [decision, feedback || null, decision === 'APPROVED' ? changedAt : null, version.id]);
        const changedCount = postgres ? Number(changed.rowCount || 0) : Number(changed.changes || 0);
        if (changedCount !== 1) throw Object.assign(new Error('Version already decided'), { alreadyDecided: true });
        await run(client, `
          INSERT INTO service_project_version_history
            (version_id,previous_staff_status,new_staff_status,previous_customer_status,new_customer_status,actor_identity_id,comment)
          VALUES (?, 'SUBMITTED', 'SUBMITTED', 'PENDING', ?, ?, ?)
        `, [version.id, decision, identityId, feedback || 'Customer approved the version']);
        if (decision === 'REVISION_REQUESTED') {
          await run(client, `
            INSERT INTO service_revision_requests (project_id,version_id,requester_identity_id,description,status)
            VALUES (?, ?, ?, ?, 'REQUESTED')
          `, [version.project_id, version.id, identityId, feedback]);
          await run(client, "UPDATE crm_projects SET status='REVISION_REQUESTED',updated_at=? WHERE id=?", [changedAt, version.project_id]);
          await run(client, "UPDATE service_delivery_records SET status='REVISION_REQUESTED' WHERE project_id=? AND version_id=?",
            [version.project_id, version.id]);
        } else {
          const order = await get(client, 'SELECT status,recipient_id FROM crm_orders WHERE id=?', [version.order_id]);
          await run(client, "UPDATE crm_projects SET status='COMPLETED',progress_percent=100,updated_at=? WHERE id=?", [changedAt, version.project_id]);
          await run(client, `
            INSERT INTO crm_project_status_history (project_id,previous_status,new_status,actor_administrator_id,progress_percent,comment)
            VALUES (?, ?, 'COMPLETED', NULL, 100, 'Customer accepted the final Creative Services version')
          `, [version.project_id, version.project_status || 'IN_PROGRESS']);
          await run(client, "UPDATE crm_orders SET status='COMPLETED',updated_at=? WHERE id=?", [changedAt, version.order_id]);
          await run(client, `
            INSERT INTO crm_order_status_history (order_id,previous_status,new_status,changed_by,reason,customer_message)
            VALUES (?, ?, 'COMPLETED', NULL, 'Customer accepted final delivery', 'Customer accepted the final delivery')
          `, [version.order_id, order.status]);
          await run(client, `
            UPDATE service_delivery_records SET version_id=?,customer_approved_at=?,status='ACCEPTED'
            WHERE project_id=?
          `, [version.id, changedAt, version.project_id]);
          await run(client, `
            UPDATE service_revision_requests SET status='RESOLVED',reviewed_by=?,resolved_at=?
            WHERE project_id=? AND status='REQUESTED'
          `, [identityId, changedAt, version.project_id]);
          await notifyUnifiedRecipient(order.recipient_id, 'CREATIVE', 'Creative delivery accepted', 'Your acceptance has completed the project workflow.', '/account');
        }
        await run(client, `
          INSERT INTO service_audit_history (entity_type,entity_id,action,actor_identity_id,details)
          VALUES (?, ?, ?, ?, ?)
        `, ['SERVICE_PROJECT_VERSION', version.id, `version.customer.${decision.toLowerCase()}`, identityId, JSON.stringify({ feedback })]);
      });
      res.json({ ok: true, status: decision });
    } catch (error) {
      if (error.alreadyDecided) return res.status(409).json({ error: 'Version was already decided' });
      throw error;
    }
  });

  app.post('/api/admin/creative/services/:serviceId/qa-checklists', requireSession('admin'), requirePermission('crm:manage'), requireCsrf, async (req, res) => {
    const serviceId = req.params.serviceId === 'global' ? null : Number(req.params.serviceId);
    if (serviceId !== null && !await get(db, 'SELECT id FROM crm_services WHERE id=?', [serviceId])) {
      return res.status(404).json({ error: 'Service not found' });
    }
    const name = String(req.body.name || '').trim();
    if (!name || name.length > 200) return res.status(400).json({ error: 'Checklist item name is required' });
    try {
      const result = await insertReturning(db, `
        INSERT INTO service_quality_checklists (service_id,name,is_required,sort_order)
        VALUES (?, ?, ?, ?)
      `, [serviceId, name, booleanValue(req.body.isRequired, true) ? 1 : 0, Number(req.body.sortOrder || 0)]);
      await record('qa.checklist.create', 'SERVICE_QA_CHECKLIST', result, await serviceIdentity(req), { serviceId, name });
      res.status(201).json({ ok: true, checklistId: result });
    } catch (error) {
      if (error.code === 'ERR_SQLITE_CONSTRAINT_UNIQUE') return res.status(409).json({ error: 'Checklist item already exists for this service' });
      throw error;
    }
  });

  app.put('/api/admin/creative/qa-reviews/:reviewId', requireSession('admin'), requirePermission('crm:manage'),
    requireCrmOrderScope(req => Number(req.params.reviewId)), requireCsrf, async (req, res) => {
      const review = await get(db, 'SELECT * FROM service_quality_reviews WHERE id=?', [req.params.reviewId]);
      if (!review) return res.status(404).json({ error: 'QA review not found' });
      const status = String(req.body.status || '').toUpperCase();
      const notes = String(req.body.notes || '').trim();
      if (!['PASS', 'FAIL'].includes(status) || !notes || notes.length > 5000) {
        return res.status(400).json({ error: 'QA result must be PASS or FAIL with reviewer notes' });
      }
      const reviewer = await serviceIdentity(req);
      try {
        await transaction(async client => {
          await run(client, `
            UPDATE service_quality_reviews SET status=?,notes=?,reviewer_identity_id=?,reviewed_at=? WHERE id=?
          `, [status, notes, reviewer, now(), review.id]);
          await run(client, `
            INSERT INTO service_quality_review_history (review_id,previous_status,new_status,reviewer_identity_id,notes)
            VALUES (?, ?, ?, ?, ?)
          `, [review.id, review.status, status, reviewer, notes]);
          await run(client, `
            INSERT INTO service_audit_history (entity_type,entity_id,action,actor_identity_id,details)
            VALUES (?, ?, ?, ?, ?)
          `, ['SERVICE_QA_REVIEW', review.id, 'qa.review', reviewer, JSON.stringify({ status })]);
        });
        res.json({ ok: true, status });
      } catch (error) {
        throw error;
      }
    });

  app.post('/api/admin/creative/projects/:projectId/updates', requireSession('admin'), requirePermission('crm:manage'),
    projectScope(req => req.params.projectId), requireCsrf, async (req, res) => {
      const project = await get(db, 'SELECT id FROM crm_projects WHERE id=?', [req.params.projectId]);
      if (!project) return res.status(404).json({ error: 'Project not found' });
      const message = String(req.body.message || '').trim();
      const visibility = String(req.body.visibility || 'CUSTOMER').toUpperCase();
      if (!message || message.length > 5000 || !['CUSTOMER', 'INTERNAL'].includes(visibility)) {
        return res.status(400).json({ error: 'Project update is invalid' });
      }
      const identityId = await serviceIdentity(req);
      const result = await insertReturning(db, `
        INSERT INTO service_project_updates (project_id,visibility,message,actor_identity_id) VALUES (?, ?, ?, ?)
      `, [project.id, visibility, message, identityId]);
      await record('project.update', 'CRM_PROJECT', project.id, identityId, { visibility });
      res.status(201).json({ ok: true, updateId: result });
    });

  app.post('/api/recipient/creative/orders/:orderId/reviews', requireSession('recipient'), requireCsrf, async (req, res) => {
    const order = await get(db, `
      SELECT o.id,o.service_id,o.status FROM crm_orders o
      WHERE o.id=? AND o.recipient_id=?
    `, [req.params.orderId, req.session.userId]);
    if (!order) return res.status(404).json({ error: 'Order not found' });
    if (!['COMPLETED', 'DELIVERED', 'CLOSED'].includes(order.status) || !order.service_id) {
      return res.status(409).json({ error: 'A review is available only after service delivery is complete' });
    }
    const rating = Number(req.body.rating);
    const comment = String(req.body.comment || '').trim();
    if (!Number.isInteger(rating) || rating < 1 || rating > 5 || comment.length > 2000) {
      return res.status(400).json({ error: 'Review rating or comment is invalid' });
    }
    const identityId = await serviceIdentity(req);
    try {
      const result = await insertReturning(db, `
        INSERT INTO service_customer_reviews
          (service_id,order_id,identity_id,rating,comment,publish_consent,moderation_status)
        VALUES (?, ?, ?, ?, ?, ?, 'PENDING')
      `, [order.service_id, order.id, identityId, rating, comment,
        booleanValue(req.body.publishConsent) ? 1 : 0]);
      await record('review.create', 'SERVICE_CUSTOMER_REVIEW', result, identityId, { rating });
      res.status(201).json({ ok: true, reviewId: result, status: 'PENDING' });
    } catch (error) {
      if (error.code === 'ERR_SQLITE_CONSTRAINT_UNIQUE') return res.status(409).json({ error: 'A review has already been submitted for this order' });
      throw error;
    }
  });

  app.get('/api/admin/creative/reviews', requireSession('admin'), requirePermission('crm:manage'), async (req, res) => {
    res.json({ reviews: await all(db, `
      SELECT r.*,s.name AS service_name,o.order_number,recipient.full_name AS customer_name
      FROM service_customer_reviews r JOIN crm_services s ON s.id=r.service_id
      JOIN crm_orders o ON o.id=r.order_id JOIN recipients recipient ON recipient.id=o.recipient_id
      ORDER BY r.created_at DESC LIMIT 500
    `) });
  });

  app.post('/api/admin/creative/reviews/:reviewId/moderate', requireSession('admin'), requirePermission('crm:manage'), requireCsrf, async (req, res) => {
    const review = await get(db, 'SELECT * FROM service_customer_reviews WHERE id=?', [req.params.reviewId]);
    if (!review) return res.status(404).json({ error: 'Review not found' });
    const status = String(req.body.status || '').toUpperCase();
    if (!['PUBLISHED', 'REJECTED'].includes(status)) return res.status(400).json({ error: 'Review status is invalid' });
    if (status === 'PUBLISHED' && !review.publish_consent) return res.status(409).json({ error: 'Customer consent is required before publishing a review' });
    await run(db, 'UPDATE service_customer_reviews SET moderation_status=? WHERE id=?', [status, review.id]);
    await record('review.moderate', 'SERVICE_CUSTOMER_REVIEW', review.id, await serviceIdentity(req), { status });
    res.json({ ok: true, status });
  });

  app.get('/api/admin/creative/overview', requireSession('admin'), requirePermission('crm:manage'), async (req, res) => {
    const all = canManageAllCrm(req);
    const scope = `(?=1 OR o.assigned_staff_id=? OR EXISTS (
      SELECT 1 FROM crm_staff_assignments sa WHERE sa.order_id=o.id AND sa.administrator_id=? AND sa.work_status='ASSIGNED'
    ) OR EXISTS (
      SELECT 1 FROM crm_projects cp JOIN crm_project_tasks ct ON ct.project_id=cp.id
      WHERE cp.order_id=o.id AND ct.assigned_to=?
    ))`;
    const args = [all ? 1 : 0, req.session.userId, req.session.userId, req.session.userId];
    const [
      orders, newOrders, activeProjects, completedProjects, overdueProjects,
      pendingQuotations, pendingReviews, pendingDeliveries, confirmedRevenue
    ] = await Promise.all([
      get(db, `SELECT COUNT(*) AS count FROM crm_orders o WHERE ${scope}`, args),
      get(db, `SELECT COUNT(*) AS count FROM crm_orders o WHERE o.status='SUBMITTED' AND ${scope}`, args),
      get(db, `SELECT COUNT(*) AS count FROM crm_projects p JOIN crm_orders o ON o.id=p.order_id WHERE p.status NOT IN ('COMPLETED','CLOSED','CANCELLED') AND ${scope}`, args),
      get(db, `SELECT COUNT(*) AS count FROM crm_projects p JOIN crm_orders o ON o.id=p.order_id WHERE p.status IN ('COMPLETED','CLOSED') AND ${scope}`, args),
      get(db, `SELECT COUNT(*) AS count FROM crm_projects p JOIN crm_orders o ON o.id=p.order_id WHERE p.expected_delivery_date IS NOT NULL AND p.expected_delivery_date<date('now') AND p.status NOT IN ('COMPLETED','CLOSED','CANCELLED') AND ${scope}`, args),
      get(db, `SELECT COUNT(*) AS count FROM crm_quotations q JOIN crm_orders o ON o.id=q.order_id WHERE q.status='PUBLISHED' AND ${scope}`, args),
      get(db, `SELECT COUNT(*) AS count FROM service_customer_reviews r JOIN crm_orders o ON o.id=r.order_id WHERE r.moderation_status='PENDING' AND ${scope}`, args),
      get(db, `SELECT COUNT(*) AS count FROM crm_project_deliveries d JOIN crm_projects p ON p.id=d.project_id JOIN crm_orders o ON o.id=p.order_id WHERE d.status='SUBMITTED' AND ${scope}`, args),
      get(db, `
        SELECT COALESCE(SUM(payment.amount_minor),0) AS total FROM finance_payments payment
        JOIN finance_invoices invoice ON invoice.id=payment.invoice_id
        JOIN crm_orders o ON o.id=invoice.order_id
        WHERE payment.status='CONFIRMED' AND ${scope}
      `, args)
    ]);
    const stats = {
      orders: orders.count,
      newOrders: newOrders.count,
      activeProjects: activeProjects.count,
      completedProjects: completedProjects.count,
      overdueProjects: overdueProjects.count,
      pendingQuotations: pendingQuotations.count,
      pendingReviews: pendingReviews.count,
      pendingDeliveries: pendingDeliveries.count,
      confirmedRevenueMinor: confirmedRevenue.total
    };
    const popularity = await all(db, `
      SELECT s.id,s.name,COUNT(o.id) AS orders FROM crm_services s
      LEFT JOIN crm_orders o ON o.service_id=s.id AND ${scope}
      GROUP BY s.id,s.name ORDER BY orders DESC,s.name LIMIT 10
    `, [...args]);
    const staffWorkload = await all(db, `
      SELECT a.id,a.full_name,COUNT(DISTINCT sa.order_id) AS active_orders,
        COUNT(DISTINCT CASE WHEN t.status NOT IN ('DONE','CANCELLED') THEN t.id END) AS open_tasks
      FROM crm_staff_assignments sa JOIN administrators a ON a.id=sa.administrator_id
      JOIN crm_orders o ON o.id=sa.order_id LEFT JOIN crm_projects p ON p.order_id=o.id
      LEFT JOIN crm_project_tasks t ON t.project_id=p.id
      WHERE sa.work_status='ASSIGNED' AND ${scope}
      GROUP BY a.id,a.full_name ORDER BY active_orders DESC,a.full_name
    `, [...args]);
    const satisfaction = await get(db, `
      SELECT COUNT(*) AS review_count,COALESCE(AVG(r.rating),0) AS average_rating
      FROM service_customer_reviews r JOIN crm_orders o ON o.id=r.order_id
      WHERE r.moderation_status='PUBLISHED' AND ${scope}
    `, [...args]);
    res.json({ statistics: stats, servicePopularity: popularity, staffWorkload, satisfaction });
  });

  app.get('/api/admin/creative/reports.csv', requireSession('admin'), requirePermission('crm:manage'), async (req, res) => {
    const report = String(req.query.report || 'orders');
    const from = String(req.query.from || '');
    const to = String(req.query.to || '');
    if (!['orders', 'projects', 'reviews', 'revenue'].includes(report) ||
        !validDate(from) || !validDate(to) || (from && to && from > to)) {
      return res.status(400).json({ error: 'Report or date range is invalid' });
    }
    const start = from || '0001-01-01';
    const end = to || '9999-12-31';
    const all = canManageAllCrm(req);
    const scope = `(?=1 OR o.assigned_staff_id=? OR EXISTS (
      SELECT 1 FROM crm_staff_assignments sa WHERE sa.order_id=o.id AND sa.administrator_id=? AND sa.work_status='ASSIGNED'
    ) OR EXISTS (
      SELECT 1 FROM crm_projects p JOIN crm_project_tasks t ON t.project_id=p.id
      WHERE p.order_id=o.id AND t.assigned_to=?
    ))`;
    const args = [all ? 1 : 0, req.session.userId, req.session.userId, req.session.userId];
    const reports = {
      orders: {
        header: ['order_number', 'customer', 'service', 'project', 'status', 'created_at'],
        rows: await all(db, `
          SELECT o.order_number,r.full_name AS customer,COALESCE(s.name,'') AS service,
            o.project_title,o.status,o.created_at
          FROM crm_orders o JOIN recipients r ON r.id=o.recipient_id
          LEFT JOIN crm_services s ON s.id=o.service_id
          WHERE date(o.created_at) BETWEEN ? AND ? AND ${scope} ORDER BY o.created_at DESC
        `, [start, end, ...args])
      },
      projects: {
        header: ['project_number', 'order_number', 'project', 'status', 'progress', 'due_date'],
        rows: await all(db, `
          SELECT p.project_number,o.order_number,p.title,p.status,p.progress_percent,p.expected_delivery_date
          FROM crm_projects p JOIN crm_orders o ON o.id=p.order_id
          WHERE date(p.created_at) BETWEEN ? AND ? AND ${scope} ORDER BY p.created_at DESC
        `, [start, end, ...args])
      },
      reviews: {
        header: ['order_number', 'service', 'rating', 'status', 'created_at'],
        rows: await all(db, `
          SELECT o.order_number,s.name,r.rating,r.moderation_status,r.created_at
          FROM service_customer_reviews r JOIN crm_orders o ON o.id=r.order_id
          JOIN crm_services s ON s.id=r.service_id
          WHERE date(r.created_at) BETWEEN ? AND ? AND ${scope} ORDER BY r.created_at DESC
        `, [start, end, ...args])
      },
      revenue: {
        header: ['invoice_number', 'order_number', 'payment_transaction', 'amount_minor', 'currency', 'confirmed_at'],
        rows: await all(db, `
          SELECT i.invoice_number,o.order_number,p.transaction_id,p.amount_minor,p.currency,p.confirmed_at
          FROM finance_payments p JOIN finance_invoices i ON i.id=p.invoice_id
          JOIN crm_orders o ON o.id=i.order_id
          WHERE p.status='CONFIRMED' AND date(p.confirmed_at) BETWEEN ? AND ? AND ${scope}
          ORDER BY p.confirmed_at DESC
        `, [start, end, ...args])
      }
    };
    const selected = reports[report];
    const body = [selected.header, ...selected.rows.map(row => selected.header.map(column => row[column]))]
      .map(row => row.map(csvCell).join(',')).join('\r\n');
    res.type('text/csv').set('Content-Disposition', `attachment; filename="creative-${report}.csv"`).send(body);
  });
}

module.exports = { registerCreativeRoutes };

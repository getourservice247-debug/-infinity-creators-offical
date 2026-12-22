const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const multer = require('multer');
const { translateSqlitePlaceholders } = require('../db/postgres/placeholder-translation');
const sla = require('./sla');

const supportMimeTypes = {
  '.pdf': ['application/pdf'],
  '.doc': ['application/msword'],
  '.docx': ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  '.png': ['image/png'],
  '.jpg': ['image/jpeg'],
  '.jpeg': ['image/jpeg'],
  '.zip': ['application/zip', 'application/x-zip-compressed'],
  '.txt': ['text/plain']
};
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 5 },
  fileFilter(req, file, callback) {
    const extension = path.extname(file.originalname).toLowerCase();
    if (!supportMimeTypes[extension]) {
      const error = new Error('Support files must be PDF, DOC, DOCX, PNG, JPEG, ZIP, or plain text.');
      error.status = 400;
      return callback(error);
    }
    callback(null, true);
  }
});

function registerSupportRoutes(app, deps) {
  const {
    db, projectRoot, uploadStorage, requireSession, requireCsrf, requirePermission,
    unifiedIdentity, ensurePasswordResetIdentity, safeDownloadFilename,
    validFileSignature, safeJson
  } = deps;
  const postgresMode = Boolean(db && typeof db.query === 'function' && typeof db.transaction === 'function');
  const databaseContext = new AsyncLocalStorage();
  const uploadDirectory = uploadStorage.categoryDirectory('support-uploads');

  function currentDatabase() {
    return databaseContext.getStore()?.database || db;
  }

  async function dbCall(method, sql, values = []) {
    const activeDatabase = currentDatabase();
    if (activeDatabase && typeof activeDatabase.query === 'function') {
      if (/^\s*SELECT\s+changes\(\)/i.test(sql)) {
        return { count: databaseContext.getStore()?.changes || 0 };
      }
      let statement = sql;
      if (method === 'run' && /^\s*INSERT\s+INTO\s+(?!support_notification_preferences\b|support_faq_feedback\b)/i.test(statement)
        && !/\bRETURNING\b/i.test(statement)) {
        statement = `${statement.trim().replace(/;$/, '')} RETURNING id`;
      }
      const result = await activeDatabase.query(translateSqlitePlaceholders(statement, values), values);
      const context = databaseContext.getStore();
      if (context) context.changes = result.rowCount || 0;
      const rows = result.rows || [];
      if (/\b(COUNT|SUM|AVG)\s*\(/i.test(sql)) {
        const aggregateAlias = /^(count|total|open|pending|resolved|closed|onTime|decided|tickets|activeTickets|unread_count|average.*|.*Tickets)$/i;
        for (const row of rows) {
          for (const [key, value] of Object.entries(row)) {
            if (aggregateAlias.test(key) && value !== null && value !== undefined && Number.isFinite(Number(value))) {
              row[key] = Number(value);
            }
          }
        }
      }
      if (method === 'get') return rows[0] || null;
      if (method === 'all') return rows;
      return {
        ...result,
        changes: result.rowCount || 0,
        lastInsertRowid: result.rows?.[0]?.id == null ? undefined : Number(result.rows[0].id)
      };
    }
    if (method === 'get') return activeDatabase.prepare(sql).get(...values);
    if (method === 'all') return activeDatabase.prepare(sql).all(...values);
    return activeDatabase.prepare(sql).run(...values);
  }

  async function supportIdentity(req) {
    if (req.session.userType === 'recipient') {
      return await unifiedIdentity(req)
        || (await dbCall('get', 'SELECT * FROM unified_user_identities WHERE recipient_id=?', [req.session.userId]));
    }
    if (req.session.userType === 'admin') {
      return await unifiedIdentity(req) || await ensurePasswordResetIdentity('admin', req.session.userId);
    }
    return null;
  }

  async function adminContext(req) {
    if (req.session?.userType !== 'admin') return null;
    const admin = (await dbCall('get', `
      SELECT a.id,a.full_name,r.name AS role_name,r.permissions
      FROM administrators a JOIN roles r ON r.id=a.role_id
      WHERE a.id=? AND a.is_active=1
    `, [req.session.userId]));
    if (!admin) return null;
    return { ...admin, permissions: safeJson(admin.permissions, []) };
  }

  async function isGlobalSupportAdmin(req) {
    const admin = await adminContext(req);
    return Boolean(admin && (
      ['SUPER_ADMIN', 'ADMIN'].includes(admin.role_name)
      || admin.permissions.includes('*')
      || admin.permissions.includes('support:all')
    ));
  }

  async function departmentIds(identityId) {
    if (!identityId) return [];
    const rows = (await dbCall('all', `
      SELECT department_id FROM unified_department_memberships WHERE identity_id=?
      UNION
      SELECT department_id FROM organization_employees WHERE identity_id=? AND employment_status='ACTIVE'
    `, [identityId, identityId]));
    return rows.map(row => Number(row.department_id)).filter(value => Number.isSafeInteger(value) && value > 0);
  }

  async function isDepartmentManager(req, identityId) {
    const admin = await adminContext(req);
    if (admin?.role_name === 'DEPARTMENT_MANAGER') return true;
    return Boolean(identityId && (await dbCall('get', `
      SELECT 1 FROM unified_department_memberships
      WHERE identity_id=? AND UPPER(COALESCE(membership_role,'')) IN ('MANAGER','DEPARTMENT_MANAGER')
      LIMIT 1
    `, [identityId])));
  }

  async function canAccessTicket(req, ticket) {
    if (await isGlobalSupportAdmin(req)) return true;
    const identity = await supportIdentity(req);
    if (!identity) return false;
    const departments = await departmentIds(identity.id);
    if (await isDepartmentManager(req, identity.id)) {
      return Boolean(ticket.department_id && departments.includes(Number(ticket.department_id)));
    }
    return ticket.assigned_identity_id === identity.id
      || Boolean(ticket.department_id && departments.includes(Number(ticket.department_id)));
  }

  async function canAccessComplaint(req, complaint) {
    if (await isGlobalSupportAdmin(req)) return true;
    const identity = await supportIdentity(req);
    if (!identity) return false;
    if (complaint.assigned_reviewer_id === identity.id) return true;
    if (complaint.confidential) return false;
    const departments = await departmentIds(identity.id);
    if (complaint.department_id && departments.includes(Number(complaint.department_id))) return true;
    if (complaint.ticket_id) {
      const ticket = (await dbCall('get', 'SELECT * FROM support_tickets WHERE id=?', [complaint.ticket_id]));
      return Boolean(ticket && await canAccessTicket(req, ticket));
    }
    return false;
  }

  async function ticketScope(req) {
    if (await isGlobalSupportAdmin(req)) return { clause: '1=1', params: [] };
    const identity = await supportIdentity(req);
    if (!identity) return { clause: '0=1', params: [] };
    const departments = await departmentIds(identity.id);
    if (await isDepartmentManager(req, identity.id)) {
      if (!departments.length) return { clause: '0=1', params: [] };
      return {
        clause: `t.department_id IN (${departments.map(() => '?').join(',')})`,
        params: departments
      };
    }
    const conditions = ['t.assigned_identity_id=?'];
    const params = [identity.id];
    if (departments.length) {
      conditions.push(`t.department_id IN (${departments.map(() => '?').join(',')})`);
      params.push(...departments);
    }
    return { clause: `(${conditions.join(' OR ')})`, params };
  }

  async function complaintScope(req) {
    if (await isGlobalSupportAdmin(req)) return { clause: '1=1', params: [] };
    const identity = await supportIdentity(req);
    if (!identity) return { clause: '0=1', params: [] };
    const departments = await departmentIds(identity.id);
    const clauses = ['c.assigned_reviewer_id=?'];
    const params = [identity.id];
    if (departments.length && !await isDepartmentManager(req, identity.id)) {
      clauses.push('(c.confidential=0 AND (c.department_id IN ('
        + departments.map(() => '?').join(',')
        + ') OR EXISTS (SELECT 1 FROM support_tickets st WHERE st.id=c.ticket_id AND st.department_id IN ('
        + departments.map(() => '?').join(',') + '))))');
      params.push(...departments, ...departments);
    } else if (departments.length) {
      clauses.push('(c.department_id IN (' + departments.map(() => '?').join(',')
        + ') OR EXISTS (SELECT 1 FROM support_tickets st WHERE st.id=c.ticket_id AND st.department_id IN ('
        + departments.map(() => '?').join(',') + ')))');
      params.push(...departments, ...departments);
    }
    return { clause: `(${clauses.join(' OR ')})`, params };
  }

  async function ensureAdminIdentity(req) {
    return await supportIdentity(req);
  }

  async function notify(identityId, category, title, message, url, preference) {
    if (!identityId) return;
    const column = preference === 'complaints' ? 'complaints_enabled'
      : preference === 'assignments' ? 'assignments_enabled' : 'tickets_enabled';
    const settings = (await dbCall('get', `SELECT ${column} AS enabled FROM support_notification_preferences WHERE identity_id=?`, [identityId]));
    if (settings?.enabled === 0) return;
    (await dbCall('run', `
      INSERT INTO unified_notifications (identity_id,category,title,message,relevant_url)
      VALUES (?, ?, ?, ?, ?)
    `, [identityId, category, title, message, url]));
  }

  async function auditLog(administratorId, action, entityType, entityId, req, details = null) {
    await dbCall('run', `
      INSERT INTO audit_logs (administrator_id,action,entity_type,entity_id,details,ip_address,user_agent)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `, [administratorId || null, action, entityType || null, String(entityId ?? ''),
      details ? JSON.stringify(details) : null, req.ip, req.get('user-agent') || null]);
  }

  function safeFileName(name) {
    return safeDownloadFilename(name, 'support-file');
  }

  function filePath(storageKey) {
    return uploadStorage.existingStoredPath(
      'support-uploads', storageKey,
      ['.pdf','.doc','.docx','.png','.jpg','.jpeg','.zip','.txt']
    );
  }

  function validateFiles(files) {
    for (const file of files) {
      const extension = path.extname(file.originalname).toLowerCase();
      if (!supportMimeTypes[extension]?.includes(file.mimetype)) {
        return 'File MIME type does not match the permitted extension.';
      }
      const textValid = extension === '.txt' && file.size > 0
        && !file.buffer.includes(0)
        && !file.buffer.toString('utf8').includes('\uFFFD');
      if (extension === '.txt' ? !textValid : !validFileSignature(extension, file.buffer)) {
        return 'Support file signature is invalid.';
      }
    }
    return null;
  }

  function writeFiles(files) {
    fs.mkdirSync(uploadDirectory, { recursive: true });
    const written = [];
    try {
      const stored = files.map(file => {
        const extension = path.extname(file.originalname).toLowerCase();
        const storedFile = uploadStorage.writePrivateFile('support-uploads', file.buffer, extension);
        written.push(storedFile.filePath);
        return {
          originalFilename: safeFileName(file.originalname),
          storageKey: storedFile.storageKey,
          mimeType: file.mimetype,
          byteSize: file.size,
          sha256: crypto.createHash('sha256').update(file.buffer).digest('hex')
        };
      });
      return { stored, written };
    } catch (error) {
      written.forEach(location => fs.rmSync(location, { force: true }));
      throw error;
    }
  }

  function cleanupFiles(locations) {
    for (const location of locations) fs.rmSync(location, { force: true });
  }

  async function transaction(work) {
    if (postgresMode) {
      return db.transaction(database => databaseContext.run({ database, changes: 0 }, work));
    }
    db.exec('BEGIN IMMEDIATE');
    const context = { database: db, changes: 0 };
    try {
      const result = await databaseContext.run(context, work);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function pageParams(query) {
    const page = Math.max(1, Math.min(1_000_000, Number.parseInt(query.page, 10) || 1));
    const pageSize = Math.max(1, Math.min(100, Number.parseInt(query.pageSize, 10) || 25));
    return { page, pageSize, offset: (page - 1) * pageSize };
  }

  function normalizeStatus(value) {
    return String(value || '').trim().toUpperCase().replace(/_/g, ' ');
  }

  function validStatusTransition(current, next) {
    const transitions = {
      NEW: ['OPEN', 'IN PROGRESS', 'WAITING FOR CUSTOMER', 'WAITING FOR INTERNAL TEAM', 'RESOLVED', 'CLOSED'],
      OPEN: ['IN PROGRESS', 'WAITING FOR CUSTOMER', 'WAITING FOR INTERNAL TEAM', 'RESOLVED', 'CLOSED'],
      'IN PROGRESS': ['OPEN', 'WAITING FOR CUSTOMER', 'WAITING FOR INTERNAL TEAM', 'RESOLVED', 'CLOSED'],
      'WAITING FOR CUSTOMER': ['OPEN', 'IN PROGRESS', 'RESOLVED', 'CLOSED'],
      'WAITING FOR INTERNAL TEAM': ['OPEN', 'IN PROGRESS', 'WAITING FOR CUSTOMER', 'RESOLVED', 'CLOSED'],
      RESOLVED: ['OPEN', 'CLOSED'],
      CLOSED: ['OPEN']
    };
    return transitions[current]?.includes(next) || false;
  }

  async function changeTicketStatus(ticket, status, actor, req, comment) {
    const now = new Date();
    const updatedAt = now.toISOString();
    if (!validStatusTransition(ticket.status, status)) {
      const error = new Error(`Cannot transition ticket from ${ticket.status} to ${status}`);
      error.status = 409;
      throw error;
    }
    await transaction(async () => {
      if (status === 'WAITING FOR CUSTOMER') await sla.pauseTicketSla(currentDatabase(), ticket, now);
      else if (ticket.sla_paused_at) await sla.resumeTicketSla(currentDatabase(), ticket, now);
      (await dbCall('run', `
        UPDATE support_tickets
        SET status=?,updated_at=?,resolved_at=?,closed_at=?,reopened_at=?
        WHERE id=?
      `, [
        status, updatedAt,
        status === 'RESOLVED' ? updatedAt : (status === 'OPEN' ? null : ticket.resolved_at),
        status === 'CLOSED' ? updatedAt : (status === 'OPEN' ? null : ticket.closed_at),
        status === 'OPEN' && ['RESOLVED', 'CLOSED'].includes(ticket.status) ? updatedAt : ticket.reopened_at,
        ticket.id
      ]));
      (await dbCall('run', `
        INSERT INTO support_ticket_status_history
          (ticket_id,previous_status,new_status,changed_by_identity_id,comment)
        VALUES (?, ?, ?, ?, ?)
      `, [ticket.id, ticket.status, status, actor?.id || null, comment || null]));
      if (['RESOLVED', 'CLOSED'].includes(status)) {
        (await dbCall('run', `
          UPDATE support_sla_events SET completed_at=?
          WHERE ticket_id=? AND event_type='RESOLUTION' AND completed_at IS NULL AND breached=0
        `, [updatedAt, ticket.id]));
      }
      if (status === 'OPEN' && ['RESOLVED', 'CLOSED'].includes(ticket.status)) {
        await sla.createSlaEvents(currentDatabase(), ticket, now, !ticket.first_response_at);
      }
    });
    await notify(ticket.identity_id, 'SUPPORT', `Ticket ${status.toLowerCase()}`,
      `${ticket.ticket_number}: ${status}.`, '/support', 'tickets');
    if (req.session.userType === 'admin') {
      await auditLog(req.session.userId, 'SUPPORT_TICKET_STATUS_CHANGED', 'support_ticket', ticket.id, req,
        { previousStatus: ticket.status, status });
    }
  }

  function supportTicketNumber() {
    return `IC-TKT-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  }

  function supportComplaintNumber() {
    return `IC-CMP-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  }

  async function ticketReferences(ticket) {
    const references = [];
    if (ticket.related_order_id) {
      const row = (await dbCall('get', 'SELECT order_number AS reference,project_title AS title,status FROM crm_orders WHERE id=?', [ticket.related_order_id]));
      if (row) references.push({ type: 'ORDER', ...row });
    }
    if (ticket.related_course_id) {
      const row = (await dbCall('get', 'SELECT title,status FROM academy_courses WHERE id=?', [ticket.related_course_id]));
      if (row) references.push({ type: 'COURSE', ...row });
    }
    if (ticket.related_invoice_id) {
      const row = (await dbCall('get', 'SELECT invoice_number AS reference,status FROM finance_invoices WHERE id=?', [ticket.related_invoice_id]));
      if (row) references.push({ type: 'INVOICE', ...row });
    }
    if (ticket.related_payment_id) {
      const row = (await dbCall('get', 'SELECT transaction_id AS reference,status FROM finance_payments WHERE id=?', [ticket.related_payment_id]));
      if (row) references.push({ type: 'PAYMENT', ...row });
    }
    if (ticket.related_document_id) {
      const row = (await dbCall('get', 'SELECT document_number AS reference,title,status FROM documents WHERE id=?', [ticket.related_document_id]));
      if (row) references.push({ type: 'VERIFICATION', ...row });
    }
    return references;
  }

  function validateDateRange(query) {
    const from = query.from ? String(query.from) : null;
    const to = query.to ? String(query.to) : null;
    const validDate = value => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
      const parsed = new Date(`${value}T00:00:00.000Z`);
      return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
    };
    if ((from && !validDate(from)) || (to && !validDate(to))) return null;
    if (from && to && from > to) return null;
    return { from, to };
  }

  function csv(value) {
    return `"${String(value ?? '').replace(/"/g, '""')}"`;
  }

  function dateComparison(column, operator) {
    return postgresMode
      ? `SUBSTRING(${column} FROM 1 FOR 10)${operator}?`
      : `date(${column})${operator}date(?)`;
  }

  function elapsedMinutes(later, earlier) {
    return postgresMode
      ? `(EXTRACT(EPOCH FROM (${later}::timestamptz-${earlier}::timestamptz))/60)`
      : `((julianday(${later})-julianday(${earlier}))*1440)`;
  }

  async function hasSupportPermission(identityId) {
    const identity = (await dbCall('get', `
      SELECT a.id,r.permissions FROM unified_user_identities u
      JOIN administrators a ON a.id=u.administrator_id AND a.is_active=1
      JOIN roles r ON r.id=a.role_id WHERE u.id=?
    `, [identityId]));
    if (!identity) return false;
    const permissions = safeJson(identity.permissions, []);
    return permissions.includes('*') || permissions.includes('support.manage')
      || permissions.includes('support:*');
  }

  async function validateAssignee(identityId, departmentId, req) {
    const target = (await dbCall('get', `
      SELECT id FROM unified_user_identities
      WHERE id=? AND administrator_id IS NOT NULL AND account_status='ACTIVE'
    `, [identityId]));
    if (!target || !await hasSupportPermission(identityId)) return false;
    if (await isGlobalSupportAdmin(req)) return true;
    const targetDepartments = await departmentIds(identityId);
    return Boolean(departmentId && targetDepartments.includes(Number(departmentId)));
  }

  function allowedComplaintStatus(current, next) {
    const transitions = {
      SUBMITTED: ['ASSIGNED', 'UNDER INVESTIGATION', 'ESCALATED', 'REJECTED'],
      ASSIGNED: ['UNDER INVESTIGATION', 'ESCALATED', 'RESOLVED', 'REJECTED'],
      'UNDER INVESTIGATION': ['ASSIGNED', 'ESCALATED', 'RESOLVED', 'REJECTED'],
      ESCALATED: ['ASSIGNED', 'UNDER INVESTIGATION', 'RESOLVED', 'REJECTED'],
      RESOLVED: ['CLOSED', 'REOPENED'],
      CLOSED: ['REOPENED'],
      REJECTED: ['REOPENED'],
      REOPENED: ['ASSIGNED', 'UNDER INVESTIGATION', 'ESCALATED', 'RESOLVED', 'REJECTED']
    };
    return transitions[current]?.includes(next) || false;
  }

  app.get('/api/support/options', async (req, res) => {
    res.json({
      categories: (await dbCall('all', 'SELECT name FROM support_ticket_categories WHERE is_active=1 ORDER BY sort_order,name', [])).map(row => row.name),
      priorities: (await dbCall('all', 'SELECT name FROM support_ticket_priorities WHERE is_active=1 ORDER BY sort_order,name', [])).map(row => row.name),
      complaintCategories: (await dbCall('all', 'SELECT name FROM support_complaint_categories WHERE is_active=1 ORDER BY sort_order,name', [])).map(row => row.name)
    });
  });

  app.get('/api/support/references', requireSession('recipient'), async (req, res) => {
    const identity = await supportIdentity(req);
    if (!identity) return res.status(403).json({ error: 'Support identity is required' });
    const recipientId = req.session.userId;
    res.json({
      orders: (await dbCall('all', 'SELECT id,order_number,project_title,status FROM crm_orders WHERE recipient_id=? ORDER BY created_at DESC LIMIT 100', [recipientId])),
      courses: (await dbCall('all', `
        SELECT c.id,c.title,e.status FROM academy_enrollments e
        JOIN academy_courses c ON c.id=e.course_id
        WHERE e.recipient_id=? AND e.status IN ('ACTIVE','COMPLETED') ORDER BY e.enrolled_at DESC LIMIT 100
      `, [recipientId])),
      invoices: (await dbCall('all', 'SELECT id,invoice_number,status FROM finance_invoices WHERE recipient_id=? ORDER BY created_at DESC LIMIT 100', [recipientId])),
      payments: (await dbCall('all', 'SELECT id,transaction_id,status FROM finance_payments WHERE recipient_id=? ORDER BY created_at DESC LIMIT 100', [recipientId])),
      documents: (await dbCall('all', 'SELECT id,document_number,title,status FROM documents WHERE recipient_id=? ORDER BY created_at DESC LIMIT 100', [recipientId]))
    });
  });

  app.get('/api/support/preferences', requireSession(), async (req, res) => {
    const identity = await supportIdentity(req);
    if (!identity) return res.status(403).json({ error: 'Support identity is required' });
    const preferences = (await dbCall('get', `
      SELECT tickets_enabled,complaints_enabled,assignments_enabled
      FROM support_notification_preferences WHERE identity_id=?
    `, [identity.id]));
    res.json({ preferences: preferences || { tickets_enabled: 1, complaints_enabled: 1, assignments_enabled: 1 } });
  });

  app.put('/api/support/preferences', requireSession(), requireCsrf, async (req, res) => {
    const identity = await supportIdentity(req);
    if (!identity) return res.status(403).json({ error: 'Support identity is required' });
    const values = ['ticketsEnabled', 'complaintsEnabled', 'assignmentsEnabled'].map(key => req.body[key]);
    if (values.some(value => typeof value !== 'boolean')) {
      return res.status(400).json({ error: 'All notification preferences must be true or false' });
    }
    (await dbCall('run', `
      INSERT INTO support_notification_preferences
        (identity_id,tickets_enabled,complaints_enabled,assignments_enabled,updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(identity_id) DO UPDATE SET tickets_enabled=excluded.tickets_enabled,
        complaints_enabled=excluded.complaints_enabled,assignments_enabled=excluded.assignments_enabled,
        updated_at=excluded.updated_at
    `, [identity.id, ...values.map(Number), new Date().toISOString()]));
    res.json({ ok: true });
  });

  app.post('/api/support/tickets', requireSession('recipient'), requireCsrf, upload.array('attachments', 5), async (req, res, next) => {
    const identity = await supportIdentity(req);
    if (!identity) return res.status(403).json({ error: 'Support identity is required' });
    const aiDraftId = String(req.body.aiDraftId || '').trim();
    let aiDraft = null;
    if (aiDraftId) {
      if (req.body.aiSummaryConfirmed !== 'true') {
        return res.status(400).json({ error: 'Review and confirm the AI-assisted summary before submitting this ticket' });
      }
      aiDraft = (await dbCall('get', `
        SELECT id,status,support_ticket_id,expires_at
        FROM ai_support_drafts
        WHERE id=? AND identity_id=? AND expires_at>?
      `, [aiDraftId, identity.id, new Date().toISOString()]));
      if (!aiDraft) return res.status(404).json({ error: 'AI support draft was not found or has expired' });
      if (aiDraft.support_ticket_id) {
        const existingTicket = (await dbCall('get', `
          SELECT id,ticket_number,status FROM support_tickets
          WHERE id=? AND identity_id=?
        `, [aiDraft.support_ticket_id, identity.id]));
        if (existingTicket) {
          return res.json({
            ok: true,
            duplicate: true,
            ticketId: existingTicket.id,
            ticketNumber: existingTicket.ticket_number,
            status: existingTicket.status
          });
        }
      }
      if (aiDraft.status !== 'DRAFT') return res.status(409).json({ error: 'This AI support draft has already been submitted or expired' });
    }
    const subject = String(req.body.subject || '').trim();
    const description = String(req.body.description || '').trim();
    const category = String(req.body.category || '').trim().toUpperCase();
    const priority = String(req.body.priority || 'NORMAL').trim().toUpperCase();
    if (!subject || subject.length > 200 || !description || description.length > 20_000) {
      return res.status(400).json({ error: 'Subject and description are required and must be within the allowed length' });
    }
    if (!(await dbCall('get', 'SELECT id FROM support_ticket_categories WHERE name=? AND is_active=1', [category]))) {
      return res.status(400).json({ error: 'Select an active support category' });
    }
    if (!(await dbCall('get', 'SELECT id FROM support_ticket_priorities WHERE name=? AND is_active=1', [priority]))) {
      return res.status(400).json({ error: 'Select an active support priority' });
    }
    const files = req.files || [];
    const fileError = validateFiles(files);
    if (fileError) return res.status(400).json({ error: fileError });
    const references = {
      order: req.body.relatedOrderId ? Number(req.body.relatedOrderId) : null,
      course: req.body.relatedCourseId ? Number(req.body.relatedCourseId) : null,
      invoice: req.body.relatedInvoiceId ? Number(req.body.relatedInvoiceId) : null,
      payment: req.body.relatedPaymentId ? Number(req.body.relatedPaymentId) : null,
      document: req.body.relatedDocumentId ? Number(req.body.relatedDocumentId) : null
    };
    if (Object.values(references).some(value => value !== null && (!Number.isSafeInteger(value) || value <= 0))) {
      return res.status(400).json({ error: 'Related record identifiers must be valid positive integers' });
    }
    const invalidReference =
      (references.order && !(await dbCall('get', 'SELECT id FROM crm_orders WHERE id=? AND recipient_id=?', [references.order, req.session.userId])))
      || (references.course && !(await dbCall('get', "SELECT id FROM academy_enrollments WHERE course_id=? AND recipient_id=? AND status IN ('ACTIVE','COMPLETED')", [references.course, req.session.userId])))
      || (references.invoice && !(await dbCall('get', 'SELECT id FROM finance_invoices WHERE id=? AND recipient_id=?', [references.invoice, req.session.userId])))
      || (references.payment && !(await dbCall('get', 'SELECT id FROM finance_payments WHERE id=? AND recipient_id=?', [references.payment, req.session.userId])))
      || (references.document && !(await dbCall('get', 'SELECT id FROM documents WHERE id=? AND recipient_id=?', [references.document, req.session.userId])));
    if (invalidReference) return res.status(404).json({ error: 'A related record was not found in your account' });
    const duplicateKey = aiDraft
      ? `AI-DRAFT-${aiDraft.id}`
      : String(req.body.duplicateKey || crypto.createHash('sha256').update(`${subject}|${description}`).digest('hex')).slice(0, 128);
    if ((await dbCall('get', 'SELECT id FROM support_tickets WHERE identity_id=? AND duplicate_key=? AND created_at>?', [identity.id, duplicateKey, new Date(Date.now() - 10 * 60_000).toISOString()]))) return res.status(409).json({ error: 'A similar ticket was submitted recently' });
    let written = [];
    try {
      const storage = writeFiles(files);
      written = storage.written;
      const now = new Date();
      let ticketId;
      const ticketNumber = supportTicketNumber();
      const transactionResult = await transaction(async () => {
        if (aiDraft) {
          const currentDraft = (await dbCall('get', `
            SELECT status,support_ticket_id FROM ai_support_drafts
            WHERE id=? AND identity_id=? AND expires_at>?
          `, [aiDraft.id, identity.id, now.toISOString()]));
          if (!currentDraft) {
            const error = new Error('AI support draft has expired');
            error.status = 409;
            throw error;
          }
          if (currentDraft.support_ticket_id) {
            const existingTicket = (await dbCall('get', `
              SELECT id,ticket_number,status FROM support_tickets
              WHERE id=? AND identity_id=?
            `, [currentDraft.support_ticket_id, identity.id]));
            if (existingTicket) return { duplicate: true, ticket: existingTicket };
          }
          if (currentDraft.status !== 'DRAFT') {
            const error = new Error('AI support draft is no longer available');
            error.status = 409;
            throw error;
          }
        }
        const result = (await dbCall('run', `
          INSERT INTO support_tickets
            (ticket_number,identity_id,subject,description,category,priority,status,duplicate_key,
              related_order_id,related_course_id,related_invoice_id,related_payment_id,related_document_id)
          VALUES (?, ?, ?, ?, ?, ?, 'NEW', ?, ?, ?, ?, ?, ?)
        `, [ticketNumber, identity.id, subject, description, category, priority, duplicateKey,
          references.order, references.course, references.invoice, references.payment, references.document]));
        ticketId = Number(result.lastInsertRowid);
        (await dbCall('run', `
          INSERT INTO support_ticket_status_history
            (ticket_id,previous_status,new_status,changed_by_identity_id,comment)
          VALUES (?, NULL, 'NEW', ?, 'Ticket created')
        `, [ticketId, identity.id]));
        for (const file of storage.stored) {
          (await dbCall('run', `
            INSERT INTO support_ticket_attachments
              (ticket_id,original_filename,storage_key,mime_type,byte_size,sha256_hash,uploaded_by_identity_id)
            VALUES (?, ?, ?, ?, ?, ?, ?)
          `, [ticketId, file.originalFilename, file.storageKey, file.mimeType, file.byteSize, file.sha256, identity.id]));
        }
        const ticket = (await dbCall('get', 'SELECT * FROM support_tickets WHERE id=?', [ticketId]));
        await sla.createSlaEvents(currentDatabase(), ticket, now);
        if (aiDraft) {
          (await dbCall('run', `
            UPDATE ai_support_drafts
            SET status='SUBMITTED',support_ticket_id=?,subject=?,description=?,category=?,priority=?,updated_at=?
            WHERE id=? AND identity_id=? AND status='DRAFT'
          `, [ticketId, subject, description, category, priority, now.toISOString(), aiDraft.id, identity.id]));
          if ((await dbCall('get', 'SELECT changes() AS count', [])).count !== 1) {
            const error = new Error('AI support draft could not be claimed for submission');
            error.status = 409;
            throw error;
          }
        }
        return { duplicate: false };
      });
      if (transactionResult?.duplicate) {
        cleanupFiles(written);
        return res.json({
          ok: true,
          duplicate: true,
          ticketId: transactionResult.ticket.id,
          ticketNumber: transactionResult.ticket.ticket_number,
          status: transactionResult.ticket.status
        });
      }
      const supportStaff = await dbCall('all', 'SELECT id FROM unified_user_identities WHERE administrator_id IS NOT NULL', []);
      for (const staff of supportStaff) {
        if (await hasSupportPermission(staff.id)) {
          await notify(staff.id, 'SUPPORT', 'New support ticket', `${ticketNumber} was submitted.`, '/admin', 'assignments');
        }
      }
      await auditLog(null, 'SUPPORT_TICKET_CREATED', 'support_ticket', ticketId, req);
      res.status(201).json({ ok: true, ticketId, ticketNumber, status: 'NEW' });
    } catch (error) {
      cleanupFiles(written);
      if (error.code === 'ERR_SQLITE_CONSTRAINT_UNIQUE') return res.status(409).json({ error: 'A similar ticket was submitted recently' });
      next(error);
    }
  });

  app.get('/api/support/tickets', requireSession('recipient'), async (req, res) => {
    const identity = await supportIdentity(req);
    if (!identity) return res.json({ tickets: [], page: 1, pageSize: 25, total: 0 });
    const { page, pageSize, offset } = pageParams(req.query);
    const status = req.query.status ? normalizeStatus(req.query.status) : null;
    const search = String(req.query.search || '').trim().slice(0, 100);
    const clauses = ['identity_id=?'];
    const params = [identity.id];
    if (status) { clauses.push('status=?'); params.push(status); }
    if (search) { clauses.push('(ticket_number LIKE ? OR subject LIKE ?)'); params.push(`%${search}%`, `%${search}%`); }
    const where = clauses.join(' AND ');
    const total = (await dbCall('get', `SELECT COUNT(*) AS count FROM support_tickets WHERE ${where}`, [...params])).count;
    const tickets = (await dbCall('all', `
      SELECT t.*,
        (SELECT COUNT(*) FROM support_ticket_messages m WHERE m.ticket_id=t.id AND m.is_internal=0
          AND m.author_identity_id<>? AND m.is_read=0) AS unread_count
      FROM support_tickets t WHERE ${where}
      ORDER BY updated_at DESC,id DESC LIMIT ? OFFSET ?
    `, [identity.id, ...params, pageSize, offset]));
    res.json({ tickets, page, pageSize, total });
  });

  app.get('/api/support/tickets/:id', requireSession('recipient'), async (req, res) => {
    const identity = await supportIdentity(req);
    const ticket = identity
      ? (await dbCall('get', 'SELECT * FROM support_tickets WHERE id=? AND identity_id=?', [req.params.id, identity.id]))
      : null;
    if (!ticket) return res.status(404).json({ error: 'Ticket not found' });
    (await dbCall('run', `
      UPDATE support_ticket_messages SET is_read=1
      WHERE ticket_id=? AND is_internal=0 AND author_identity_id<>?
    `, [ticket.id, identity.id]));
    const messages = (await dbCall('all', `
      SELECT m.id,m.message,m.created_at,m.author_identity_id,
        CASE WHEN m.author_identity_id=? THEN 'You' ELSE COALESCE(u.full_name,'Support staff') END AS author_name,
        CASE WHEN m.author_identity_id=? THEN 'CUSTOMER' ELSE 'STAFF' END AS sender_type
      FROM support_ticket_messages m LEFT JOIN unified_user_identities u ON u.id=m.author_identity_id
      WHERE m.ticket_id=? AND m.is_internal=0 ORDER BY m.created_at,m.id
    `, [identity.id, identity.id, ticket.id]));
    const attachments = (await dbCall('all', `
      SELECT id,message_id,original_filename,mime_type,byte_size,created_at
      FROM support_ticket_attachments WHERE ticket_id=? ORDER BY created_at,id
    `, [ticket.id]));
    const history = (await dbCall('all', `
      SELECT previous_status,new_status,comment,created_at FROM support_ticket_status_history
      WHERE ticket_id=? ORDER BY created_at,id
    `, [ticket.id]));
    res.json({ ticket, references: await ticketReferences(ticket), messages, attachments, history });
  });

  app.post('/api/support/tickets/:id/messages', requireSession('recipient'), requireCsrf, upload.array('attachments', 5), async (req, res, next) => {
    const identity = await supportIdentity(req);
    const ticket = identity
      ? (await dbCall('get', 'SELECT * FROM support_tickets WHERE id=? AND identity_id=?', [req.params.id, identity.id]))
      : null;
    if (!ticket) return res.status(404).json({ error: 'Ticket not found' });
    if (['RESOLVED', 'CLOSED'].includes(ticket.status)) return res.status(409).json({ error: 'Reopen this ticket before sending a message' });
    const message = String(req.body.message || '').trim();
    const files = req.files || [];
    if ((!message && files.length === 0) || message.length > 20_000) {
      return res.status(400).json({ error: 'A message or attachment is required; message must be within 20,000 characters' });
    }
    const fileError = validateFiles(files);
    if (fileError) return res.status(400).json({ error: fileError });
    let written = [];
    try {
      const storage = writeFiles(files);
      written = storage.written;
      let messageId = null;
      const now = new Date().toISOString();
      await transaction(async () => {
        if (message) {
          const result = (await dbCall('run', `
            INSERT INTO support_ticket_messages (ticket_id,author_identity_id,message,is_internal,is_read)
            VALUES (?, ?, ?, 0, 0)
          `, [ticket.id, identity.id, message]));
          messageId = Number(result.lastInsertRowid);
        }
        for (const file of storage.stored) {
          (await dbCall('run', `
            INSERT INTO support_ticket_attachments
              (ticket_id,message_id,original_filename,storage_key,mime_type,byte_size,sha256_hash,uploaded_by_identity_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          `, [ticket.id, messageId, file.originalFilename, file.storageKey, file.mimeType, file.byteSize, file.sha256, identity.id]));
        }
        (await dbCall('run', "UPDATE support_tickets SET status=CASE WHEN status='WAITING FOR CUSTOMER' THEN 'OPEN' ELSE status END,updated_at=? WHERE id=?", [now, ticket.id]));
        if (ticket.status === 'WAITING FOR CUSTOMER') {
          (await dbCall('run', `
            INSERT INTO support_ticket_status_history (ticket_id,previous_status,new_status,changed_by_identity_id,comment)
            VALUES (?, ?, 'OPEN', ?, 'Customer replied')
          `, [ticket.id, ticket.status, identity.id]));
          if (ticket.sla_paused_at) await sla.resumeTicketSla(currentDatabase(), ticket, new Date(now));
        }
      });
      await auditLog(null, 'SUPPORT_TICKET_MESSAGE_ADDED', 'support_ticket', ticket.id, req);
      await notify(ticket.assigned_identity_id, 'SUPPORT', 'Customer replied', `${ticket.ticket_number} has a new customer message.`, '/admin', 'tickets');
      res.status(201).json({ ok: true, messageId });
    } catch (error) {
      cleanupFiles(written);
      next(error);
    }
  });

  app.get('/api/support/tickets/:id/attachments/:attachmentId', requireSession('recipient'), async (req, res) => {
    const identity = await supportIdentity(req);
    const attachment = identity ? (await dbCall('get', `
      SELECT a.* FROM support_ticket_attachments a JOIN support_tickets t ON t.id=a.ticket_id
      WHERE t.id=? AND a.id=? AND t.identity_id=?
    `, [req.params.id, req.params.attachmentId, identity.id])) : null;
    const location = attachment && filePath(attachment.storage_key);
    if (!attachment || !location || !fs.existsSync(location)) return res.status(404).json({ error: 'Attachment not found' });
    await auditLog(null, 'SUPPORT_TICKET_ATTACHMENT_DOWNLOADED', 'support_ticket', req.params.id, req, { attachmentId: attachment.id });
    res.set('Cache-Control', 'private, no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    res.type(attachment.mime_type);
    res.set('Content-Disposition', `attachment; filename="${safeFileName(attachment.original_filename).replace(/["\\]/g, '_')}"`);
    return res.send(await fs.promises.readFile(location));
  });

  app.delete('/api/support/tickets/:id/attachments/:attachmentId', requireSession('recipient'), requireCsrf, async (req, res) => {
    const identity = await supportIdentity(req);
    const ticket = identity ? (await dbCall('get', 'SELECT * FROM support_tickets WHERE id=? AND identity_id=?', [req.params.id, identity.id])) : null;
    const attachment = ticket ? (await dbCall('get', `
      SELECT * FROM support_ticket_attachments WHERE id=? AND ticket_id=? AND uploaded_by_identity_id=?
    `, [req.params.attachmentId, ticket.id, identity.id])) : null;
    if (!attachment) return res.status(404).json({ error: 'Attachment not found' });
    if (['RESOLVED', 'CLOSED'].includes(ticket.status)) return res.status(409).json({ error: 'Attachments cannot be deleted after resolution' });
    const location = filePath(attachment.storage_key);
    await transaction(async () => (await dbCall('run', 'DELETE FROM support_ticket_attachments WHERE id=?', [attachment.id])));
    if (location) fs.rmSync(location, { force: true });
    await auditLog(null, 'SUPPORT_TICKET_ATTACHMENT_DELETED', 'support_ticket', ticket.id, req, { attachmentId: attachment.id });
    res.json({ ok: true, deleted: true });
  });

  app.post('/api/support/tickets/:id/reopen', requireSession('recipient'), requireCsrf, async (req, res) => {
    const identity = await supportIdentity(req);
    const ticket = identity ? (await dbCall('get', 'SELECT * FROM support_tickets WHERE id=? AND identity_id=?', [req.params.id, identity.id])) : null;
    if (!ticket) return res.status(404).json({ error: 'Ticket not found' });
    if (!['RESOLVED', 'CLOSED'].includes(ticket.status)) return res.status(409).json({ error: 'Only resolved or closed tickets can be reopened' });
    const reason = String(req.body.reason || '').trim();
    if (!reason || reason.length > 2_000) return res.status(400).json({ error: 'A reopening reason is required' });
    const now = new Date();
    await transaction(async () => {
      (await dbCall('run', `
        UPDATE support_tickets SET status='OPEN',updated_at=?,resolved_at=NULL,closed_at=NULL,reopened_at=? WHERE id=?
      `, [now.toISOString(), now.toISOString(), ticket.id]));
      (await dbCall('run', `
        INSERT INTO support_ticket_messages (ticket_id,author_identity_id,message,is_internal,is_read)
        VALUES (?, ?, ?, 0, 0)
      `, [ticket.id, identity.id, `Ticket reopened: ${reason}`]));
      (await dbCall('run', `
        INSERT INTO support_ticket_status_history (ticket_id,previous_status,new_status,changed_by_identity_id,comment)
        VALUES (?, ?, 'OPEN', ?, ?)
      `, [ticket.id, ticket.status, identity.id, reason]));
      await sla.createSlaEvents(currentDatabase(), { ...ticket, first_response_at: ticket.first_response_at }, now, !ticket.first_response_at);
    });
    await notify(ticket.assigned_identity_id, 'SUPPORT', 'Ticket reopened', `${ticket.ticket_number} was reopened by the customer.`, '/admin', 'tickets');
    await auditLog(null, 'SUPPORT_TICKET_REOPENED', 'support_ticket', ticket.id, req);
    res.json({ ok: true, status: 'OPEN' });
  });

  app.post('/api/support/tickets/:id/rating', requireSession('recipient'), requireCsrf, async (req, res) => {
    const identity = await supportIdentity(req);
    const ticket = identity ? (await dbCall('get', 'SELECT * FROM support_tickets WHERE id=? AND identity_id=?', [req.params.id, identity.id])) : null;
    if (!ticket) return res.status(404).json({ error: 'Ticket not found' });
    if (!['RESOLVED', 'CLOSED'].includes(ticket.status)) return res.status(409).json({ error: 'Ticket is not eligible for rating' });
    const rating = Number(req.body.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) return res.status(400).json({ error: 'Rating must be between 1 and 5' });
    if ((await dbCall('get', 'SELECT id FROM support_ratings WHERE ticket_id=?', [ticket.id]))) return res.status(409).json({ error: 'Ticket already rated' });
    (await dbCall('run', 'INSERT INTO support_ratings (ticket_id,identity_id,rating,comment) VALUES (?, ?, ?, ?)', [ticket.id, identity.id, rating, String(req.body.comment || '').slice(0, 2_000)]));
    res.status(201).json({ ok: true, rating });
  });

  app.post('/api/support/complaints', requireSession('recipient'), requireCsrf, upload.array('evidence', 5), async (req, res, next) => {
    const identity = await supportIdentity(req);
    if (!identity) return res.status(403).json({ error: 'Support identity is required' });
    const category = String(req.body.category || '').trim().toUpperCase();
    const description = String(req.body.description || '').trim();
    const severity = String(req.body.severity || 'NORMAL').trim().toUpperCase();
    const ticketId = req.body.ticketId ? Number(req.body.ticketId) : null;
    if (!(await dbCall('get', 'SELECT id FROM support_complaint_categories WHERE name=? AND is_active=1', [category]))) {
      return res.status(400).json({ error: 'Select an active complaint category' });
    }
    if (!['LOW', 'NORMAL', 'HIGH', 'CRITICAL'].includes(severity)) {
      return res.status(400).json({ error: 'Select a valid complaint severity' });
    }
    if (description.length < 10 || description.length > 20_000) {
      return res.status(400).json({ error: 'Complaint description must be between 10 and 20,000 characters' });
    }
    const relatedTicket = ticketId
      ? (await dbCall('get', 'SELECT * FROM support_tickets WHERE id=? AND identity_id=?', [ticketId, identity.id]))
      : null;
    if (ticketId && !relatedTicket) return res.status(404).json({ error: 'Related ticket not found' });
    const files = req.files || [];
    const fileError = validateFiles(files);
    if (fileError) return res.status(400).json({ error: fileError });
    let written = [];
    try {
      const storage = writeFiles(files);
      written = storage.written;
      const complaintNumber = supportComplaintNumber();
      const confidential = String(req.body.confidential) === 'false' ? 0 : 1;
      let complaintId;
      await transaction(async () => {
        const result = (await dbCall('run', `
          INSERT INTO support_complaints
            (complaint_number,identity_id,ticket_id,department_id,category,severity,description,status,confidential)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'SUBMITTED', ?)
        `, [complaintNumber, identity.id, ticketId, relatedTicket?.department_id || null,
          category, severity, description, confidential]));
        complaintId = Number(result.lastInsertRowid);
        (await dbCall('run', `
          INSERT INTO support_complaint_updates
            (complaint_id,previous_status,new_status,message,is_internal,actor_identity_id)
          VALUES (?, NULL, 'SUBMITTED', 'Complaint submitted', 0, ?)
        `, [complaintId, identity.id]));
        for (const file of storage.stored) {
          (await dbCall('run', `
            INSERT INTO support_complaint_evidence
              (complaint_id,original_filename,storage_key,mime_type,byte_size,sha256_hash,uploaded_by_identity_id)
            VALUES (?, ?, ?, ?, ?, ?, ?)
          `, [complaintId, file.originalFilename, file.storageKey, file.mimeType,
            file.byteSize, file.sha256, identity.id]));
        }
      });
      await auditLog(null, 'SUPPORT_COMPLAINT_CREATED', 'support_complaint', complaintId, req);
      const supportStaff = await dbCall('all', 'SELECT id FROM unified_user_identities WHERE administrator_id IS NOT NULL', []);
      for (const staff of supportStaff) {
        if (await hasSupportPermission(staff.id)) {
          await notify(staff.id, 'COMPLAINT', 'New complaint', `${complaintNumber} was submitted.`, '/admin', 'assignments');
        }
      }
      await notify(identity.id, 'COMPLAINT', 'Complaint received', `${complaintNumber} was submitted.`, '/support', 'complaints');
      res.status(201).json({ ok: true, complaintId, complaintNumber, status: 'SUBMITTED' });
    } catch (error) {
      cleanupFiles(written);
      next(error);
    }
  });

  app.get('/api/support/complaints', requireSession('recipient'), async (req, res) => {
    const identity = await supportIdentity(req);
    if (!identity) return res.json({ complaints: [] });
    res.json({
      complaints: (await dbCall('all', `
        SELECT id,complaint_number,ticket_id,category,severity,status,resolution,confidential,created_at,updated_at
        FROM support_complaints WHERE identity_id=? ORDER BY created_at DESC,id DESC
      `, [identity.id]))
    });
  });

  app.get('/api/support/complaints/:id/history', requireSession('recipient'), async (req, res) => {
    const identity = await supportIdentity(req);
    const complaint = identity
      ? (await dbCall('get', 'SELECT * FROM support_complaints WHERE id=? AND identity_id=?', [req.params.id, identity.id]))
      : null;
    if (!complaint) return res.status(404).json({ error: 'Complaint not found' });
    res.json({
      complaint: {
        id: complaint.id, complaintNumber: complaint.complaint_number, status: complaint.status,
        severity: complaint.severity, resolution: complaint.resolution,
        createdAt: complaint.created_at, updatedAt: complaint.updated_at
      },
      updates: (await dbCall('all', `
        SELECT id,previous_status,new_status,message,created_at
        FROM support_complaint_updates WHERE complaint_id=? AND is_internal=0 ORDER BY created_at,id
      `, [complaint.id]))
    });
  });

  app.get('/api/support/complaints/:id/evidence', requireSession('recipient'), async (req, res) => {
    const identity = await supportIdentity(req);
    const complaint = identity
      ? (await dbCall('get', 'SELECT id FROM support_complaints WHERE id=? AND identity_id=?', [req.params.id, identity.id]))
      : null;
    if (!complaint) return res.status(404).json({ error: 'Complaint not found' });
    res.json({
      evidence: (await dbCall('all', `
        SELECT id,original_filename,mime_type,byte_size,created_at
        FROM support_complaint_evidence WHERE complaint_id=? ORDER BY created_at,id
      `, [complaint.id]))
    });
  });

  app.get('/api/support/complaints/:id/evidence/:evidenceId', requireSession('recipient'), async (req, res) => {
    const identity = await supportIdentity(req);
    const evidence = identity ? (await dbCall('get', `
      SELECT e.* FROM support_complaint_evidence e
      JOIN support_complaints c ON c.id=e.complaint_id
      WHERE c.id=? AND e.id=? AND c.identity_id=?
    `, [req.params.id, req.params.evidenceId, identity.id])) : null;
    const location = evidence && filePath(evidence.storage_key);
    if (!evidence || !location || !fs.existsSync(location)) return res.status(404).json({ error: 'Complaint evidence not found' });
    await auditLog(null, 'SUPPORT_COMPLAINT_EVIDENCE_DOWNLOADED', 'support_complaint', req.params.id, req, { evidenceId: evidence.id });
    res.set('Cache-Control', 'private, no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    res.type(evidence.mime_type);
    res.set('Content-Disposition', `attachment; filename="${safeFileName(evidence.original_filename).replace(/["\\]/g, '_')}"`);
    return res.send(await fs.promises.readFile(location));
  });

  app.delete('/api/support/complaints/:id/evidence/:evidenceId', requireSession('recipient'), requireCsrf, async (req, res) => {
    const identity = await supportIdentity(req);
    const complaint = identity
      ? (await dbCall('get', 'SELECT * FROM support_complaints WHERE id=? AND identity_id=?', [req.params.id, identity.id]))
      : null;
    const evidence = complaint
      ? (await dbCall('get', 'SELECT * FROM support_complaint_evidence WHERE id=? AND complaint_id=? AND uploaded_by_identity_id=?', [req.params.evidenceId, complaint.id, identity.id]))
      : null;
    if (!evidence) return res.status(404).json({ error: 'Complaint evidence not found' });
    if (['RESOLVED', 'CLOSED'].includes(complaint.status)) return res.status(409).json({ error: 'Evidence cannot be deleted after resolution' });
    const location = filePath(evidence.storage_key);
    await transaction(async () => (await dbCall('run', 'DELETE FROM support_complaint_evidence WHERE id=?', [evidence.id])));
    if (location) fs.rmSync(location, { force: true });
    await auditLog(null, 'SUPPORT_COMPLAINT_EVIDENCE_DELETED', 'support_complaint', complaint.id, req, { evidenceId: evidence.id });
    res.json({ ok: true, deleted: true });
  });

  app.post('/api/support/complaints/:id/reopen', requireSession('recipient'), requireCsrf, async (req, res) => {
    const identity = await supportIdentity(req);
    const complaint = identity
      ? (await dbCall('get', 'SELECT * FROM support_complaints WHERE id=? AND identity_id=?', [req.params.id, identity.id]))
      : null;
    if (!complaint) return res.status(404).json({ error: 'Complaint not found' });
    if (!['RESOLVED', 'CLOSED', 'REJECTED'].includes(complaint.status)) return res.status(409).json({ error: 'Complaint is not eligible to reopen' });
    const reason = String(req.body.reason || '').trim();
    if (!reason || reason.length > 2_000) return res.status(400).json({ error: 'A reopening reason is required' });
    const now = new Date().toISOString();
    await transaction(async () => {
      (await dbCall('run', "UPDATE support_complaints SET status='REOPENED',updated_at=? WHERE id=?", [now, complaint.id]));
      (await dbCall('run', `
        INSERT INTO support_complaint_updates
          (complaint_id,previous_status,new_status,message,is_internal,actor_identity_id)
        VALUES (?, ?, 'REOPENED', ?, 0, ?)
      `, [complaint.id, complaint.status, reason, identity.id]));
    });
    await notify(complaint.assigned_reviewer_id, 'COMPLAINT', 'Complaint reopened', `${complaint.complaint_number} was reopened.`, '/admin', 'complaints');
    await auditLog(null, 'SUPPORT_COMPLAINT_REOPENED', 'support_complaint', complaint.id, req);
    res.json({ ok: true, status: 'REOPENED' });
  });

  app.get('/api/admin/support/agents', requireSession('admin'), requirePermission('support.manage'), async (req, res) => {
    const agents = await dbCall('all', `
      SELECT u.id,u.full_name,${postgresMode ? "COALESCE(STRING_AGG(DISTINCT d.name, ', '), '')" : "COALESCE(GROUP_CONCAT(DISTINCT d.name), '')"} AS departments
      FROM unified_user_identities u
      JOIN administrators a ON a.id=u.administrator_id AND a.is_active=1
      JOIN roles r ON r.id=a.role_id
      LEFT JOIN unified_department_memberships dm ON dm.identity_id=u.id
      LEFT JOIN unified_departments d ON d.id=dm.department_id
      GROUP BY u.id,u.full_name ORDER BY u.full_name
    `, []);
    const permittedAgents = [];
    for (const agent of agents) {
      if (await hasSupportPermission(agent.id)) permittedAgents.push(agent);
    }
    res.json({ agents: permittedAgents });
  });

  app.get('/api/admin/support/tickets', requireSession('admin'), requirePermission('support.manage'), async (req, res) => {
    const { page, pageSize, offset } = pageParams(req.query);
    const scope = await ticketScope(req);
    const clauses = [scope.clause];
    const params = [...scope.params];
    const status = req.query.status ? normalizeStatus(req.query.status) : null;
    const priority = req.query.priority ? String(req.query.priority).trim().toUpperCase() : null;
    const departmentId = req.query.departmentId ? Number(req.query.departmentId) : null;
    const assigneeId = req.query.assigneeId ? Number(req.query.assigneeId) : null;
    const search = String(req.query.search || '').trim().slice(0, 100);
    if (status) { clauses.push('t.status=?'); params.push(status); }
    if (priority) { clauses.push('t.priority=?'); params.push(priority); }
    if (departmentId) { clauses.push('t.department_id=?'); params.push(departmentId); }
    if (assigneeId) { clauses.push('t.assigned_identity_id=?'); params.push(assigneeId); }
    if (search) {
      clauses.push('(t.ticket_number LIKE ? OR t.subject LIKE ? OR u.full_name LIKE ?)');
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }
    const where = clauses.join(' AND ');
    const total = (await dbCall('get', `
      SELECT COUNT(*) AS count FROM support_tickets t
      JOIN unified_user_identities u ON u.id=t.identity_id WHERE ${where}
    `, [...params])).count;
    const sortColumns = { created: 't.created_at', updated: 't.updated_at', priority: 't.priority', status: 't.status' };
    const sortColumn = sortColumns[String(req.query.sort || 'updated')] || sortColumns.updated;
    const direction = String(req.query.order || 'desc').toLowerCase() === 'asc' ? 'ASC' : 'DESC';
    const tickets = (await dbCall('all', `
      SELECT t.*,u.full_name AS customer_name,u.normalized_email AS customer_email,
        a.full_name AS assigned_name,d.name AS department_name,
        (SELECT COUNT(*) FROM support_ticket_messages m WHERE m.ticket_id=t.id
          AND m.is_internal=0 AND m.author_identity_id=t.identity_id AND m.is_read=0) AS unread_count
      FROM support_tickets t
      JOIN unified_user_identities u ON u.id=t.identity_id
      LEFT JOIN unified_user_identities a ON a.id=t.assigned_identity_id
      LEFT JOIN unified_departments d ON d.id=t.department_id
      WHERE ${where} ORDER BY ${sortColumn} ${direction},t.id DESC LIMIT ? OFFSET ?
    `, [...params, pageSize, offset]));
    res.json({ tickets, page, pageSize, total });
  });

  app.get('/api/admin/support/tickets/:id', requireSession('admin'), requirePermission('support.manage'), async (req, res) => {
    const ticket = (await dbCall('get', `
      SELECT t.*,u.full_name AS customer_name,u.normalized_email AS customer_email,
        a.full_name AS assigned_name,d.name AS department_name
      FROM support_tickets t JOIN unified_user_identities u ON u.id=t.identity_id
      LEFT JOIN unified_user_identities a ON a.id=t.assigned_identity_id
      LEFT JOIN unified_departments d ON d.id=t.department_id WHERE t.id=?
    `, [req.params.id]));
    if (!ticket || !await canAccessTicket(req, ticket)) return res.status(404).json({ error: 'Ticket not found' });
    const identity = await ensureAdminIdentity(req);
    (await dbCall('run', `
      UPDATE support_ticket_messages SET is_read=1
      WHERE ticket_id=? AND is_internal=0 AND author_identity_id<>?
    `, [ticket.id, identity?.id || -1]));
    const messages = (await dbCall('all', `
      SELECT m.*,u.full_name AS author_name,
        CASE WHEN m.author_identity_id=? THEN 'CUSTOMER' ELSE 'STAFF' END AS sender_type
      FROM support_ticket_messages m JOIN unified_user_identities u ON u.id=m.author_identity_id
      WHERE m.ticket_id=? ORDER BY m.created_at,m.id
    `, [ticket.identity_id, ticket.id]));
    const attachments = (await dbCall('all', `
      SELECT id,message_id,original_filename,mime_type,byte_size,uploaded_by_identity_id,created_at
      FROM support_ticket_attachments WHERE ticket_id=? ORDER BY created_at,id
    `, [ticket.id]));
    const statusHistory = (await dbCall('all', `
      SELECT h.*,u.full_name AS actor_name FROM support_ticket_status_history h
      LEFT JOIN unified_user_identities u ON u.id=h.changed_by_identity_id
      WHERE h.ticket_id=? ORDER BY h.created_at,h.id
    `, [ticket.id]));
    const assignmentHistory = (await dbCall('all', `
      SELECT h.*,old.full_name AS previous_assignee,new.full_name AS new_assignee,
        actor.full_name AS changed_by,old_d.name AS previous_department,new_d.name AS new_department
      FROM support_ticket_assignment_history h
      LEFT JOIN unified_user_identities old ON old.id=h.previous_assignee_id
      LEFT JOIN unified_user_identities new ON new.id=h.new_assignee_id
      LEFT JOIN unified_user_identities actor ON actor.id=h.changed_by_identity_id
      LEFT JOIN unified_departments old_d ON old_d.id=h.previous_department_id
      LEFT JOIN unified_departments new_d ON new_d.id=h.new_department_id
      WHERE h.ticket_id=? ORDER BY h.created_at,h.id
    `, [ticket.id]));
    res.json({ ticket, references: await ticketReferences(ticket), messages, attachments, statusHistory, assignmentHistory });
  });

  app.post('/api/admin/support/tickets/:id/reply', requireSession('admin'), requirePermission('support.manage'), requireCsrf, upload.array('attachments', 5), async (req, res, next) => {
    const ticket = (await dbCall('get', 'SELECT * FROM support_tickets WHERE id=?', [req.params.id]));
    if (!ticket || !await canAccessTicket(req, ticket)) return res.status(404).json({ error: 'Ticket not found' });
    if (['RESOLVED', 'CLOSED'].includes(ticket.status)) return res.status(409).json({ error: 'Reopen this ticket before replying' });
    const identity = await ensureAdminIdentity(req);
    const message = String(req.body.message || '').trim();
    const files = req.files || [];
    if (!identity) return res.status(403).json({ error: 'Support identity is required' });
    if ((!message && files.length === 0) || message.length > 20_000) {
      return res.status(400).json({ error: 'A reply or attachment is required; message must be within 20,000 characters' });
    }
    const fileError = validateFiles(files);
    if (fileError) return res.status(400).json({ error: fileError });
    let written = [];
    try {
      const storage = writeFiles(files);
      written = storage.written;
      const now = new Date();
      await transaction(async () => {
        let messageId = null;
        if (message) {
          const result = (await dbCall('run', `
            INSERT INTO support_ticket_messages (ticket_id,author_identity_id,message,is_internal,is_read)
            VALUES (?, ?, ?, 0, 1)
          `, [ticket.id, identity.id, message]));
          messageId = Number(result.lastInsertRowid);
        }
        for (const file of storage.stored) {
          (await dbCall('run', `
            INSERT INTO support_ticket_attachments
              (ticket_id,message_id,original_filename,storage_key,mime_type,byte_size,sha256_hash,uploaded_by_identity_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          `, [ticket.id, messageId, file.originalFilename, file.storageKey, file.mimeType,
            file.byteSize, file.sha256, identity.id]));
        }
        const status = 'WAITING FOR CUSTOMER';
        if (ticket.sla_paused_at) await sla.resumeTicketSla(currentDatabase(), ticket, now);
        await sla.completeFirstResponse(currentDatabase(), ticket.id, now);
        const currentTicket = { ...ticket, sla_paused_at: null };
        await sla.pauseTicketSla(currentDatabase(), currentTicket, now);
        (await dbCall('run', `
          UPDATE support_tickets SET first_response_at=COALESCE(first_response_at,?),status=?,updated_at=? WHERE id=?
        `, [now.toISOString(), status, now.toISOString(), ticket.id]));
        if (ticket.status !== status) {
          (await dbCall('run', `
            INSERT INTO support_ticket_status_history (ticket_id,previous_status,new_status,changed_by_identity_id,comment)
            VALUES (?, ?, ?, ?, 'Staff replied to customer')
          `, [ticket.id, ticket.status, status, identity.id]));
        }
      });
      await notify(ticket.identity_id, 'SUPPORT', 'Support replied', `${ticket.ticket_number} has a new staff reply.`, '/support', 'tickets');
      await auditLog(req.session.userId, 'SUPPORT_TICKET_REPLIED', 'support_ticket', ticket.id, req);
      res.status(201).json({ ok: true });
    } catch (error) {
      cleanupFiles(written);
      next(error);
    }
  });

  app.post('/api/admin/support/tickets/:id/internal-notes', requireSession('admin'), requirePermission('support.manage'), requireCsrf, async (req, res) => {
    const ticket = (await dbCall('get', 'SELECT * FROM support_tickets WHERE id=?', [req.params.id]));
    if (!ticket || !await canAccessTicket(req, ticket)) return res.status(404).json({ error: 'Ticket not found' });
    const identity = await ensureAdminIdentity(req);
    const note = String(req.body.note || '').trim();
    if (!identity) return res.status(403).json({ error: 'Support identity is required' });
    if (!note || note.length > 20_000) return res.status(400).json({ error: 'Internal note is required and must be within 20,000 characters' });
    (await dbCall('run', `
      INSERT INTO support_ticket_messages (ticket_id,author_identity_id,message,is_internal,is_read)
      VALUES (?, ?, ?, 1, 1)
    `, [ticket.id, identity.id, note]));
    await auditLog(req.session.userId, 'SUPPORT_TICKET_INTERNAL_NOTE_ADDED', 'support_ticket', ticket.id, req);
    res.status(201).json({ ok: true, internal: true });
  });

  app.post('/api/admin/support/tickets/:id/status', requireSession('admin'), requirePermission('support.manage'), requireCsrf, async (req, res) => {
    const ticket = (await dbCall('get', 'SELECT * FROM support_tickets WHERE id=?', [req.params.id]));
    if (!ticket || !await canAccessTicket(req, ticket)) return res.status(404).json({ error: 'Ticket not found' });
    const status = normalizeStatus(req.body.status);
    const allowed = ['NEW', 'OPEN', 'IN PROGRESS', 'WAITING FOR CUSTOMER', 'WAITING FOR INTERNAL TEAM', 'RESOLVED', 'CLOSED'];
    if (!allowed.includes(status)) return res.status(400).json({ error: 'Invalid ticket status' });
    try {
      await changeTicketStatus(ticket, status, await ensureAdminIdentity(req), req, String(req.body.comment || '').slice(0, 2_000));
      res.json({ ok: true, status });
    } catch (error) {
      if (error.status) return res.status(error.status).json({ error: error.message });
      throw error;
    }
  });

  app.post('/api/admin/support/tickets/:id/assign', requireSession('admin'), requirePermission('support.manage'), requireCsrf, async (req, res) => {
    const ticket = (await dbCall('get', 'SELECT * FROM support_tickets WHERE id=?', [req.params.id]));
    if (!ticket || !await canAccessTicket(req, ticket)) return res.status(404).json({ error: 'Ticket not found' });
    const identity = await ensureAdminIdentity(req);
    if (!identity) return res.status(403).json({ error: 'Support identity is required' });
    const assigneeValue = req.body.identityId === null || req.body.identityId === '' ? null : Number(req.body.identityId);
    if (assigneeValue !== null && (!Number.isSafeInteger(assigneeValue) || assigneeValue <= 0)) {
      return res.status(400).json({ error: 'Valid staff identity is required' });
    }
    const departmentValue = req.body.departmentId === undefined
      ? ticket.department_id
      : (req.body.departmentId === null || req.body.departmentId === '' ? null : Number(req.body.departmentId));
    if (departmentValue !== null && (!Number.isSafeInteger(departmentValue)
      || !(await dbCall('get', 'SELECT id FROM unified_departments WHERE id=? AND is_active=1', [departmentValue])))) {
      return res.status(400).json({ error: 'Valid active department is required' });
    }
    if (!await isGlobalSupportAdmin(req)) {
      const permittedDepartments = await departmentIds(identity.id);
      if (!departmentValue || !permittedDepartments.includes(Number(departmentValue))) {
        return res.status(403).json({ error: 'You cannot assign tickets outside your department' });
      }
    }
    if (assigneeValue !== null && !await validateAssignee(assigneeValue, departmentValue, req)) {
      return res.status(403).json({ error: 'Select an authorized support staff member in the assigned department' });
    }
    const nextStatus = ticket.status === 'NEW' ? 'OPEN' : ticket.status;
    const now = new Date().toISOString();
    await transaction(async () => {
      (await dbCall('run', `
        UPDATE support_tickets SET assigned_identity_id=?,department_id=?,status=?,updated_at=? WHERE id=?
      `, [assigneeValue, departmentValue, nextStatus, now, ticket.id]));
      (await dbCall('run', `
        INSERT INTO support_ticket_assignment_history
          (ticket_id,previous_assignee_id,new_assignee_id,changed_by_identity_id,previous_department_id,new_department_id)
        VALUES (?, ?, ?, ?, ?, ?)
      `, [ticket.id, ticket.assigned_identity_id, assigneeValue, identity.id, ticket.department_id, departmentValue]));
      if (nextStatus !== ticket.status) {
        (await dbCall('run', `
          INSERT INTO support_ticket_status_history (ticket_id,previous_status,new_status,changed_by_identity_id,comment)
          VALUES (?, ?, ?, ?, 'Ticket assigned')
        `, [ticket.id, ticket.status, nextStatus, identity.id]));
      }
    });
    if (assigneeValue) await notify(assigneeValue, 'SUPPORT', 'Ticket assigned', `${ticket.ticket_number} was assigned to you.`, '/admin', 'assignments');
    await notify(ticket.identity_id, 'SUPPORT', 'Ticket assigned', `${ticket.ticket_number} was assigned to support staff.`, '/support', 'tickets');
    await auditLog(req.session.userId, 'SUPPORT_TICKET_ASSIGNED', 'support_ticket', ticket.id, req,
      { previousAssigneeId: ticket.assigned_identity_id, assigneeId: assigneeValue, departmentId: departmentValue });
    res.json({ ok: true, assignedIdentityId: assigneeValue, departmentId: departmentValue, status: nextStatus });
  });

  app.get('/api/admin/support/tickets/:id/attachments/:attachmentId', requireSession('admin'), requirePermission('support.manage'), async (req, res) => {
    const ticket = (await dbCall('get', 'SELECT * FROM support_tickets WHERE id=?', [req.params.id]));
    const attachment = ticket && await canAccessTicket(req, ticket)
      ? (await dbCall('get', 'SELECT * FROM support_ticket_attachments WHERE id=? AND ticket_id=?', [req.params.attachmentId, ticket.id]))
      : null;
    const location = attachment && filePath(attachment.storage_key);
    if (!attachment || !location || !fs.existsSync(location)) return res.status(404).json({ error: 'Attachment not found' });
    await auditLog(req.session.userId, 'SUPPORT_TICKET_ATTACHMENT_DOWNLOADED', 'support_ticket', ticket.id, req, { attachmentId: attachment.id });
    res.set('Cache-Control', 'private, no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    res.type(attachment.mime_type);
    res.set('Content-Disposition', `attachment; filename="${safeFileName(attachment.original_filename).replace(/["\\]/g, '_')}"`);
    return res.send(await fs.promises.readFile(location));
  });

  app.delete('/api/admin/support/tickets/:id/attachments/:attachmentId', requireSession('admin'), requirePermission('support.manage'), requireCsrf, async (req, res) => {
    const ticket = (await dbCall('get', 'SELECT * FROM support_tickets WHERE id=?', [req.params.id]));
    const attachment = ticket && await canAccessTicket(req, ticket)
      ? (await dbCall('get', 'SELECT * FROM support_ticket_attachments WHERE id=? AND ticket_id=?', [req.params.attachmentId, ticket.id]))
      : null;
    if (!attachment) return res.status(404).json({ error: 'Attachment not found' });
    const location = filePath(attachment.storage_key);
    await transaction(async () => (await dbCall('run', 'DELETE FROM support_ticket_attachments WHERE id=?', [attachment.id])));
    if (location) fs.rmSync(location, { force: true });
    await auditLog(req.session.userId, 'SUPPORT_TICKET_ATTACHMENT_DELETED', 'support_ticket', ticket.id, req, { attachmentId: attachment.id });
    res.json({ ok: true, deleted: true });
  });

  app.get('/api/admin/support/complaints', requireSession('admin'), requirePermission('support.manage'), async (req, res) => {
    const scope = await complaintScope(req);
    const { page, pageSize, offset } = pageParams(req.query);
    const clauses = [scope.clause];
    const params = [...scope.params];
    if (req.query.status) { clauses.push('c.status=?'); params.push(normalizeStatus(req.query.status)); }
    if (req.query.search) {
      const search = `%${String(req.query.search).trim().slice(0, 100)}%`;
      clauses.push('(c.complaint_number LIKE ? OR c.category LIKE ? OR u.full_name LIKE ?)');
      params.push(search, search, search);
    }
    const where = clauses.join(' AND ');
    const total = (await dbCall('get', `
      SELECT COUNT(*) AS count FROM support_complaints c
      JOIN unified_user_identities u ON u.id=c.identity_id WHERE ${where}
    `, [...params])).count;
    const complaints = (await dbCall('all', `
      SELECT c.id,c.complaint_number,c.ticket_id,c.department_id,c.category,c.severity,c.status,
        c.confidential,c.assigned_reviewer_id,c.created_at,c.updated_at,u.full_name AS complainant_name,
        reviewer.full_name AS reviewer_name,d.name AS department_name
      FROM support_complaints c JOIN unified_user_identities u ON u.id=c.identity_id
      LEFT JOIN unified_user_identities reviewer ON reviewer.id=c.assigned_reviewer_id
      LEFT JOIN unified_departments d ON d.id=c.department_id
      WHERE ${where} ORDER BY c.created_at DESC,c.id DESC LIMIT ? OFFSET ?
    `, [...params, pageSize, offset]));
    res.json({ complaints, page, pageSize, total });
  });

  app.get('/api/admin/support/complaints/:id/history', requireSession('admin'), requirePermission('support.manage'), async (req, res) => {
    const complaint = (await dbCall('get', 'SELECT * FROM support_complaints WHERE id=?', [req.params.id]));
    if (!complaint || !await canAccessComplaint(req, complaint)) return res.status(404).json({ error: 'Complaint not found' });
    res.json({
      complaint,
      updates: (await dbCall('all', `
        SELECT u.*,i.full_name AS actor_name FROM support_complaint_updates u
        LEFT JOIN unified_user_identities i ON i.id=u.actor_identity_id
        WHERE u.complaint_id=? ORDER BY u.created_at,u.id
      `, [complaint.id]))
    });
  });

  app.get('/api/admin/support/complaints/:id/evidence', requireSession('admin'), requirePermission('support.manage'), async (req, res) => {
    const complaint = (await dbCall('get', 'SELECT * FROM support_complaints WHERE id=?', [req.params.id]));
    if (!complaint || !await canAccessComplaint(req, complaint)) return res.status(404).json({ error: 'Complaint not found' });
    res.json({
      evidence: (await dbCall('all', `
        SELECT id,original_filename,mime_type,byte_size,created_at
        FROM support_complaint_evidence WHERE complaint_id=? ORDER BY created_at,id
      `, [complaint.id]))
    });
  });

  app.get('/api/admin/support/complaints/:id/evidence/:evidenceId', requireSession('admin'), requirePermission('support.manage'), async (req, res) => {
    const complaint = (await dbCall('get', 'SELECT * FROM support_complaints WHERE id=?', [req.params.id]));
    const evidence = complaint && await canAccessComplaint(req, complaint)
      ? (await dbCall('get', 'SELECT * FROM support_complaint_evidence WHERE id=? AND complaint_id=?', [req.params.evidenceId, complaint.id]))
      : null;
    const location = evidence && filePath(evidence.storage_key);
    if (!evidence || !location || !fs.existsSync(location)) return res.status(404).json({ error: 'Complaint evidence not found' });
    await auditLog(req.session.userId, 'SUPPORT_COMPLAINT_EVIDENCE_DOWNLOADED', 'support_complaint', complaint.id, req, { evidenceId: evidence.id });
    res.set('Cache-Control', 'private, no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    res.type(evidence.mime_type);
    res.set('Content-Disposition', `attachment; filename="${safeFileName(evidence.original_filename).replace(/["\\]/g, '_')}"`);
    return res.send(await fs.promises.readFile(location));
  });

  app.delete('/api/admin/support/complaints/:id/evidence/:evidenceId', requireSession('admin'), requirePermission('support.manage'), requireCsrf, async (req, res) => {
    const complaint = (await dbCall('get', 'SELECT * FROM support_complaints WHERE id=?', [req.params.id]));
    const evidence = complaint && await canAccessComplaint(req, complaint)
      ? (await dbCall('get', 'SELECT * FROM support_complaint_evidence WHERE id=? AND complaint_id=?', [req.params.evidenceId, complaint.id]))
      : null;
    if (!evidence) return res.status(404).json({ error: 'Complaint evidence not found' });
    const location = filePath(evidence.storage_key);
    await transaction(async () => (await dbCall('run', 'DELETE FROM support_complaint_evidence WHERE id=?', [evidence.id])));
    if (location) fs.rmSync(location, { force: true });
    await auditLog(req.session.userId, 'SUPPORT_COMPLAINT_EVIDENCE_DELETED', 'support_complaint', complaint.id, req, { evidenceId: evidence.id });
    res.json({ ok: true, deleted: true });
  });

  app.post('/api/admin/support/complaints/:id/status', requireSession('admin'), requirePermission('support.manage'), requireCsrf, async (req, res) => {
    const complaint = (await dbCall('get', 'SELECT * FROM support_complaints WHERE id=?', [req.params.id]));
    if (!complaint || !await canAccessComplaint(req, complaint)) return res.status(404).json({ error: 'Complaint not found' });
    const status = normalizeStatus(req.body.status);
    if (!['SUBMITTED', 'ASSIGNED', 'UNDER INVESTIGATION', 'ESCALATED', 'RESOLVED', 'CLOSED', 'REJECTED', 'REOPENED'].includes(status)) {
      return res.status(400).json({ error: 'Invalid complaint status' });
    }
    if (!allowedComplaintStatus(normalizeStatus(complaint.status), status)) {
      return res.status(409).json({ error: `Cannot transition complaint from ${complaint.status} to ${status}` });
    }
    const resolution = String(req.body.resolution || '').trim();
    if (['RESOLVED', 'CLOSED', 'REJECTED'].includes(status) && !resolution) {
      return res.status(400).json({ error: 'A resolution or rejection reason is required' });
    }
    const identity = await ensureAdminIdentity(req);
    if (!identity) return res.status(403).json({ error: 'Support identity is required' });
    const now = new Date().toISOString();
    const message = String(req.body.message || resolution || status.replace(/_/g, ' ')).trim().slice(0, 2_000);
    await transaction(async () => {
      (await dbCall('run', `
        UPDATE support_complaints SET status=?,resolution=CASE WHEN ?='' THEN resolution ELSE ? END,updated_at=?
        WHERE id=?
      `, [status, resolution, resolution, now, complaint.id]));
      (await dbCall('run', `
        INSERT INTO support_complaint_updates
          (complaint_id,previous_status,new_status,message,is_internal,actor_identity_id)
        VALUES (?, ?, ?, ?, 0, ?)
      `, [complaint.id, complaint.status, status, message, identity.id]));
    });
    await notify(complaint.identity_id, 'COMPLAINT', `Complaint ${status.toLowerCase()}`,
      `${complaint.complaint_number}: ${status}.`, '/support', 'complaints');
    await auditLog(req.session.userId, 'SUPPORT_COMPLAINT_STATUS_CHANGED', 'support_complaint', complaint.id, req,
      { previousStatus: complaint.status, status });
    res.json({ ok: true, status });
  });

  app.post('/api/admin/support/complaints/:id/assign', requireSession('admin'), requirePermission('support.manage'), requireCsrf, async (req, res) => {
    const complaint = (await dbCall('get', 'SELECT * FROM support_complaints WHERE id=?', [req.params.id]));
    if (!complaint || !await canAccessComplaint(req, complaint)) return res.status(404).json({ error: 'Complaint not found' });
    if (['RESOLVED', 'CLOSED', 'REJECTED'].includes(complaint.status)) return res.status(409).json({ error: 'Finalized complaints cannot be assigned' });
    const reviewerId = Number(req.body.reviewerIdentityId);
    const ticket = complaint.ticket_id ? (await dbCall('get', 'SELECT * FROM support_tickets WHERE id=?', [complaint.ticket_id])) : null;
    const departmentId = complaint.department_id || ticket?.department_id || null;
    if (!Number.isSafeInteger(reviewerId) || reviewerId <= 0 || !await validateAssignee(reviewerId, departmentId, req)) {
      return res.status(403).json({ error: 'Select authorized support staff in the complaint department' });
    }
    const identity = await ensureAdminIdentity(req);
    const now = new Date().toISOString();
    await transaction(async () => {
      (await dbCall('run', `
        UPDATE support_complaints SET assigned_reviewer_id=?,department_id=?,status='ASSIGNED',updated_at=? WHERE id=?
      `, [reviewerId, departmentId, now, complaint.id]));
      (await dbCall('run', `
        INSERT INTO support_complaint_updates
          (complaint_id,previous_status,new_status,message,is_internal,actor_identity_id)
        VALUES (?, ?, 'ASSIGNED', 'Complaint assigned', 1, ?)
      `, [complaint.id, complaint.status, identity?.id || null]));
    });
    await notify(reviewerId, 'COMPLAINT', 'Complaint assigned', `${complaint.complaint_number} was assigned to you.`, '/admin', 'assignments');
    await notify(complaint.identity_id, 'COMPLAINT', 'Complaint assigned', `${complaint.complaint_number} has been assigned for review.`, '/support', 'complaints');
    await auditLog(req.session.userId, 'SUPPORT_COMPLAINT_ASSIGNED', 'support_complaint', complaint.id, req,
      { reviewerIdentityId: reviewerId });
    res.json({ ok: true, reviewerIdentityId: reviewerId, status: 'ASSIGNED' });
  });

  app.post('/api/admin/support/complaints/:id/notes', requireSession('admin'), requirePermission('support.manage'), requireCsrf, async (req, res) => {
    const complaint = (await dbCall('get', 'SELECT * FROM support_complaints WHERE id=?', [req.params.id]));
    if (!complaint || !await canAccessComplaint(req, complaint)) return res.status(404).json({ error: 'Complaint not found' });
    const message = String(req.body.message || '').trim();
    if (!message || message.length > 20_000) return res.status(400).json({ error: 'Investigation note is required and must be within 20,000 characters' });
    const identity = await ensureAdminIdentity(req);
    if (!identity) return res.status(403).json({ error: 'Support identity is required' });
    (await dbCall('run', `
      INSERT INTO support_complaint_updates
        (complaint_id,previous_status,new_status,message,is_internal,actor_identity_id)
      VALUES (?, ?, ?, ?, 1, ?)
    `, [complaint.id, complaint.status, complaint.status, message, identity.id]));
    await auditLog(req.session.userId, 'SUPPORT_COMPLAINT_INTERNAL_NOTE_ADDED', 'support_complaint', complaint.id, req);
    res.status(201).json({ ok: true, internal: true });
  });

  const optionTables = {
    'ticket-categories': 'support_ticket_categories',
    priorities: 'support_ticket_priorities',
    'complaint-categories': 'support_complaint_categories'
  };

  app.get('/api/admin/support/options', requireSession('admin'), requirePermission('support.manage'), async (req, res) => {
    const options = {};
    for (const [type, table] of Object.entries(optionTables)) {
      options[type] = (await dbCall('all', `SELECT id,name,is_active,sort_order FROM ${table} ORDER BY sort_order,name`, []));
    }
    options.departments = (await dbCall('all', 'SELECT id,name FROM unified_departments WHERE is_active=1 ORDER BY name', []));
    res.json({ options });
  });

  app.post('/api/admin/support/options/:type', requireSession('admin'), requirePermission('support.manage'), requireCsrf, async (req, res) => {
    const table = optionTables[req.params.type];
    if (!table) return res.status(404).json({ error: 'Support option type not found' });
    const name = String(req.body.name || '').trim().toUpperCase();
    const sortOrder = Number(req.body.sortOrder || 0);
    if (!name || name.length > 80 || !Number.isSafeInteger(sortOrder)) return res.status(400).json({ error: 'Valid name and sort order are required' });
    try {
      const result = (await dbCall('run', `INSERT INTO ${table} (name,sort_order) VALUES (?,?)`, [name, sortOrder]));
      await auditLog(req.session.userId, 'SUPPORT_OPTION_CREATED', req.params.type, result.lastInsertRowid, req, { name });
      res.status(201).json({ ok: true, optionId: Number(result.lastInsertRowid) });
    } catch (error) {
      if (error.code === 'ERR_SQLITE_CONSTRAINT_UNIQUE') return res.status(409).json({ error: 'This option already exists' });
      throw error;
    }
  });

  app.put('/api/admin/support/options/:type/:id', requireSession('admin'), requirePermission('support.manage'), requireCsrf, async (req, res) => {
    const table = optionTables[req.params.type];
    if (!table) return res.status(404).json({ error: 'Support option type not found' });
    const option = (await dbCall('get', `SELECT * FROM ${table} WHERE id=?`, [req.params.id]));
    if (!option) return res.status(404).json({ error: 'Support option not found' });
    const name = String(req.body.name ?? option.name).trim().toUpperCase();
    const active = req.body.isActive === undefined ? option.is_active : Number(Boolean(req.body.isActive));
    const sortOrder = req.body.sortOrder === undefined ? option.sort_order : Number(req.body.sortOrder);
    if (!name || name.length > 80 || !Number.isSafeInteger(sortOrder)) return res.status(400).json({ error: 'Valid name and sort order are required' });
    if (req.params.type === 'priorities' && name !== option.name && (
      (await dbCall('get', 'SELECT 1 FROM support_tickets WHERE priority=? LIMIT 1', [option.name]))
      || (await dbCall('get', 'SELECT 1 FROM support_sla_policies WHERE priority=? LIMIT 1', [option.name]))
    )) return res.status(409).json({ error: 'A priority used by tickets or SLA policies cannot be renamed' });
    const activeCount = (await dbCall('get', `SELECT COUNT(*) AS count FROM ${table} WHERE is_active=1 AND id<>?`, [option.id])).count;
    if (!active && activeCount === 0) return res.status(409).json({ error: 'At least one active option must remain' });
    try {
      (await dbCall('run', `UPDATE ${table} SET name=?,is_active=?,sort_order=? WHERE id=?`, [name, active, sortOrder, option.id]));
      await auditLog(req.session.userId, 'SUPPORT_OPTION_UPDATED', req.params.type, option.id, req, { name, isActive: Boolean(active) });
      res.json({ ok: true });
    } catch (error) {
      if (error.code === 'ERR_SQLITE_CONSTRAINT_UNIQUE') return res.status(409).json({ error: 'This option already exists' });
      throw error;
    }
  });

  app.get('/api/help/articles', async (req, res) => {
    const search = String(req.query.q || '').trim().slice(0, 100);
    const category = String(req.query.category || '').trim().slice(0, 80);
    const clauses = ["status='PUBLISHED'"];
    const params = [];
    if (search) {
      clauses.push('(title LIKE ? OR summary LIKE ? OR category LIKE ?)');
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }
    if (category) { clauses.push('category=?'); params.push(category); }
    const articles = (await dbCall('all', `
      SELECT id,title,slug,category,summary,video_url,sort_order,view_count
      FROM help_articles WHERE ${clauses.join(' AND ')} ORDER BY sort_order,title
    `, [...params]));
    res.json({ articles });
  });

  app.get('/api/help/articles/:slug', async (req, res) => {
    const article = (await dbCall('get', "SELECT id,title,slug,category,summary,content,video_url FROM help_articles WHERE slug=? AND status='PUBLISHED'", [req.params.slug]));
    if (!article) return res.status(404).json({ error: 'Article not found' });
    const identity = req.session ? await supportIdentity(req) : null;
    await transaction(async () => {
      (await dbCall('run', 'INSERT INTO support_article_views (article_id,identity_id) VALUES (?,?)', [article.id, identity?.id || null]));
      (await dbCall('run', 'UPDATE help_articles SET view_count=view_count+1 WHERE id=?', [article.id]));
    });
    res.json({ article });
  });

  app.get('/api/help/faqs', async (req, res) => {
    const search = String(req.query.q || '').trim().slice(0, 100);
    const clauses = ['is_published=1'];
    const params = [];
    if (search) {
      clauses.push('(question LIKE ? OR answer LIKE ? OR category LIKE ?)');
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }
    res.json({
      faqs: (await dbCall('all', `
        SELECT id,category,question,answer,sort_order,helpful_count,not_helpful_count
        FROM support_faqs WHERE ${clauses.join(' AND ')} ORDER BY sort_order,question
      `, [...params]))
    });
  });

  app.post('/api/help/faqs/:id/feedback', requireSession('recipient'), requireCsrf, async (req, res) => {
    const identity = await supportIdentity(req);
    const faq = (await dbCall('get', 'SELECT * FROM support_faqs WHERE id=? AND is_published=1', [req.params.id]));
    if (!identity || !faq) return res.status(404).json({ error: 'FAQ not found' });
    const helpful = req.body.helpful;
    if (typeof helpful !== 'boolean') return res.status(400).json({ error: 'Feedback must be true or false' });
    const previous = (await dbCall('get', 'SELECT helpful FROM support_faq_feedback WHERE faq_id=? AND identity_id=?', [faq.id, identity.id]));
    if (previous?.helpful === Number(helpful)) return res.json({ ok: true, unchanged: true });
    await transaction(async () => {
      if (previous) {
        (await dbCall('run', `
          UPDATE support_faqs SET helpful_count=helpful_count-?,not_helpful_count=not_helpful_count-?
          WHERE id=?
        `, [previous.helpful, Number(!previous.helpful), faq.id]));
      }
      (await dbCall('run', `
        INSERT INTO support_faq_feedback (faq_id,identity_id,helpful,updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(faq_id,identity_id) DO UPDATE SET helpful=excluded.helpful,updated_at=excluded.updated_at
      `, [faq.id, identity.id, Number(helpful), new Date().toISOString()]));
      (await dbCall('run', `
        UPDATE support_faqs SET helpful_count=helpful_count+?,not_helpful_count=not_helpful_count+? WHERE id=?
      `, [Number(helpful), Number(!helpful), faq.id]));
    });
    res.json({ ok: true });
  });

  app.get('/api/admin/support/knowledge/articles', requireSession('admin'), requirePermission('support.manage'), async (req, res) => {
    res.json({
      articles: (await dbCall('all', `
        SELECT a.*,creator.full_name AS created_by,reviewer.full_name AS reviewed_by
        FROM help_articles a
        LEFT JOIN unified_user_identities creator ON creator.id=a.created_by_identity_id
        LEFT JOIN unified_user_identities reviewer ON reviewer.id=a.reviewed_by_identity_id
        ORDER BY a.updated_at DESC,a.id DESC
      `, []))
    });
  });

  app.post('/api/admin/support/knowledge/articles', requireSession('admin'), requirePermission('support.manage'), requireCsrf, async (req, res) => {
    const title = String(req.body.title || '').trim();
    const category = String(req.body.category || '').trim();
    const content = String(req.body.content || '').trim();
    const summary = String(req.body.summary || '').trim();
    const slug = String(req.body.slug || title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')).trim().toLowerCase();
    const sortOrder = Number(req.body.sortOrder || 0);
    if (!title || title.length > 160 || !category || category.length > 80 || !content || content.length > 50_000
      || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || !Number.isSafeInteger(sortOrder)) {
      return res.status(400).json({ error: 'Provide a valid title, slug, category, content, and sort order' });
    }
    const identity = await ensureAdminIdentity(req);
    try {
      const result = (await dbCall('run', `
        INSERT INTO help_articles (title,slug,category,summary,content,status,sort_order,created_by_identity_id)
        VALUES (?, ?, ?, ?, ?, 'DRAFT', ?, ?)
      `, [title, slug, category, summary, content, sortOrder, identity?.id || null]));
      await auditLog(req.session.userId, 'SUPPORT_ARTICLE_CREATED', 'help_article', result.lastInsertRowid, req);
      res.status(201).json({ ok: true, articleId: Number(result.lastInsertRowid) });
    } catch (error) {
      if (error.code === 'ERR_SQLITE_CONSTRAINT_UNIQUE') return res.status(409).json({ error: 'Article slug already exists' });
      throw error;
    }
  });

  app.put('/api/admin/support/knowledge/articles/:id', requireSession('admin'), requirePermission('support.manage'), requireCsrf, async (req, res) => {
    const article = (await dbCall('get', 'SELECT * FROM help_articles WHERE id=?', [req.params.id]));
    if (!article) return res.status(404).json({ error: 'Article not found' });
    if (article.status === 'PUBLISHED') return res.status(409).json({ error: 'Published articles must be unpublished for editing' });
    const title = String(req.body.title ?? article.title).trim();
    const category = String(req.body.category ?? article.category).trim();
    const content = String(req.body.content ?? article.content).trim();
    const summary = String(req.body.summary ?? article.summary ?? '').trim();
    const slug = String(req.body.slug ?? article.slug).trim().toLowerCase();
    const sortOrder = req.body.sortOrder === undefined ? article.sort_order : Number(req.body.sortOrder);
    if (!title || title.length > 160 || !category || category.length > 80 || !content || content.length > 50_000
      || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || !Number.isSafeInteger(sortOrder)) {
      return res.status(400).json({ error: 'Article fields are invalid' });
    }
    try {
      (await dbCall('run', `
        UPDATE help_articles SET title=?,slug=?,category=?,summary=?,content=?,sort_order=?,status='DRAFT',updated_at=?
        WHERE id=?
      `, [title, slug, category, summary, content, sortOrder, new Date().toISOString(), article.id]));
      await auditLog(req.session.userId, 'SUPPORT_ARTICLE_UPDATED', 'help_article', article.id, req);
      res.json({ ok: true, status: 'DRAFT' });
    } catch (error) {
      if (error.code === 'ERR_SQLITE_CONSTRAINT_UNIQUE') return res.status(409).json({ error: 'Article slug already exists' });
      throw error;
    }
  });

  app.post('/api/admin/support/knowledge/articles/:id/submit', requireSession('admin'), requirePermission('support.manage'), requireCsrf, async (req, res) => {
    const article = (await dbCall('get', 'SELECT * FROM help_articles WHERE id=?', [req.params.id]));
    if (!article) return res.status(404).json({ error: 'Article not found' });
    if (!['DRAFT', 'REJECTED'].includes(article.status)) return res.status(409).json({ error: 'Article is not eligible for submission' });
    (await dbCall('run', "UPDATE help_articles SET status='PENDING_APPROVAL',updated_at=? WHERE id=?", [new Date().toISOString(), article.id]));
    await auditLog(req.session.userId, 'SUPPORT_ARTICLE_SUBMITTED', 'help_article', article.id, req);
    res.json({ ok: true, status: 'PENDING_APPROVAL' });
  });

  app.post('/api/admin/support/knowledge/articles/:id/unpublish', requireSession('admin'), requirePermission('support.manage'), requireCsrf, async (req, res) => {
    const admin = await adminContext(req);
    if (!admin || !['SUPER_ADMIN', 'ADMIN'].includes(admin.role_name) && !admin.permissions.includes('*')) {
      return res.status(403).json({ error: 'Only Support or Super administrators can unpublish public articles' });
    }
    const article = (await dbCall('get', 'SELECT * FROM help_articles WHERE id=?', [req.params.id]));
    if (!article) return res.status(404).json({ error: 'Article not found' });
    if (article.status !== 'PUBLISHED') return res.status(409).json({ error: 'Article is not published' });
    (await dbCall('run', "UPDATE help_articles SET status='DRAFT',updated_at=? WHERE id=?", [new Date().toISOString(), article.id]));
    await auditLog(req.session.userId, 'SUPPORT_ARTICLE_UNPUBLISHED', 'help_article', article.id, req);
    res.json({ ok: true, status: 'DRAFT' });
  });

  app.post('/api/admin/support/knowledge/articles/:id/review', requireSession('admin'), requirePermission('support.manage'), requireCsrf, async (req, res) => {
    const admin = await adminContext(req);
    if (!admin || !['SUPER_ADMIN', 'ADMIN'].includes(admin.role_name) && !admin.permissions.includes('*')) {
      return res.status(403).json({ error: 'Only Support or Super administrators can approve public articles' });
    }
    const article = (await dbCall('get', 'SELECT * FROM help_articles WHERE id=?', [req.params.id]));
    if (!article) return res.status(404).json({ error: 'Article not found' });
    if (article.status !== 'PENDING_APPROVAL') return res.status(409).json({ error: 'Article is not awaiting approval' });
    const decision = String(req.body.decision || '').toUpperCase();
    if (!['PUBLISHED', 'REJECTED'].includes(decision)) return res.status(400).json({ error: 'Decision must be PUBLISHED or REJECTED' });
    const identity = await ensureAdminIdentity(req);
    const now = new Date().toISOString();
    (await dbCall('run', `
      UPDATE help_articles SET status=?,reviewed_by_identity_id=?,reviewed_at=?,updated_at=? WHERE id=?
    `, [decision, identity?.id || null, now, now, article.id]));
    await auditLog(req.session.userId, 'SUPPORT_ARTICLE_REVIEWED', 'help_article', article.id, req, { decision });
    res.json({ ok: true, status: decision });
  });

  app.get('/api/admin/support/knowledge/faqs', requireSession('admin'), requirePermission('support.manage'), async (req, res) => {
    res.json({ faqs: (await dbCall('all', 'SELECT * FROM support_faqs ORDER BY sort_order,question', [])) });
  });

  app.post('/api/admin/support/knowledge/faqs', requireSession('admin'), requirePermission('support.manage'), requireCsrf, async (req, res) => {
    const category = String(req.body.category || '').trim();
    const question = String(req.body.question || '').trim();
    const answer = String(req.body.answer || '').trim();
    const sortOrder = Number(req.body.sortOrder || 0);
    if (!category || category.length > 80 || !question || question.length > 500 || !answer || answer.length > 10_000 || !Number.isSafeInteger(sortOrder)) {
      return res.status(400).json({ error: 'Valid FAQ category, question, answer, and sort order are required' });
    }
    const result = (await dbCall('run', `
      INSERT INTO support_faqs (category,question,answer,sort_order,is_published)
      VALUES (?, ?, ?, ?, ?)
    `, [category, question, answer, sortOrder, Number(Boolean(req.body.isPublished))]));
    await auditLog(req.session.userId, 'SUPPORT_FAQ_CREATED', 'support_faq', result.lastInsertRowid, req);
    res.status(201).json({ ok: true, faqId: Number(result.lastInsertRowid) });
  });

  app.put('/api/admin/support/knowledge/faqs/:id', requireSession('admin'), requirePermission('support.manage'), requireCsrf, async (req, res) => {
    const faq = (await dbCall('get', 'SELECT * FROM support_faqs WHERE id=?', [req.params.id]));
    if (!faq) return res.status(404).json({ error: 'FAQ not found' });
    const category = String(req.body.category ?? faq.category).trim();
    const question = String(req.body.question ?? faq.question).trim();
    const answer = String(req.body.answer ?? faq.answer).trim();
    const sortOrder = req.body.sortOrder === undefined ? faq.sort_order : Number(req.body.sortOrder);
    const published = req.body.isPublished === undefined ? faq.is_published : Number(Boolean(req.body.isPublished));
    if (!category || category.length > 80 || !question || question.length > 500 || !answer || answer.length > 10_000 || !Number.isSafeInteger(sortOrder)) {
      return res.status(400).json({ error: 'FAQ fields are invalid' });
    }
    (await dbCall('run', `
      UPDATE support_faqs SET category=?,question=?,answer=?,sort_order=?,is_published=? WHERE id=?
    `, [category, question, answer, sortOrder, published, faq.id]));
    await auditLog(req.session.userId, 'SUPPORT_FAQ_UPDATED', 'support_faq', faq.id, req, { isPublished: Boolean(published) });
    res.json({ ok: true });
  });

  app.delete('/api/admin/support/knowledge/faqs/:id', requireSession('admin'), requirePermission('support.manage'), requireCsrf, async (req, res) => {
    const faq = (await dbCall('get', 'SELECT id FROM support_faqs WHERE id=?', [req.params.id]));
    if (!faq) return res.status(404).json({ error: 'FAQ not found' });
    await transaction(async () => {
      (await dbCall('run', 'DELETE FROM support_faq_feedback WHERE faq_id=?', [faq.id]));
      (await dbCall('run', 'DELETE FROM support_faqs WHERE id=?', [faq.id]));
    });
    await auditLog(req.session.userId, 'SUPPORT_FAQ_DELETED', 'support_faq', faq.id, req);
    res.json({ ok: true, deleted: true });
  });

  app.get('/api/admin/support/sla', requireSession('admin'), requirePermission('support.manage'), async (req, res) => {
    const globalSupportAdmin = await isGlobalSupportAdmin(req);
    const supportUser = globalSupportAdmin ? null : await supportIdentity(req);
    const departments = globalSupportAdmin ? [] : await departmentIds(supportUser?.id);
    const scope = await isGlobalSupportAdmin(req) ? '1=1'
      : departments.length ? `(department_id IS NULL OR department_id IN (${departments.map(() => '?').join(',')}))`
        : 'department_id IS NULL';
    const params = await isGlobalSupportAdmin(req) ? [] : departments;
    res.json({
      policies: (await dbCall('all', `
        SELECT p.*,d.name AS department_name FROM support_sla_policies p
        LEFT JOIN unified_departments d ON d.id=p.department_id
        WHERE ${scope.replaceAll('department_id', 'p.department_id')}
        ORDER BY p.department_id,p.priority
      `, [...params])),
      calendars: (await dbCall('all', `
        SELECT c.*,d.name AS department_name FROM support_sla_calendars c
        LEFT JOIN unified_departments d ON d.id=c.department_id
        WHERE ${scope.replaceAll('department_id', 'c.department_id')}
        ORDER BY c.department_id
      `, [...params])),
      escalationRules: (await dbCall('all', `
        SELECT r.*,d.name AS department_name,u.full_name AS escalated_to_name
        FROM support_sla_escalation_rules r
        LEFT JOIN unified_departments d ON d.id=r.department_id
        LEFT JOIN unified_user_identities u ON u.id=r.escalated_to_identity_id
        WHERE ${scope.replaceAll('department_id', 'r.department_id')}
        ORDER BY r.department_id,r.priority,r.event_type
      `, [...params]))
    });
  });

  app.post('/api/admin/support/sla/policies', requireSession('admin'), requirePermission('support.manage'), requireCsrf, async (req, res) => {
    const priority = String(req.body.priority || '').trim().toUpperCase();
    const responseMinutes = Number(req.body.firstResponseMinutes);
    const resolutionMinutes = Number(req.body.resolutionMinutes);
    const departmentId = req.body.departmentId === null || req.body.departmentId === '' || req.body.departmentId === undefined
      ? null : Number(req.body.departmentId);
    if (!(await dbCall('get', 'SELECT id FROM support_ticket_priorities WHERE name=? AND is_active=1', [priority]))
      || !Number.isSafeInteger(responseMinutes) || responseMinutes < 1 || responseMinutes > 525_600
      || !Number.isSafeInteger(resolutionMinutes) || resolutionMinutes < 1 || resolutionMinutes > 525_600) {
      return res.status(400).json({ error: 'Select an active priority and positive targets up to one year' });
    }
    if (departmentId !== null && (!Number.isSafeInteger(departmentId)
      || !(await dbCall('get', 'SELECT id FROM unified_departments WHERE id=? AND is_active=1', [departmentId])))) {
      return res.status(400).json({ error: 'Department must be active' });
    }
    if (!await isGlobalSupportAdmin(req)) {
      const identity = await ensureAdminIdentity(req);
      if (!departmentId || !(await departmentIds(identity?.id)).includes(departmentId)) return res.status(403).json({ error: 'You cannot configure SLA targets outside your department' });
    }
    const existing = departmentId === null
      ? (await dbCall('get', 'SELECT id FROM support_sla_policies WHERE department_id IS NULL AND priority=?', [priority]))
      : (await dbCall('get', 'SELECT id FROM support_sla_policies WHERE department_id=? AND priority=?', [departmentId, priority]));
    let policyId;
    if (existing) {
      (await dbCall('run', `
        UPDATE support_sla_policies SET first_response_minutes=?,resolution_minutes=?,is_active=1 WHERE id=?
      `, [responseMinutes, resolutionMinutes, existing.id]));
      policyId = existing.id;
    } else {
      const result = (await dbCall('run', `
        INSERT INTO support_sla_policies (department_id,priority,first_response_minutes,resolution_minutes,is_active)
        VALUES (?, ?, ?, ?, 1)
      `, [departmentId, priority, responseMinutes, resolutionMinutes]));
      policyId = Number(result.lastInsertRowid);
    }
    await auditLog(req.session.userId, 'SUPPORT_SLA_POLICY_SAVED', 'support_sla_policy', policyId, req,
      { departmentId, priority, responseMinutes, resolutionMinutes });
    res.status(existing ? 200 : 201).json({ ok: true, policyId });
  });

  app.put('/api/admin/support/sla/policies/:id', requireSession('admin'), requirePermission('support.manage'), requireCsrf, async (req, res) => {
    const policy = (await dbCall('get', 'SELECT * FROM support_sla_policies WHERE id=?', [req.params.id]));
    if (!policy) return res.status(404).json({ error: 'SLA policy not found' });
    const active = req.body.isActive === undefined ? policy.is_active : Number(Boolean(req.body.isActive));
    const responseMinutes = req.body.firstResponseMinutes === undefined ? policy.first_response_minutes : Number(req.body.firstResponseMinutes);
    const resolutionMinutes = req.body.resolutionMinutes === undefined ? policy.resolution_minutes : Number(req.body.resolutionMinutes);
    if (!Number.isSafeInteger(responseMinutes) || responseMinutes < 1 || responseMinutes > 525_600
      || !Number.isSafeInteger(resolutionMinutes) || resolutionMinutes < 1 || resolutionMinutes > 525_600) {
      return res.status(400).json({ error: 'SLA targets must be positive minutes up to one year' });
    }
    if (!await isGlobalSupportAdmin(req)) {
      const identity = await ensureAdminIdentity(req);
      if (!policy.department_id || !(await departmentIds(identity?.id)).includes(Number(policy.department_id))) return res.status(403).json({ error: 'You cannot edit this SLA policy' });
    }
    (await dbCall('run', `
      UPDATE support_sla_policies SET first_response_minutes=?,resolution_minutes=?,is_active=? WHERE id=?
    `, [responseMinutes, resolutionMinutes, active, policy.id]));
    await auditLog(req.session.userId, 'SUPPORT_SLA_POLICY_UPDATED', 'support_sla_policy', policy.id, req, { isActive: Boolean(active) });
    res.json({ ok: true });
  });

  app.put('/api/admin/support/sla/calendars/:department', requireSession('admin'), requirePermission('support.manage'), requireCsrf, async (req, res) => {
    const departmentId = req.params.department === 'global' ? null : Number(req.params.department);
    if (departmentId !== null && (!Number.isSafeInteger(departmentId)
      || !(await dbCall('get', 'SELECT id FROM unified_departments WHERE id=? AND is_active=1', [departmentId])))) {
      return res.status(400).json({ error: 'Department must be active or use global' });
    }
    const timezone = String(req.body.timezone || '').trim();
    try { new Intl.DateTimeFormat('en', { timeZone: timezone }).format(new Date()); }
    catch (_) { return res.status(400).json({ error: 'A valid IANA timezone is required' }); }
    const weeklyHours = req.body.weeklyHours;
    if (!weeklyHours || typeof weeklyHours !== 'object' || Array.isArray(weeklyHours)) {
      return res.status(400).json({ error: 'Weekly hours must be an object keyed by weekday 0 through 6' });
    }
    const normalizedHours = {};
    for (const [weekday, schedule] of Object.entries(weeklyHours)) {
      if (!/^[0-6]$/.test(weekday) || !schedule || typeof schedule !== 'object'
        || !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(schedule.start))
        || !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(schedule.end))
        || schedule.end <= schedule.start) {
        return res.status(400).json({ error: 'Each business day requires start/end times with end after start' });
      }
      normalizedHours[weekday] = { start: schedule.start, end: schedule.end };
    }
    if (!Object.keys(normalizedHours).length) return res.status(400).json({ error: 'Configure at least one business day' });
    const holidays = req.body.holidays;
    if (!Array.isArray(holidays) || holidays.length > 500 || holidays.some(date => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) return true;
      const parsed = new Date(`${date}T00:00:00.000Z`);
      return !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date;
    })) return res.status(400).json({ error: 'Holidays must be valid ISO dates, up to 500' });
    if (!await isGlobalSupportAdmin(req)) {
      const identity = await ensureAdminIdentity(req);
      if (!departmentId || !(await departmentIds(identity?.id)).includes(departmentId)) return res.status(403).json({ error: 'You cannot configure this business calendar' });
    }
    const existing = departmentId === null
      ? (await dbCall('get', 'SELECT id FROM support_sla_calendars WHERE department_id IS NULL', []))
      : (await dbCall('get', 'SELECT id FROM support_sla_calendars WHERE department_id=?', [departmentId]));
    const updatedAt = new Date().toISOString();
    let calendarId;
    if (existing) {
      (await dbCall('run', `
        UPDATE support_sla_calendars SET timezone=?,weekly_hours_json=?,holiday_dates_json=?,updated_by_identity_id=?,updated_at=?
        WHERE id=?
      `, [timezone, JSON.stringify(normalizedHours), JSON.stringify([...new Set(holidays)]),
        (await ensureAdminIdentity(req))?.id || null, updatedAt, existing.id]));
      calendarId = existing.id;
    } else {
      const result = (await dbCall('run', `
        INSERT INTO support_sla_calendars (department_id,timezone,weekly_hours_json,holiday_dates_json,updated_by_identity_id,updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `, [departmentId, timezone, JSON.stringify(normalizedHours), JSON.stringify([...new Set(holidays)]),
        (await ensureAdminIdentity(req))?.id || null, updatedAt]));
      calendarId = Number(result.lastInsertRowid);
    }
    await auditLog(req.session.userId, 'SUPPORT_SLA_CALENDAR_SAVED', 'support_sla_calendar', calendarId, req, { departmentId, timezone });
    res.json({ ok: true, calendarId });
  });

  app.post('/api/admin/support/sla/escalations', requireSession('admin'), requirePermission('support.manage'), requireCsrf, async (req, res) => {
    const priority = String(req.body.priority || '').trim().toUpperCase();
    const eventType = String(req.body.eventType || '').trim().toUpperCase();
    const departmentId = req.body.departmentId === null || req.body.departmentId === '' || req.body.departmentId === undefined
      ? null : Number(req.body.departmentId);
    const targetId = req.body.escalatedToIdentityId === null || req.body.escalatedToIdentityId === '' || req.body.escalatedToIdentityId === undefined
      ? null : Number(req.body.escalatedToIdentityId);
    if (!(await dbCall('get', 'SELECT id FROM support_ticket_priorities WHERE name=? AND is_active=1', [priority]))
      || !['FIRST_RESPONSE', 'RESOLUTION'].includes(eventType)) return res.status(400).json({ error: 'Valid priority and SLA event type are required' });
    if (departmentId !== null && !(await dbCall('get', 'SELECT id FROM unified_departments WHERE id=? AND is_active=1', [departmentId]))) {
      return res.status(400).json({ error: 'Department must be active' });
    }
    if (targetId !== null && !await hasSupportPermission(targetId)) return res.status(400).json({ error: 'Escalation recipient must have support permission' });
    if (!await isGlobalSupportAdmin(req)) {
      const identity = await ensureAdminIdentity(req);
      if (!departmentId || !(await departmentIds(identity?.id)).includes(departmentId)) return res.status(403).json({ error: 'You cannot configure this escalation rule' });
    }
    const existing = departmentId === null
      ? (await dbCall('get', 'SELECT id FROM support_sla_escalation_rules WHERE department_id IS NULL AND priority=? AND event_type=?', [priority, eventType]))
      : (await dbCall('get', 'SELECT id FROM support_sla_escalation_rules WHERE department_id=? AND priority=? AND event_type=?', [departmentId, priority, eventType]));
    let ruleId;
    if (existing) {
      (await dbCall('run', `
        UPDATE support_sla_escalation_rules SET escalated_to_identity_id=?,is_active=1 WHERE id=?
      `, [targetId, existing.id]));
      ruleId = existing.id;
    } else {
      const result = (await dbCall('run', `
        INSERT INTO support_sla_escalation_rules
          (department_id,priority,event_type,escalated_to_identity_id,is_active)
        VALUES (?, ?, ?, ?, 1)
      `, [departmentId, priority, eventType, targetId]));
      ruleId = Number(result.lastInsertRowid);
    }
    await auditLog(req.session.userId, 'SUPPORT_SLA_ESCALATION_RULE_SAVED', 'support_sla_escalation_rule', ruleId, req);
    res.status(existing ? 200 : 201).json({ ok: true, ruleId });
  });

  app.put('/api/admin/support/sla/escalations/:id', requireSession('admin'), requirePermission('support.manage'), requireCsrf, async (req, res) => {
    const rule = (await dbCall('get', 'SELECT * FROM support_sla_escalation_rules WHERE id=?', [req.params.id]));
    if (!rule) return res.status(404).json({ error: 'Escalation rule not found' });
    const active = req.body.isActive === undefined ? rule.is_active : Number(Boolean(req.body.isActive));
    const targetId = req.body.escalatedToIdentityId === undefined
      ? rule.escalated_to_identity_id
      : (req.body.escalatedToIdentityId === null || req.body.escalatedToIdentityId === '' ? null : Number(req.body.escalatedToIdentityId));
    if (targetId !== null && !await hasSupportPermission(targetId)) return res.status(400).json({ error: 'Escalation recipient must have support permission' });
    if (!await isGlobalSupportAdmin(req)) {
      const identity = await ensureAdminIdentity(req);
      if (!rule.department_id || !(await departmentIds(identity?.id)).includes(Number(rule.department_id))) return res.status(403).json({ error: 'You cannot edit this escalation rule' });
    }
    (await dbCall('run', 'UPDATE support_sla_escalation_rules SET escalated_to_identity_id=?,is_active=? WHERE id=?', [targetId, active, rule.id]));
    await auditLog(req.session.userId, 'SUPPORT_SLA_ESCALATION_RULE_UPDATED', 'support_sla_escalation_rule', rule.id, req);
    res.json({ ok: true });
  });

  app.post('/api/admin/support/sla/sweep', requireSession('admin'), requirePermission('support.manage'), requireCsrf, async (req, res) => {
    if (!await isGlobalSupportAdmin(req)) return res.status(403).json({ error: 'Only Support administrators may run the SLA processor manually' });
    const events = await sla.runSlaSweep(db);
    await auditLog(req.session.userId, 'SUPPORT_SLA_SWEEP_RUN', 'support_sla', 'manual', req, { breachedCount: events.length });
    res.json({ ok: true, breachedEvents: events });
  });

  app.get('/api/admin/support/analytics', requireSession('admin'), requirePermission('support.manage'), async (req, res) => {
    const range = validateDateRange(req.query);
    if (!range) return res.status(400).json({ error: 'Date filters must be ISO dates and start before end' });
    const scope = await ticketScope(req);
    const clauses = [scope.clause];
    const params = [...scope.params];
    if (range.from) { clauses.push(dateComparison('t.created_at', '>=')); params.push(range.from); }
    if (range.to) { clauses.push(dateComparison('t.created_at', '<=')); params.push(range.to); }
    const where = clauses.join(' AND ');
    const statistics = (await dbCall('get', `
      SELECT COUNT(*) AS total,
        SUM(CASE WHEN t.status NOT IN ('RESOLVED','CLOSED') THEN 1 ELSE 0 END) AS open,
        SUM(CASE WHEN t.status IN ('NEW','OPEN') THEN 1 ELSE 0 END) AS pending,
        SUM(CASE WHEN t.status='RESOLVED' THEN 1 ELSE 0 END) AS resolved,
        SUM(CASE WHEN t.status='CLOSED' THEN 1 ELSE 0 END) AS closed,
        AVG(CASE WHEN t.first_response_at IS NOT NULL
          THEN ${elapsedMinutes('t.first_response_at', 't.created_at')} END) AS averageFirstResponseMinutes,
        AVG(CASE WHEN t.resolved_at IS NOT NULL
          THEN ${elapsedMinutes('t.resolved_at', 't.created_at')} END) AS averageResolutionMinutes,
        AVG(r.rating) AS averageRating
      FROM support_tickets t LEFT JOIN support_ratings r ON r.ticket_id=t.id WHERE ${where}
    `, [...params]));
    const slaTotals = (await dbCall('get', `
      SELECT SUM(CASE WHEN e.completed_at IS NOT NULL AND e.deadline_at>=e.completed_at THEN 1 ELSE 0 END) AS onTime,
        SUM(CASE WHEN e.completed_at IS NOT NULL OR e.breached=1 THEN 1 ELSE 0 END) AS decided
      FROM support_sla_events e JOIN support_tickets t ON t.id=e.ticket_id
      WHERE ${where.replaceAll('t.', 't.')}
    `, [...params]));
    const byDepartment = (await dbCall('all', `
      SELECT COALESCE(d.name,'Unassigned') AS department,COUNT(*) AS tickets
      FROM support_tickets t LEFT JOIN unified_departments d ON d.id=t.department_id
      WHERE ${where} GROUP BY d.name ORDER BY tickets DESC
    `, [...params]));
    const byPriority = (await dbCall('all', `
      SELECT t.priority,COUNT(*) AS tickets FROM support_tickets t WHERE ${where}
      GROUP BY t.priority ORDER BY tickets DESC
    `, [...params]));
    const staffWorkload = (await dbCall('all', `
      SELECT u.id,u.full_name,COUNT(t.id) AS activeTickets
      FROM support_tickets t JOIN unified_user_identities u ON u.id=t.assigned_identity_id
      WHERE ${where} AND t.status NOT IN ('RESOLVED','CLOSED')
      GROUP BY u.id,u.full_name ORDER BY activeTickets DESC,u.full_name
    `, [...params]));
    const complaintScopeValue = await complaintScope(req);
    const complaintParams = [...complaintScopeValue.params];
    const complaintClauses = [complaintScopeValue.clause];
    if (range.from) { complaintClauses.push(dateComparison('c.created_at', '>=')); complaintParams.push(range.from); }
    if (range.to) { complaintClauses.push(dateComparison('c.created_at', '<=')); complaintParams.push(range.to); }
    const complaintStats = (await dbCall('all', `
      SELECT c.status,COUNT(*) AS count FROM support_complaints c
      WHERE ${complaintClauses.join(' AND ')} GROUP BY c.status ORDER BY c.status
    `, [...complaintParams]));
    const overdue = (await dbCall('get', `
      SELECT COUNT(DISTINCT e.ticket_id) AS count FROM support_sla_events e
      JOIN support_tickets t ON t.id=e.ticket_id WHERE ${where} AND e.breached=1
        AND e.completed_at IS NULL AND t.status NOT IN ('RESOLVED','CLOSED')
    `, [...params])).count;
    const onTime = Number(slaTotals?.onTime || 0);
    const decided = Number(slaTotals?.decided || 0);
    res.json({
      range,
      statistics: {
        totalTickets: statistics.total || 0,
        openTickets: statistics.open || 0,
        pendingTickets: statistics.pending || 0,
        resolvedTickets: statistics.resolved || 0,
        closedTickets: statistics.closed || 0,
        overdueTickets: overdue,
        averageFirstResponseMinutes: statistics.averageFirstResponseMinutes === null ? null : Number(statistics.averageFirstResponseMinutes),
        averageResolutionMinutes: statistics.averageResolutionMinutes === null ? null : Number(statistics.averageResolutionMinutes),
        slaCompliancePercent: decided ? Number((onTime * 100 / decided).toFixed(2)) : null,
        averageRating: statistics.averageRating === null ? null : Number(Number(statistics.averageRating).toFixed(2))
      },
      byDepartment, byPriority, staffWorkload, complaintStats
    });
  });

  app.get('/api/admin/support/overview', requireSession('admin'), requirePermission('support.manage'), async (req, res) => {
    const range = validateDateRange(req.query);
    if (!range) return res.status(400).json({ error: 'Date filters must be ISO dates and start before end' });
    const scope = await ticketScope(req);
    const clauses = [scope.clause];
    const params = [...scope.params];
    if (range.from) { clauses.push(dateComparison('t.created_at', '>=')); params.push(range.from); }
    if (range.to) { clauses.push(dateComparison('t.created_at', '<=')); params.push(range.to); }
    const row = (await dbCall('get', `
      SELECT COUNT(*) AS totalTickets,
        SUM(CASE WHEN status NOT IN ('RESOLVED','CLOSED') THEN 1 ELSE 0 END) AS openTickets,
        SUM(CASE WHEN status='NEW' THEN 1 ELSE 0 END) AS newTickets,
        SUM(CASE WHEN status='RESOLVED' THEN 1 ELSE 0 END) AS resolvedTickets,
        SUM(CASE WHEN status='CLOSED' THEN 1 ELSE 0 END) AS closedTickets
      FROM support_tickets t WHERE ${clauses.join(' AND ')}
    `, [...params]));
    const overdue = (await dbCall('get', `
      SELECT COUNT(DISTINCT e.ticket_id) AS count FROM support_sla_events e
      JOIN support_tickets t ON t.id=e.ticket_id WHERE ${clauses.join(' AND ')}
        AND e.breached=1 AND e.completed_at IS NULL AND t.status NOT IN ('RESOLVED','CLOSED')
    `, [...params])).count;
    const average = (await dbCall('get', `
      SELECT AVG(r.rating) AS average FROM support_ratings r
      JOIN support_tickets t ON t.id=r.ticket_id WHERE ${clauses.join(' AND ')}
    `, [...params])).average;
    res.json({ statistics: {
      ...row,
      totalTickets: row.totalTickets || 0,
      openTickets: row.openTickets || 0,
      newTickets: row.newTickets || 0,
      resolvedTickets: row.resolvedTickets || 0,
      closedTickets: row.closedTickets || 0,
      overdueTickets: overdue,
      averageRating: average === null ? null : Number(Number(average).toFixed(2))
    } });
  });

  app.get('/api/admin/support/export.csv', requireSession('admin'), requirePermission('support.manage'), async (req, res) => {
    const range = validateDateRange(req.query);
    if (!range) return res.status(400).json({ error: 'Date filters must be ISO dates and start before end' });
    const type = String(req.query.type || 'tickets').toLowerCase();
    let rows;
    let headers;
    let scope;
    if (type === 'tickets') {
      scope = await ticketScope(req);
      const clauses = [scope.clause];
      const params = [...scope.params];
      if (range.from) { clauses.push(dateComparison('t.created_at', '>=')); params.push(range.from); }
      if (range.to) { clauses.push(dateComparison('t.created_at', '<=')); params.push(range.to); }
      rows = (await dbCall('all', `
        SELECT t.ticket_number,t.subject,u.full_name AS customer,t.category,t.priority,t.status,
          d.name AS department,a.full_name AS assigned_to,t.created_at,t.first_response_at,t.resolved_at
        FROM support_tickets t JOIN unified_user_identities u ON u.id=t.identity_id
        LEFT JOIN unified_departments d ON d.id=t.department_id
        LEFT JOIN unified_user_identities a ON a.id=t.assigned_identity_id
        WHERE ${clauses.join(' AND ')} ORDER BY t.created_at
      `, [...params]));
      headers = ['ticket_number','subject','customer','category','priority','status','department','assigned_to','created_at','first_response_at','resolved_at'];
    } else if (type === 'complaints') {
      scope = await complaintScope(req);
      const clauses = [scope.clause];
      const params = [...scope.params];
      if (range.from) { clauses.push(dateComparison('c.created_at', '>=')); params.push(range.from); }
      if (range.to) { clauses.push(dateComparison('c.created_at', '<=')); params.push(range.to); }
      rows = (await dbCall('all', `
        SELECT c.complaint_number,u.full_name AS customer,c.category,c.severity,c.status,
          c.confidential,c.created_at,c.updated_at,c.resolution
        FROM support_complaints c JOIN unified_user_identities u ON u.id=c.identity_id
        WHERE ${clauses.join(' AND ')} ORDER BY c.created_at
      `, [...params]));
      headers = ['complaint_number','customer','category','severity','status','confidential','created_at','updated_at','resolution'];
    } else return res.status(400).json({ error: 'Export type must be tickets or complaints' });
    const safeCell = value => {
      const text = String(value ?? '');
      return csv(/^[\s]*[=+\-@]/.test(text) ? `'${text}` : text);
    };
    const content = [headers.map(csv).join(','), ...rows.map(row => headers.map(key => safeCell(row[key])).join(','))].join('\r\n');
    await auditLog(req.session.userId, 'SUPPORT_CSV_EXPORTED', 'support_report', type, req, { from: range.from, to: range.to, rowCount: rows.length });
    res.type('text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="support-${type}-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send(content);
  });

  app.get('/api/admin/support/audit', requireSession('admin'), requirePermission('support.manage'), async (req, res) => {
    const range = validateDateRange(req.query);
    if (!range) return res.status(400).json({ error: 'Date filters must be ISO dates and start before end' });
    const clauses = ["entity_type LIKE 'support_%'"];
    const params = [];
    if (range.from) { clauses.push(dateComparison('l.created_at', '>=')); params.push(range.from); }
    if (range.to) { clauses.push(dateComparison('l.created_at', '<=')); params.push(range.to); }
    res.json({
      logs: (await dbCall('all', `
        SELECT l.id,l.action,l.entity_type,l.entity_id,l.details,l.created_at,a.full_name AS administrator_name
        FROM audit_logs l LEFT JOIN administrators a ON a.id=l.administrator_id
        WHERE ${clauses.join(' AND ')} ORDER BY l.created_at DESC LIMIT 1000
      `, [...params]))
    });
  });
}

module.exports = { registerSupportRoutes };

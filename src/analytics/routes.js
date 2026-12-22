const REPORT_TYPES = new Set([
  'organization', 'finance', 'crm', 'academy', 'verification', 'support', 'hr',
  'ai', 'promotions', 'notifications'
]);
const FREQUENCIES = new Set(['DAILY', 'WEEKLY', 'MONTHLY']);

function registerAnalyticsRoutes(app, dependencies) {
  const { db, requireSession, requirePermission, requireCsrf } = dependencies;
  const postgres = Boolean(db && typeof db.query === 'function' && typeof db.transaction === 'function');
  const tableCache = new Map();
  const columnCache = new Map();

  function numberPlaceholders(sql) {
    let index = 0;
    return sql.replace(/\?/g, () => `$${++index}`);
  }

  function sqlitePlaceholders(sql) {
    return sql.replace(/\$(\d+)/g, '?');
  }

  async function rows(sql, values = [], connection = db) {
    if (postgres) {
      const result = await connection.query(numberPlaceholders(sql), values);
      return result.rows || [];
    }
    return connection.prepare(sqlitePlaceholders(sql)).all(...values);
  }

  async function row(sql, values = [], connection = db) {
    if (postgres) {
      const result = await connection.query(numberPlaceholders(sql), values);
      return (result.rows || [])[0] || null;
    }
    return connection.prepare(sqlitePlaceholders(sql)).get(...values) || null;
  }

  async function run(sql, values = [], connection = db) {
    if (postgres) return connection.query(numberPlaceholders(sql), values);
    return connection.prepare(sqlitePlaceholders(sql)).run(...values);
  }

  async function insertId(sql, values = [], connection = db) {
    if (postgres) {
      const inserted = await row(`${sql} RETURNING id`, values, connection);
      return inserted ? Number(inserted.id) : null;
    }
    const result = await run(sql, values, connection);
    return Number(result.lastInsertRowid);
  }

  async function insertIgnoring(sql, values = [], connection = db) {
    if (postgres) {
      const inserted = await row(`${sql} ON CONFLICT DO NOTHING RETURNING id`, values, connection);
      return inserted
        ? { id: Number(inserted.id), changes: 1 }
        : { id: null, changes: 0 };
    }
    const ignoredSql = sql.replace(/^(\s*)INSERT\s+/i, '$1INSERT OR IGNORE ');
    const result = await run(ignoredSql, values, connection);
    return {
      id: result.lastInsertRowid ? Number(result.lastInsertRowid) : null,
      changes: result.changes || 0
    };
  }

  async function transaction(work) {
    if (postgres) return db.transaction(work);
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = await work(db);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  async function tableExists(name) {
    if (!/^[a-z_][a-z0-9_]*$/i.test(name)) return false;
    if (tableCache.has(name)) return tableCache.get(name);
    let exists;
    if (postgres) {
      const result = await row(`
        SELECT EXISTS (
          SELECT 1 FROM information_schema.tables
          WHERE table_schema=current_schema() AND table_name=?
        ) AS is_present
      `, [name]);
      exists = Boolean(result && result.is_present);
    } else {
      exists = Boolean(await row(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", [name]
      ));
    }
    tableCache.set(name, exists);
    return exists;
  }

  async function columnExists(table, column) {
    if (!/^[a-z_][a-z0-9_]*$/i.test(table) || !/^[a-z_][a-z0-9_]*$/i.test(column)) return false;
    const key = `${table}.${column}`;
    if (columnCache.has(key)) return columnCache.get(key);
    if (!await tableExists(table)) {
      columnCache.set(key, false);
      return false;
    }
    let exists;
    if (postgres) {
      const result = await row(`
        SELECT EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema=current_schema() AND table_name=? AND column_name=?
        ) AS is_present
      `, [table, column]);
      exists = Boolean(result && result.is_present);
    } else {
      exists = (await rows(`PRAGMA table_info("${table}")`)).some(item => item.name === column);
    }
    columnCache.set(key, exists);
    return exists;
  }

  function validDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }

  async function reportingTimezone() {
    if (!await tableExists('analytics_settings')) return 'UTC';
    const setting = await row(
      "SELECT value FROM analytics_settings WHERE key='reporting_timezone'"
    );
    const timezone = setting && setting.value || 'UTC';
    try { new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date()); return timezone; }
    catch (_) { return 'UTC'; }
  }

  function zonedDayStart(day, timezone) {
    const [year, month, date] = day.split('-').map(Number);
    const targetLocalAsUtc = Date.UTC(year, month - 1, date);
    let instant = targetLocalAsUtc;
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    });
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const parts = Object.fromEntries(formatter.formatToParts(new Date(instant))
        .filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)]));
      const localAsUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
      const adjustment = targetLocalAsUtc - localAsUtc;
      if (!adjustment) break;
      instant += adjustment;
    }
    return new Date(instant).toISOString();
  }

  function nextCalendarDay(day) {
    const [year, month, date] = day.split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, date + 1)).toISOString().slice(0, 10);
  }

  async function dateParams(req) {
    const from = req.query.from ? String(req.query.from) : null;
    const to = req.query.to ? String(req.query.to) : null;
    const departmentValue = req.query.department ? String(req.query.department).trim() : null;
    if ((from && !validDate(from)) || (to && !validDate(to)) || (from && to && from > to)) {
      const error = new Error('Invalid from/to date range');
      error.status = 400;
      throw error;
    }
    if (departmentValue && !/^\d+$/.test(departmentValue) && !/^[a-z0-9-]{1,80}$/i.test(departmentValue)) {
      const error = new Error('Invalid department filter');
      error.status = 400;
      throw error;
    }
    let department = null;
    if (departmentValue && await tableExists('unified_departments')) {
      const result = await row(`
        SELECT id FROM unified_departments
        WHERE CAST(id AS TEXT)=? OR slug=? OR name=?
      `, [departmentValue, departmentValue, departmentValue]);
      department = result ? result.id : null;
    }
    if (departmentValue && !department) {
      const error = new Error('Unknown department filter');
      error.status = 400;
      throw error;
    }
    return { from, to, department, timezone: await reportingTimezone() };
  }

  async function scheduleParams(schedule) {
    const department = schedule.department ? String(schedule.department) : null;
    if (!department) {
      return { from: null, to: null, department: null, timezone: schedule.timezone || 'UTC' };
    }
    const params = await dateParams({ query: { department } });
    return { ...params, timezone: schedule.timezone || 'UTC' };
  }

  async function dateClause(table, column, params, alias = table) {
    if (!await columnExists(table, column)) {
      if (params.from || params.to) return { sql: ' AND 0=1', values: [] };
      return { sql: '', values: [] };
    }
    const clauses = [];
    const values = [];
    const dateColumn = `${alias}."${column}"`;
    if (params.from) {
      clauses.push(postgres
        ? `CAST(${dateColumn} AS timestamptz) >= ?::timestamptz`
        : `datetime(${dateColumn}) >= datetime(?)`);
      values.push(zonedDayStart(params.from, params.timezone || 'UTC'));
    }
    if (params.to) {
      clauses.push(postgres
        ? `CAST(${dateColumn} AS timestamptz) < ?::timestamptz`
        : `datetime(${dateColumn}) < datetime(?)`);
      values.push(zonedDayStart(nextCalendarDay(params.to), params.timezone || 'UTC'));
    }
    return { sql: clauses.length ? ` AND ${clauses.join(' AND ')}` : '', values };
  }

  function departmentClause(table, alias, params) {
    if (!params.department) return { sql: '', values: [] };
    const id = params.department;
    const memberRecipients = `SELECT i.recipient_id FROM unified_user_identities i JOIN unified_department_memberships m ON m.identity_id=i.id WHERE m.department_id=? AND i.recipient_id IS NOT NULL`;
    const memberAdmins = `SELECT i.administrator_id FROM unified_user_identities i JOIN unified_department_memberships m ON m.identity_id=i.id WHERE m.department_id=? AND i.administrator_id IS NOT NULL`;
    const memberIdentities = `SELECT identity_id FROM unified_department_memberships WHERE department_id=?`;
    const orderScope = orderAlias => `
      ${orderAlias}.recipient_id IN (${memberRecipients})
      OR ${orderAlias}.assigned_staff_id IN (${memberAdmins})
      OR EXISTS (SELECT 1 FROM crm_staff_assignments csa WHERE csa.order_id=${orderAlias}.id AND csa.administrator_id IN (${memberAdmins}))
    `;
    const paymentScope = paymentAlias => `
      ${paymentAlias}.recipient_id IN (${memberRecipients})
      OR EXISTS (SELECT 1 FROM crm_orders co WHERE co.id=${paymentAlias}.order_id AND (${orderScope('co')}))
      OR EXISTS (SELECT 1 FROM academy_enrollments ae WHERE ae.id=${paymentAlias}.enrollment_id AND ae.recipient_id IN (${memberRecipients}))
    `;
    const scopes = {
      recipients: [`${alias}.id IN (${memberRecipients})`],
      unified_user_identities: [`${alias}.id IN (${memberIdentities})`],
      crm_customer_profiles: [`${alias}.recipient_id IN (${memberRecipients})`],
      organization_employees: [`${alias}.department_id=?`],
      organization_tasks: [`${alias}.department_id=?`],
      crm_orders: [orderScope(alias)],
      crm_projects: [`EXISTS (SELECT 1 FROM crm_orders co WHERE co.id=${alias}.order_id AND (${orderScope('co')}))`],
      crm_quotations: [`EXISTS (SELECT 1 FROM crm_orders co WHERE co.id=${alias}.order_id AND (${orderScope('co')}))`],
      academy_enrollments: [`${alias}.recipient_id IN (${memberRecipients})`],
      academy_certificate_issuances: [`EXISTS (SELECT 1 FROM academy_enrollments ae WHERE ae.id=${alias}.enrollment_id AND ae.recipient_id IN (${memberRecipients}))`],
      academy_class_sessions: [`EXISTS (SELECT 1 FROM academy_attendance aa JOIN academy_enrollments ae ON ae.id=aa.enrollment_id WHERE aa.session_id=${alias}.id AND ae.recipient_id IN (${memberRecipients}))`],
      academy_attendance: [`EXISTS (SELECT 1 FROM academy_enrollments ae WHERE ae.id=${alias}.enrollment_id AND ae.recipient_id IN (${memberRecipients}))`],
      documents: [
        `${alias}.recipient_id IN (${memberRecipients})`,
        `lower(${alias}.department) IN (SELECT lower(name) FROM unified_departments WHERE id=?)`,
        `lower(${alias}.department) IN (SELECT lower(slug) FROM unified_departments WHERE id=?)`
      ],
      verification_attempts: [`EXISTS (SELECT 1 FROM documents d WHERE d.id=${alias}.document_id AND d.recipient_id IN (${memberRecipients}))`],
      support_tickets: [`${alias}.department_id=?`, `${alias}.identity_id IN (${memberIdentities})`],
      finance_expenses: [`${alias}.department_id=?`],
      finance_payments: [paymentScope(alias)],
      finance_refunds: [`EXISTS (SELECT 1 FROM finance_payments fp WHERE fp.id=${alias}.payment_id AND (${paymentScope('fp')}))`],
      service_promotion_uses: [
        `${alias}.recipient_id IN (${memberRecipients})`,
        `EXISTS (SELECT 1 FROM crm_orders co WHERE co.id=${alias}.order_id AND (${orderScope('co')}))`
      ],
      notification_history: [
        `${alias}.recipient_id IN (${memberRecipients})`,
        `${alias}.administrator_id IN (${memberAdmins})`
      ],
      unified_notifications: [`${alias}.identity_id IN (${memberIdentities})`],
      ai_usage: [
        `(${alias}.owner_type='RECIPIENT' AND ${alias}.owner_id IN (${memberRecipients}))`,
        `(${alias}.owner_type='ADMIN' AND ${alias}.owner_id IN (${memberAdmins}))`
      ]
    };
    const conditions = scopes[table];
    if (!conditions) return { sql: '', values: [] };
    const paramsByTable = {
      recipients: [id], crm_customer_profiles: [id], organization_employees: [id],
      unified_user_identities: [id], organization_tasks: [id], crm_orders: [id, id, id],
      crm_projects: [id, id, id], crm_quotations: [id, id, id], academy_enrollments: [id],
      academy_certificate_issuances: [id], academy_class_sessions: [id],
      academy_attendance: [id], documents: [id, id, id], verification_attempts: [id],
      support_tickets: [id, id], finance_expenses: [id], finance_payments: [id, id, id, id, id],
      finance_refunds: [id, id, id, id, id], service_promotion_uses: [id, id, id, id],
      notification_history: [id, id], unified_notifications: [id], ai_usage: [id, id]
    };
    return { sql: ` AND (${conditions.join(' OR ')})`, values: paramsByTable[table] || [] };
  }

  async function count(table, column, params, where = '') {
    if (!await tableExists(table)) return 0;
    const date = column ? await dateClause(table, column, params) : { sql: '', values: [] };
    const department = departmentClause(table, table, params);
    const result = await row(
      `SELECT COUNT(*) AS count FROM "${table}" ${table} WHERE 1=1${where}${department.sql}${date.sql}`,
      [...department.values, ...date.values]
    );
    return Number(result && result.count) || 0;
  }

  async function sum(table, column, params, dateColumn = 'created_at', where = '') {
    if (!await tableExists(table) || !await columnExists(table, column)) return 0;
    const date = await dateClause(table, dateColumn, params);
    const department = departmentClause(table, table, params);
    const result = await row(
      `SELECT COALESCE(SUM(${table}."${column}"),0) AS total FROM "${table}" ${table} WHERE 1=1${where}${department.sql}${date.sql}`,
      [...department.values, ...date.values]
    );
    return Number(result && result.total) || 0;
  }

  async function sumByCurrency(table, column, params, dateColumn, where = '') {
    if (!await tableExists(table) || !await columnExists(table, column) || !await columnExists(table, 'currency')) return [];
    const date = await dateClause(table, dateColumn, params);
    const department = departmentClause(table, table, params);
    const result = await rows(`
      SELECT ${table}.currency AS currency,COALESCE(SUM(${table}."${column}"),0) AS totalMinor
      FROM "${table}" ${table}
      WHERE 1=1${where}${department.sql}${date.sql}
      GROUP BY ${table}.currency ORDER BY ${table}.currency
    `, [...department.values, ...date.values]);
    return result.map(item => ({ ...item, totalMinor: Number(item.totalMinor) || 0 }));
  }

  async function sumRelatedByCurrency(table, amountColumn, currencyTable, foreignKey, params, dateColumn, where = '') {
    if (!await tableExists(table) || !await tableExists(currencyTable) ||
        !await columnExists(table, amountColumn) || !await columnExists(currencyTable, 'currency')) return [];
    const date = await dateClause(table, dateColumn, params, table);
    const department = departmentClause(table, table, params);
    const result = await rows(`
      SELECT ${currencyTable}.currency AS currency,COALESCE(SUM(${table}."${amountColumn}"),0) AS totalMinor
      FROM "${table}" ${table}
      JOIN "${currencyTable}" ${currencyTable} ON ${currencyTable}.id=${table}."${foreignKey}"
      WHERE 1=1${where}${department.sql}${date.sql}
      GROUP BY ${currencyTable}.currency ORDER BY ${currencyTable}.currency
    `, [...department.values, ...date.values]);
    return result.map(item => ({ ...item, totalMinor: Number(item.totalMinor) || 0 }));
  }

  async function distinctCount(table, column, dateColumn, params) {
    if (!await tableExists(table) || !await columnExists(table, column)) return 0;
    const date = await dateClause(table, dateColumn, params);
    const department = departmentClause(table, table, params);
    const result = await row(
      `SELECT COUNT(DISTINCT ${table}."${column}") AS count FROM "${table}" ${table} WHERE 1=1${department.sql}${date.sql}`,
      [...department.values, ...date.values]
    );
    return Number(result && result.count) || 0;
  }

  async function trend(table, column, params) {
    if (!await tableExists(table) || !await columnExists(table, column)) return [];
    const date = await dateClause(table, column, params);
    const department = departmentClause(table, table, params);
    const period = postgres
      ? `(CAST(${table}."${column}" AS timestamptz) AT TIME ZONE 'UTC')::date`
      : `date(${table}."${column}")`;
    return rows(`
      SELECT ${period} AS period, COUNT(*) AS value
      FROM "${table}" ${table}
      WHERE ${table}."${column}" IS NOT NULL${department.sql}${date.sql}
      GROUP BY ${period} ORDER BY period
    `, [...department.values, ...date.values]);
  }

  async function overview(params) {
    const departments = await tableExists('unified_departments')
      ? Number((await row('SELECT COUNT(*) AS count FROM unified_departments')).count) || 0
      : 0;
    const hasActiveDepartments = await columnExists('unified_departments', 'is_active');
    const hasVerifiedMember = await columnExists('unified_user_identities', 'verified_member');
    const bool = column => `${column}=1`;
    return {
      period: params,
      organization: {
        users: await count('recipients', 'created_at', params),
        customers: await count('crm_customer_profiles', 'created_at', params),
        employees: await count('organization_employees', 'created_at', params),
        students: await distinctCount('academy_enrollments', 'recipient_id', 'created_at', params),
        instructors: await count('academy_instructors', 'created_at', params),
        departments,
        activeDepartments: hasActiveDepartments
          ? Number((await row(`SELECT COUNT(*) AS count FROM unified_departments WHERE ${bool('is_active')}`)).count) || 0
          : 0,
        verifiedMembers: hasVerifiedMember
          ? await count('unified_user_identities', 'created_at', params, ` AND ${bool('verified_member')}`)
          : 0
      },
      crm: {
        orders: await count('crm_orders', 'created_at', params),
        activeOrders: await count('crm_orders', 'created_at', params, " AND status NOT IN ('COMPLETED','DELIVERED','CLOSED','CANCELLED','REJECTED')"),
        projects: await count('crm_projects', 'created_at', params),
        quotations: await count('crm_quotations', 'created_at', params)
      },
      academy: {
        enrollments: await count('academy_enrollments', 'created_at', params),
        completedEnrollments: await count('academy_enrollments', 'created_at', params, " AND status='COMPLETED'"),
        certificates: await count(
          'academy_certificate_issuances', 'issued_at', params, ` AND ${bool('is_current')}`
        ),
        classSessions: await count('academy_class_sessions', 'starts_at', params),
        attendanceRecords: await count('academy_attendance', 'recorded_at', params)
      },
      verification: {
        credentials: await count('documents', 'created_at', params),
        pending: await count('documents', 'created_at', params, " AND status='PENDING_APPROVAL'"),
        approved: await count('documents', 'created_at', params, " AND status IN ('APPROVED','ISSUED','VERIFIED')"),
        attempts: await count('verification_attempts', 'created_at', params)
      },
      support: {
        tickets: await count('support_tickets', 'created_at', params),
        openTickets: await count('support_tickets', 'created_at', params, " AND status NOT IN ('RESOLVED','CLOSED')"),
        resolvedTickets: await count('support_tickets', 'resolved_at', params, " AND status='RESOLVED'")
      },
      finance: {
        recordedRevenueMinor: await sum('finance_payments', 'amount_minor', params, 'confirmed_at', " AND status='SUCCESSFUL' AND currency='PKR'"),
        recordedRevenueByCurrency: await sumByCurrency('finance_payments', 'amount_minor', params, 'confirmed_at', " AND status='SUCCESSFUL'"),
        expensesMinor: await sum('finance_expenses', 'amount_minor', params, 'expense_date', " AND status IN ('APPROVED','PAID') AND currency='PKR'"),
        expensesByCurrency: await sumByCurrency('finance_expenses', 'amount_minor', params, 'expense_date', " AND status IN ('APPROVED','PAID')"),
        refundsMinor: await sum('finance_refunds', 'amount_minor', params, 'created_at', " AND status='COMPLETED' AND EXISTS (SELECT 1 FROM finance_payments fp WHERE fp.id=finance_refunds.payment_id AND fp.currency='PKR')"),
        refundsByCurrency: await sumRelatedByCurrency('finance_refunds', 'amount_minor', 'finance_payments', 'payment_id', params, 'created_at', " AND finance_refunds.status='COMPLETED'")
      },
      promotions: {
        created: await count('service_promotions', 'created_at', params),
        uses: await count('service_promotion_uses', 'used_at', params),
        discountMinor: await sum('service_promotion_uses', 'discount_minor', params, 'used_at', " AND EXISTS (SELECT 1 FROM crm_orders co WHERE co.id=service_promotion_uses.order_id AND co.currency='PKR')"),
        discountsByCurrency: await sumRelatedByCurrency('service_promotion_uses', 'discount_minor', 'crm_orders', 'order_id', params, 'used_at')
      },
      notifications: {
        deliveryAttempts: await count('notification_history', 'created_at', params),
        sent: await count('notification_history', 'created_at', params, " AND delivery_status='SENT'"),
        delivered: await count('notification_history', 'created_at', params, " AND delivery_status='DELIVERED'"),
        failed: await count('notification_history', 'created_at', params, " AND delivery_status='FAILED'"),
        inApp: await count('unified_notifications', 'created_at', params),
        unreadInApp: await count(
          'unified_notifications', 'created_at', params,
          ' AND is_read=0'
        )
      },
      ai: {
        requests: await count('ai_usage', 'created_at', params),
        successfulResponses: await count('ai_usage', 'created_at', params, " AND outcome='SUCCESS'"),
        failedResponses: await count('ai_usage', 'created_at', params, " AND outcome='ERROR'")
      },
      integrations: {
        appointments: 'not_configured',
        referrals: 'not_configured',
        loyalty: 'not_configured'
      },
      filters: {
        department: params.department,
        departmentScope: params.department ? 'applied where source records have a department or member relationship' : null
      }
    };
  }

  async function departments() {
    if (!await tableExists('unified_departments')) return [];
    return rows('SELECT id,name,slug,is_active FROM unified_departments ORDER BY name');
  }

  function validateTimezone(value) {
    try { new Intl.DateTimeFormat('en-US', { timeZone: value }).format(new Date()); return true; }
    catch (_) { return false; }
  }

  function csvSafe(value) {
    let text = String(value ?? '');
    if (/^[=+\-@]/.test(text)) text = `'${text}`;
    return text.replace(/"/g, '""');
  }

  function flattenMetrics(data) {
    const result = [['section', 'metric', 'value']];
    for (const [section, values] of Object.entries(data)) {
      if (!values || typeof values !== 'object' || Array.isArray(values)) continue;
      for (const [metric, value] of Object.entries(values)) {
        if (value !== null && typeof value === 'object') continue;
        result.push([section, metric, value]);
      }
    }
    return result;
  }

  app.get('/api/admin/analytics/v2/overview', requireSession('admin'), requirePermission('analytics:read'), async (req, res) => {
    try { res.json(await overview(await dateParams(req))); }
    catch (error) { res.status(error.status || 500).json({ error: error.message || 'Analytics overview failed' }); }
  });

  app.get('/api/admin/analytics/v2/departments', requireSession('admin'), requirePermission('analytics:read'), async (_req, res) => {
    try { res.json({ departments: await departments() }); }
    catch (_) { res.status(500).json({ error: 'Analytics departments failed' }); }
  });

  app.get('/api/admin/analytics/v2/trends', requireSession('admin'), requirePermission('analytics:read'), async (req, res) => {
    try {
      const params = await dateParams(req);
      res.json({
        period: params,
        orders: await trend('crm_orders', 'created_at', params),
        tickets: await trend('support_tickets', 'created_at', params),
        enrollments: await trend('academy_enrollments', 'created_at', params),
        credentials: await trend('documents', 'created_at', params),
        notifications: await trend('notification_history', 'created_at', params),
        ai: await trend('ai_usage', 'created_at', params)
      });
    } catch (error) { res.status(error.status || 500).json({ error: error.message }); }
  });

  app.get('/api/admin/analytics/v2/settings', requireSession('admin'), requirePermission('analytics:read'), async (_req, res) => {
    try {
      if (!await tableExists('analytics_settings')) return res.json({ timezone: 'UTC' });
      const setting = await row(
        "SELECT value FROM analytics_settings WHERE key='reporting_timezone'"
      );
      res.json({ timezone: setting && setting.value || 'UTC' });
    } catch (_) { res.status(500).json({ error: 'Analytics settings failed' }); }
  });

  app.put('/api/admin/analytics/v2/settings', requireSession('admin'), requirePermission('analytics:read'), requireCsrf, async (req, res) => {
    const timezone = String(req.body && req.body.timezone || '');
    if (!validateTimezone(timezone)) return res.status(400).json({ error: 'Reporting timezone is invalid' });
    try {
      await run(`
        INSERT INTO analytics_settings(key,value,updated_at) VALUES ('reporting_timezone',?,?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at
      `, [timezone, new Date().toISOString()]);
      res.json({ timezone });
    } catch (_) { res.status(500).json({ error: 'Analytics settings update failed' }); }
  });

  app.get('/api/admin/analytics/v2/export.csv', requireSession('admin'), requirePermission('analytics:read'), async (req, res) => {
    try {
      const csv = flattenMetrics(await overview(await dateParams(req)))
        .map(items => items.map(csvSafe).map(value => `"${value}"`).join(',')).join('\r\n');
      res.type('text/csv').attachment('infinity-creators-analytics.csv').send(csv);
    } catch (error) { res.status(error.status || 500).json({ error: error.message }); }
  });

  app.get('/api/admin/analytics/v2/schedules', requireSession('admin'), requirePermission('analytics:read'), async (_req, res) => {
    try {
      if (!await tableExists('analytics_report_schedules')) return res.json({ schedules: [] });
      const schedules = await rows(`
        SELECT s.id,s.name,s.report_type,s.frequency,s.department,s.timezone,s.next_run_at,s.is_active,
          s.created_at,s.updated_at,
          (SELECT r.status FROM analytics_report_runs r WHERE r.schedule_id=s.id ORDER BY r.id DESC LIMIT 1) AS last_run_status
        FROM analytics_report_schedules s ORDER BY s.id DESC
      `);
      res.json({ schedules: schedules.map(item => ({ ...item, deliveryStatus: 'NOT_CONFIGURED' })) });
    } catch (_) { res.status(500).json({ error: 'Analytics schedules failed' }); }
  });

  app.post('/api/admin/analytics/v2/schedules', requireSession('admin'), requirePermission('analytics:read'), requireCsrf, async (req, res) => {
    const body = req.body || {};
    const name = String(body.name || '').trim().slice(0, 120);
    const reportType = String(body.reportType || '').toUpperCase();
    const frequency = String(body.frequency || '').toUpperCase();
    const timezone = String(body.timezone || 'UTC');
    const nextRunAt = String(body.nextRunAt || '');
    if (!name || !REPORT_TYPES.has(reportType.toLowerCase()) || !FREQUENCIES.has(frequency) || !validateTimezone(timezone)) {
      return res.status(400).json({ error: 'Schedule name, report type, frequency, or timezone is invalid' });
    }
    const nextRun = new Date(nextRunAt);
    if (!Number.isFinite(nextRun.getTime()) || nextRun.toISOString() <= new Date().toISOString()) {
      return res.status(400).json({ error: 'nextRunAt must be a future ISO timestamp' });
    }
    let department = String(body.department || '').trim() || null;
    try {
      if (department) department = String((await dateParams({ query: { department } })).department);
    } catch (error) { return res.status(400).json({ error: error.message }); }
    try {
      const now = new Date().toISOString();
      const id = await insertId(`
        INSERT INTO analytics_report_schedules
          (name,report_type,frequency,department,timezone,next_run_at,is_active,created_by,created_at,updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
      `, [name, reportType.toLowerCase(), frequency, department, timezone, nextRun.toISOString(), req.session.userId, now, now]);
      res.status(201).json({ id, deliveryStatus: 'NOT_CONFIGURED' });
    } catch (_) { res.status(500).json({ error: 'Analytics schedule creation failed' }); }
  });

  app.post('/api/admin/analytics/v2/schedules/:id/run', requireSession('admin'), requirePermission('analytics:read'), requireCsrf, async (req, res) => {
    let schedule;
    let runId;
    const startedAt = new Date().toISOString();
    try {
      schedule = await row('SELECT * FROM analytics_report_schedules WHERE id=?', [req.params.id]);
      if (!schedule) return res.status(404).json({ error: 'Schedule not found' });
      runId = await insertId(`
        INSERT INTO analytics_report_runs(schedule_id,report_type,status,started_at,result_json)
        VALUES (?, ?, 'RUNNING', ?, NULL)
      `, [schedule.id, schedule.report_type, startedAt]);
      const result = await overview(await scheduleParams(schedule));
      await run(
        `UPDATE analytics_report_runs SET status='SUCCESS',completed_at=?,result_json=? WHERE id=?`,
        [new Date().toISOString(), JSON.stringify(result), runId]
      );
      res.json({ ok: true, runId, status: 'GENERATED', deliveryStatus: 'NOT_CONFIGURED' });
    } catch (error) {
      if (runId) {
        try {
          await run(
            `UPDATE analytics_report_runs SET status='FAILED',completed_at=?,error=? WHERE id=?`,
            [new Date().toISOString(), String(error.message).slice(0, 1000), runId]
          );
        } catch (_) {}
      } else if (schedule) {
        try {
          await insertIgnoring(`
            INSERT INTO analytics_report_runs(schedule_id,report_type,status,started_at,completed_at,error)
            VALUES (?, ?, 'FAILED', ?, ?, ?)
          `, [schedule.id, schedule.report_type, startedAt, new Date().toISOString(), String(error.message).slice(0, 1000)]);
        } catch (_) {}
      }
      res.status(500).json({ error: 'Scheduled report generation failed', deliveryStatus: 'NOT_CONFIGURED' });
    }
  });

  function nextRun(frequency, from) {
    const date = new Date(from);
    if (frequency === 'DAILY') date.setUTCDate(date.getUTCDate() + 1);
    else if (frequency === 'WEEKLY') date.setUTCDate(date.getUTCDate() + 7);
    else date.setUTCMonth(date.getUTCMonth() + 1);
    return date.toISOString();
  }

  async function processDueSchedules() {
    try {
      if (!await tableExists('analytics_report_schedules') || !await tableExists('analytics_report_runs')) return;
      const now = new Date();
      const due = await rows(postgres
        ? 'SELECT * FROM analytics_report_schedules WHERE is_active=1 AND CAST(next_run_at AS timestamptz)<=?::timestamptz'
        : 'SELECT * FROM analytics_report_schedules WHERE is_active=1 AND datetime(next_run_at)<=datetime(?)',
      [now.toISOString()]);
      for (const schedule of due) {
        let runId;
        try {
          runId = await transaction(async connection => {
            const currentSchedule = await row(postgres
              ? 'SELECT next_run_at FROM analytics_report_schedules WHERE id=? AND is_active=1 AND CAST(next_run_at AS timestamptz)<=?::timestamptz FOR UPDATE'
              : 'SELECT next_run_at FROM analytics_report_schedules WHERE id=? AND is_active=1 AND datetime(next_run_at)<=datetime(?)',
            [schedule.id, now.toISOString()], connection);
            if (!currentSchedule) return null;
            const inserted = await insertIgnoring(`
              INSERT INTO analytics_report_runs(schedule_id,report_type,status,started_at)
              VALUES (?, ?, 'RUNNING', ?)
            `, [schedule.id, schedule.report_type, schedule.next_run_at], connection);
            if (!inserted.changes) return null;
            await run(`
              UPDATE analytics_report_schedules SET next_run_at=?,updated_at=?
              WHERE id=? AND next_run_at=?
            `, [
              nextRun(schedule.frequency, Math.max(new Date(currentSchedule.next_run_at).getTime(), now.getTime())),
              new Date().toISOString(), schedule.id, currentSchedule.next_run_at
            ], connection);
            return inserted.id;
          });
          if (!runId) continue;
          const result = await overview(await scheduleParams(schedule));
          await run(
            `UPDATE analytics_report_runs SET status='SUCCESS',completed_at=?,result_json=? WHERE id=?`,
            [new Date().toISOString(), JSON.stringify(result), runId]
          );
        } catch (error) {
          if (runId) {
            try {
              await run(
                `UPDATE analytics_report_runs SET status='FAILED',completed_at=?,error=? WHERE id=?`,
                [new Date().toISOString(), String(error.message).slice(0, 1000), runId]
              );
            } catch (_) {}
          }
        }
      }
    } catch (_) {}
  }

  if (process.env.NODE_ENV !== 'production') {
    const analyticsScheduler = setInterval(processDueSchedules, 60 * 1000);
    if (typeof analyticsScheduler.unref === 'function') analyticsScheduler.unref();
  }
  return { processDueSchedules };
}

module.exports = { registerAnalyticsRoutes };

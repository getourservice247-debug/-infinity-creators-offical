const express = require('express');
require('./config/env');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const cookieParser = require('cookie-parser');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const QRCode = require('qrcode');
const PDFDocument = require('pdfkit');

const useSqlite = process.env.NODE_ENV !== 'production' && !process.env.DATABASE_URL;
const sqliteModule = useSqlite ? require('./db/database') : null;
const initializeDatabase = sqliteModule ? sqliteModule.initializeDatabase : null;
const { createApplicationDatabase } = require('./db/runtime');
const { createAcademyDatabase } = require('./academy/database');
const { pgAll, pgOne, pgRun, pgInsertReturning, pgTransaction } = require('./db/postgres/central-repository');
const databaseRuntime = createApplicationDatabase({
  nodeEnv: process.env.NODE_ENV,
  databaseUrl: process.env.DATABASE_URL,
  sqliteDatabase: sqliteModule ? sqliteModule.db : null
});
const db = databaseRuntime.adapter;
const databaseMode = databaseRuntime.mode;
const academyDb = createAcademyDatabase(db);
const { projectRoot } = require('./config/env');
const { registerSupportRoutes } = require('./support/routes');
const { runSlaSweep } = require('./support/sla');
const { registerCreativeRoutes } = require('./creative/routes');
const { registerAIRoutes } = require('./ai/routes');
const { registerAnalyticsRoutes } = require('./analytics/routes');
const { registerCustomerRoutes } = require('./customer/routes');
const { registerReferralLoyaltyRoutes } = require('./customer/referral-loyalty-routes');
const { registerAppointmentRoutes } = require('./appointments/routes');
const { createOriginGuard } = require('./config/origins');
const storage = require('./config/storage');
const { createPrivateStorage } = require('./storage');
const { getTrustProxySetting, sandboxPaymentsEnabled } = require('./config/env');

if (databaseMode === 'sqlite') initializeDatabase();

const app = express();
const trustProxySetting = getTrustProxySetting();
if (trustProxySetting) app.set('trust proxy', trustProxySetting);
const appOrigin = String(process.env.APP_URL || 'http://localhost:3000').replace(/\/+$/, '');
const uploadSetting = process.env.UPLOAD_DIR || './data/uploads';
const uploadDir = path.isAbsolute(uploadSetting) ? uploadSetting : path.resolve(projectRoot, uploadSetting);
const documentStorageProvider = databaseMode === 'sqlite'
  ? createPrivateStorage({ provider: 'local', rootDir: uploadDir })
  : process.env.PRIVATE_STORAGE_PROVIDER === 's3'
    ? createPrivateStorage({ provider: 's3' })
    : null;
const academyStorageProvider = databaseMode === 'sqlite'
  ? createPrivateStorage({ provider: 'local', rootDir: path.join(projectRoot, 'data') })
  : process.env.PRIVATE_STORAGE_PROVIDER === 's3'
    ? createPrivateStorage({ provider: 's3' })
    : null;
const privateDirs = ['assignment-uploads', 'academy-resources', 'organization-approvals', 'crm-uploads', 'crm-deliveries', 'support-uploads', 'service-assets', 'certificates'];
if (databaseMode === 'sqlite') {
  fs.mkdirSync(uploadDir, { recursive: true });
  privateDirs.forEach(name => fs.mkdirSync(path.join(projectRoot, 'data', name), { recursive: true }));
}

app.disable('x-powered-by');
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      'default-src': ["'self'"],
      'img-src': ["'self'", 'data:'],
      'style-src': ["'self'", "'unsafe-inline'"],
      'script-src': ["'self'"],
      'connect-src': ["'self'"],
      'upgrade-insecure-requests': null
    }
  }
}));
app.use((req, res, next) => {
  if (req.secure) {
    const policy = res.getHeader('Content-Security-Policy');
    if (typeof policy === 'string') {
      res.setHeader('Content-Security-Policy', `${policy}; upgrade-insecure-requests`);
    }
  }
  next();
});
app.use(createOriginGuard());
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));
app.use(cookieParser());

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: process.env.NODE_ENV === 'production' ? 10 : 100,
  standardHeaders: 'draft-8',
  legacyHeaders: false
});

function safeSecretEqual(supplied, expected) {
  const suppliedBuffer = Buffer.from(String(supplied || ''), 'utf8');
  const expectedBuffer = Buffer.from(String(expected || ''), 'utf8');
  if (suppliedBuffer.length !== expectedBuffer.length) return false;
  return crypto.timingSafeEqual(suppliedBuffer, expectedBuffer);
}

function hashSessionId(id) {
  return crypto.createHash('sha256').update(id).digest('hex');
}

const postgresDatabaseMode = Boolean(db && typeof db.query === 'function' && typeof db.transaction === 'function');

function createSession(userType, userId) {
  const id = crypto.randomBytes(32).toString('hex');
  const csrfToken = crypto.randomBytes(24).toString('base64url');
  const expiresAt = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString();
  if (postgresDatabaseMode) {
    return db.query(`
      INSERT INTO sessions (session_id_hash,user_type,user_id,csrf_token,expires_at)
      VALUES ($1,$2,$3,$4,$5)
    `, [hashSessionId(id), userType, userId, csrfToken, expiresAt]).then(() => ({ id, csrfToken }));
  }
  db.prepare(`
    INSERT INTO sessions (session_id_hash,user_type,user_id,csrf_token,expires_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(hashSessionId(id), userType, userId, csrfToken, expiresAt);
  return { id, csrfToken };
}

function sessionFrom(req) {
  const id = req.cookies?.ic_session;
  if (!id) return null;
  let session;
  if (postgresDatabaseMode) {
    return db.query(`
      SELECT user_type,user_id,csrf_token,expires_at
      FROM sessions WHERE session_id_hash=$1 AND expires_at>$2
    `, [hashSessionId(id), new Date().toISOString()]).then(result => {
      const pgSession = result.rows?.[0] || null;
      if (!pgSession) return null;
      return { userType: pgSession.user_type, userId: pgSession.user_id, csrfToken: pgSession.csrf_token };
    });
  }
  session = db.prepare(`
    SELECT user_type,user_id,csrf_token,expires_at
    FROM sessions WHERE session_id_hash=? AND expires_at>?
  `).get(hashSessionId(id), new Date().toISOString());
  if (!session) return null;
  return { userType: session.user_type, userId: session.user_id, csrfToken: session.csrf_token };
}

function setSessionCookie(res, id) {
  res.cookie('ic_session', id, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 8 * 60 * 60 * 1000
  });
}

function destroySession(req, res) {
  const id = req.cookies?.ic_session;
  if (id) {
    if (postgresDatabaseMode) {
      return db.query('DELETE FROM sessions WHERE session_id_hash=$1', [hashSessionId(id)])
        .then(() => res.clearCookie('ic_session', { path: '/' }));
    }
    db.prepare('DELETE FROM sessions WHERE session_id_hash=?').run(hashSessionId(id));
  }
  res.clearCookie('ic_session', { path: '/' });
}

function requireSession(userType) {
  return async (req, res, next) => {
    const session = await sessionFrom(req);
    if (!session || (userType && session.userType !== userType)) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    req.session = session;
    next();
  };
}

async function requireCsrf(req, res, next) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
  const session = await sessionFrom(req);
  if (!session) return res.status(401).json({ error: 'Authentication required' });
  const supplied = req.get('X-CSRF-Token');
  if (!supplied || supplied !== session.csrfToken) return res.status(403).json({ error: 'Invalid CSRF token' });
  req.session = session;
  next();
}

function requireSandboxRoutes(req, res, next) {
  if (!sandboxPaymentsEnabled()) {
    return res.status(403).json({ error: 'Sandbox payment routes are disabled outside the controlled test environment' });
  }
  next();
}

function safeJson(value, fallback = []) {
  try { return JSON.parse(value || '') } catch (_) { return fallback }
}

async function centralOne(sql, values = [], connection = db) {
  if (postgresDatabaseMode) return pgOne(connection, sql, values);
  return connection.prepare(sql).get(...values);
}

async function centralAll(sql, values = [], connection = db) {
  if (postgresDatabaseMode) return pgAll(connection, sql, values);
  return connection.prepare(sql).all(...values);
}

async function centralRun(sql, values = [], connection = db) {
  if (postgresDatabaseMode) {
    const result = await pgRun(connection, sql, values);
    return { changes: result.rowCount || 0, lastInsertRowid: result.rows?.[0]?.id };
  }
  const result = connection.prepare(sql).run(...values);
  return {
    changes: result.changes,
    lastInsertRowid: result.lastInsertRowid
  };
}

async function centralInsertReturning(sql, values = [], connection = db) {
  if (postgresDatabaseMode) return pgInsertReturning(connection, sql, values);
  const result = connection.prepare(sql).run(...values);
  return Number(result.lastInsertRowid);
}

let sqliteTransactionQueue = Promise.resolve();

async function centralTransaction(work) {
  if (postgresDatabaseMode) {
    return pgTransaction(db, connection => work({
      one: (sql, values = []) => centralOne(sql, values, connection),
      all: (sql, values = []) => centralAll(sql, values, connection),
      run: (sql, values = []) => centralRun(sql, values, connection),
      insert: (sql, values = []) => centralInsertReturning(sql, values, connection)
    }));
  }
  const previous = sqliteTransactionQueue;
  let release;
  sqliteTransactionQueue = new Promise(resolve => { release = resolve; });
  await previous;
  let transactionStarted = false;
  try {
    db.exec('BEGIN IMMEDIATE');
    transactionStarted = true;
    const result = await work({
      one: (sql, values = []) => centralOne(sql, values),
      all: (sql, values = []) => centralAll(sql, values),
      run: (sql, values = []) => centralRun(sql, values),
      insert: (sql, values = []) => centralInsertReturning(sql, values)
    });
    db.exec('COMMIT');
    transactionStarted = false;
    return result;
  } catch (error) {
    if(transactionStarted){
      try{db.exec('ROLLBACK');}
      catch(rollbackError){throw new AggregateError([error,rollbackError],'SQLite transaction failed and rollback also failed');}
    }
    throw error;
  } finally {
    release();
  }
}

async function auditAsync(administratorId, action, entityType, entityId, req, details = null, connection = db) {
  const values = [administratorId || null, action, entityType || null, String(entityId ?? ''),
    details ? JSON.stringify(details) : null, req.ip, req.get('user-agent') || null];
  if (postgresDatabaseMode) {
    await connection.query(`
      INSERT INTO audit_logs (administrator_id,action,entity_type,entity_id,details,ip_address,user_agent)
      VALUES ($1,$2,$3,$4,$5,$6,$7)
    `, values);
    return;
  }
  const sql=`INSERT INTO audit_logs (administrator_id,action,entity_type,entity_id,details,ip_address,user_agent)
    VALUES (?, ?, ?, ?, ?, ?, ?)`;
  if(connection===db)connection.prepare(sql).run(...values);
  else await connection.run(sql,values);
}

function audit(administratorId, action, entityType, entityId, req, details = null) {
  if(postgresDatabaseMode)return auditAsync(administratorId,action,entityType,entityId,req,details);
  db.prepare(`
    INSERT INTO audit_logs (administrator_id,action,entity_type,entity_id,details,ip_address,user_agent)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(administratorId||null,action,entityType||null,String(entityId??''),
    details?JSON.stringify(details):null,req.ip,req.get('user-agent')||null);
}

function validIsoDate(value) {
  const date = String(value || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

async function requireSuperAdmin(req, res, next) {
  const admin = await administrator(req);
  if (!admin || admin.role_name !== 'SUPER_ADMIN') {
    return res.status(403).json({ error: 'Only the SUPER_ADMIN role may access owner setup' });
  }
  next();
}

function requirePermission(permission) {
  return async (req, res, next) => {
    let row;
    if (postgresDatabaseMode) {
      const result = await db.query(`
        SELECT r.permissions FROM administrators a JOIN roles r ON r.id=a.role_id WHERE a.id=$1 AND a.is_active=TRUE
      `, [req.session.userId]);
      row = result.rows?.[0] || null;
    } else {
      row = db.prepare(`
        SELECT r.permissions FROM administrators a JOIN roles r ON r.id=a.role_id WHERE a.id=? AND a.is_active=1
      `).get(req.session.userId);
    }
    if (!row) return res.status(403).json({ error: 'Forbidden' });
    const permissions = safeJson(row.permissions, []);
    if (!permissions.includes('*') && !permissions.includes(permission) &&
        !permissions.includes(permission.split(':')[0] + ':*')) {
      return res.status(403).json({ error: 'Insufficient permission' });
    }
    next();
  };
}

function administratorHasPermission(admin, permission) {
  if (!admin) return false;
  const permissions = safeJson(admin.permissions, []);
  const root = permission.split(':')[0];
  return permissions.includes('*') || permissions.includes(permission) ||
    permissions.includes(`${root}:*`);
}

function administrator(req) {
  if (postgresDatabaseMode) {
    return db.query(`
      SELECT a.id,a.full_name,r.name AS role_name,r.permissions
      FROM administrators a JOIN roles r ON r.id=a.role_id
      WHERE a.id=$1 AND a.is_active=TRUE
    `, [req.session.userId]).then(result => result.rows?.[0] || null);
  }
  return db.prepare(`
    SELECT a.id,a.full_name,r.name AS role_name,r.permissions
    FROM administrators a JOIN roles r ON r.id=a.role_id
    WHERE a.id=? AND a.is_active=1
  `).get(req.session.userId);
}

app.use('/api/admin', async (req, res, next) => {
  if (req.method === 'POST' && req.path === '/login') return next();

  requireSession('admin')(req, res, async () => {
    if (!await administrator(req)) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    return requireCsrf(req, res, next);
  });
});

async function financeDepartmentScopeAsync(req) {
  const admin = await administrator(req);
  if (!admin) return false;
  const permissions = safeJson(admin.permissions, []);
  if (['SUPER_ADMIN', 'ADMIN', 'FINANCE_ADMIN'].includes(admin.role_name) ||
      permissions.includes('*') || permissions.includes('finance:all')) return null;
  const employee = await centralOne(`
    SELECT e.department_id
    FROM unified_user_identities i JOIN organization_employees e ON e.identity_id=i.id
    WHERE i.administrator_id=? AND e.employment_status='ACTIVE'
  `,[req.session.userId]);
  return employee?.department_id || false;
}

async function financeCanAccessDepartmentAsync(req, departmentId) {
  const scope = await financeDepartmentScopeAsync(req);
  return scope === null || (scope !== false && Number(scope) === Number(departmentId));
}

async function financeAccountIdAsync(code, transaction = null) {
  const account = transaction
    ? await transaction.one('SELECT id FROM finance_accounts WHERE code=? AND is_active=1',[String(code)])
    : await centralOne('SELECT id FROM finance_accounts WHERE code=? AND is_active=1',[String(code)]);
  return account?.id || null;
}

async function financeAuditAsync(transaction, administratorId, action, entityType, entityId, req, details = null) {
  if (!transaction) return auditAsync(administratorId,action,entityType,entityId,req,details);
  const values = [administratorId || null,action,entityType || null,String(entityId ?? ''),
    details ? JSON.stringify(details) : null,req.ip,req.get('user-agent') || null];
  await transaction.run(`
    INSERT INTO audit_logs (administrator_id,action,entity_type,entity_id,details,ip_address,user_agent)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `,values);
}

async function createPostedJournalAsync({ date, description, currency = 'PKR', sourceType, sourceReference, administratorId, lines }, transaction) {
  const amountTotals=lines.reduce((totals,line)=>{
    totals.debit+=line.debitMinor;
    totals.credit+=line.creditMinor;
    return totals;
  },{debit:0,credit:0});
  if(!Number.isSafeInteger(amountTotals.debit)||!Number.isSafeInteger(amountTotals.credit)||
     amountTotals.debit<=0||amountTotals.debit!==amountTotals.credit){
    throw new Error('A posted finance journal must balance in safe integer minor units');
  }
  const closedPeriod=await transaction.one(`
    SELECT id FROM finance_financial_periods
    WHERE status IN ('CLOSED','LOCKED') AND date(?) BETWEEN date(starts_at) AND date(ends_at)
    LIMIT 1
  `,[date]);
  if(closedPeriod){
    const error=new Error('Financial period is closed or locked');
    error.status=409;
    throw error;
  }
  const period=await transaction.one(`
    SELECT id FROM finance_financial_periods
    WHERE status='OPEN' AND date(?) BETWEEN date(starts_at) AND date(ends_at)
    ORDER BY starts_at DESC LIMIT 1
  `,[date]);
  const timestamp=new Date().toISOString();
  const entryNumber=`IC-JE-${timestamp.slice(0,10).replace(/-/g,'')}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const entryId=await transaction.insert(`
    INSERT INTO finance_journal_entries
      (entry_number,period_id,entry_date,description,currency,source_type,source_reference,status,created_by,posted_by,posted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'POSTED', ?, ?, ?)
  `,[entryNumber,period?.id||null,date,description,currency,sourceType,sourceReference,administratorId,administratorId,timestamp]);
  for(const line of lines){
    await transaction.run(`
      INSERT INTO finance_journal_lines (entry_id,account_id,debit_minor,credit_minor,description)
      VALUES (?, ?, ?, ?, ?)
    `,[entryId,line.accountId,line.debitMinor,line.creditMinor,line.description||null]);
  }
  return {entryId:Number(entryId),entryNumber};
}

async function canManageAllCrm(req) {
  const admin=await administrator(req);
  if(!admin)return false;
  const permissions=safeJson(admin.permissions,[]);
  return admin.role_name==='SUPER_ADMIN'||admin.role_name==='ADMIN'||permissions.includes('*');
}

function requireCrmOrderScope(resolveOrderId) {
  return async (req,res,next)=>{
    if(await canManageAllCrm(req))return next();
    const orderId=Number(await resolveOrderId(req));
    if(!Number.isSafeInteger(orderId)||orderId<=0)return res.status(404).json({error:'CRM record not found'});
    const allowed=await centralOne(`
      SELECT 1 FROM crm_orders o
      WHERE o.id=? AND (
        o.assigned_staff_id=? OR
        EXISTS (SELECT 1 FROM crm_staff_assignments sa WHERE sa.order_id=o.id AND sa.administrator_id=? AND sa.work_status='ASSIGNED') OR
        EXISTS (SELECT 1 FROM crm_projects p JOIN crm_project_tasks t ON t.project_id=p.id WHERE p.order_id=o.id AND t.assigned_to=?)
      )
    `,[orderId,req.session.userId,req.session.userId,req.session.userId]);
    if(!allowed)return res.status(404).json({error:'CRM record not found'});
    next();
  };
}

async function requireCrmAssignmentAuthority(req,res,next) {
  const admin=await administrator(req);
  const permissions=safeJson(admin?.permissions,[]);
  if(admin&&(admin.role_name==='SUPER_ADMIN'||admin.role_name==='ADMIN'||permissions.includes('*')||permissions.includes('crm:assign')))return next();
  return res.status(403).json({error:'Only CRM administrators may assign or reassign staff'});
}

async function canManageAllAcademyCoursesAsync(req) {
  const admin = await administrator(req);
  if (!admin) return false;
  const permissions = safeJson(admin.permissions, []);
  return admin.role_name==='SUPER_ADMIN'||permissions.includes('*')||permissions.includes('academy:*');
}

async function canManageCourseAsync(req, courseId) {
  const admin = await administrator(req);
  if (!admin) return false;
  const permissions = safeJson(admin.permissions, []);
  if (admin.role_name === 'SUPER_ADMIN' || permissions.includes('*') ||
      permissions.includes('academy:*')) return true;
  return Boolean(await centralOne(`
    SELECT 1 FROM academy_instructors ai
    JOIN academy_course_instructors ci ON ci.instructor_id=ai.id
    WHERE ai.administrator_id=? AND ai.is_active=1 AND ci.course_id=?
  `,[req.session.userId,courseId]));
}

async function managedCourseIdsAsync(req) {
  const admin = await administrator(req);
  if (!admin) return [];
  const permissions = safeJson(admin.permissions, []);
  if (admin.role_name === 'SUPER_ADMIN' || permissions.includes('*') ||
      permissions.includes('academy:*')) {
    return (await centralAll('SELECT id FROM academy_courses')).map(row=>row.id);
  }
  return (await centralAll(`
    SELECT ci.course_id AS id FROM academy_course_instructors ci
    JOIN academy_instructors ai ON ai.id=ci.instructor_id
    WHERE ai.administrator_id=? AND ai.is_active=1
  `,[req.session.userId])).map(row=>row.id);
}

async function lessonPrerequisitesMet(enrollmentId, lesson) {
  const module=await academyDb.get('SELECT * FROM academy_modules WHERE id=?',lesson.module_id);
  if(!module)return false;
  for(const moduleId of safeJson(module.prerequisite_module_ids,[])){
    const prerequisite=await academyDb.get('SELECT id,course_id,is_published,is_archived FROM academy_modules WHERE id=?',Number(moduleId));
    if(!prerequisite||prerequisite.course_id!==module.course_id||!prerequisite.is_published||prerequisite.is_archived)return false;
    const totals=(await academyDb.get('SELECT COUNT(*) AS count FROM academy_lessons WHERE module_id=? AND is_published=1 AND is_archived=0',prerequisite.id)).count;
    const completed=(await academyDb.get(`
      SELECT COUNT(*) AS count FROM academy_lesson_progress p
      JOIN academy_lessons l ON l.id=p.lesson_id
      WHERE p.enrollment_id=? AND l.module_id=? AND l.is_published=1 AND l.is_archived=0 AND p.status='COMPLETED'
    `,enrollmentId,prerequisite.id)).count;
    if(totals===0||completed<totals)return false;
  }
  for(const lessonId of safeJson(lesson.prerequisite_lesson_ids,[])){
    const prerequisite=await academyDb.get(`
      SELECT l.id FROM academy_lessons l JOIN academy_modules m ON m.id=l.module_id
      WHERE l.id=? AND l.course_id=? AND m.is_published=1 AND m.is_archived=0
        AND l.is_published=1 AND l.is_archived=0
    `,Number(lessonId),module.course_id);
    if(!prerequisite||!await academyDb.get("SELECT 1 FROM academy_lesson_progress WHERE enrollment_id=? AND lesson_id=? AND status='COMPLETED'",enrollmentId,prerequisite.id))return false;
  }
  return true;
}

async function getExamQuestionSet(exam, repository=academyDb) {
  const questions=await repository.all(`
    SELECT q.id,q.course_id,q.question_type,q.prompt,q.answer_key_json,q.default_marks,
      eq.marks_override,eq.sort_order
    FROM academy_exam_questions eq
    JOIN academy_question_bank_items q ON q.id=eq.question_id
    WHERE eq.exam_id=? AND q.is_active=1
    ORDER BY eq.sort_order,q.id
  `,exam.id);
  const errors=[];
  if(questions.length!==exam.question_count)errors.push('The linked question count does not match the examination configuration');
  if(questions.some(question=>question.course_id!==exam.course_id))errors.push('A linked question belongs to another course');
  const marks=questions.reduce((sum,question)=>sum+Number(question.marks_override??question.default_marks),0);
  if(Math.abs(marks-Number(exam.total_marks))>0.001)errors.push('Question marks do not match the examination total');
  const configured=[];
  for(const question of questions){
    if(['MULTIPLE_CHOICE','TRUE_FALSE'].includes(question.question_type)){
      const options=await repository.all('SELECT id,option_text,is_correct FROM academy_question_options WHERE question_id=? ORDER BY sort_order,id',question.id);
      if(options.length<2||options.filter(option=>option.is_correct===1).length!==1){
        errors.push(`Question ${question.id} needs answer options and exactly one correct answer`);
      }
    }else if(question.question_type==='FILL_BLANK'){
      let answers;
      try{answers=JSON.parse(question.answer_key_json||'null');}catch(_){answers=null;}
      if(!(typeof answers==='string'&&answers.trim())&&!(Array.isArray(answers)&&answers.some(answer=>String(answer).trim()))){
        errors.push(`Question ${question.id} needs at least one configured answer`);
      }
    }
    configured.push({
      ...question,
      marks:Number(question.marks_override??question.default_marks),
      options:await repository.all('SELECT id,option_text FROM academy_question_options WHERE question_id=? ORDER BY sort_order,id',question.id)
    });
  }
  return {errors,questions:configured};
}

function hasExamAnswer(rawAnswer) {
  if(rawAnswer===undefined||rawAnswer===null)return false;
  let answer;
  try{answer=JSON.parse(rawAnswer);}catch(_){answer=rawAnswer;}
  if(typeof answer==='string')return answer.trim().length>0;
  if(Array.isArray(answer))return answer.length>0;
  if(answer&&typeof answer==='object')return Object.keys(answer).length>0;
  return answer!==null&&answer!==undefined;
}

async function examEligibility(enrollment, exam) {
  const reasons=[];
  const lessons=await academyDb.get(`
    SELECT COUNT(*) AS total,
      SUM(CASE WHEN p.status='COMPLETED' THEN 1 ELSE 0 END) AS completed
    FROM academy_lessons l
    JOIN academy_modules m ON m.id=l.module_id
    LEFT JOIN academy_lesson_progress p ON p.lesson_id=l.id AND p.enrollment_id=?
    WHERE m.course_id=? AND m.is_published=1 AND m.is_archived=0
      AND l.is_published=1 AND l.is_archived=0
  `,enrollment.id,exam.course_id);
  if(!lessons.total||lessons.completed<lessons.total)reasons.push('Complete all published course lessons before starting the examination');
  const assigned=safeJson(exam.assigned_student_ids,[]);
  if(Array.isArray(assigned)&&assigned.length){
    const recipient=await academyDb.get('SELECT id,recipient_id FROM recipients WHERE id=?',enrollment.recipient_id);
    if(!recipient||!assigned.some(id=>Number(id)===recipient.id||String(id)===recipient.recipient_id)){
      reasons.push('This examination is not assigned to your account');
    }
  }
  return {eligible:reasons.length===0,reasons};
}

async function unifiedIdentity(req) {
  if (!req.session) return null;
  if (req.session.userType === 'recipient') {
    return centralOne('SELECT * FROM unified_user_identities WHERE recipient_id=?',[req.session.userId]);
  }
  if (req.session.userType === 'admin') {
    return centralOne('SELECT * FROM unified_user_identities WHERE administrator_id=?',[req.session.userId]);
  }
  return null;
}

async function ensurePasswordResetIdentity(accountType, accountId) {
  const existing = await centralOne(accountType === 'recipient'
    ? 'SELECT * FROM unified_user_identities WHERE recipient_id=?'
    : 'SELECT * FROM unified_user_identities WHERE administrator_id=?',[accountId]);
  if (existing) return existing;
  const account = await centralOne(accountType === 'recipient'
    ? 'SELECT id,recipient_id,full_name,email FROM recipients WHERE id=?'
    : 'SELECT id,full_name,email FROM administrators WHERE id=?',[accountId]);
  if (!account) return null;
  const prefix = String(account.email || 'user').split('@')[0].replace(/[^a-z0-9_-]/gi,'-').toLowerCase();
  let username = `${prefix}-${accountType}-${account.id}`;
  let counter = 1;
  while (await centralOne('SELECT id FROM unified_user_identities WHERE username=?',[username])) username = `${prefix}-${accountType}-${account.id}-${counter++}`;
  const normalizedEmail = String(account.email || '').trim().toLowerCase();
  if (normalizedEmail && await centralOne('SELECT id FROM unified_user_identities WHERE normalized_email=?',[normalizedEmail])) return null;
  const identityId=await centralInsertReturning(accountType === 'recipient'
    ? `INSERT INTO unified_user_identities (username,normalized_email,recipient_id,full_name,profile_visibility,account_status,email_verified)
       VALUES (?, ?, ?, ?, 'PRIVATE', 'ACTIVE', 0)`
    : `INSERT INTO unified_user_identities (username,normalized_email,administrator_id,full_name,profile_visibility,account_status,email_verified)
       VALUES (?, ?, ?, ?, 'PRIVATE', 'ACTIVE', 0)`,
  [username,normalizedEmail||null,account.id,account.full_name]);
  return centralOne('SELECT * FROM unified_user_identities WHERE id=?',[identityId]);
}

async function notifyUnifiedRecipient(recipientId, category, title, message, relevantUrl=null) {
  const identity=await centralOne('SELECT id FROM unified_user_identities WHERE recipient_id=?',[recipientId]);
  if(!identity)return;
  await notifyUnifiedOnce(identity.id,category,title,message,relevantUrl);
}

async function notifyUnifiedOnce(identityId,category,title,message,relevantUrl=null) {
  if(!identityId)return;
  const duplicate=await centralOne(`
    SELECT id FROM unified_notifications
    WHERE identity_id=? AND category=? AND title=? AND message=? AND created_at>=?
    ORDER BY created_at DESC LIMIT 1
  `,[identityId,category,title,message,new Date(Date.now()-10*60*1000).toISOString()]);
  if(duplicate)return;
  await centralRun('INSERT INTO unified_notifications (identity_id,category,title,message,relevant_url) VALUES (?, ?, ?, ?, ?)',
    [identityId,category,title,message,relevantUrl]);
}

async function notifyUnifiedAdministrator(administratorId,category,title,message,relevantUrl=null) {
  const identity=await centralOne('SELECT id FROM unified_user_identities WHERE administrator_id=?',[administratorId])||
    await ensurePasswordResetIdentity('admin',administratorId);
  if(!identity)return;
  await centralRun('INSERT INTO unified_notifications (identity_id,category,title,message,relevant_url) VALUES (?, ?, ?, ?, ?)',
    [identity.id,category,title,message,relevantUrl]);
}

function crmDeliveryHistory(deliveryId) {
  return centralAll(`
    SELECT h.previous_status,h.new_status,h.comment,h.created_at,
      CASE WHEN h.actor_administrator_id IS NOT NULL THEN 'Staff'
        WHEN h.actor_recipient_id IS NOT NULL THEN 'Customer' ELSE 'System' END AS actor_type,
      COALESCE(a.full_name,r.full_name,'System') AS actor_name
    FROM crm_project_delivery_history h
    LEFT JOIN administrators a ON a.id=h.actor_administrator_id
    LEFT JOIN recipients r ON r.id=h.actor_recipient_id
    WHERE h.delivery_id=? ORDER BY h.created_at,h.id
  `,[deliveryId]);
}

function safeDownloadFilename(filename, fallback='download') {
  const basename=path.basename(String(filename||fallback).replace(/[\\/]+/g,'-'));
  return basename.replace(/[^A-Za-z0-9._-]/g,'_').replace(/^\.+/, '') || fallback;
}

const crmPrivateFileExtensions=['.pdf','.doc','.docx','.png','.jpg','.jpeg','.zip'];

async function readCrmPrivateFile(storageKey) {
  if(!storage.validStorageKey(storageKey,crmPrivateFileExtensions))return null;
  if(!documentStorageProvider){
    const error=new Error('Durable private CRM storage is not configured');
    error.status=503;
    throw error;
  }
  const content=await documentStorageProvider.get({category:'crm-uploads',storageKey});
  if(content)return content;
  if(databaseMode==='sqlite'){
    const legacyPath=storage.existingStoredPath('crm-uploads',storageKey,crmPrivateFileExtensions);
    if(legacyPath)return fs.promises.readFile(legacyPath);
  }
  return null;
}

async function removeCrmPrivateFile(storageKey) {
  if(!storage.validStorageKey(storageKey,crmPrivateFileExtensions))return;
  if(!documentStorageProvider){
    const error=new Error('Durable private CRM storage is not configured');
    error.status=503;
    throw error;
  }
  if(await documentStorageProvider.exists({category:'crm-uploads',storageKey})){
    await documentStorageProvider.remove({category:'crm-uploads',storageKey});
    return;
  }
  if(databaseMode==='sqlite'){
    const legacyPath=storage.existingStoredPath('crm-uploads',storageKey,crmPrivateFileExtensions);
    if(legacyPath)await fs.promises.unlink(legacyPath);
  }
}

function validCrmFileSignature(extension, buffer) {
  if (extension === '.pdf') return buffer.subarray(0,5).toString() === '%PDF-';
  if (extension === '.png') return buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if (extension === '.jpg' || extension === '.jpeg') return buffer.subarray(0,3).equals(Buffer.from([255,216,255]));
  if (extension === '.doc') return buffer.subarray(0,8).equals(Buffer.from([0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1]));
  if (extension === '.docx' || extension === '.zip') {
    return buffer.subarray(0,4).equals(Buffer.from([0x50,0x4b,0x03,0x04])) ||
      buffer.subarray(0,4).equals(Buffer.from([0x50,0x4b,0x05,0x06]));
  }
  return false;
}

const memoryUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024, files: 10 },
  fileFilter(req, file, cb) {
    const allowed = ['.pdf', '.doc', '.docx', '.png', '.jpg', '.jpeg', '.zip', '.txt', '.csv', '.xlsx', '.webp', '.svg'];
    if(!allowed.includes(path.extname(file.originalname).toLowerCase())){
      const error=new Error('Unsupported upload file extension');
      error.status=400;
      return cb(error);
    }
    cb(null,true);
  }
});

const financeEvidenceMimeTypes = {
  '.pdf':'application/pdf',
  '.png':'image/png',
  '.jpg':'image/jpeg',
  '.jpeg':'image/jpeg'
};
const financeRefundUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
  fileFilter(req, file, callback) {
    const extension=path.extname(file.originalname).toLowerCase();
    if(financeEvidenceMimeTypes[extension]!==file.mimetype){
      const error=new Error('Refund evidence must be a PDF, PNG, or JPEG file with a matching MIME type');
      error.status=400;
      return callback(error);
    }
    callback(null,true);
  }
});

function prepareFinanceRefundEvidence(file) {
  if(!file)return null;
  const extension=path.extname(file.originalname).toLowerCase();
  if(!financeEvidenceMimeTypes[extension]||file.mimetype!==financeEvidenceMimeTypes[extension]||
    file.size<=0||file.size>10*1024*1024||!validCrmFileSignature(extension,file.buffer))return null;
  const storageKey=`${crypto.randomBytes(24).toString('hex')}${extension}`;
  return {
    storageKey,
    extension,
    originalFilename:safeDownloadFilename(file.originalname,'evidence'),
    mimeType:file.mimetype,
    byteSize:file.size,
    sha256:crypto.createHash('sha256').update(file.buffer).digest('hex'),
    buffer:file.buffer
  };
}

async function downloadFinanceRefundEvidence(evidence,res) {
  if(!/^[a-f0-9]{48}\.(?:pdf|png|jpe?g)$/i.test(String(evidence.storage_key||'')))return res.status(404).json({error:'Refund evidence file not found'});
  if(!documentStorageProvider)return res.status(503).json({error:'Private refund evidence storage is not configured'});
  const buffer=await documentStorageProvider.get({category:'finance-refund-evidence',storageKey:evidence.storage_key});
  if(!buffer)return res.status(404).json({error:'Refund evidence file not found'});
  res.setHeader('Cache-Control','private, no-store');
  res.setHeader('Content-Type','application/octet-stream');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Content-Disposition',`attachment; filename="${safeDownloadFilename(evidence.original_filename,'evidence')}"`);
  return res.send(buffer);
}

app.use((req, res, next) => {
  let pathname;
  try {
    pathname = decodeURIComponent(String(req.path || '/')).toLowerCase();
  } catch (_) {
    return res.status(400).json({ error: 'Invalid request path' });
  }
  const forbidden = [
    '/.env', '/.git', '/data', '/backups', '/private-documents', '/certificates',
    '/uploads', '/node_modules', '/docs', '/reports', '/registration',
    '/database_schema.sql'
  ];
  if (pathname.startsWith('/.env.') || forbidden.some(prefix => pathname === prefix || pathname.startsWith(`${prefix}/`))) {
    return res.status(404).sendFile(path.join(projectRoot, 'public', '404.html'));
  }
  next();
});

app.use('/assets', express.static(path.join(__dirname, '..', 'public', 'assets'), { index: false }));
app.use('/logo', express.static(path.join(projectRoot, 'logo'), { index: false }));
app.use('/INFINITY-CREATORS', express.static(path.join(projectRoot, 'INFINITY-CREATORS')));
app.use(express.static(path.join(__dirname, '..', 'public')));

app.get('/sw.js', (req, res) => {
  res.type('application/javascript').sendFile(path.join(projectRoot, 'sw.js'));
});
app.get('/manifest.webmanifest', (req, res) => {
  res.type('application/manifest+json').sendFile(path.join(projectRoot, 'manifest.webmanifest'));
});

registerSupportRoutes(app, {
  db,
  databaseMode,
  projectRoot,
  uploadStorage: storage,
  requireSession,
  requireCsrf,
  requirePermission,
  unifiedIdentity,
  ensurePasswordResetIdentity,
  safeDownloadFilename,
  validFileSignature: validCrmFileSignature,
  audit,
  safeJson
});
registerCreativeRoutes(app, {
  db,
  databaseMode,
  projectRoot,
  uploadStorage: storage,
  requireSession,
  requireCsrf,
  requirePermission,
  requireCrmOrderScope,
  memoryUpload,
  unifiedIdentity,
  audit,
  notifyUnifiedRecipient,
  validCrmFileSignature,
  safeDownloadFilename,
  safeJson,
  canManageAllCrm
});
registerAIRoutes(app, {
  db,
  databaseMode,
  projectRoot,
  requireSession,
  requireCsrf,
  requirePermission,
  sessionFrom,
  unifiedIdentity,
  audit
});
const analyticsJobs = registerAnalyticsRoutes(app, {
  db,
  databaseMode,
  requireSession,
  requirePermission,
  requireCsrf
});
registerCustomerRoutes(app, {
  db,
  databaseMode,
  requireSession,
  requireCsrf,
  uploadStorage: storage,
  validFileSignature: validCrmFileSignature,
  safeDownloadFilename,
  audit
});
registerReferralLoyaltyRoutes(app, {
  db,
  databaseMode,
  requireSession,
  requireCsrf,
  requirePermission,
  unifiedIdentity,
  audit
});
registerAppointmentRoutes(app, {
  db,
  databaseMode,
  requireSession,
  requireCsrf,
  requirePermission
});

function sendPage(relativePath) {
  const filePath = path.join(projectRoot, relativePath);
  return (req, res, next) => fs.readFile(filePath, 'utf8', (error, html) => {
    if (error) return next(error);
    if (!html.includes('/assets/js/ai-assistant.js')) {
      html = html.replace('</head>', '  <link rel="stylesheet" href="/assets/css/ai-assistant.css">\n</head>');
      html = html.replace('</body>', '  <script src="/assets/js/ai-assistant.js" defer></script>\n</body>');
    }
    return res.type('html').send(html);
  });
}

app.get('/admin', sendPage('public/admin.html'));
app.get('/account', sendPage('public/account.html'));
app.get('/verify', sendPage('public/verify.html'));
app.get('/verify/:identifier', sendPage('public/verify.html'));
app.get('/login', sendPage('INFINITY-CREATORS/account/login.html'));
app.get('/register', sendPage('INFINITY-CREATORS/account/register.html'));
app.get('/forgot-password', sendPage('public/forgot-password.html'));
app.get('/reset-password', sendPage('public/reset-password.html'));
app.get('/profile', sendPage('public/profile.html'));
app.get('/members', sendPage('public/members-directory.html'));
app.get('/profiles', sendPage('public/profiles.html'));
app.get('/profiles/:username', sendPage('public/profiles.html'));
app.get('/admin/profiles', sendPage('public/admin-profiles.html'));
app.get('/referrals', sendPage('public/referrals.html'));
app.get('/admin/referrals', sendPage('public/admin-referrals.html'));
app.get('/offers', sendPage('public/offers.html'));
app.get('/admin/promotions', sendPage('public/admin-promotions.html'));
app.get('/appointments', sendPage('public/appointments.html'));
app.get('/admin/appointments', sendPage('public/admin-appointments.html'));
app.get('/workspace', sendPage('public/workspace.html'));
app.get('/workspace/projects/:id', sendPage('public/workspace.html'));
app.get('/help', sendPage('public/help.html'));
app.get('/support', sendPage('public/support.html'));
app.get('/my-wallet', sendPage('public/my-wallet.html'));
app.get('/documents', sendPage('public/documents.html'));
app.get('/ai-assistant', sendPage('public/ai-assistant.html'));
app.get('/services', sendPage('public/services.html'));
app.get('/service-order', sendPage('public/crm-new-order.html'));
app.get('/portfolio', sendPage('public/creative-portfolio.html'));
app.get('/dashboard', sendPage('public/unified-dashboard.html'));
app.get(['/notifications','/my-orders','/orders/:id','/my-projects','/projects/:id','/messages'], sendPage('public/customer-experience.html'));
app.get('/academy/learn/:courseSlug', sendPage('public/academy-learn.html'));
app.get('/academy/assignments/:assignmentId', sendPage('public/academy-assignment.html'));
app.get('/academy/exams/:examId', sendPage('public/academy-exam.html'));

async function profileCanView(req, identity) {
  if (!identity || identity.account_status !== 'ACTIVE') return false;
  if (req.session?.userType === 'admin') {
    const admin = await administrator(req);
    if (admin) {
      const permissions = safeJson(admin.permissions, []);
      if (admin.role_name === 'SUPER_ADMIN' || admin.role_name === 'ADMIN' ||
          permissions.includes('*') || permissions.includes('profile.view.private')) return true;
    }
  }
  if (identity.profile_approval_status !== 'APPROVED') {
    const own = (await unifiedIdentity(req))?.id === identity.id;
    if (!own) return false;
  }
  if (identity.profile_visibility === 'PUBLIC') return true;
  if (identity.profile_visibility === 'MEMBERS' && req.session) return true;
  if ((await unifiedIdentity(req))?.id === identity.id) return true;
  if (req.session?.userType === 'admin') {
    const admin = await administrator(req);
    if (!admin) return false;
    const permissions = safeJson(admin.permissions, []);
    return admin.role_name === 'SUPER_ADMIN' || admin.role_name === 'ADMIN' ||
      permissions.includes('*') || permissions.includes('profile.view.private');
  }
  return false;
}

app.get('/api/profiles', async (req, res) => {
  req.session = await sessionFrom(req) || undefined;
  const search = `%${String(req.query.search || '').trim()}%`;
  let identities;
  if (postgresDatabaseMode) {
    const result = await db.query(`
      SELECT id,username,full_name,biography,profile_photo_path,public_profile_url,
        profile_visibility,profile_completion_percent,verified_member,created_at
      FROM unified_user_identities
      WHERE account_status='ACTIVE'
        AND profile_approval_status='APPROVED'
        AND (profile_visibility='PUBLIC' OR ($1=1 AND profile_visibility='MEMBERS'))
        AND (full_name LIKE $2 OR username LIKE $3 OR biography LIKE $4)
      ORDER BY verified_member DESC, full_name
    `, [req.session ? 1 : 0, search, search, search]);
    identities = result.rows || [];
  } else {
    identities = db.prepare(`
      SELECT id,username,full_name,biography,profile_photo_path,public_profile_url,
        profile_visibility,profile_completion_percent,verified_member,created_at
      FROM unified_user_identities
      WHERE account_status='ACTIVE'
        AND profile_approval_status='APPROVED'
        AND (profile_visibility='PUBLIC' OR (?=1 AND profile_visibility='MEMBERS'))
        AND (full_name LIKE ? OR username LIKE ? OR biography LIKE ?)
      ORDER BY verified_member DESC, full_name COLLATE NOCASE
    `).all(req.session ? 1 : 0, search, search, search);
  }
  const visibility=await Promise.all(identities.map(identity=>profileCanView(req,identity)));
  res.json({ profiles: identities.filter((identity,index)=>visibility[index]) });
});

app.get('/api/profiles/:username', async (req, res) => {
  req.session = await sessionFrom(req) || undefined;
  let identity;
  if (postgresDatabaseMode) {
    const result = await db.query(
      'SELECT * FROM unified_user_identities WHERE LOWER(username)=LOWER($1)',
      [req.params.username]
    );
    identity = result.rows?.[0] || null;
  } else {
    identity = db.prepare(`
      SELECT * FROM unified_user_identities
      WHERE username=? COLLATE NOCASE
    `).get(req.params.username);
  }
  if (!identity || !await profileCanView(req, identity)) return res.status(404).json({ error: 'Profile not found' });
  let employee = null;
  if (identity.administrator_id) {
    if (postgresDatabaseMode) {
      const employeeResult = await db.query(`
        SELECT e.*,d.name AS department_name,p.title AS position_title
        FROM organization_employees e
        LEFT JOIN unified_departments d ON d.id=e.department_id
        LEFT JOIN organization_positions p ON p.id=e.position_id
        WHERE e.identity_id=$1 AND e.employment_status='ACTIVE'
      `, [identity.id]);
      employee = employeeResult.rows?.[0] || null;
    } else {
      employee = db.prepare(`
        SELECT e.*,d.name AS department_name,p.title AS position_title
        FROM organization_employees e
        LEFT JOIN unified_departments d ON d.id=e.department_id
        LEFT JOIN organization_positions p ON p.id=e.position_id
        WHERE e.identity_id=? AND e.employment_status='ACTIVE'
      `).get(identity.id);
    }
  }
  res.json({
    profile: {
      id: identity.id, username: identity.username, fullName: identity.full_name,
      phone: await profileCanView(req, identity) && (await unifiedIdentity(req))?.id === identity.id ? identity.phone : null,
      country: identity.country, city: identity.city, biography: identity.biography,
      profilePhotoPath: identity.profile_photo_path, publicProfileUrl: identity.public_profile_url,
      profileVisibility: identity.profile_visibility, profileCompletionPercent: identity.profile_completion_percent,
      verifiedMember: identity.verified_member, createdAt: identity.created_at,
      approvalStatus: identity.profile_approval_status,
      employee: employee ? {
        employeeId: employee.employee_id, department: employee.department_name,
        position: employee.position_title, skills: safeJson(employee.skills, []),
        qualifications: safeJson(employee.qualifications, []), responsibilities: employee.responsibilities,
        joiningDate: employee.joining_date
      } : null
    }
  });
});

app.get('/api/admin/profiles', requireSession('admin'), requirePermission('profile.view.private'), async (req, res) => {
  let profiles;
  if (postgresDatabaseMode) {
    const result = await db.query(`
      SELECT u.*,e.employee_id,d.name AS department_name,p.title AS position_title
      FROM unified_user_identities u
      LEFT JOIN organization_employees e ON e.identity_id=u.id
      LEFT JOIN unified_departments d ON d.id=e.department_id
      LEFT JOIN organization_positions p ON p.id=e.position_id
      ORDER BY u.full_name
    `);
    profiles = result.rows || [];
  } else {
    profiles = db.prepare(`
      SELECT u.*,e.employee_id,d.name AS department_name,p.title AS position_title
      FROM unified_user_identities u
      LEFT JOIN organization_employees e ON e.identity_id=u.id
      LEFT JOIN unified_departments d ON d.id=e.department_id
      LEFT JOIN organization_positions p ON p.id=e.position_id
      ORDER BY u.full_name COLLATE NOCASE
    `).all();
  }
  res.json({ profiles });
});

app.patch('/api/admin/profiles/:id', requireSession('admin'), requirePermission('profile.manage'), requireCsrf, async (req, res) => {
  let identity;
  if (postgresDatabaseMode) {
    const identityResult = await db.query('SELECT * FROM unified_user_identities WHERE id=$1', [req.params.id]);
    identity = identityResult.rows?.[0] || null;
  } else {
    identity = db.prepare('SELECT * FROM unified_user_identities WHERE id=?').get(req.params.id);
  }
  if (!identity) return res.status(404).json({ error: 'Profile not found' });
  const approvalStatus = req.body.approvalStatus === undefined ? identity.profile_approval_status : String(req.body.approvalStatus).toUpperCase();
  if (!['PENDING','APPROVED','REJECTED'].includes(approvalStatus)) return res.status(400).json({ error: 'Invalid approval status' });
  const visibility = req.body.profileVisibility === undefined ? identity.profile_visibility : String(req.body.profileVisibility).toUpperCase();
  if (!['PRIVATE','MEMBERS','PUBLIC'].includes(visibility)) return res.status(400).json({ error: 'Invalid profile visibility' });
  const now = new Date().toISOString();
  const updateValues = [
    approvalStatus, visibility,
    approvalStatus === 'APPROVED' ? now : null,
    approvalStatus === 'APPROVED' ? req.session.userId : null,
    approvalStatus === 'APPROVED' && visibility === 'PUBLIC' ? (identity.profile_published_at || now) : null,
    now, identity.id
  ];
  if (postgresDatabaseMode) {
    await db.query(`
      UPDATE unified_user_identities
      SET profile_approval_status=$1,profile_visibility=$2,
          profile_approved_at=$3,profile_approved_by_administrator_id=$4,
          profile_published_at=$5,
          updated_at=$6 WHERE id=$7
    `, updateValues);
  } else {
    db.prepare(`
      UPDATE unified_user_identities
      SET profile_approval_status=?,profile_visibility=?,
          profile_approved_at=?,profile_approved_by_administrator_id=?,
          profile_published_at=?,
          updated_at=? WHERE id=?
    `).run(...updateValues);
  }
  await auditAsync(req.session.userId,'profile.approval.update','PROFILE',identity.id,req,{approvalStatus,visibility});
  res.json({ ok: true, approvalStatus, profileVisibility: visibility });
});

async function workspaceProject(req, id) {
  let project;
  if(postgresDatabaseMode){
    project=(await db.query(`
      SELECT p.*,o.recipient_id,o.assigned_staff_id,o.order_number,r.full_name AS customer_name
      FROM crm_projects p
      JOIN crm_orders o ON o.id=p.order_id
      JOIN recipients r ON r.id=o.recipient_id
      WHERE p.id=$1 OR LOWER(p.project_number)=LOWER($2)
    `,[Number.isSafeInteger(Number(id))?Number(id):-1,id])).rows?.[0]||null;
  } else {
    project=db.prepare(`
      SELECT p.*,o.recipient_id,o.assigned_staff_id,o.order_number,r.full_name AS customer_name
      FROM crm_projects p
      JOIN crm_orders o ON o.id=p.order_id
      JOIN recipients r ON r.id=o.recipient_id
      WHERE p.id=? OR p.project_number=? COLLATE NOCASE
    `).get(id,id);
  }
  if (!project) return null;
  if (req.session?.userType === 'recipient') {
    if (project.recipient_id !== req.session.userId) return null;
  } else if (req.session?.userType === 'admin') {
    if (!await canManageAllCrm(req)) {
      let allowed;
      if(postgresDatabaseMode){
        allowed=(await db.query(`
          SELECT 1 FROM crm_orders o
          WHERE o.id=$1 AND (
            o.assigned_staff_id=$2 OR
            EXISTS (SELECT 1 FROM crm_staff_assignments sa WHERE sa.order_id=o.id AND sa.administrator_id=$3 AND sa.work_status='ASSIGNED') OR
            EXISTS (SELECT 1 FROM crm_project_tasks t WHERE t.project_id=$4 AND t.assigned_to=$5)
          )
        `,[project.order_id,req.session.userId,req.session.userId,project.id,req.session.userId])).rows?.[0]||null;
      } else {
        allowed=db.prepare(`
          SELECT 1 FROM crm_orders o
          WHERE o.id=? AND (
            o.assigned_staff_id=? OR
            EXISTS (SELECT 1 FROM crm_staff_assignments sa WHERE sa.order_id=o.id AND sa.administrator_id=? AND sa.work_status='ASSIGNED') OR
            EXISTS (SELECT 1 FROM crm_project_tasks t WHERE t.project_id=? AND t.assigned_to=?)
          )
        `).get(project.order_id, req.session.userId, req.session.userId, project.id, req.session.userId);
      }
      if (!allowed) return null;
    }
  } else {
    return null;
  }
  return project;
}

app.get('/api/workspace/projects', requireSession(), async (req, res) => {
  let projects = [];
  if (req.session.userType === 'recipient') {
    if(postgresDatabaseMode){
      projects=(await db.query(`
        SELECT p.*,o.order_number,r.full_name AS customer_name
        FROM crm_projects p JOIN crm_orders o ON o.id=p.order_id JOIN recipients r ON r.id=o.recipient_id
        WHERE o.recipient_id=$1 ORDER BY p.updated_at DESC
      `,[req.session.userId])).rows||[];
    } else {
      projects=db.prepare(`
        SELECT p.*,o.order_number,r.full_name AS customer_name
        FROM crm_projects p JOIN crm_orders o ON o.id=p.order_id JOIN recipients r ON r.id=o.recipient_id
        WHERE o.recipient_id=? ORDER BY p.updated_at DESC
      `).all(req.session.userId);
    }
  } else if (req.session.userType === 'admin') {
    const all = await canManageAllCrm(req);
    if(postgresDatabaseMode){
      projects=(await db.query(`
        SELECT p.*,o.order_number,r.full_name AS customer_name
        FROM crm_projects p JOIN crm_orders o ON o.id=p.order_id JOIN recipients r ON r.id=o.recipient_id
        WHERE $1=1 OR o.assigned_staff_id=$2 OR
          EXISTS (SELECT 1 FROM crm_staff_assignments sa WHERE sa.order_id=o.id AND sa.administrator_id=$3 AND sa.work_status='ASSIGNED') OR
          EXISTS (SELECT 1 FROM crm_project_tasks t WHERE t.project_id=p.id AND t.assigned_to=$4)
        ORDER BY p.updated_at DESC
      `,[all?1:0,req.session.userId,req.session.userId,req.session.userId])).rows||[];
    } else {
      projects=db.prepare(`
        SELECT p.*,o.order_number,r.full_name AS customer_name
        FROM crm_projects p JOIN crm_orders o ON o.id=p.order_id JOIN recipients r ON r.id=o.recipient_id
        WHERE ?=1 OR o.assigned_staff_id=? OR
          EXISTS (SELECT 1 FROM crm_staff_assignments sa WHERE sa.order_id=o.id AND sa.administrator_id=? AND sa.work_status='ASSIGNED') OR
          EXISTS (SELECT 1 FROM crm_project_tasks t WHERE t.project_id=p.id AND t.assigned_to=?)
        ORDER BY p.updated_at DESC
      `).all(all?1:0,req.session.userId,req.session.userId,req.session.userId);
    }
  }
  res.json({ projects });
});

app.get('/api/workspace/projects/:id', requireSession(), async (req, res) => {
  const project = await workspaceProject(req, req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found' });
  let milestones;
  let taskRows;
  if(postgresDatabaseMode){
    milestones=(await db.query('SELECT * FROM crm_project_milestones WHERE project_id=$1 ORDER BY sort_order',[project.id])).rows||[];
    taskRows=(await db.query(`
      SELECT t.*,a.full_name AS assigned_name,
        (SELECT COUNT(*) FROM crm_project_subtasks s WHERE s.task_id=t.id) AS subtask_count,
        (SELECT COUNT(*) FROM crm_project_subtasks s WHERE s.task_id=t.id AND s.status='DONE') AS completed_subtask_count
      FROM crm_project_tasks t LEFT JOIN administrators a ON a.id=t.assigned_to
      WHERE t.project_id=$1 ORDER BY t.sort_order,t.id
    `,[project.id])).rows||[];
  } else {
    milestones=db.prepare('SELECT * FROM crm_project_milestones WHERE project_id=? ORDER BY sort_order').all(project.id);
    taskRows=db.prepare(`
      SELECT t.*,a.full_name AS assigned_name,
        (SELECT COUNT(*) FROM crm_project_subtasks s WHERE s.task_id=t.id) AS subtask_count,
        (SELECT COUNT(*) FROM crm_project_subtasks s WHERE s.task_id=t.id AND s.status='DONE') AS completed_subtask_count
      FROM crm_project_tasks t LEFT JOIN administrators a ON a.id=t.assigned_to
      WHERE t.project_id=? ORDER BY t.sort_order,t.id
    `).all(project.id);
  }
  for (const task of taskRows) {
    if(postgresDatabaseMode){
      task.subtasks=(await db.query('SELECT * FROM crm_project_subtasks WHERE task_id=$1 ORDER BY sort_order,id',[task.id])).rows||[];
    } else {
      task.subtasks=db.prepare('SELECT * FROM crm_project_subtasks WHERE task_id=? ORDER BY sort_order,id').all(task.id);
    }
  }
  let updates;
  let comments=[];
  let history;
  if(postgresDatabaseMode){
    updates=(await db.query(`
      SELECT * FROM crm_project_updates
      WHERE project_id=$1 AND ($2='INTERNAL_ALLOWED' OR visibility='CUSTOMER')
      ORDER BY created_at DESC
    `,[project.id,req.session.userType==='admin'?'INTERNAL_ALLOWED':'CUSTOMER_ONLY'])).rows||[];
    const conversation=(await db.query('SELECT id FROM crm_conversations WHERE order_id=$1 LIMIT 1',[project.order_id])).rows?.[0]||null;
    comments=conversation?(await db.query(`
      SELECT m.*,CASE m.sender_type WHEN 'CUSTOMER' THEN r.full_name ELSE a.full_name END AS author_name
      FROM crm_messages m
      LEFT JOIN recipients r ON r.id=m.sender_id AND m.sender_type='CUSTOMER'
      LEFT JOIN administrators a ON a.id=m.sender_id AND m.sender_type='STAFF'
      WHERE m.conversation_id=$1 ORDER BY m.created_at
    `,[conversation.id])).rows||[]:[];
    history=(await db.query('SELECT * FROM crm_project_status_history WHERE project_id=$1 ORDER BY created_at',[project.id])).rows||[];
  } else {
    updates=db.prepare(`
      SELECT * FROM crm_project_updates
      WHERE project_id=? AND (?='INTERNAL_ALLOWED' OR visibility='CUSTOMER')
      ORDER BY created_at DESC
    `).all(project.id,req.session.userType==='admin'?'INTERNAL_ALLOWED':'CUSTOMER_ONLY');
    const conversation=db.prepare('SELECT id FROM crm_conversations WHERE order_id=? LIMIT 1').get(project.order_id);
    comments=conversation?db.prepare(`
      SELECT m.*,CASE m.sender_type WHEN 'CUSTOMER' THEN r.full_name ELSE a.full_name END AS author_name
      FROM crm_messages m
      LEFT JOIN recipients r ON r.id=m.sender_id AND m.sender_type='CUSTOMER'
      LEFT JOIN administrators a ON a.id=m.sender_id AND m.sender_type='STAFF'
      WHERE m.conversation_id=? ORDER BY m.created_at
    `).all(conversation.id):[];
    history=db.prepare('SELECT * FROM crm_project_status_history WHERE project_id=? ORDER BY created_at').all(project.id);
  }
  res.json({project,milestones,tasks:taskRows,updates,comments,history});
});

app.post('/api/workspace/projects/:id/subtasks', requireSession('admin'), requirePermission('crm:manage'), requireCrmOrderScope(async req=>(await centralOne('SELECT order_id FROM crm_projects WHERE id=?',[req.params.id]))?.order_id), requireCsrf, async (req, res) => {
  const project = await workspaceProject(req, req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found' });
  const taskId = Number(req.body.taskId);
  const title = String(req.body.title || '').trim();
  const task=await centralOne('SELECT id FROM crm_project_tasks WHERE id=? AND project_id=?',[taskId,project.id]);
  if(!taskId||!title||!task)return res.status(400).json({error:'Valid task and title are required'});
  const values=[taskId,title,String(req.body.description||''),req.body.assignedTo?Number(req.body.assignedTo):null,
    req.body.dueDate?String(req.body.dueDate):null,String(req.body.status||'TODO').toUpperCase(),Number(req.body.sortOrder||0)];
  const subtaskId=await centralInsertReturning(`
    INSERT INTO crm_project_subtasks (task_id,title,description,assigned_to,due_date,status,sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `,values);
  res.status(201).json({ok:true,subtaskId});
});

app.post('/api/workspace/tasks/:taskId/subtasks', requireSession('admin'), requirePermission('crm:manage'), requireCsrf,
  async (req,res,next)=>{
    const task=await centralOne('SELECT t.project_id,p.order_id FROM crm_project_tasks t JOIN crm_projects p ON p.id=t.project_id WHERE t.id=?',[req.params.taskId]);
    if(!task)return res.status(404).json({error:'Task not found'});
    req.workspaceTask=task;
    next();
  },
  requireCrmOrderScope(req=>req.workspaceTask.order_id),
  async (req,res)=>{
    const title=String(req.body.title||'').trim();
    if(!title)return res.status(400).json({error:'Subtask title is required'});
    const subtaskId=await centralInsertReturning(`
      INSERT INTO crm_project_subtasks (task_id,title,description,assigned_to,due_date,status,sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `,[req.params.taskId,title,String(req.body.description||''),req.body.assignedTo?Number(req.body.assignedTo):null,
      req.body.dueDate?String(req.body.dueDate):null,String(req.body.status||'TODO').toUpperCase(),Number(req.body.sortOrder||0)]);
    res.status(201).json({ok:true,subtaskId:Number(subtaskId)});
  });

app.patch('/api/workspace/subtasks/:id', requireSession('admin'), requirePermission('crm:manage'), requireCsrf,
  async (req,res,next)=>{
    const subtask=await centralOne(`
    SELECT s.*,t.project_id,p.order_id FROM crm_project_subtasks s
    JOIN crm_project_tasks t ON t.id=s.task_id JOIN crm_projects p ON p.id=t.project_id
    WHERE s.id=?
  `,[req.params.id]);
    if(!subtask)return res.status(404).json({error:'Subtask not found'});
    req.workspaceSubtask=subtask;
    next();
  },
  requireCrmOrderScope(req=>req.workspaceSubtask.order_id),
  async (req,res)=>{
    const status=req.body.status===undefined?req.workspaceSubtask.status:String(req.body.status).toUpperCase();
    if(!['TODO','IN_PROGRESS','DONE','CANCELLED'].includes(status))return res.status(400).json({error:'Invalid subtask status'});
    const now = new Date().toISOString();
    const changed=await centralTransaction(async transaction=>{
      const current=await transaction.one(`SELECT id FROM crm_project_subtasks WHERE id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[req.workspaceSubtask.id]);
      if(!current)return false;
      await transaction.run(`
        UPDATE crm_project_subtasks SET title=COALESCE(?,title),description=COALESCE(?,description),
          assigned_to=COALESCE(?,assigned_to),due_date=COALESCE(?,due_date),status=?,completed_at=?,updated_at=? WHERE id=?
      `,[req.body.title===undefined?null:String(req.body.title).trim(),
        req.body.description===undefined?null:String(req.body.description),
        req.body.assignedTo===undefined?null:Number(req.body.assignedTo),
        req.body.dueDate===undefined?null:String(req.body.dueDate),
        status,status==='DONE'?now:null,now,current.id]);
      return true;
    });
    if(!changed)return res.status(404).json({error:'Subtask not found'});
    res.json({ok:true,status});
  });
  

app.post('/api/workspace/projects/:id/comments', requireSession(), requireCsrf, async (req, res) => {
  const project = await workspaceProject(req, req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found' });
  const body = String(req.body.body || req.body.comment || '').trim();
  if (!body) return res.status(400).json({ error: 'Comment is required' });
  let conversation;
  if(postgresDatabaseMode){
    conversation=(await db.query('SELECT id FROM crm_conversations WHERE order_id=$1 LIMIT 1',[project.order_id])).rows?.[0]||null;
  } else {
    conversation=db.prepare('SELECT id FROM crm_conversations WHERE order_id=? LIMIT 1').get(project.order_id);
  }
  if(!conversation){
    if(postgresDatabaseMode){
      conversation=(await db.query(`
        INSERT INTO crm_conversations (order_id,recipient_id,subject) VALUES ($1,$2,$3)
        RETURNING id
      `,[project.order_id,project.recipient_id,`Project ${project.project_number}`])).rows?.[0]||null;
    } else {
      const inserted=db.prepare('INSERT INTO crm_conversations (order_id,recipient_id,subject) VALUES (?, ?, ?)').run(project.order_id,project.recipient_id,`Project ${project.project_number}`);
      conversation={id:Number(inserted.lastInsertRowid)};
    }
  }
  const senderType = req.session.userType === 'recipient' ? 'CUSTOMER' : 'STAFF';
  const senderId = req.session.userId;
  let commentId;
  if(postgresDatabaseMode){
    commentId=Number((await db.query(`
      INSERT INTO crm_messages (conversation_id,sender_type,sender_id,body) VALUES ($1,$2,$3,$4)
      RETURNING id
    `,[conversation.id,senderType,senderId,body])).rows?.[0]?.id);
  } else {
    commentId=Number(db.prepare(`
      INSERT INTO crm_messages (conversation_id,sender_type,sender_id,body) VALUES (?, ?, ?, ?)
    `).run(conversation.id,senderType,senderId,body).lastInsertRowid);
  }
  res.status(201).json({ok:true,commentId});
});

app.post('/api/workspace/projects/:id/updates', requireSession(), requireCsrf, async (req, res) => {
  const project = await workspaceProject(req, req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found' });
  const title = String(req.body.title || '').trim();
  const body = String(req.body.body || '').trim();
  if (!title || !body) return res.status(400).json({ error: 'Update title and body are required' });
  let visibility = String(req.body.visibility || 'CUSTOMER').toUpperCase();
  if (req.session.userType !== 'admin') visibility = 'CUSTOMER';
  if (!['CUSTOMER','INTERNAL'].includes(visibility)) return res.status(400).json({ error: 'Invalid update visibility' });
  const values=[project.id,title,body,visibility,
    req.session.userType==='admin'?req.session.userId:null,
    req.session.userType==='recipient'?req.session.userId:null];
  let updateId;
  if(postgresDatabaseMode){
    updateId=Number((await db.query(`
      INSERT INTO crm_project_updates (project_id,title,body,visibility,created_by_administrator_id,created_by_recipient_id)
      VALUES ($1,$2,$3,$4,$5,$6) RETURNING id
    `,values)).rows?.[0]?.id);
  } else {
    updateId=Number(db.prepare(`
      INSERT INTO crm_project_updates (project_id,title,body,visibility,created_by_administrator_id,created_by_recipient_id)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(...values).lastInsertRowid);
  }
  res.status(201).json({ok:true,updateId,visibility});
});

app.get('/api/health', async (req, res) => {
  let connected = false;
  try {
    if(postgresDatabaseMode){
      await db.health();
      connected=true;
    } else {
      connected=db.prepare('SELECT 1 AS connected').get()?.connected===1;
    }
  } catch (_) {}
  res.json({ status: connected ? 'ok' : 'degraded', database: connected ? 'connected' : 'unavailable',
    storage: fs.existsSync(uploadDir) ? 'available' : 'unavailable', version: require('../package.json').version });
});

app.post('/api/internal/jobs/process', async (req, res) => {
  const expected = process.env.JOBS_SECRET;
  const supplied = req.get('X-JOBS-Secret') || String(req.body?.secret || '');
  if (!expected) return res.status(503).json({ error: 'Scheduled job secret is not configured' });
  if (!supplied || !safeSecretEqual(supplied, expected)) return res.status(401).json({ error: 'Scheduled job authorization required' });
  try {
    const breached = await runSlaSweep(db);
    if (analyticsJobs && typeof analyticsJobs.processDueSchedules === 'function') {
      await analyticsJobs.processDueSchedules();
    }
    res.json({ ok: true, breachedCount: breached.length });
  } catch (error) {
    console.error('Scheduled job processing failed:', error);
    res.status(500).json({ error: 'Scheduled job processing failed' });
  }
});

// Verification Division
app.get('/api/categories', async (req, res) => {
  let categories;
  if(postgresDatabaseMode){
    categories=(await db.query('SELECT id,name,document_prefix FROM document_categories WHERE is_active=TRUE ORDER BY sort_order,name')).rows||[];
  } else {
    categories=db.prepare('SELECT id,name,document_prefix FROM document_categories WHERE is_active=1 ORDER BY sort_order,name').all();
  }
  res.json({ categories });
});

app.get('/api/stats', async (req, res) => {
  let rows;
  if(postgresDatabaseMode){
    rows=await Promise.all([
      db.query("SELECT COUNT(*) AS count FROM documents WHERE status IN ('APPROVED','ISSUED','VERIFIED')"),
      db.query("SELECT COUNT(*) AS count FROM documents d JOIN document_categories c ON c.id=d.category_id WHERE c.name='Certificate'"),
      db.query("SELECT COUNT(*) AS count FROM documents d JOIN document_categories c ON c.id=d.category_id WHERE c.name='Diploma'"),
      db.query("SELECT COUNT(*) AS count FROM documents d JOIN document_categories c ON c.id=d.category_id WHERE c.name='Award'")
    ]);
  }
  if(postgresDatabaseMode){
    const [total,certificates,diplomas,awards]=rows.map(result=>Number(result.rows?.[0]?.count||0));
    return res.json({totalIssued:total,certificates,diplomas,awards,verified:total});
  }
  const total=Number(db.prepare("SELECT COUNT(*) AS count FROM documents WHERE status IN ('APPROVED','ISSUED','VERIFIED')").get().count);
  res.json({
    totalIssued:total,
    certificates:Number(db.prepare("SELECT COUNT(*) AS count FROM documents d JOIN document_categories c ON c.id=d.category_id WHERE c.name='Certificate'").get().count),
    diplomas:Number(db.prepare("SELECT COUNT(*) AS count FROM documents d JOIN document_categories c ON c.id=d.category_id WHERE c.name='Diploma'").get().count),
    awards:Number(db.prepare("SELECT COUNT(*) AS count FROM documents d JOIN document_categories c ON c.id=d.category_id WHERE c.name='Award'").get().count),
    verified:total
  });
});

app.get('/api/public/recent', async (req, res) => {
  let rows;
  if(postgresDatabaseMode){
    rows=(await db.query(`
      SELECT d.document_id,d.title,d.issue_date,d.status,
        CASE WHEN COALESCE(v.show_recipient_name,1)=1
          THEN CASE WHEN r.public_profile_enabled=TRUE THEN COALESCE(r.public_display_name,r.full_name) ELSE r.full_name END
          ELSE NULL END AS recipient_name,
        c.name AS category_name
      FROM documents d JOIN recipients r ON r.id=d.recipient_id JOIN document_categories c ON c.id=d.category_id
      LEFT JOIN document_visibility v ON v.document_id=d.id
      WHERE d.public_display=TRUE AND d.status IN ('APPROVED','ISSUED','VERIFIED')
      ORDER BY d.created_at DESC LIMIT 20
    `)).rows||[];
  } else {
    rows=db.prepare(`
      SELECT d.document_id,d.title,d.issue_date,d.status,
        CASE WHEN COALESCE(v.show_recipient_name,1)=1
          THEN CASE WHEN r.public_profile_enabled=1 THEN COALESCE(r.public_display_name,r.full_name) ELSE r.full_name END
          ELSE NULL END AS recipient_name,
        c.name AS category_name
      FROM documents d JOIN recipients r ON r.id=d.recipient_id JOIN document_categories c ON c.id=d.category_id
      LEFT JOIN document_visibility v ON v.document_id=d.id
      WHERE d.public_display=1 AND d.status IN ('APPROVED','ISSUED','VERIFIED')
      ORDER BY d.created_at DESC LIMIT 20
    `).all();
  }
  res.json({ documents: rows.map(row => ({ documentId: row.document_id, title: row.title, issueDate: row.issue_date,
    recipientName: row.recipient_name, category: row.category_name, status: 'VERIFIED' })) });
});

app.post('/api/verify', loginLimiter, async (req, res) => {
  const identifier = String(req.body.identifier || '').trim();
  let document;
  if(postgresDatabaseMode){
    document=(await db.query(`
      SELECT d.*,r.full_name AS recipient_name,r.public_display_name,r.public_profile_enabled,c.name AS category_name,
        v.show_recipient_name,v.show_document_title
      FROM documents d JOIN recipients r ON r.id=d.recipient_id JOIN document_categories c ON c.id=d.category_id
      LEFT JOIN document_visibility v ON v.document_id=d.id
      WHERE d.document_id=$1 OR d.document_number=$2 OR d.verification_code=$3
    `,[identifier,identifier,identifier])).rows?.[0]||null;
  } else {
    document=db.prepare(`
      SELECT d.*,r.full_name AS recipient_name,r.public_display_name,r.public_profile_enabled,c.name AS category_name,
        v.show_recipient_name,v.show_document_title
      FROM documents d JOIN recipients r ON r.id=d.recipient_id JOIN document_categories c ON c.id=d.category_id
      LEFT JOIN document_visibility v ON v.document_id=d.id
      WHERE d.document_id=? OR d.document_number=? OR d.verification_code=?
    `).get(identifier,identifier,identifier);
  }
  const recordAttempt = async status => {
    if(postgresDatabaseMode){
      await db.query(`
        INSERT INTO verification_attempts (query_value,lookup_type,result_status,document_id,ip_address,user_agent)
        VALUES ($1,'PUBLIC_IDENTIFIER',$2,$3,$4,$5)
      `,[identifier,status,document?.id||null,req.ip,req.get('user-agent')||null]);
    } else {
      db.prepare(`
        INSERT INTO verification_attempts (query_value,lookup_type,result_status,document_id,ip_address,user_agent)
        VALUES (?, 'PUBLIC_IDENTIFIER', ?, ?, ?, ?)
      `).run(identifier,status,document?.id||null,req.ip,req.get('user-agent')||null);
    }
  };
  if (!document || document.public_display !== 1 || document.status === 'REJECTED') {
    await recordAttempt('NOT_FOUND');
    return res.json({ status: 'NOT_FOUND' });
  }
  if (document.status === 'REVOKED') {
    await recordAttempt('REVOKED');
    return res.json({ status: 'REVOKED' });
  }
  if (document.status === 'PENDING_APPROVAL' || document.status === 'SUBMITTED' || document.status === 'DRAFT') {
    await recordAttempt('PENDING_APPROVAL');
    return res.json({ status: 'PENDING_APPROVAL' });
  }
  if (document.status === 'EXPIRED' || (document.expiry_date && document.expiry_date < new Date().toISOString().slice(0,10))) {
    await recordAttempt('EXPIRED');
    return res.json({ status: 'EXPIRED' });
  }
  if (!['APPROVED', 'ISSUED', 'VERIFIED'].includes(document.status)) {
    await recordAttempt('NOT_FOUND');
    return res.json({ status: 'NOT_FOUND' });
  }
  await recordAttempt('VERIFIED');
  res.json({ status: 'VERIFIED',   data: {
    documentId: document.document_id,
    title: document.show_document_title === 0 ? null : document.title,
  category: document.category_name,
  issueDate: document.issue_date,
    recipientName: document.show_recipient_name === 0 ? null :
      (document.public_profile_enabled === 1 ? document.public_display_name || document.recipient_name : document.recipient_name)
  } });
});

app.get('/api/verify/:identifier', async (req, res) => {
  const identifier = req.params.identifier;
  let document;
  if(postgresDatabaseMode){
    document=(await db.query(`
      SELECT d.*,v.show_recipient_name,v.show_document_title,r.full_name AS recipient_name,
        c.name AS category_name,r.public_display_name,r.public_profile_enabled
      FROM documents d JOIN recipients r ON r.id=d.recipient_id
      JOIN document_categories c ON c.id=d.category_id
      LEFT JOIN document_visibility v ON v.document_id=d.id
      WHERE d.document_id=$1 OR d.document_number=$2 OR d.verification_code=$3
    `,[identifier,identifier,identifier])).rows?.[0]||null;
  } else {
    document=db.prepare(`
      SELECT d.*,v.show_recipient_name,v.show_document_title,r.full_name AS recipient_name,
        c.name AS category_name,r.public_display_name,r.public_profile_enabled
      FROM documents d JOIN recipients r ON r.id=d.recipient_id
      JOIN document_categories c ON c.id=d.category_id
      LEFT JOIN document_visibility v ON v.document_id=d.id
      WHERE d.document_id=? OR d.document_number=? OR d.verification_code=?
    `).get(identifier,identifier,identifier);
  }
  let status='NOT_FOUND';
  if(document&&document.public_display===1&&document.status!=='REJECTED'){
    status=document.status==='REVOKED'?'REVOKED':
      document.status==='EXPIRED'||(document.expiry_date&&document.expiry_date<new Date().toISOString().slice(0,10))?'EXPIRED':
      ['DRAFT','SUBMITTED','PENDING_APPROVAL','UNDER_REVIEW'].includes(document.status)?'PENDING_APPROVAL':
      ['APPROVED','ISSUED','VERIFIED'].includes(document.status)?'VERIFIED':'NOT_FOUND';
  }
  if(postgresDatabaseMode){
    await db.query(`
      INSERT INTO verification_attempts (query_value,lookup_type,result_status,document_id,ip_address,user_agent)
      VALUES ($1,'PUBLIC_IDENTIFIER',$2,$3,$4,$5)
    `,[identifier,status,document?.id||null,req.ip,req.get('user-agent')||null]);
  } else {
    db.prepare(`
      INSERT INTO verification_attempts (query_value,lookup_type,result_status,document_id,ip_address,user_agent)
      VALUES (?, 'PUBLIC_IDENTIFIER', ?, ?, ?, ?)
    `).run(identifier,status,document?.id||null,req.ip,req.get('user-agent')||null);
  }
  if(status==='NOT_FOUND'||status==='REVOKED'||status==='PENDING_APPROVAL'||status==='EXPIRED')return res.json({status});
  res.json({status,data:{
    documentId:document.document_id,
    title:document.show_document_title===0?null:document.title,
    category:document.category_name,
    issueDate:document.issue_date,
    recipientName:document.show_recipient_name===0?null:
      (document.public_profile_enabled===1?document.public_display_name||document.recipient_name:document.recipient_name)
  }});
});

app.get('/api/public/profile/:username',async(req,res)=>{
  let member;
  if(postgresDatabaseMode){
    member=(await db.query(`
      SELECT username,full_name,biography,profile_photo_path,verified_member,created_at
      FROM unified_user_identities
      WHERE LOWER(username)=LOWER($1) AND profile_visibility='PUBLIC' AND account_status='ACTIVE'
    `,[req.params.username])).rows?.[0]||null;
  } else {
    member=db.prepare(`
      SELECT username,full_name,biography,profile_photo_path,verified_member,created_at
      FROM unified_user_identities
      WHERE username=? COLLATE NOCASE AND profile_visibility='PUBLIC' AND account_status='ACTIVE'
    `).get(req.params.username);
  }
  if(!member)return res.status(404).json({error:'Public profile not found'});
  res.json({profile:member});
});

function credentialFilename(value, extension = '.pdf') {
  const name=String(value||'credential').replace(/[^A-Za-z0-9._-]/g,'_').replace(/^\.+/,'');
  return `${name||'credential'}${extension}`;
}

async function getAcademyStoredFile(category, storageKey) {
  if(!/^[a-f0-9]{48}\.[a-z0-9]{1,10}$/i.test(String(storageKey||'')))return null;
  if(academyStorageProvider){
    const stored=await academyStorageProvider.get({category,storageKey});
    if(stored)return stored;
  }
  if(databaseMode==='sqlite'){
    const legacyPath=path.join(projectRoot,'data',category,path.basename(storageKey));
    try{return await fs.promises.readFile(legacyPath);}
    catch(error){if(error.code!=='ENOENT')throw error;}
  }
  return null;
}

async function removeAcademyStoredFile(category, storageKey) {
  if(!academyStorageProvider)throw new Error('Academy private storage is not configured');
  await academyStorageProvider.remove({category,storageKey});
}

async function sendGeneratedCredentialPdf(res, credential, disposition = 'attachment') {
  const verificationUrl=`${appOrigin}/verify/${encodeURIComponent(credential.document_id)}`;
  const qr=await QRCode.toBuffer(credential.qr_payload||verificationUrl,{type:'png',width:160,margin:1});
  const pdf=new PDFDocument({size:'A4',layout:'landscape',margin:54});
  res.setHeader('Content-Type','application/pdf');
  res.setHeader('Content-Disposition',`${disposition}; filename="${credentialFilename(credential.document_id)}"`);
  pdf.on('error',error=>res.destroy(error));
  pdf.pipe(res);
  pdf.lineWidth(3).strokeColor('#1e3a8a').rect(28,28,786,539).stroke();
  pdf.fillColor('#1e3a8a').fontSize(18).text('INFINITY CREATORS',0,92,{align:'center',characterSpacing:2});
  pdf.fillColor('#111827').fontSize(32).text(credential.category_name==='Certificate'?'Certificate':'Official Credential',0,142,{align:'center'});
  pdf.fillColor('#374151').fontSize(15).text('This credential is awarded to',0,214,{align:'center'});
  pdf.fillColor('#111827').fontSize(27).text(credential.full_name,74,249,{width:694,align:'center'});
  pdf.moveTo(185,290).lineTo(657,290).strokeColor('#9ca3af').lineWidth(1).stroke();
  pdf.fillColor('#1e3a8a').fontSize(23).text(credential.title,72,325,{width:698,align:'center'});
  pdf.fillColor('#374151').fontSize(13).text(credential.category_name,60,388);
  pdf.fontSize(12).text(`Certificate / credential ID: ${credential.document_id}`,60,418,{width:530});
  pdf.text(`Issued: ${credential.issue_date||'Date not recorded'}`,60,439);
  pdf.text(`Verify: ${verificationUrl}`,60,472,{width:590});
  pdf.image(qr,680,416,{width:92,height:92});
  pdf.end();
}

async function sendCredentialFile(req,res,next,credential) {
  const disposition=req.query.view==='1'?'inline':'attachment';
  if(!credential.pdf_path){
    return sendGeneratedCredentialPdf(res,credential,disposition).catch(next);
  }
  const extension=path.extname(credential.pdf_path).toLowerCase();
  const allowedTypes={'.pdf':'application/pdf','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg'};
  if(!Object.prototype.hasOwnProperty.call(allowedTypes,extension)||
      !/^[a-f0-9]{48}\.(?:pdf|png|jpe?g)$/i.test(String(credential.pdf_path))){
    return res.status(404).json({error:'Credential file is unavailable'});
  }
  if(!documentStorageProvider)return res.status(503).json({error:'Durable private document storage is not configured'});
  let content=await documentStorageProvider.get({category:'private-documents',storageKey:credential.pdf_path});
  if(!content&&databaseMode==='sqlite'){
    const legacyPath=path.join(projectRoot,'data','private-documents',path.basename(credential.pdf_path));
    try { content=await fs.promises.readFile(legacyPath); }
    catch(error) {
      if(error.code!=='ENOENT')throw error;
    }
  }
  if(!content)return res.status(404).json({error:'Credential file is unavailable'});
  const filename=credentialFilename(credential.title,extension);
  res.setHeader('Content-Disposition',`${disposition}; filename="${filename}"`);
  res.setHeader('Content-Type',allowedTypes[extension]);
  res.setHeader('X-Content-Type-Options','nosniff');
  return res.send(content);
}

app.get('/api/admin/documents',requireSession('admin'),requirePermission('documents:read'),async (req,res)=>{
  const status=String(req.query.status||'').trim().toUpperCase();
  const search=String(req.query.q||'').trim().slice(0,120);
  if(status&&!['DRAFT','SUBMITTED','APPROVED','PENDING_APPROVAL','UNDER_REVIEW','ISSUED','VERIFIED','EXPIRED','REVOKED','SUSPENDED','SUPERSEDED','REJECTED'].includes(status)){
    return res.status(400).json({error:'Invalid document status filter'});
  }
  const pattern=`%${search}%`;
  const documents=await centralAll(`
    SELECT d.id,d.document_id,d.document_number,d.title,d.issue_date,d.expiry_date,d.status,d.public_display,
      r.id AS recipient_database_id,r.recipient_id,r.full_name AS recipient_name,c.name AS category_name
    FROM documents d JOIN recipients r ON r.id=d.recipient_id JOIN document_categories c ON c.id=d.category_id
    WHERE (?='' OR d.status=?) AND (?='' OR d.document_id LIKE ? OR d.document_number LIKE ?
      OR d.title LIKE ? OR r.full_name LIKE ? OR r.recipient_id LIKE ? OR c.name LIKE ?)
    ORDER BY d.created_at DESC LIMIT 1000
  `,[status,status,search,pattern,pattern,pattern,pattern,pattern,pattern]);
  res.json({documents});
});
app.post('/api/admin/documents',requireSession('admin'),requirePermission('documents:create'),requireCsrf,memoryUpload.single('documentFile'),async (req,res)=>{
  const recipientId=Number(req.body.recipientId),categoryId=Number(req.body.categoryId);
  const title=String(req.body.title||'').trim();
  const recipient=await centralOne('SELECT id FROM recipients WHERE id=?',[recipientId]);
  const category=await centralOne('SELECT id,document_prefix FROM document_categories WHERE id=? AND is_active=1',[categoryId]);
  if(!recipient||!category||!title)return res.status(400).json({error:'Recipient, active category and document title are required'});
  let storageKey=null;
  let uploaded=false;
  if(req.file){
    const extension=path.extname(req.file.originalname).toLowerCase();
    const signatures={
      '.pdf':req.file.buffer.subarray(0,5).toString()==='%PDF-',
      '.png':req.file.buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])),
      '.jpg':req.file.buffer[0]===0xff&&req.file.buffer[1]===0xd8&&req.file.buffer[2]===0xff,
      '.jpeg':req.file.buffer[0]===0xff&&req.file.buffer[1]===0xd8&&req.file.buffer[2]===0xff
    };
    if(!Object.prototype.hasOwnProperty.call(signatures,extension)||!signatures[extension])return res.status(400).json({error:'Document file type or content is invalid'});
    const expectedMime={'.pdf':'application/pdf','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg'}[extension];
    if(req.file.mimetype!==expectedMime)return res.status(400).json({error:'Document MIME type does not match the file content'});
    if(!documentStorageProvider)return res.status(503).json({error:'Durable private document storage is not configured'});
    try {
      const stored=await documentStorageProvider.put({category:'private-documents',buffer:req.file.buffer,extension});
      storageKey=stored.storageKey;
      uploaded=true;
    } catch(error) {
      return res.status(503).json({error:'Private document storage is unavailable'});
    }
  }
  const year=new Date().getFullYear();
  const documentId=`${category.document_prefix}-${year}-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
  const documentNumber=String(req.body.documentNumber||`${category.document_prefix}-${year}-${crypto.randomBytes(5).toString('hex').toUpperCase()}`).trim();
  const verificationCode=crypto.randomBytes(20).toString('hex').toUpperCase();
  const qrPayload=`${appOrigin}/verify/${encodeURIComponent(documentId)}`;
  const now=new Date().toISOString();
  let id;
  try{
    id=await centralTransaction(async transaction=>{
      const documentIdResult=await transaction.insert(`
      INSERT INTO documents (
        document_id,document_number,registration_number,verification_code,recipient_id,category_id,title,
        course_name,department,issue_date,expiry_date,grade,achievement_description,status,public_display,
        pdf_path,qr_payload,created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?, ?, ?, ?)
    `,[documentId,documentNumber,req.body.registrationNumber?String(req.body.registrationNumber).trim():null,
        verificationCode,recipientId,categoryId,title,String(req.body.courseName||''),String(req.body.department||''),
        req.body.issueDate||null,req.body.expiryDate||null,String(req.body.grade||''),
        String(req.body.achievementDescription||''),String(req.body.publicDisplay)==='true'?1:0,storageKey,qrPayload,req.session.userId]);
      await transaction.run(`
      INSERT INTO document_visibility (document_id,show_recipient_name,show_issue_date,show_document_title,show_category,show_grade,show_pdf)
      VALUES (?, ?, 1, 1, 1, ?, 0)
    `,[documentIdResult,String(req.body.showRecipientName)==='true'?1:0,String(req.body.showGrade)==='true'?1:0]);
      await transaction.run(`
      INSERT INTO document_lifecycle (document_id,event_name,previous_status,new_status,actor_type,actor_id,notes)
      VALUES (?, 'CREATED', NULL, 'PENDING_APPROVAL', 'ADMIN', ?, 'Submitted for approval')
    `,[documentIdResult,req.session.userId]);
      if(req.file){
        await transaction.run('UPDATE documents SET sha256_hash=? WHERE id=?',
          [crypto.createHash('sha256').update(req.file.buffer).digest('hex'),documentIdResult]);
      }
      return documentIdResult;
    });
  }catch(error){
    if(uploaded){
      try { await documentStorageProvider.remove({category:'private-documents',storageKey}); }
      catch(cleanupError) { throw new AggregateError([error,cleanupError],'Document creation and private-file cleanup both failed'); }
    }
    if(error.code==='ERR_SQLITE_CONSTRAINT_UNIQUE'||error.code==='23505')return res.status(409).json({error:'Document or registration number already exists'});
    throw error;
  }
  await auditAsync(req.session.userId,'document.create','DOCUMENT',id,req,{documentId});
  return res.status(201).json({ok:true,id,documentId,status:'PENDING_APPROVAL'});
});
app.post('/api/admin/documents/:id/approve',requireSession('admin'),requirePermission('documents:approve'),requireCsrf,async (req,res)=>{
  const document=await centralOne('SELECT * FROM documents WHERE id=?',[req.params.id]);
  if(!document)return res.status(404).json({error:'Document not found'});
  if(!['PENDING_APPROVAL','SUBMITTED','UNDER_REVIEW'].includes(document.status))return res.status(409).json({error:'Document is not awaiting approval'});
  const now=new Date().toISOString();
  await centralTransaction(async transaction=>{
    await transaction.run("UPDATE documents SET status='APPROVED',approved_by=?,approved_at=?,updated_at=? WHERE id=?",
      [req.session.userId,now,now,document.id]);
    await transaction.run("INSERT INTO document_lifecycle (document_id,event_name,previous_status,new_status,actor_type,actor_id) VALUES (?, 'APPROVED', ?, 'APPROVED', 'ADMIN', ?)",
      [document.id,document.status,req.session.userId]);
  });
  await auditAsync(req.session.userId,'document.approve','DOCUMENT',document.id,req);
  res.json({ok:true,status:'APPROVED'});
});
app.post('/api/admin/documents/:id/reject',requireSession('admin'),requirePermission('documents:approve'),requireCsrf,async (req,res)=>{
  const document=await centralOne('SELECT * FROM documents WHERE id=?',[req.params.id]);
  const reason=String(req.body.reason||'').trim();
  if(!document)return res.status(404).json({error:'Document not found'});
  if(!reason)return res.status(400).json({error:'Rejection reason is required'});
  if(!['PENDING_APPROVAL','SUBMITTED','UNDER_REVIEW'].includes(document.status))return res.status(409).json({error:'Document is not awaiting review'});
  await centralTransaction(async transaction=>{
    await transaction.run("UPDATE documents SET status='REJECTED',public_reason=?,updated_at=? WHERE id=?",
      [reason,new Date().toISOString(),document.id]);
    await transaction.run("INSERT INTO document_lifecycle (document_id,event_name,previous_status,new_status,actor_type,actor_id,notes) VALUES (?, 'REJECTED', ?, 'REJECTED', 'ADMIN', ?, ?)",
      [document.id,document.status,req.session.userId,reason]);
  });
  await auditAsync(req.session.userId,'document.reject','DOCUMENT',document.id,req,{reason});
  res.json({ok:true,status:'REJECTED'});
});
app.post('/api/admin/documents/:id/revoke',requireSession('admin'),requirePermission('documents:approve'),requireCsrf,async (req,res)=>{
  const document=await centralOne('SELECT * FROM documents WHERE id=?',[req.params.id]);
  const reason=String(req.body.reason||'').trim();
  if(!document)return res.status(404).json({error:'Document not found'});
  if(!reason)return res.status(400).json({error:'Revocation reason is required'});
  if(!['APPROVED','ISSUED','VERIFIED'].includes(document.status))return res.status(409).json({error:'Only an approved credential can be revoked'});
  const now=new Date().toISOString();
  await centralTransaction(async transaction=>{
    await transaction.run("UPDATE documents SET status='REVOKED',public_reason=?,revoked_by=?,revoked_at=?,updated_at=? WHERE id=?",
      [reason,req.session.userId,now,now,document.id]);
    await transaction.run("INSERT INTO document_lifecycle (document_id,event_name,previous_status,new_status,actor_type,actor_id,notes,public_visible) VALUES (?, 'REVOKED', ?, 'REVOKED', 'ADMIN', ?, ?, 1)",
      [document.id,document.status,req.session.userId,reason]);
  });
  await auditAsync(req.session.userId,'document.revoke','DOCUMENT',document.id,req,{reason});
  res.json({ok:true,status:'REVOKED'});
});
app.get('/api/admin/documents/:id/qr',requireSession('admin'),requirePermission('documents:read'),async(req,res)=>{
  const document=await centralOne('SELECT qr_payload,document_id FROM documents WHERE id=?',[req.params.id]);
  if(!document)return res.status(404).json({error:'Document not found'});
  const image=await QRCode.toBuffer(document.qr_payload,{type:'png',width:320,margin:2});
  res.type('png').send(image);
});
app.get('/api/admin/documents/:id/file',requireSession('admin'),requirePermission('documents:read'),async (req,res,next)=>{
  const document=await centralOne(`
    SELECT d.pdf_path,d.title,d.document_id,d.qr_payload,d.issue_date,r.full_name,c.name AS category_name
    FROM documents d JOIN recipients r ON r.id=d.recipient_id
    JOIN document_categories c ON c.id=d.category_id WHERE d.id=?
  `,[req.params.id]);
  if(!document)return res.status(404).json({error:'Document not found'});
  return sendCredentialFile(req,res,next,document);
});
app.get('/api/recipient/documents/:id/file',requireSession('recipient'),async (req,res,next)=>{
  const document=await centralOne(`
    SELECT d.pdf_path,d.title,d.document_id,d.qr_payload,d.issue_date,r.full_name,c.name AS category_name
    FROM documents d JOIN recipients r ON r.id=d.recipient_id
    JOIN document_categories c ON c.id=d.category_id
    WHERE d.id=? AND d.recipient_id=? AND d.status IN ('APPROVED','ISSUED','VERIFIED')
  `,[req.params.id,req.session.userId]);
  if(!document)return res.status(404).json({error:'Credential not found'});
  return sendCredentialFile(req,res,next,document);
});
app.post('/api/recipient/credential-corrections',requireSession('recipient'),requireCsrf,async (req,res)=>{
  const documentId=req.body.documentId?Number(req.body.documentId):null;
  if(documentId&&!await centralOne('SELECT id FROM documents WHERE id=? AND recipient_id=?',[documentId,req.session.userId]))return res.status(404).json({error:'Credential not found'});
  const changes=String(req.body.requestedChanges||'').trim();
  if(changes.length<5)return res.status(400).json({error:'Describe the requested correction'});
  const requestId=await centralInsertReturning('INSERT INTO credential_correction_requests (recipient_id,document_id,requested_changes,status) VALUES (?, ?, ?, \'SUBMITTED\')',
    [req.session.userId,documentId,changes]);
  res.status(201).json({ok:true,requestId,status:'SUBMITTED'});
});
app.get('/api/admin/corrections',requireSession('admin'),requirePermission('documents:read'),async (req,res)=>{
  res.json({requests:(await centralAll(`
    SELECT cr.*,r.full_name,r.recipient_id,d.document_id AS public_document_id
    FROM credential_correction_requests cr JOIN recipients r ON r.id=cr.recipient_id
    LEFT JOIN documents d ON d.id=cr.document_id ORDER BY cr.created_at DESC LIMIT 500
  `)).map(row=>({...row,document_id:row.public_document_id}))});
});

// Unified authentication
app.post('/api/auth/register', loginLimiter, async (req, res) => {
  const fullName = String(req.body.fullName || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const username = String(req.body.username || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  if (fullName.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 10 ||
      (req.body.confirmPassword !== undefined && req.body.confirmPassword !== password)) {
    return res.status(400).json({ error: 'Valid name, email and 10-character password are required' });
  }
  let existingRecipient;
  let existingIdentity;
  if (postgresDatabaseMode) {
    existingRecipient = (await db.query('SELECT id FROM recipients WHERE LOWER(email)=LOWER($1)', [email])).rows?.[0];
    existingIdentity = username ? (await db.query('SELECT id FROM unified_user_identities WHERE LOWER(username)=LOWER($1)', [username])).rows?.[0] : null;
  } else {
    existingRecipient = db.prepare('SELECT id FROM recipients WHERE email=?').get(email);
    existingIdentity = username ? db.prepare('SELECT id FROM unified_user_identities WHERE username=?').get(username) : null;
  }
  if (existingRecipient) return res.status(409).json({ error: 'An account already exists for this email' });
  if (existingIdentity) return res.status(409).json({ error: 'Username already exists' });
  let count;
  if (postgresDatabaseMode) {
    count = Number((await db.query('SELECT COUNT(*) AS count FROM recipients')).rows?.[0]?.count || 0);
  } else {
    count = db.prepare('SELECT COUNT(*) AS count FROM recipients').get().count;
  }
  const recipientId = `IC-REC-${new Date().getFullYear()}-${String(count + 1).padStart(5, '0')}`;
  const passwordHash = await bcrypt.hash(password, 12);
  const accountType = String(req.body.accountType || 'INDIVIDUAL').toUpperCase();
  let recipientDbId;
  let identity;
  if (postgresDatabaseMode) {
    await db.transaction(async client => {
      const recipientResult = await client.query(`
        INSERT INTO recipients (recipient_id,full_name,email,phone,password_hash,account_type,account_status,public_display_name)
        VALUES ($1,$2,$3,$4,$5,$6,'ACTIVE',$7)
        RETURNING id
      `, [recipientId, fullName, email, String(req.body.phone || ''), passwordHash, accountType, fullName]);
      recipientDbId = Number(recipientResult.rows?.[0]?.id);
      await client.query(`
        INSERT INTO unified_user_identities (username,normalized_email,recipient_id,full_name,phone,country,city,account_status,profile_visibility)
        VALUES ($1,$2,$3,$4,$5,$6,$7,'ACTIVE','PRIVATE')
        ON CONFLICT (recipient_id) DO NOTHING
      `, [username || recipientId, email, recipientDbId, fullName, String(req.body.phone || ''), String(req.body.country || ''), String(req.body.city || '')]);
      identity = (await client.query('SELECT id FROM unified_user_identities WHERE recipient_id=$1', [recipientDbId])).rows?.[0] || null;
      if (identity) {
        const roleName = accountType === 'STUDENT' ? 'STUDENT' : accountType === 'PARTNER' ? 'PARTNER' : 'CUSTOMER';
        await client.query(`
          INSERT INTO unified_user_roles (identity_id,role_id)
          SELECT $1,id FROM unified_role_definitions WHERE name=$2
          ON CONFLICT DO NOTHING
        `, [identity.id, roleName]);
      }
      await client.query(`
        INSERT INTO crm_customer_profiles (recipient_id,username,whatsapp,country,city,address,account_type)
        VALUES ($1,$2,'',$3,$4,'',$5)
        ON CONFLICT (recipient_id) DO NOTHING
      `, [recipientDbId, username, String(req.body.country || ''), String(req.body.city || ''), accountType]);
    });
  } else {
    const result = db.prepare(`
      INSERT INTO recipients (recipient_id,full_name,email,phone,password_hash,account_type,account_status,public_display_name)
      VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE', ?)
    `).run(recipientId, fullName, email, String(req.body.phone || ''), passwordHash, accountType, fullName);
    recipientDbId = Number(result.lastInsertRowid);
    db.prepare(`
      INSERT OR IGNORE INTO unified_user_identities (username,normalized_email,recipient_id,full_name,phone,country,city,account_status,profile_visibility)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVE', 'PRIVATE')
    `).run(username || recipientId, email, recipientDbId, fullName, String(req.body.phone || ''), String(req.body.country || ''), String(req.body.city || ''));
    identity = db.prepare('SELECT id FROM unified_user_identities WHERE recipient_id=?').get(recipientDbId);
    if (identity) {
      const roleName=accountType==='STUDENT'?'STUDENT':accountType==='PARTNER'?'PARTNER':'CUSTOMER';
      db.prepare('INSERT OR IGNORE INTO unified_user_roles (identity_id,role_id) SELECT ?,id FROM unified_role_definitions WHERE name=?')
        .run(identity.id,roleName);
    }
    if (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='crm_customer_profiles'").get()) {
      db.prepare(`
        INSERT OR IGNORE INTO crm_customer_profiles (recipient_id,username,whatsapp,country,city,address,account_type)
        VALUES (?, ?, '', ?, ?, '', ?)
      `).run(recipientDbId,username,String(req.body.country||''),String(req.body.city||''),accountType);
    }
  }
  const session = await createSession('recipient', recipientDbId);
  setSessionCookie(res, session.id);
  res.status(201).json({ recipientId, identityId: identity?.id, csrfToken: session.csrfToken });
});

const recipientAccountTypes = new Set(['INDIVIDUAL', 'BUSINESS', 'ORGANIZATION', 'STUDENT', 'PARTNER', 'OTHER', 'CUSTOMER']);

app.post('/api/recipient/register', loginLimiter, async (req, res) => {
  const fullName=String(req.body.fullName||'').trim();
  const email=String(req.body.email||'').trim().toLowerCase();
  const password=String(req.body.password||'');
  const username=String(req.body.username||'').trim().toLowerCase();
  const accountType=String(req.body.accountType||'INDIVIDUAL').trim().toUpperCase();
  if(fullName.length<2||username.length<3||! /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||password.length<10||!recipientAccountTypes.has(accountType)){
    return res.status(400).json({error:'Valid name, username, email, account type and 10-character password are required'});
  }
  if(await centralOne('SELECT id FROM recipients WHERE LOWER(email)=LOWER(?)',[email]))return res.status(409).json({error:'An account already exists for this email'});
  if(await centralOne('SELECT id FROM unified_user_identities WHERE LOWER(username)=LOWER(?)',[username]))return res.status(409).json({error:'Username already exists'});
  const passwordHash=await bcrypt.hash(password,12);
  let recipientId,recipientDbId,identityId;
  try{
    await centralTransaction(async transaction=>{
      const count=Number((await transaction.one('SELECT COUNT(*) AS count FROM recipients'))?.count||0);
      recipientId=`IC-REC-${new Date().getFullYear()}-${String(count+1).padStart(5,'0')}`;
      recipientDbId=Number(await transaction.insert(`
        INSERT INTO recipients (recipient_id,full_name,email,phone,password_hash,account_type,account_status,public_display_name)
        VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE', ?)
      `,[recipientId,fullName,email,String(req.body.phone||''),passwordHash,accountType,fullName]));
      identityId=Number(await transaction.insert(`
        INSERT INTO unified_user_identities (username,normalized_email,recipient_id,full_name,phone,country,city,account_status,profile_visibility)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVE', 'PRIVATE')
        ON CONFLICT(recipient_id) DO NOTHING
      `,[username||recipientId,email,recipientDbId,fullName,String(req.body.phone||''),String(req.body.country||''),String(req.body.city||'')]));
      const identity=await transaction.one('SELECT id FROM unified_user_identities WHERE recipient_id=?',[recipientDbId]);
      identityId=Number(identity?.id||identityId);
      if(identity){
        const roleName=accountType==='STUDENT'?'STUDENT':accountType==='PARTNER'?'PARTNER':'CUSTOMER';
        await transaction.run('INSERT INTO unified_user_roles (identity_id,role_id) SELECT ?,id FROM unified_role_definitions WHERE name=? ON CONFLICT DO NOTHING',
          [identity.id,roleName]);
      }
      await transaction.run(`
        INSERT INTO crm_customer_profiles (recipient_id,username,whatsapp,country,city,address,account_type)
        VALUES (?, ?, '', ?, ?, '', ?)
        ON CONFLICT(recipient_id) DO NOTHING
      `,[recipientDbId,username,String(req.body.country||''),String(req.body.city||''),accountType]);
    });
  }catch(error){
    if(error.code==='ERR_SQLITE_CONSTRAINT_UNIQUE'||error.code==='23505')return res.status(409).json({error:'An account already exists for this email or username'});
    throw error;
  }
  const session=await createSession('recipient',recipientDbId);
  setSessionCookie(res,session.id);
  res.status(201).json({recipientId,identityId,csrfToken:session.csrfToken});
});

app.post('/api/recipient/login', loginLimiter, async (req, res) => {
  const credential=String(req.body.email||req.body.username||'').trim().toLowerCase();
  const password=String(req.body.password||'');
  let recipient;
  if (postgresDatabaseMode) {
    recipient=(await db.query('SELECT * FROM recipients WHERE LOWER(email)=LOWER($1)',[credential])).rows?.[0]||null;
  } else {
    recipient=db.prepare('SELECT * FROM recipients WHERE LOWER(email)=?').get(credential);
  }
  if(!recipient?.password_hash||!(await bcrypt.compare(password,recipient.password_hash)))return res.status(401).json({error:'Invalid email or password'});
  const session=await createSession('recipient',recipient.id);
  setSessionCookie(res,session.id);
  res.json({recipientId:recipient.recipient_id,csrfToken:session.csrfToken});
});

app.post('/api/auth/login', loginLimiter, async (req,res)=>{
  const credential=String(req.body.username||req.body.email||'').trim().toLowerCase();
  const password=String(req.body.password||'');
  let recipient;
  if (postgresDatabaseMode) {
    recipient=(await db.query('SELECT * FROM recipients WHERE LOWER(email)=LOWER($1)',[credential])).rows?.[0]||null;
  } else {
    recipient=db.prepare('SELECT * FROM recipients WHERE LOWER(email)=?').get(credential);
  }
  if(!recipient){
    if(postgresDatabaseMode){
      recipient=(await db.query(`
        SELECT r.* FROM recipients r JOIN unified_user_identities u ON u.recipient_id=r.id
        WHERE LOWER(u.username)=LOWER($1)
      `,[credential])).rows?.[0]||null;
    } else {
      recipient=db.prepare(`
        SELECT r.* FROM recipients r JOIN unified_user_identities u ON u.recipient_id=r.id
        WHERE u.username=? COLLATE NOCASE
      `).get(credential);
    }
  }
  if(recipient){
    if(!recipient.password_hash||!(await bcrypt.compare(password,recipient.password_hash)))return res.status(401).json({error:'Invalid credentials'});
    let suspended;
    if(postgresDatabaseMode){
      suspended=(await db.query('SELECT account_status FROM unified_user_identities WHERE recipient_id=$1',[recipient.id])).rows?.[0]||null;
    } else {
      suspended=db.prepare('SELECT account_status FROM unified_user_identities WHERE recipient_id=?').get(recipient.id);
    }
    if(suspended&&['SUSPENDED','DEACTIVATED'].includes(suspended.account_status))return res.status(403).json({error:'Account is suspended'});
    const session=await createSession('recipient',recipient.id);setSessionCookie(res,session.id);
    return res.json({csrfToken:session.csrfToken,userType:'recipient',recipientId:recipient.recipient_id,redirect:'/account'});
  }
  let administrator;
  if(postgresDatabaseMode){
    administrator=(await db.query(`
      SELECT a.*,r.name AS role_name,r.permissions
      FROM administrators a JOIN roles r ON r.id=a.role_id
      WHERE LOWER(a.email)=LOWER($1)
    `,[credential])).rows?.[0]||null;
  } else {
    administrator=db.prepare(`
      SELECT a.*,r.name AS role_name,r.permissions
      FROM administrators a JOIN roles r ON r.id=a.role_id
      WHERE LOWER(a.email)=?
    `).get(credential);
  }
  if(!administrator||administrator.is_active!==1||!(await bcrypt.compare(password,administrator.password_hash)))return res.status(401).json({error:'Invalid credentials'});
  const session=await createSession('admin',administrator.id);setSessionCookie(res,session.id);
  res.json({csrfToken:session.csrfToken,userType:'admin',role:administrator.role_name,redirect:'/admin'});
});

app.get('/api/auth/csrf', requireSession(), (req,res)=>res.json({csrfToken:req.session.csrfToken}));
app.get('/api/auth/me', requireSession(), async (req,res)=>{
  if(req.session.userType==='recipient'){
    let recipient;
    let identity;
    let roles=[];
    if(postgresDatabaseMode){
      recipient=(await db.query('SELECT id,recipient_id,full_name,email,phone,country,city,account_type FROM recipients WHERE id=$1',[req.session.userId])).rows?.[0]||null;
      identity=(await db.query('SELECT * FROM unified_user_identities WHERE recipient_id=$1',[req.session.userId])).rows?.[0]||null;
      roles=identity?(await db.query(`
        SELECT r.name FROM unified_user_roles ur
        JOIN unified_role_definitions r ON r.id=ur.role_id
        WHERE ur.identity_id=$1
      `,[identity.id])).rows.map(role=>({name:role.name})):[];
    } else {
      recipient=db.prepare('SELECT id,recipient_id,full_name,email,phone,country,city,account_type FROM recipients WHERE id=?').get(req.session.userId);
      identity=db.prepare('SELECT * FROM unified_user_identities WHERE recipient_id=?').get(req.session.userId);
      roles=identity?db.prepare(`
        SELECT r.name FROM unified_user_roles ur
        JOIN unified_role_definitions r ON r.id=ur.role_id
        WHERE ur.identity_id=?
      `).all(identity.id).map(role=>({name:role.name})):[];
    }
    return res.json({recipient,identity,roles,userType:'recipient'});
  }
  let administrator;
  if(postgresDatabaseMode){
    administrator=(await db.query('SELECT a.id,a.full_name,a.email,r.name AS role_name,r.permissions FROM administrators a JOIN roles r ON r.id=a.role_id WHERE a.id=$1',[req.session.userId])).rows?.[0]||null;
  } else {
    administrator=db.prepare('SELECT a.id,a.full_name,a.email,r.name AS role_name,r.permissions FROM administrators a JOIN roles r ON r.id=a.role_id WHERE a.id=?').get(req.session.userId);
  }
  res.json({administrator,userType:'admin'});
});
app.post(['/api/auth/logout','/api/recipient/logout'], requireSession(), requireCsrf, async (req,res)=>{
  await destroySession(req,res);
  res.json({ok:true});
});

app.get('/api/recipient/me', requireSession('recipient'), async (req,res)=>{
  let recipient;
  let documents;
  if(postgresDatabaseMode){
    recipient=(await db.query('SELECT id,recipient_id,full_name,email,phone,public_profile_enabled,public_display_name FROM recipients WHERE id=$1',[req.session.userId])).rows?.[0]||null;
    documents=(await db.query(`
      SELECT d.id,d.document_id,d.document_number,d.title,d.issue_date,d.status,c.name AS category_name
      FROM documents d JOIN document_categories c ON c.id=d.category_id
      WHERE d.recipient_id=$1 ORDER BY d.created_at DESC
    `,[req.session.userId])).rows||[];
  } else {
    recipient=db.prepare('SELECT id,recipient_id,full_name,email,phone,public_profile_enabled,public_display_name FROM recipients WHERE id=?').get(req.session.userId);
    documents=db.prepare(`
      SELECT d.id,d.document_id,d.document_number,d.title,d.issue_date,d.status,c.name AS category_name
      FROM documents d JOIN document_categories c ON c.id=d.category_id
      WHERE d.recipient_id=? ORDER BY d.created_at DESC
    `).all(req.session.userId);
  }
  res.json({recipient,documents});
});

app.post('/api/admin/login', loginLimiter, async (req,res)=>{
  const email=String(req.body.email||'').trim().toLowerCase();
  const password=String(req.body.password||'');
  if(!email||!password)return res.status(401).json({error:'Invalid administrator credentials'});
  const now=new Date();
  const loginAttempt=await centralOne('SELECT attempt_count,lock_until FROM admin_login_attempts WHERE email=?',[email]);
  if(loginAttempt?.lock_until&&new Date(loginAttempt.lock_until)>now){
    return res.status(429).json({error:'Too many failed login attempts. Try again later.'});
  }
  if(loginAttempt?.lock_until&&new Date(loginAttempt.lock_until)<=now){
    await centralRun('DELETE FROM admin_login_attempts WHERE email=?',[email]);
  }
  const administrator=await centralOne(`
    SELECT a.*,r.name AS role_name,r.permissions
    FROM administrators a JOIN roles r ON r.id=a.role_id
    WHERE LOWER(a.email)=?
  `,[email]);
  if(!administrator||administrator.is_active!==1||!(await bcrypt.compare(password,administrator.password_hash))){
    const locked=await centralTransaction(async transaction=>{
      const current=await transaction.one(`SELECT attempt_count,lock_until FROM admin_login_attempts WHERE email=?${postgresDatabaseMode?' FOR UPDATE':''}`,[email]);
      if(current?.lock_until&&new Date(current.lock_until)>now)return true;
      const attempts=(current?.lock_until&&new Date(current.lock_until)<=now?0:Number(current?.attempt_count||0))+1;
      const lockUntil=attempts>=5?new Date(now.getTime()+15*60*1000).toISOString():null;
      await transaction.run(`
        INSERT INTO admin_login_attempts (email,attempt_count,lock_until,updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(email) DO UPDATE SET attempt_count=excluded.attempt_count,
          lock_until=excluded.lock_until,updated_at=excluded.updated_at
      `,[email,attempts,lockUntil,now.toISOString()]);
      return false;
    });
    if(locked)return res.status(429).json({error:'Too many failed login attempts. Try again later.'});
    return res.status(401).json({error:'Invalid administrator credentials'});
  }
  await centralTransaction(async transaction=>{
    await transaction.run('DELETE FROM admin_login_attempts WHERE email=?',[email]);
    await transaction.run('UPDATE administrators SET last_login_at=? WHERE id=?',[new Date().toISOString(),administrator.id]);
  });
  const session=await createSession('admin',administrator.id);setSessionCookie(res,session.id);
  res.json({csrfToken:session.csrfToken,administrator:{id:administrator.id,fullName:administrator.full_name,role:administrator.role_name}});
});

app.post('/api/admin/logout', requireSession('admin'), requireCsrf, async (req,res)=>{
  await destroySession(req,res);
  res.json({ok:true});
});
app.get('/api/admin/me', requireSession('admin'), async (req,res)=>{
  const adminRecord=await centralOne(`
    SELECT a.id,a.full_name,a.email,r.name AS role_name,r.permissions
    FROM administrators a JOIN roles r ON r.id=a.role_id WHERE a.id=? AND a.is_active=1
  `,[req.session.userId]);
  if(!adminRecord)return res.status(401).json({error:'Authentication required'});
  const departmentScope = await financeDepartmentScopeAsync(req);
  res.json({
    administrator:adminRecord,
    scope: departmentScope === null ? 'GLOBAL' : departmentScope ? 'DEPARTMENT' : 'LIMITED'
  });
});

app.get('/api/admin/owner-setup', requireSession('admin'), requireSuperAdmin, async (req,res)=>{
  const [items,history]=await Promise.all([centralAll(`
    SELECT item_key,title,description,required_action,verification_instructions,status,
           blocker_details,verification_evidence,last_verification_date,updated_at,
           verified_by_administrator_id,verified_at,checked_what,verification_method,
           evidence_reference,evidence_source
    FROM owner_setup_items ORDER BY id
  `),centralAll(`
    SELECT h.*,i.item_key,a.full_name AS verifier_name
    FROM owner_setup_verification_history h
    JOIN owner_setup_items i ON i.id=h.owner_setup_item_id
    LEFT JOIN administrators a ON a.id=h.verified_by_administrator_id
    ORDER BY h.id DESC LIMIT 500
  `)]);
  res.json({items,history});
});

app.put('/api/admin/owner-setup/:itemKey', requireSession('admin'), requireSuperAdmin, requireCsrf, async (req,res)=>{
  const itemKey=String(req.params.itemKey||'');
  const status=String(req.body.status||'');
  const allowed=['NOT STARTED','IN PROGRESS','CONFIGURED','VERIFIED','BLOCKED'];
  if(!allowed.includes(status))return res.status(400).json({error:'Invalid owner setup status'});
  const evidence=String(req.body.verificationEvidence||'').trim();
  const checkedWhat=String(req.body.checkedWhat||'').trim();
  const verificationMethod=String(req.body.verificationMethod||'').trim();
  const evidenceReference=String(req.body.evidenceReference||'').trim();
  const evidenceSource=String(req.body.evidenceSource||'OWNER_REPORTED').trim();
  if(!['OWNER_REPORTED','INDEPENDENTLY_VERIFIED'].includes(evidenceSource))return res.status(400).json({error:'Invalid evidence source'});
  if(status==='VERIFIED'){
    if(!evidence)return res.status(400).json({error:'Verification evidence is required before marking VERIFIED'});
    if(!checkedWhat||!verificationMethod||!evidenceReference)return res.status(400).json({error:'Checked items, verification method and evidence reference are required for VERIFIED'});
  }
  const evidenceFields=[evidence,checkedWhat,verificationMethod,evidenceReference];
  if(evidenceFields.some(value=>value.length>2000)||/(\bpassword\b|\bsession_secret\b|\bapi[_ -]?key\b|\bbearer\s+[a-z0-9._~-]+)/i.test(evidenceFields.join(' '))){
    return res.status(400).json({error:'Evidence contains invalid or potentially secret content'});
  }
  const item=await centralOne('SELECT id FROM owner_setup_items WHERE item_key=?',[itemKey]);
  if(!item)return res.status(404).json({error:'Owner setup item not found'});
  const blockerDetails=String(req.body.blockerDetails||'').trim();
  const lastVerificationDate=status==='VERIFIED'?new Date().toISOString().slice(0,10):null;
  const verifiedAt=status==='VERIFIED'?new Date().toISOString():null;
  await centralTransaction(async transaction=>{
    const previous=await transaction.one('SELECT status FROM owner_setup_items WHERE id=?',[item.id]);
    await transaction.run(`
      UPDATE owner_setup_items
      SET status=?,blocker_details=?,verification_evidence=?,
          last_verification_date=?,updated_at=?,updated_by_administrator_id=?,
          verified_by_administrator_id=?,verified_at=?,checked_what=?,
          verification_method=?,evidence_reference=?,evidence_source=?
      WHERE id=?
    `,[status,blockerDetails,evidence,lastVerificationDate,new Date().toISOString(),req.session.userId,
      status==='VERIFIED'?req.session.userId:null,status==='VERIFIED'?verifiedAt:null,
      checkedWhat,verificationMethod,evidenceReference,evidenceSource,item.id]);
    await transaction.run(`
      INSERT INTO owner_setup_verification_history
        (owner_setup_item_id,previous_status,status,verified_by_administrator_id,verified_at,
         checked_what,verification_method,evidence_reference,evidence_source,details)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,[item.id,previous?.status||null,status,status==='VERIFIED'?req.session.userId:null,
      status==='VERIFIED'?verifiedAt:new Date().toISOString(),checkedWhat,verificationMethod,
      evidenceReference,evidenceSource,JSON.stringify({blockerDetails})]);
    await auditAsync(req.session.userId,'owner.setup.update','OWNER_SETUP_ITEM',itemKey,req,
      {status,hasEvidence:Boolean(evidence)},transaction);
  });
  res.json({ok:true,itemKey,status,lastVerificationDate});
});

// Academy public and student
app.get('/api/academy/categories',async (req,res)=>res.json({categories:await academyDb.all('SELECT id,name,slug,description FROM academy_categories WHERE is_active=1 ORDER BY sort_order,name')}));
app.get('/api/academy/courses',async (req,res)=>{
  const rows=await academyDb.all(`
    SELECT c.*,cat.name AS category_name,cat.slug AS category_slug
    FROM academy_courses c JOIN academy_categories cat ON cat.id=c.category_id
    WHERE c.status='PUBLISHED' ORDER BY c.is_featured DESC,c.title
  `);
  res.json({courses:rows.map(c=>({...c,learning_objectives:safeJson(c.learning_objectives,[])}))});
});
app.get('/api/academy/courses/:slug',async (req,res)=>{
  const course=await academyDb.get(`
    SELECT c.*,cat.name AS category_name FROM academy_courses c JOIN academy_categories cat ON cat.id=c.category_id
    WHERE c.slug=? COLLATE NOCASE AND c.status='PUBLISHED'
  `,req.params.slug);
  if(!course)return res.status(404).json({error:'Published course not found'});
  const modules=await academyDb.all('SELECT id,title,description,sort_order FROM academy_modules WHERE course_id=? AND is_published=1 AND is_archived=0 ORDER BY sort_order',course.id);
  const instructors=await academyDb.all(`
    SELECT ai.full_name,ai.specialization FROM academy_course_instructors ci
    JOIN academy_instructors ai ON ai.id=ci.instructor_id AND ai.is_active=1
    WHERE ci.course_id=? ORDER BY ai.full_name
  `,course.id);
  const modulesWithLessons=await Promise.all(modules.map(async module=>({
    ...module,
    lessons:await academyDb.all('SELECT id,title,summary,duration_minutes,lesson_type,sort_order FROM academy_lessons WHERE module_id=? AND is_published=1 AND is_archived=0 ORDER BY sort_order',module.id)
  })));
  res.json({
    course:{...course,learning_objectives:safeJson(course.learning_objectives,[]),instructors},
    modules:modulesWithLessons
  });
});
app.post('/api/recipient/academy/enroll', requireSession('recipient'), requireCsrf, async (req,res)=>{
  const outcome=await academyDb.transaction(async transaction=>{
    const course=await transaction.get('SELECT * FROM academy_courses WHERE slug=? COLLATE NOCASE',String(req.body.courseSlug||''));
    if(!course||course.status!=='PUBLISHED')return {status:404,body:{error:'Published course not found'}};
    if(course.access_type!=='FREE')return {status:409,body:{error:'This course requires separate approval or payment'}};
    const existing=await transaction.get('SELECT id,status FROM academy_enrollments WHERE recipient_id=? AND course_id=?',req.session.userId,course.id);
    if(existing){
      if(['ACTIVE','COMPLETED'].includes(existing.status))return {status:200,body:{ok:true,enrollmentId:existing.id,status:existing.status,alreadyEnrolled:true}};
      return {status:409,body:{error:'An existing enrollment is not active',enrollmentStatus:existing.status}};
    }
    const now=new Date().toISOString();
    const result=await transaction.run("INSERT INTO academy_enrollments (recipient_id,course_id,status,enrollment_source,started_at) VALUES (?, ?, 'ACTIVE', 'SELF', ?)",req.session.userId,course.id,now);
    return {status:201,body:{ok:true,enrollmentId:Number(result.lastInsertRowid),status:'ACTIVE'}};
  });
  res.status(outcome.status).json(outcome.body);
});
app.get('/api/recipient/academy', requireSession('recipient'), async (req,res)=>{
  const enrollments=await academyDb.all(`
    SELECT e.id,e.status,e.started_at,e.last_lesson_id,e.last_activity_at,c.id AS course_id,c.slug,c.title,c.description,c.difficulty,c.duration_minutes,cat.name AS category_name
    FROM academy_enrollments e JOIN academy_courses c ON c.id=e.course_id JOIN academy_categories cat ON cat.id=c.category_id
    WHERE e.recipient_id=? ORDER BY e.created_at DESC
  `,req.session.userId);
  const withProgress=[];
  for(const e of enrollments){
    const total=(await academyDb.get(`
      SELECT COUNT(*) AS count FROM academy_lessons l JOIN academy_modules m ON m.id=l.module_id
      WHERE m.course_id=? AND l.is_published=1 AND l.is_archived=0 AND m.is_published=1 AND m.is_archived=0
    `,e.course_id))?.count||0;
    const completed=(await academyDb.get(`
      SELECT COUNT(*) AS count FROM academy_lesson_progress p JOIN academy_lessons l ON l.id=p.lesson_id
      JOIN academy_modules m ON m.id=l.module_id
      WHERE p.enrollment_id=? AND p.status='COMPLETED' AND m.course_id=? AND l.is_published=1 AND l.is_archived=0 AND m.is_published=1 AND m.is_archived=0
    `,e.id,e.course_id))?.count||0;
    const lastLesson=e.last_lesson_id?await academyDb.get(`
      SELECT id,title,lesson_type,summary,module_id FROM academy_lessons
      WHERE id=? AND course_id=? AND is_published=1 AND is_archived=0
    `,e.last_lesson_id,e.course_id):null;
    const finalResult=await academyDb.get('SELECT score,grade,outcome,finalized_at FROM academy_enrollment_results WHERE enrollment_id=?',e.id)||null;
    withProgress.push({...e,totalLessons:total,completedLessons:completed,pendingLessons:Math.max(0,total-completed),progressPercent:total?Math.round(completed/total*100):0,lastLesson,finalResult});
  }
  const enrollmentsResult=withProgress;
  const totalLessons=enrollmentsResult.reduce((sum,e)=>sum+e.totalLessons,0);
  const completedLessons=enrollmentsResult.reduce((sum,e)=>sum+e.completedLessons,0);
  const recentlyAccessed=await academyDb.all(`
    SELECT l.id AS lesson_id,l.title AS lesson_title,l.lesson_type,l.summary,l.duration_minutes,
      c.id AS course_id,c.title AS course_title,c.slug AS course_slug,p.status,p.updated_at AS last_accessed_at
    FROM academy_lesson_progress p JOIN academy_lessons l ON l.id=p.lesson_id
    JOIN academy_modules m ON m.id=l.module_id JOIN academy_courses c ON c.id=m.course_id
    JOIN academy_enrollments e ON e.id=p.enrollment_id
    WHERE e.recipient_id=? AND l.is_published=1 AND l.is_archived=0 AND m.is_published=1 AND m.is_archived=0
    ORDER BY p.updated_at DESC LIMIT 10
  `,req.session.userId);
  res.json({enrollments:enrollmentsResult,completedLessons,pendingLessons:Math.max(0,totalLessons-completedLessons),
    overallProgressPercent:totalLessons?Math.round(completedLessons/totalLessons*100):0,recentlyAccessed});
});

app.get('/api/recipient/academy/courses/:slug/learning', requireSession('recipient'), async (req,res)=>{
  const course=await academyDb.get('SELECT c.*,cat.name AS category_name FROM academy_courses c JOIN academy_categories cat ON cat.id=c.category_id WHERE c.slug=? COLLATE NOCASE AND c.status=\'PUBLISHED\'',req.params.slug);
  if(!course)return res.status(404).json({error:'Published course not found'});
  const enrollment=await academyDb.get('SELECT * FROM academy_enrollments WHERE recipient_id=? AND course_id=? AND status IN (\'ACTIVE\',\'COMPLETED\')',req.session.userId,course.id);
  if(!enrollment)return res.status(403).json({error:'You are not enrolled in this course'});
  const modules=await academyDb.all('SELECT * FROM academy_modules WHERE course_id=? AND is_published=1 AND is_archived=0 ORDER BY sort_order,id',course.id);
  const lessonRows=await academyDb.all(`
    SELECT l.*,m.title AS module_title,m.id AS module_db_id,m.sort_order AS module_sort
    FROM academy_lessons l JOIN academy_modules m ON m.id=l.module_id
    WHERE l.course_id=? AND l.is_published=1 AND l.is_archived=0 AND m.is_published=1 AND m.is_archived=0
    ORDER BY m.sort_order,l.sort_order,l.id
  `,course.id);
  const lessons=[];
  for(const l of lessonRows){
    const progress=await academyDb.get('SELECT status FROM academy_lesson_progress WHERE enrollment_id=? AND lesson_id=?',enrollment.id,l.id);
    const blocked=!await lessonPrerequisitesMet(enrollment.id,l);
    const resources=(await academyDb.all('SELECT id,title,resource_type,resource_url,original_filename,mime_type,byte_size,storage_key FROM academy_learning_resources WHERE lesson_id=? ORDER BY id',l.id))
      .map(resource=>({...resource,downloadUrl:resource.storage_key?`/api/recipient/academy/resources/${resource.id}/download`:resource.resource_url||null}))
      .filter(resource=>resource.downloadUrl);
    lessons.push({...l,content:blocked?'':l.content,learning_objectives:safeJson(l.learning_objectives,[]),status:progress?.status||'NOT_STARTED',blocked,module_id:l.module_db_id,resources});
  }
  const completed=lessons.filter(l=>l.status==='COMPLETED').length;
  const saved=lessons.find(l=>l.id===enrollment.last_lesson_id&&!l.blocked);
  const resumeLesson=saved||lessons.find(l=>l.status!=='COMPLETED'&&!l.blocked)||lessons.find(l=>!l.blocked)||null;
  res.json({course:{...course,learning_objectives:safeJson(course.learning_objectives,[])},modules,lessons,progressPercent:lessons.length?Math.round(completed/lessons.length*100):0,completedLessons:completed,totalLessons:lessons.length,resumeLesson,enrollmentStatus:enrollment.status});
});
app.post('/api/recipient/academy/lessons/:lessonId/access', requireSession('recipient'), requireCsrf, async (req,res)=>{
  const lesson=await academyDb.get("SELECT l.*,m.course_id FROM academy_lessons l JOIN academy_modules m ON m.id=l.module_id JOIN academy_courses c ON c.id=m.course_id WHERE l.id=? AND l.is_published=1 AND l.is_archived=0 AND m.is_published=1 AND m.is_archived=0 AND c.status='PUBLISHED'",req.params.lessonId);
  if(!lesson)return res.status(404).json({error:'Published lesson not found'});
  const enrollment=await academyDb.get('SELECT * FROM academy_enrollments WHERE recipient_id=? AND course_id=? AND status IN (\'ACTIVE\',\'COMPLETED\')',req.session.userId,lesson.course_id);
  if(!enrollment)return res.status(403).json({error:'You are not enrolled in this course'});
  if(!await lessonPrerequisitesMet(enrollment.id,lesson))return res.status(409).json({error:'Complete the lesson and module prerequisites first'});
  const now=new Date().toISOString();
  await academyDb.transaction(async transaction=>{
    await transaction.run(`
      INSERT INTO academy_lesson_progress (enrollment_id,lesson_id,status,progress_percent,started_at,updated_at)
      VALUES (?, ?, 'IN_PROGRESS', 0, ?, ?)
      ON CONFLICT(enrollment_id,lesson_id) DO UPDATE SET status=CASE WHEN academy_lesson_progress.status='COMPLETED' THEN 'COMPLETED' ELSE 'IN_PROGRESS' END,updated_at=excluded.updated_at
    `,enrollment.id,lesson.id,now,now);
    await transaction.run('UPDATE academy_enrollments SET last_lesson_id=?,last_activity_at=?,updated_at=? WHERE id=?',lesson.id,now,now,enrollment.id);
  });
  res.json({ok:true});
});
app.post('/api/recipient/academy/lessons/:lessonId/complete', requireSession('recipient'), requireCsrf, async (req,res)=>{
  const lesson=await academyDb.get("SELECT l.*,m.course_id FROM academy_lessons l JOIN academy_modules m ON m.id=l.module_id JOIN academy_courses c ON c.id=m.course_id WHERE l.id=? AND l.is_published=1 AND l.is_archived=0 AND m.is_published=1 AND m.is_archived=0 AND c.status='PUBLISHED'",req.params.lessonId);
  if(!lesson)return res.status(404).json({error:'Published lesson not found'});
  const enrollment=await academyDb.get('SELECT * FROM academy_enrollments WHERE recipient_id=? AND course_id=? AND status IN (\'ACTIVE\',\'COMPLETED\')',req.session.userId,lesson.course_id);
  if(!enrollment)return res.status(403).json({error:'You are not enrolled in this course'});
  if(!await lessonPrerequisitesMet(enrollment.id,lesson))return res.status(409).json({error:'Complete the lesson and module prerequisites first'});
  const now=new Date().toISOString();
  const progress=await academyDb.transaction(async transaction=>{
    const existing=await transaction.get("SELECT status FROM academy_lesson_progress WHERE enrollment_id=? AND lesson_id=? AND status='COMPLETED'",enrollment.id,lesson.id);
    await transaction.run(`
      INSERT INTO academy_lesson_progress (enrollment_id,lesson_id,status,progress_percent,started_at,completed_at,updated_at)
      VALUES (?, ?, 'COMPLETED', 100, ?, ?, ?)
      ON CONFLICT(enrollment_id,lesson_id) DO UPDATE SET status='COMPLETED',progress_percent=100,completed_at=COALESCE(academy_lesson_progress.completed_at,excluded.completed_at),updated_at=excluded.updated_at
    `,enrollment.id,lesson.id,now,now,now);
    const total=(await transaction.get('SELECT COUNT(*) AS count FROM academy_lessons l JOIN academy_modules m ON m.id=l.module_id WHERE m.course_id=? AND l.is_published=1 AND l.is_archived=0 AND m.is_published=1 AND m.is_archived=0',lesson.course_id)).count;
    const completed=(await transaction.get("SELECT COUNT(*) AS count FROM academy_lesson_progress p JOIN academy_lessons l ON l.id=p.lesson_id JOIN academy_modules m ON m.id=l.module_id WHERE p.enrollment_id=? AND p.status='COMPLETED' AND m.course_id=? AND l.is_published=1 AND l.is_archived=0 AND m.is_published=1 AND m.is_archived=0",enrollment.id,lesson.course_id)).count;
    const courseCompleted=total>0&&completed===total;
    await transaction.run('UPDATE academy_enrollments SET last_lesson_id=?,last_activity_at=?,status=CASE WHEN ?=1 THEN \'COMPLETED\' ELSE status END,completed_at=CASE WHEN ?=1 THEN COALESCE(completed_at,?) ELSE completed_at END,updated_at=? WHERE id=?',
      lesson.id,now,courseCompleted?1:0,courseCompleted?1:0,now,now,enrollment.id);
    return {existing,completed,total,courseCompleted};
  });
  const certificates=await autoCheckAcademyCertificates(enrollment.recipient_id,null,req);
  res.json({ok:true,duplicate:Boolean(progress.existing),progressPercent:progress.total?Math.round(progress.completed/progress.total*100):0,courseCompleted:progress.courseCompleted,certificates});
});

// Assignments
app.get('/api/recipient/academy/assignments', requireSession('recipient'), async (req,res)=>{
  const filter=String(req.query.filter||'ALL').toUpperCase();
  const rows=await academyDb.all(`
    SELECT a.*,c.title AS course_title,m.title AS module_title,
           s.id AS submission_id,s.status AS submission_status,s.submitted_at,g.obtained_marks,g.maximum_marks,g.percentage,g.letter_grade,g.feedback,g.grading_status
    FROM academy_assignments a JOIN academy_courses c ON c.id=a.course_id
    JOIN academy_enrollments e ON e.course_id=a.course_id
    LEFT JOIN academy_modules m ON m.id=a.module_id
    LEFT JOIN academy_submissions s ON s.id=(SELECT s2.id FROM academy_submissions s2 WHERE s2.assignment_id=a.id AND s2.enrollment_id=e.id ORDER BY s2.attempt_number DESC LIMIT 1)
    LEFT JOIN academy_assignment_grades g ON g.submission_id=s.id
    WHERE e.recipient_id=? AND e.status IN ('ACTIVE','COMPLETED') AND a.status='PUBLISHED'
  `,req.session.userId);
  const now=Date.now();
  const assignments=rows.map(r=>{
    const deadline=r.submission_deadline||r.due_at;
    const overdue=!r.submission_id&&deadline&&new Date(deadline).getTime()<now;
    let display=r.submission_id?(r.submission_status||'SUBMITTED'):(overdue?'OVERDUE':'PENDING');
    if(r.grading_status==='PUBLISHED')display='GRADED';
    return {...r,deadline,overdue,displayStatus:display};
  }).filter(r=>filter==='ALL'||(filter==='PENDING'&&r.displayStatus==='PENDING')||(filter==='SUBMITTED'&&['SUBMITTED','UNDER_REVIEW'].includes(r.displayStatus))||(filter==='GRADED'&&r.displayStatus==='GRADED')||(filter==='OVERDO'&&r.overdue)||(filter==='OVERDUE'&&r.overdue));
  res.json({assignments});
});
app.get('/api/recipient/academy/assignments/:id', requireSession('recipient'), async (req,res)=>{
  const assignment=await academyDb.get('SELECT a.*,c.title AS course_title FROM academy_assignments a JOIN academy_courses c ON c.id=a.course_id WHERE a.id=?',req.params.id);
  if(!assignment)return res.status(404).json({error:'Assignment not found'});
  const enrollment=await academyDb.get('SELECT id FROM academy_enrollments WHERE recipient_id=? AND course_id=? AND status IN (\'ACTIVE\',\'COMPLETED\')',req.session.userId,assignment.course_id);
  if(!enrollment)return res.status(403).json({error:'You are not enrolled in this course'});
  const submissions=await academyDb.all(`
    SELECT s.*,g.obtained_marks,g.maximum_marks,g.percentage,g.letter_grade,g.pass_status,g.feedback,g.grading_status,g.published_at
    FROM academy_submissions s LEFT JOIN academy_assignment_grades g ON g.submission_id=s.id
    WHERE s.assignment_id=? AND s.enrollment_id=? ORDER BY s.attempt_number DESC
  `,assignment.id,enrollment.id);
  const submissionsWithFiles=await Promise.all(submissions.map(async submission=>({
    ...submission,
    files:(await academyDb.all('SELECT id,original_filename,mime_type,byte_size FROM academy_submission_files WHERE submission_id=? ORDER BY id',submission.id))
      .map(file=>({...file,downloadUrl:`/api/recipient/academy/submissions/files/${file.id}`}))
  })));
  res.json({assignment,submissions:submissionsWithFiles,deadline:assignment.submission_deadline||assignment.due_at});
});
app.post('/api/recipient/academy/assignments/:id/submissions', requireSession('recipient'), requireCsrf, memoryUpload.array('files',5),async (req,res)=>{
  const assignment=await academyDb.get('SELECT * FROM academy_assignments WHERE id=?',req.params.id);
  if(!assignment||assignment.status!=='PUBLISHED')return res.status(409).json({error:'This assignment is not accepting submissions'});
  const enrollment=await academyDb.get('SELECT id FROM academy_enrollments WHERE recipient_id=? AND course_id=? AND status IN (\'ACTIVE\',\'COMPLETED\')',req.session.userId,assignment.course_id);
  if(!enrollment)return res.status(403).json({error:'You are not enrolled in this course'});
  const deadline=assignment.submission_deadline||assignment.due_at?new Date(assignment.submission_deadline||assignment.due_at):null;
  const late=deadline&&new Date()>deadline;
  if(late&&assignment.late_policy==='REJECT')return res.status(409).json({error:'Late submissions are not accepted'});
  const latest=await academyDb.get('SELECT * FROM academy_submissions WHERE assignment_id=? AND enrollment_id=? ORDER BY attempt_number DESC LIMIT 1',assignment.id,enrollment.id);
  if(latest&&latest.status==='SUBMITTED')return res.status(409).json({error:'This submission is awaiting review'});
  const attempt=(latest?.attempt_number||0)+1;
  if(attempt>(assignment.submission_limit||3))return res.status(409).json({error:'Submission attempt limit reached'});
  const response=String(req.body.responseText||'').trim();
  if(!response&&!(req.files||[]).length)return res.status(400).json({error:'Add a text response or attachment'});
  const files=(req.files||[]);
  for(const file of files){
    const extension=path.extname(file.originalname).toLowerCase();
    if(!['.pdf','.doc','.docx','.png','.jpg','.jpeg','.zip'].includes(extension))return res.status(400).json({error:'Unsupported attachment'});
    const expectedMime={'.pdf':'application/pdf','.doc':'application/msword','.docx':'application/vnd.openxmlformats-officedocument.wordprocessingml.document','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.zip':'application/zip'};
    if(file.mimetype!==expectedMime[extension]&&!(extension=== '.zip'&&['application/x-zip-compressed','application/octet-stream'].includes(file.mimetype)))return res.status(400).json({error:'Attachment MIME type does not match the file extension'});
    const validSignature=extension=== '.pdf'?file.buffer.subarray(0,5).toString()==='%PDF-':
      extension=== '.png'?file.buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):
      ['.jpg','.jpeg'].includes(extension)?file.buffer.subarray(0,3).equals(Buffer.from([255,216,255])):
      extension=== '.doc'?file.buffer.subarray(0,8).equals(Buffer.from([0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1])):
      ['.docx','.zip'].includes(extension)?file.buffer.subarray(0,2).equals(Buffer.from([0x50,0x4b])):
      null;
    if(validSignature===false)return res.status(400).json({error:'Attachment file signature is invalid'});
  }
  if(files.length&&!academyStorageProvider)return res.status(503).json({error:'Durable private Academy storage is not configured'});
  const storedFiles=[];
  try{
    for(const file of files){
      const extension=path.extname(file.originalname).toLowerCase();
      const stored=await academyStorageProvider.put({category:'assignment-uploads',buffer:file.buffer,extension});
      storedFiles.push({storageKey:stored.storageKey,file});
    }
  }catch(error){
    const cleanupErrors=[];
    for(const stored of storedFiles){
      try{await removeAcademyStoredFile('assignment-uploads',stored.storageKey);}
      catch(cleanupError){cleanupErrors.push(cleanupError);}
    }
    if(cleanupErrors.length)throw new AggregateError([error,...cleanupErrors],'Assignment upload and private-file cleanup failed');
    return res.status(503).json({error:'Private Academy storage is unavailable'});
  }
  const now=new Date().toISOString();
  let submissionId;
  try{
    submissionId=await academyDb.transaction(async transaction=>{
      const result=await transaction.run(`
        INSERT INTO academy_submissions (assignment_id,enrollment_id,attempt_number,response_text,draft_response,status,student_comment,submitted_at,late_status,current_version,updated_at)
        VALUES (?, ?, ?, ?, ?, 'SUBMITTED', ?, ?, ?, 1, ?)
      `,assignment.id,enrollment.id,attempt,response,response,String(req.body.comment||''),now,late?'LATE':'ON_TIME',now);
      const id=Number(result.lastInsertRowid);
      await transaction.run('INSERT INTO academy_submission_versions (submission_id,version_number,response_text,student_comment,submitted_at) VALUES (?,1,?,?,?)',
        id,response,String(req.body.comment||''),now);
      for(const {storageKey,file} of storedFiles){
        await transaction.run('INSERT INTO academy_submission_files (submission_id,storage_key,original_filename,mime_type,byte_size,sha256_hash) VALUES (?, ?, ?, ?, ?, ?)',
          id,storageKey,file.originalname,file.mimetype,file.size,crypto.createHash('sha256').update(file.buffer).digest('hex'));
      }
      return id;
    });
  }catch(error){
    const cleanupErrors=[];
    for(const stored of storedFiles){
      try{await removeAcademyStoredFile('assignment-uploads',stored.storageKey);}
      catch(cleanupError){cleanupErrors.push(cleanupError);}
    }
    if(cleanupErrors.length)throw new AggregateError([error,...cleanupErrors],'Assignment submission and private-file cleanup failed');
    throw error;
  }
  res.status(201).json({ok:true,submissionId,attemptNumber:attempt,lateStatus:late?'LATE':'ON_TIME'});
});

app.get('/api/recipient/academy/submissions/files/:fileId',requireSession('recipient'),async (req,res)=>{
  const file=await academyDb.get(`
    SELECT f.*,s.enrollment_id,e.recipient_id FROM academy_submission_files f
    JOIN academy_submissions s ON s.id=f.submission_id
    JOIN academy_enrollments e ON e.id=s.enrollment_id
    WHERE f.id=?
  `,req.params.fileId);
  if(!file||file.recipient_id!==req.session.userId)return res.status(404).json({error:'Submission file not found'});
  if(!academyStorageProvider)return res.status(503).json({error:'Durable private Academy storage is not configured'});
  const content=await getAcademyStoredFile('assignment-uploads',file.storage_key);
  if(!content)return res.status(404).json({error:'Submission file not found'});
  res.setHeader('Content-Type',file.mime_type||'application/octet-stream');
  res.setHeader('Content-Disposition',`attachment; filename="${safeDownloadFilename(file.original_filename)}"`);
  res.setHeader('X-Content-Type-Options','nosniff');
  res.send(content);
});
app.get('/api/admin/academy/submissions/files/:fileId',requireSession('admin'),requirePermission('academy:read'),async (req,res)=>{
  const file=await academyDb.get(`
    SELECT f.*,a.course_id FROM academy_submission_files f
    JOIN academy_submissions s ON s.id=f.submission_id
    JOIN academy_assignments a ON a.id=s.assignment_id
    WHERE f.id=?
  `,req.params.fileId);
  if(!file||!await canManageCourseAsync(req,file.course_id))return res.status(404).json({error:'Submission file not found'});
  if(!academyStorageProvider)return res.status(503).json({error:'Durable private Academy storage is not configured'});
  const content=await getAcademyStoredFile('assignment-uploads',file.storage_key);
  if(!content)return res.status(404).json({error:'Submission file not found'});
  res.setHeader('Content-Type',file.mime_type||'application/octet-stream');
  res.setHeader('Content-Disposition',`attachment; filename="${safeDownloadFilename(file.original_filename)}"`);
  res.setHeader('X-Content-Type-Options','nosniff');
  res.send(content);
});

app.post('/api/admin/academy/lessons/:id/resources',requireSession('admin'),requirePermission('academy:manage'),requireCsrf,memoryUpload.single('file'),async (req,res)=>{
  const lesson=await academyDb.get('SELECT l.*,m.course_id FROM academy_lessons l JOIN academy_modules m ON m.id=l.module_id WHERE l.id=?',req.params.id);
  if(!lesson)return res.status(404).json({error:'Lesson not found'});
  if(!await canManageCourseAsync(req,lesson.course_id))return res.status(403).json({error:'You can only manage assigned courses'});
  if(!req.file)return res.status(400).json({error:'A resource file is required'});
  const extension=path.extname(req.file.originalname).toLowerCase();
  const allowed={'.pdf':'application/pdf','.doc':'application/msword','.docx':'application/vnd.openxmlformats-officedocument.wordprocessingml.document','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.zip':'application/zip'};
  if(!allowed[extension])return res.status(400).json({error:'Unsupported resource file type'});
  if(req.file.mimetype!==allowed[extension])return res.status(400).json({error:'Resource MIME type does not match extension'});
  const signatures={
    '.pdf':req.file.buffer.subarray(0,5).toString()==='%PDF-',
    '.png':req.file.buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])),
    '.jpg':req.file.buffer.subarray(0,3).equals(Buffer.from([255,216,255])),
    '.jpeg':req.file.buffer.subarray(0,3).equals(Buffer.from([255,216,255])),
    '.doc':req.file.buffer.subarray(0,8).equals(Buffer.from([0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1])),
    '.docx':req.file.buffer.subarray(0,4).equals(Buffer.from([0x50,0x4b,0x03,0x04]))||
      req.file.buffer.subarray(0,4).equals(Buffer.from([0x50,0x4b,0x05,0x06]))||
      req.file.buffer.subarray(0,4).equals(Buffer.from([0x50,0x4b,0x07,0x08])) ,
    '.zip':req.file.buffer.subarray(0,2).equals(Buffer.from([0x50,0x4b]))
  };
  if(signatures[extension]===false)return res.status(400).json({error:'Resource file signature is invalid'});
  if(!academyStorageProvider)return res.status(503).json({error:'Durable private Academy storage is not configured'});
  let stored;
  try{stored=await academyStorageProvider.put({category:'academy-resources',buffer:req.file.buffer,extension});}
  catch(error){return res.status(503).json({error:'Private Academy storage is unavailable'});}
  const resourceType=extension=== '.pdf'?'PDF':['.png','.jpg','.jpeg'].includes(extension)?'IMAGE':'.docx'===extension||'.doc'===extension?'DOCUMENT':'OTHER';
  try{
    const result=await academyDb.run(`
      INSERT INTO academy_learning_resources (lesson_id,title,resource_type,storage_key,original_filename,mime_type,byte_size,sha256_hash,uploaded_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,lesson.id,String(req.body.title||req.file.originalname).trim(),resourceType,stored.storageKey,req.file.originalname,req.file.mimetype,req.file.size,crypto.createHash('sha256').update(req.file.buffer).digest('hex'),req.session.userId);
    res.status(201).json({ok:true,resourceId:Number(result.lastInsertRowid),storageKey:stored.storageKey});
  }catch(error){
    try{await removeAcademyStoredFile('academy-resources',stored.storageKey);}
    catch(cleanupError){throw new AggregateError([error,cleanupError],'Learning resource creation and private-file cleanup failed');}
    throw error;
  }
});
app.get('/api/recipient/academy/resources/:id/download',requireSession('recipient'),async (req,res)=>{
  const resource=await academyDb.get(`
    SELECT r.*,l.id AS lesson_id,l.course_id,l.is_published AS lesson_published,l.is_archived AS lesson_archived,m.is_published AS module_published,m.is_archived AS module_archived,m.course_id AS module_course_id
    FROM academy_learning_resources r JOIN academy_lessons l ON l.id=r.lesson_id
    JOIN academy_modules m ON m.id=l.module_id WHERE r.id=? AND r.storage_key IS NOT NULL
  `,req.params.id);
  if(!resource||resource.lesson_published!==1||resource.lesson_archived!==0||resource.module_published!==1||resource.module_archived!==0)return res.status(404).json({error:'Learning resource not found'});
  const enrolled=await academyDb.get("SELECT id FROM academy_enrollments WHERE recipient_id=? AND course_id=? AND status IN ('ACTIVE','COMPLETED')",req.session.userId,resource.module_course_id);
  if(!enrolled)return res.status(403).json({error:'You are not enrolled in this course'});
  if(!academyStorageProvider)return res.status(503).json({error:'Durable private Academy storage is not configured'});
  const content=await getAcademyStoredFile('academy-resources',resource.storage_key);
  if(!content)return res.status(404).json({error:'Learning resource file not found'});
  res.setHeader('Content-Type',resource.mime_type||'application/octet-stream');
  res.setHeader('Content-Disposition',`attachment; filename="${safeDownloadFilename(resource.original_filename||resource.title)}"`);
  res.setHeader('X-Content-Type-Options','nosniff');
  res.send(content);
});
app.get('/api/admin/academy/resources/:id/download',requireSession('admin'),requirePermission('academy:read'),async (req,res)=>{
  const resource=await academyDb.get(`
    SELECT r.*,m.course_id FROM academy_learning_resources r JOIN academy_lessons l ON l.id=r.lesson_id
    JOIN academy_modules m ON m.id=l.module_id WHERE r.id=? AND r.storage_key IS NOT NULL
  `,req.params.id);
  if(!resource||!await canManageCourseAsync(req,resource.course_id))return res.status(404).json({error:'Learning resource not found'});
  if(!academyStorageProvider)return res.status(503).json({error:'Durable private Academy storage is not configured'});
  const content=await getAcademyStoredFile('academy-resources',resource.storage_key);
  if(!content)return res.status(404).json({error:'Learning resource file not found'});
  res.setHeader('Content-Type',resource.mime_type||'application/octet-stream');
  res.setHeader('Content-Disposition',`attachment; filename="${safeDownloadFilename(resource.original_filename||resource.title)}"`);
  res.setHeader('X-Content-Type-Options','nosniff');
  res.send(content);
});

// Examinations
app.get('/api/recipient/academy/exams', requireSession('recipient'), async (req,res)=>{
  const rows=await academyDb.all(`
    SELECT e.*,c.title AS course_title,c.slug AS course_slug,en.id AS enrollment_id,en.recipient_id
    FROM academy_exams e
    JOIN academy_courses c ON c.id=e.course_id AND c.status='PUBLISHED'
    JOIN academy_enrollments en ON en.course_id=e.course_id AND en.recipient_id=?
    WHERE en.status IN ('ACTIVE','COMPLETED') AND e.status='PUBLISHED' AND e.is_published=1
    ORDER BY e.id
  `,req.session.userId);
  const now=new Date();
  const exams=await Promise.all(rows.map(async exam=>{
    const config=await getExamQuestionSet(exam);
    const eligibility=await examEligibility({...exam,id:exam.enrollment_id},exam);
    const attempts=await academyDb.all(`
      SELECT id,attempt_number,status,started_at,expires_at,submitted_at,score,max_score,passed
      FROM academy_exam_attempts WHERE exam_id=? AND enrollment_id=? ORDER BY attempt_number DESC
    `,exam.id,exam.enrollment_id);
    const active=attempts.find(attempt=>attempt.status==='IN_PROGRESS'&&new Date(attempt.expires_at)>now);
    const latest=attempts[0]||null;
    let unavailableReason=config.errors[0]||(!active?eligibility.reasons[0]:'')||'';
    if(!unavailableReason&&exam.scheduled_start&&now<new Date(exam.scheduled_start))unavailableReason='The examination has not started yet';
    if(!unavailableReason&&exam.scheduled_end&&now>new Date(exam.scheduled_end))unavailableReason='The examination has ended';
    if(!unavailableReason&&!active&&attempts.length>=exam.attempts_allowed)unavailableReason='Maximum examination attempts reached';
    if(!unavailableReason&&!active&&latest?.submitted_at&&exam.retake_wait_minutes>0&&
      now.getTime()-new Date(latest.submitted_at).getTime()<exam.retake_wait_minutes*60000){
      unavailableReason='The retake waiting period has not ended';
    }
    const visibleResult=exam.result_visibility!=='MANUAL_RELEASE';
    return {
      id:exam.id,title:exam.title,instructions:exam.instructions,course_id:exam.course_id,
      course_title:exam.course_title,course_slug:exam.course_slug,duration_minutes:exam.duration_minutes,
      total_marks:exam.total_marks,passing_score:exam.passing_score,question_count:exam.question_count,
      attempts_allowed:exam.attempts_allowed,retake_wait_minutes:exam.retake_wait_minutes,
      scheduled_start:exam.scheduled_start,scheduled_end:exam.scheduled_end,
      attempt_count:attempts.length,
      canStart:!unavailableReason,
      unavailableReason,
      activeAttempt:active?{id:active.id,attempt_number:active.attempt_number}:null,
      latestAttempt:latest?{
        id:latest.id,attempt_number:latest.attempt_number,status:latest.status,submitted_at:latest.submitted_at,
        score:visibleResult&&latest.status==='GRADED'?latest.score:null,
        max_score:visibleResult&&latest.status==='GRADED'?latest.max_score:null,
        passed:visibleResult&&latest.status==='GRADED'?Boolean(latest.passed):null
      }:null,
      attemptHistory:attempts.map(attempt=>({
        attempt_number:attempt.attempt_number,status:attempt.status,submitted_at:attempt.submitted_at,
        score:visibleResult&&attempt.status==='GRADED'?attempt.score:null,
        max_score:visibleResult&&attempt.status==='GRADED'?attempt.max_score:null,
        passed:visibleResult&&attempt.status==='GRADED'?Boolean(attempt.passed):null
      }))
    };
  }));
  res.json({exams});
});
app.post('/api/recipient/academy/exams/:id/start', requireSession('recipient'), requireCsrf, async (req,res)=>{
  const exam=await academyDb.get(`
    SELECT e.*,c.status AS course_status FROM academy_exams e
    JOIN academy_courses c ON c.id=e.course_id
    WHERE e.id=? AND e.status='PUBLISHED' AND e.is_published=1
  `,req.params.id);
  if(!exam||exam.course_status!=='PUBLISHED')return res.status(404).json({error:'Published exam not found'});
  const enrollment=await academyDb.get('SELECT id,recipient_id,status FROM academy_enrollments WHERE recipient_id=? AND course_id=? AND status IN (\'ACTIVE\',\'COMPLETED\')',req.session.userId,exam.course_id);
  if(!enrollment)return res.status(403).json({error:'You are not enrolled in this course'});
  const configured=await getExamQuestionSet(exam);
  if(configured.errors.length)return res.status(409).json({error:'This examination is not configured for student access',details:configured.errors});
  const now=new Date();
  if(exam.scheduled_start&&now<new Date(exam.scheduled_start))return res.status(409).json({error:'The examination has not started yet'});
  if(exam.scheduled_end&&now>new Date(exam.scheduled_end))return res.status(409).json({error:'The examination has ended'});
  const active=await academyDb.get("SELECT * FROM academy_exam_attempts WHERE exam_id=? AND enrollment_id=? AND status='IN_PROGRESS' ORDER BY attempt_number DESC LIMIT 1",exam.id,enrollment.id);
  const makeStudentQuestions=async ()=>{
    const questions=await Promise.all(configured.questions.map(async question=>({
      id:question.id,question_type:question.question_type,prompt:question.prompt,marks:question.marks,
      options:exam.randomize_options
        ? await academyDb.all('SELECT id,option_text FROM academy_question_options WHERE question_id=? ORDER BY random()',question.id)
        : question.options
    })));
    if(exam.randomize_questions){
      for(let index=questions.length-1;index>0;index--){
        const swap=crypto.randomInt(index+1);
        [questions[index],questions[swap]]=[questions[swap],questions[index]];
      }
    }
    return questions;
  };
  const savedAnswers=async attemptId=>(await academyDb.all('SELECT question_id,answer_json FROM academy_exam_answers WHERE attempt_id=?',attemptId)).map(answer=>{
    let value;
    try{value=JSON.parse(answer.answer_json);}catch(_){value=answer.answer_json;}
    return {questionId:answer.question_id,answer:value};
  });
  if(active&&new Date(active.expires_at)>now){
    const questions=await makeStudentQuestions();
    return res.json({ok:true,resumed:true,attemptId:active.id,expiresAt:active.expires_at,questions,answers:await savedAnswers(active.id)});
  }
  if(active&&new Date(active.expires_at)<=now){
    await academyDb.run("UPDATE academy_exam_attempts SET status='EXPIRED',submitted_at=?,auto_submitted=1 WHERE id=?",now.toISOString(),active.id);
  }
  const eligibility=await examEligibility(enrollment,exam);
  if(!eligibility.eligible)return res.status(409).json({error:eligibility.reasons[0],details:eligibility.reasons});
  const attempts=await academyDb.get('SELECT attempt_number,submitted_at FROM academy_exam_attempts WHERE exam_id=? AND enrollment_id=? ORDER BY attempt_number DESC LIMIT 1',exam.id,enrollment.id);
  const count=(await academyDb.get('SELECT COUNT(*) AS count FROM academy_exam_attempts WHERE exam_id=? AND enrollment_id=?',exam.id,enrollment.id)).count;
  if(count>=exam.attempts_allowed)return res.status(409).json({error:'Maximum examination attempts reached'});
  if(attempts?.submitted_at&&exam.retake_wait_minutes>0&&now.getTime()-new Date(attempts.submitted_at).getTime()<exam.retake_wait_minutes*60000){
    return res.status(409).json({error:'The retake waiting period has not ended'});
  }
  const expires=new Date(now.getTime()+exam.duration_minutes*60000).toISOString();
  const result=await academyDb.run("INSERT INTO academy_exam_attempts (exam_id,enrollment_id,attempt_number,status,started_at,expires_at,max_score) VALUES (?, ?, ?, 'IN_PROGRESS', ?, ?, ?)",exam.id,enrollment.id,count+1,now.toISOString(),expires,exam.total_marks);
  res.status(201).json({ok:true,resumed:false,attemptId:Number(result.lastInsertRowid),expiresAt:expires,questions:await makeStudentQuestions(),answers:[]});
});
app.post('/api/recipient/academy/exam-attempts/:id/answers', requireSession('recipient'), requireCsrf, async (req,res)=>{
  const attempt=await academyDb.get('SELECT * FROM academy_exam_attempts WHERE id=?',req.params.id);
  if(!attempt)return res.status(404).json({error:'Exam attempt not found'});
  const enrollment=await academyDb.get('SELECT recipient_id,course_id FROM academy_enrollments WHERE id=?',attempt.enrollment_id);
  if(!enrollment||enrollment.recipient_id!==req.session.userId)return res.status(403).json({error:'You can only answer your own examination'});
  if(attempt.status!=='IN_PROGRESS'||new Date(attempt.expires_at)<=new Date())return res.status(409).json({error:'This examination is closed'});
  const questionId=Number(req.body.questionId);
  const answer=req.body.answerJson??req.body.answer;
  if(!Number.isSafeInteger(questionId)||questionId<=0||answer===undefined||answer===null)return res.status(400).json({error:'Question and answer are required'});
  const encoded=JSON.stringify(answer);
  if(encoded.length>10000)return res.status(400).json({error:'The supplied answer is too long'});
  const linked=await academyDb.get(`
    SELECT q.id FROM academy_exam_questions eq
    JOIN academy_question_bank_items q ON q.id=eq.question_id
    JOIN academy_exams e ON e.id=eq.exam_id
    WHERE eq.exam_id=? AND q.id=? AND q.course_id=e.course_id AND e.course_id=?
  `,attempt.exam_id,questionId,enrollment.course_id);
  if(!linked)return res.status(400).json({error:'Question does not belong to this examination'});
  await academyDb.run(`
    INSERT INTO academy_exam_answers (attempt_id,question_id,answer_json) VALUES (?, ?, ?)
    ON CONFLICT(attempt_id,question_id) DO UPDATE SET answer_json=excluded.answer_json
  `,attempt.id,questionId,encoded);
  res.json({ok:true});
});
app.post('/api/recipient/academy/exam-attempts/:id/submit', requireSession('recipient'), requireCsrf, async (req,res)=>{
  const attempt=await academyDb.get('SELECT * FROM academy_exam_attempts WHERE id=?',req.params.id);
  if(!attempt)return res.status(404).json({error:'Exam attempt not found'});
  const enrollment=await academyDb.get('SELECT recipient_id,course_id FROM academy_enrollments WHERE id=?',attempt.enrollment_id);
  if(!enrollment||enrollment.recipient_id!==req.session.userId)return res.status(403).json({error:'You can only submit your own examination'});
  if(['SUBMITTED','GRADED','EXPIRED'].includes(attempt.status))return res.status(409).json({error:'This examination has already been submitted'});
  const exam=await academyDb.get('SELECT * FROM academy_exams WHERE id=?',attempt.exam_id);
  if(!exam||exam.course_id!==enrollment.course_id)return res.status(409).json({error:'Examination enrollment is invalid'});
  const configured=await getExamQuestionSet(exam);
  if(configured.errors.length)return res.status(409).json({error:'Examination configuration changed during this attempt'});
  const answers=new Map((await academyDb.all('SELECT question_id,answer_json FROM academy_exam_answers WHERE attempt_id=?',attempt.id)).map(answer=>[answer.question_id,answer.answer_json]));
  let score=0,hasManualQuestions=false;
  const answerUpdates=[];
  const manualAnswerIds=[];
  for(const question of configured.questions){
    const raw=answers.get(question.id);
    const maximum=question.marks;
    if(!['MULTIPLE_CHOICE','TRUE_FALSE','FILL_BLANK'].includes(question.question_type)){
      hasManualQuestions=true;
      if(raw!==undefined)manualAnswerIds.push(question.id);
      continue;
    }
    let supplied=null;
    if(raw!==undefined){try{supplied=JSON.parse(raw);}catch(_){supplied=raw;}}
    let correct=false;
    if(question.question_type==='MULTIPLE_CHOICE'||question.question_type==='TRUE_FALSE'){
      const selected=await academyDb.get('SELECT is_correct FROM academy_question_options WHERE question_id=? AND option_text=? COLLATE NOCASE',question.id,String(supplied??'').trim());
      correct=Boolean(selected?.is_correct);
    }else{
      let accepted;
      try{accepted=JSON.parse(question.answer_key_json||'null');}catch(_){accepted=question.answer_key_json;}
      const values=Array.isArray(accepted)?accepted:[accepted];
      correct=values.some(value=>String(value??'').trim().toLowerCase()===String(supplied??'').trim().toLowerCase());
    }
    const awarded=correct?maximum:0;
    score+=awarded;
    if(raw!==undefined)answerUpdates.push({awarded,questionId:question.id});
  }
  const now=new Date();
  const expired=now>new Date(attempt.expires_at);
  const status=hasManualQuestions?'SUBMITTED':'GRADED';
  const passed=hasManualQuestions?null:(score/Number(exam.total_marks)*100>=Number(exam.passing_score)?1:0);
  await academyDb.transaction(async transaction=>{
    for(const questionId of manualAnswerIds){
      await transaction.run('UPDATE academy_exam_answers SET is_auto_graded=0 WHERE attempt_id=? AND question_id=?',attempt.id,questionId);
    }
    for(const answer of answerUpdates){
      await transaction.run('UPDATE academy_exam_answers SET awarded_marks=?,is_auto_graded=1 WHERE attempt_id=? AND question_id=?',answer.awarded,attempt.id,answer.questionId);
    }
    await transaction.run(`
      UPDATE academy_exam_attempts SET status=?,submitted_at=?,auto_submitted=?,score=?,passed=?,
        graded_at=CASE WHEN ?='GRADED' THEN ? ELSE NULL END WHERE id=?
    `,status,now.toISOString(),expired?1:0,score,passed,status,now.toISOString(),attempt.id);
  });
  const resultVisible=exam.result_visibility!=='MANUAL_RELEASE'&&!hasManualQuestions;
  const certificates=status==='GRADED'?await autoCheckAcademyCertificates(enrollment.recipient_id,null,req):{individual:[],final:[]};
  res.json({
    ok:true,autoSubmitted:expired,attemptId:attempt.id,status,
    result:resultVisible?{score,maxScore:exam.total_marks,percentage:score/Number(exam.total_marks)*100,passed:Boolean(passed)}:null,
    message:hasManualQuestions?'Your examination was submitted and is waiting for instructor grading.':'Your examination was graded.',
    certificates
  });
});

// Admin dashboard and Academy management
app.get('/api/admin/dashboard', requireSession('admin'), async (req,res)=>{
  const admin = await administrator(req);
  if (!admin) return res.status(401).json({ error: 'Authentication required' });
  const scope = await financeDepartmentScopeAsync(req);
  const globalScope = scope === null;
  const access = {
    recipients: globalScope && administratorHasPermission(admin, 'recipients:read'),
    credentials: globalScope && administratorHasPermission(admin, 'documents:read'),
    academy: globalScope && administratorHasPermission(admin, 'academy:read'),
    organization: administratorHasPermission(admin, 'account.view'),
    administrators: globalScope && administratorHasPermission(admin, 'account.view'),
    audit: globalScope && administratorHasPermission(admin, 'audit:read'),
    analytics: globalScope && administratorHasPermission(admin, 'analytics:read')
  };
  const count = async (sql, ...args) => (await centralOne(sql, args))?.count;
  const verificationTrend = access.credentials
    ? await centralAll(postgresDatabaseMode
      ? `SELECT to_char(created_at, 'YYYY-MM-DD') AS date,COUNT(*) AS count
         FROM verification_attempts
         WHERE created_at>=CURRENT_TIMESTAMP-INTERVAL '29 days'
         GROUP BY to_char(created_at, 'YYYY-MM-DD') ORDER BY to_char(created_at, 'YYYY-MM-DD')`
      : `SELECT date(created_at) AS date,COUNT(*) AS count
         FROM verification_attempts
         WHERE date(created_at)>=date('now','-29 days')
         GROUP BY date(created_at) ORDER BY date(created_at)`)
    : [];
  const countValues = await Promise.all([
    access.recipients ? count('SELECT COUNT(*) AS count FROM recipients') : Promise.resolve(null),
    access.recipients ? count('SELECT COUNT(*) AS count FROM recipients WHERE password_hash IS NOT NULL') : Promise.resolve(null),
    access.administrators ? count('SELECT COUNT(*) AS count FROM administrators WHERE is_active=1') : Promise.resolve(null),
    access.academy ? count('SELECT COUNT(*) AS count FROM academy_courses') : Promise.resolve(null),
    access.academy ? count('SELECT COUNT(*) AS count FROM academy_enrollments') : Promise.resolve(null),
    access.credentials ? count('SELECT COUNT(*) AS count FROM documents') : Promise.resolve(null),
    access.credentials ? count("SELECT COUNT(*) AS count FROM documents WHERE status IN ('APPROVED','ISSUED','VERIFIED')") : Promise.resolve(null),
    access.credentials ? count("SELECT COUNT(*) AS count FROM documents WHERE status='PENDING_APPROVAL'") : Promise.resolve(null),
    access.credentials ? count("SELECT COUNT(*) AS count FROM documents WHERE status='REVOKED'") : Promise.resolve(null),
    access.credentials ? count("SELECT COUNT(*) AS count FROM documents WHERE status='SUSPENDED'") : Promise.resolve(null),
    access.credentials ? count(postgresDatabaseMode
      ? 'SELECT COUNT(*) AS count FROM documents WHERE expiry_date IS NOT NULL AND expiry_date<CURRENT_DATE'
      : "SELECT COUNT(*) AS count FROM documents WHERE expiry_date IS NOT NULL AND expiry_date<date('now')") : Promise.resolve(null),
    access.credentials ? count('SELECT COUNT(*) AS count FROM verification_attempts') : Promise.resolve(null),
    access.credentials ? count("SELECT COUNT(*) AS count FROM credential_correction_requests WHERE status='SUBMITTED'") : Promise.resolve(null)
  ]);
  const [
    recipientsCount, registeredCount, administratorCount, courseCount, enrollmentCount,
    documentCount, verifiedCount, pendingCount, revokedCount, suspendedCount,
    expiredCount, verificationCount, correctionCount
  ] = countValues;
  res.json({
    access,
    scope: scope === null ? 'GLOBAL' : scope ? 'DEPARTMENT' : 'LIMITED',
    recipients: recipientsCount,
    registeredUsers: registeredCount,
    activeUsers: registeredCount,
    administrators: administratorCount,
    courses: courseCount,
    registrations: enrollmentCount,
    documents: documentCount,
    verified: verifiedCount,
    pending: pendingCount,
    revoked: revokedCount,
    suspended: suspendedCount,
    expired: expiredCount,
    verifications: verificationCount,
    correctionRequests: correctionCount,
    recentVerifications: access.credentials
      ? await centralAll('SELECT result_status,query_value,created_at FROM verification_attempts ORDER BY created_at DESC LIMIT 10')
      : [],
    recentAudit: access.audit
      ? await centralAll('SELECT l.action,l.entity_type,l.entity_id,l.created_at,a.full_name AS administrator_name FROM audit_logs l LEFT JOIN administrators a ON a.id=l.administrator_id ORDER BY l.created_at DESC LIMIT 10')
      : [],
    issuanceTrend:[],
    verificationTrend
  });
});
app.get('/api/admin/analytics/overview',requireSession('admin'),requirePermission('analytics:read'),async (req,res)=>{
  const from=req.query.from?String(req.query.from):null;
  const to=req.query.to?String(req.query.to):null;
  const dateFilter=(column)=>{
    if(postgresDatabaseMode){
      if(from&&to)return {clause:` AND ${column}::date BETWEEN ? AND ?`,values:[from,to]};
      if(from)return {clause:` AND ${column}::date>=?`,values:[from]};
      if(to)return {clause:` AND ${column}::date<=?`,values:[to]};
      return {clause:'',values:[]};
    }
    if(!from&&!to)return {clause:'',values:[]};
    if(from&&to)return {clause:` AND date(${column}) BETWEEN date(?) AND date(?)`,values:[from,to]};
    if(from)return {clause:` AND date(${column})>=date(?)`,values:[from]};
    return {clause:` AND date(${column})<=date(?)`,values:[to]};
  };
  const count=async(table,column='created_at')=>{
    const filter=dateFilter(column);
    return (await centralOne(`SELECT COUNT(*) AS count FROM ${table} WHERE 1=1${filter.clause}`,filter.values))?.count;
  };
  const statusCount=async(table,statusColumn,status,column='created_at')=>{
    const filter=dateFilter(column);
    return (await centralOne(`SELECT COUNT(*) AS count FROM ${table} WHERE ${statusColumn}=?${filter.clause}`,[status,...filter.values]))?.count;
  };
  const successfulFilter=dateFilter('confirmed_at');
  const expenseFilter=dateFilter('expense_date');
  const refundFilter=dateFilter('created_at');
  const revenue=(await centralOne(`SELECT COALESCE(SUM(amount_minor),0) AS total FROM finance_payments WHERE status='SUCCESSFUL'${successfulFilter.clause}`,successfulFilter.values))?.total;
  const expenses=(await centralOne(`SELECT COALESCE(SUM(amount_minor),0) AS total FROM finance_expenses WHERE status IN ('APPROVED','PAID')${expenseFilter.clause}`,expenseFilter.values))?.total;
  const refunds=(await centralOne(`SELECT COALESCE(SUM(amount_minor),0) AS total FROM finance_refunds WHERE status='COMPLETED'${refundFilter.clause}`,refundFilter.values))?.total;
  const organization = await Promise.all([
    count('recipients'),count('crm_customer_profiles'),count('organization_employees'),count('academy_enrollments'),
    count('academy_instructors'),count('unified_departments'),count('crm_projects')
  ]);
  const crm = await Promise.all([
    count('crm_orders'),
    centralOne(`SELECT COUNT(*) AS count FROM crm_orders WHERE status NOT IN ('CANCELLED','CLOSED','COMPLETED','REJECTED')${dateFilter('created_at').clause}`,dateFilter('created_at').values).then(row=>row?.count),
    count('crm_quotations'),
    statusCount('crm_quotations','status','APPROVED')
  ]);
  const academy = await Promise.all([
    count('academy_enrollments'),statusCount('academy_enrollments','status','COMPLETED'),
    count('academy_exams'),count('academy_certificate_issuances')
  ]);
  const support = await Promise.all([
    count('support_tickets'),
    centralOne(`SELECT COUNT(*) AS count FROM support_tickets WHERE status NOT IN ('RESOLVED','CLOSED')${dateFilter('created_at').clause}`,dateFilter('created_at').values).then(row=>row?.count),
    count('support_complaints')
  ]);
  const outstanding=(await centralOne('SELECT COALESCE(SUM(outstanding_minor),0) AS total FROM finance_invoices'))?.total;
  res.json({
    period:{from,to},
    organization:{
      users:organization[0],customers:organization[1],employees:organization[2],students:organization[3],
      instructors:organization[4],departments:organization[5],projects:organization[6]
    },
    crm:{orders:crm[0],activeOrders:crm[1],quotations:crm[2],approvedQuotations:crm[3]},
    academy:{enrollments:academy[0],completedEnrollments:academy[1],exams:academy[2],certificates:academy[3]},
    support:{tickets:support[0],openTickets:support[1],complaints:support[2]},
    finance:{revenueMinor:revenue,expensesMinor:expenses,refundsMinor:refunds,profitMinor:Number(revenue||0)-Number(expenses||0)-Number(refunds||0),outstandingInvoicesMinor:outstanding}
  });
});
app.get('/api/admin/analytics/csv',requireSession('admin'),requirePermission('analytics:read'),async (req,res)=>{
  const section=String(req.query.section||'organization').toLower;
  const snapshot=await centralOne('SELECT COUNT(*) AS users FROM recipients');
  const count=async sql=> (await centralOne(sql))?.count;
  const rows={
    organization:[['metric','value'],['users',snapshot.users],['customers',await count('SELECT COUNT(*) AS count FROM crm_customer_profiles')],['employees',await count('SELECT COUNT(*) AS count FROM organization_employees')],['departments',await count('SELECT COUNT(*) AS count FROM unified_departments')]],
    crm:[['metric','value'],['orders',await count('SELECT COUNT(*) AS count FROM crm_orders')],['projects',await count('SELECT COUNT(*) AS count FROM crm_projects')],['quotations',await count('SELECT COUNT(*) AS count FROM crm_quotations')]],
    academy:[['metric','value'],['enrollments',await count('SELECT COUNT(*) AS count FROM academy_enrollments')],['exams',await count('SELECT COUNT(*) AS count FROM academy_exams')],['certificates',await count('SELECT COUNT(*) AS count FROM academy_certificate_issuances')]],
    finance:[['metric','value'],['invoices',await count('SELECT COUNT(*) AS count FROM finance_invoices')],['payments',await count('SELECT COUNT(*) AS count FROM finance_payments')],['refunds',await count('SELECT COUNT(*) AS count FROM finance_refunds')]],
    support:[['metric','value'],['tickets',await count('SELECT COUNT(*) AS count FROM support_tickets')],['complaints',await count('SELECT COUNT(*) AS count FROM support_complaints')]]
  };
  const selected=rows[section]||rows.organization;
  res.type('text/csv').attachment(`infinity-creators-${section}.csv`).send(selected.map(row=>row.map(value=>`"${String(value).replace(/"/g,'""')}"`).join(',')).join('\n'));
});
app.get('/api/ai/status',(req,res)=>{
  res.json({available:false,status:'BLOCKED_BY_EXTERNAL_DEPENDENCY',assistant:'Infinity Creators AI Assistant',runtime:process.env.AI_RUNTIME||null,modelConfigured:Boolean(process.env.AI_MODEL_PATH&&fs.existsSync(process.env.AI_MODEL_PATH)),message:'AI runtime/model integration is not available until a supported local runtime and model are configured and tested.'});
});
app.get('/api/admin/recipients', requireSession('admin'), requirePermission('recipients:read'), async (req,res)=>{
  res.json({recipients:await centralAll('SELECT id,recipient_id,full_name,email,phone,public_profile_enabled,created_at FROM recipients ORDER BY created_at DESC LIMIT 200')});
});

async function evaluateAcademyCourseReadiness(courseId) {
  const course=await academyDb.get('SELECT * FROM academy_courses WHERE id=?',courseId);
  if(!course)return null;
  let objectives=[];
  try{
    const parsed=JSON.parse(course.learning_objectives||'[]');
    if(Array.isArray(parsed))objectives=parsed.map(item=>String(item).trim()).filter(Boolean);
  }catch(_){}
  const modules=await academyDb.all(`
    SELECT m.id,m.title,m.description,m.is_published,
      (SELECT COUNT(*) FROM academy_lessons l WHERE l.module_id=m.id AND l.is_archived=0) AS lesson_count
    FROM academy_modules m
    WHERE m.course_id=? AND m.is_archived=0 ORDER BY m.sort_order,m.id
  `,course.id);
  const lessons=await academyDb.all(`
    SELECT l.id,l.module_id,l.title,l.summary,l.content,l.is_published,
      (SELECT COUNT(*) FROM academy_learning_resources r WHERE r.lesson_id=l.id) AS resource_count
    FROM academy_lessons l
    JOIN academy_modules m ON m.id=l.module_id
    WHERE m.course_id=? AND m.is_archived=0 AND l.is_archived=0
    ORDER BY m.sort_order,l.sort_order,l.id
  `,course.id);
  const requirements=await academyDb.get('SELECT * FROM academy_course_requirements WHERE course_id=?',course.id);
  const activeInstructorCount=(await academyDb.get(`
    SELECT COUNT(DISTINCT i.id) AS count FROM academy_course_instructors ci
    JOIN academy_instructors i ON i.id=ci.instructor_id AND i.is_active=1
    WHERE ci.course_id=?
  `,course.id)).count;
  const exams=await academyDb.all("SELECT * FROM academy_exams WHERE course_id=? AND status='PUBLISHED' AND is_published=1",course.id);
  const configuredExams=await Promise.all(exams.map(exam=>getExamQuestionSet(exam)));
  const validPublishedExam=exams.some((exam,index)=>
    exam.duration_minutes>0&&exam.attempts_allowed>0&&exam.passing_score>=0&&exam.passing_score<=100&&configuredExams[index].errors.length===0);
  const allLessonsPublished=modules.length>0&&lessons.length>0&&
    modules.every(module=>module.is_published===1&&module.lesson_count>0)&&
    lessons.every(lesson=>lesson.is_published===1);
  const lessonsHaveMaterials=lessons.length>0&&lessons.every(lesson=>
    String(lesson.content||'').trim().length>0||lesson.resource_count>0);
  const syllabusReady=modules.length>0&&modules.every(module=>
    String(module.title||'').trim().length>0&&module.lesson_count>0);
  const lessonSummariesPresent=lessons.length>0&&lessons.every(lesson=>String(lesson.summary||'').trim().length>0);
  const checklist=[
    {key:'description',label:'Course description',ready:Boolean(String(course.description||'').trim()),details:'A course description is required.'},
    {key:'learningOutcomes',label:'Learning outcomes',ready:objectives.length>0,details:`${objectives.length} learning outcome(s) recorded.`},
    {key:'duration',label:'Course duration',ready:Number(course.duration_minutes)>0,details:`${Number(course.duration_minutes)||0} minutes recorded.`},
    {key:'instructor',label:'Active course instructor',ready:activeInstructorCount>0,details:`${activeInstructorCount} active instructor(s) assigned.`},
    {key:'syllabus',label:'Syllabus outline',ready:syllabusReady,details:`${modules.length} active module(s), ${lessons.length} active lesson(s); outline is based on the configured module and lesson titles.`},
    {key:'lessons',label:'Required lessons published',ready:allLessonsPublished,details:`${lessons.filter(lesson=>lesson.is_published===1).length} of ${lessons.length} active lessons are published; every active module must contain a published lesson.`},
    {key:'lessonSummaries',label:'Lesson summaries',ready:lessonSummariesPresent,details:`${lessons.filter(lesson=>String(lesson.summary||'').trim()).length} of ${lessons.length} lessons have summaries.`},
    {key:'materials',label:'Learning material present',ready:lessonsHaveMaterials,details:`${lessons.filter(lesson=>String(lesson.content||'').trim()||lesson.resource_count>0).length} of ${lessons.length} lessons have lesson content or an attached learning resource; quality still requires administrator review.`},
    {key:'requirements',label:'Certificate requirements configured',ready:Boolean(requirements),details:requirements?'Course-specific completion criteria are recorded.':'Course-specific completion criteria have not been explicitly configured.'},
    {key:'examination',label:'Published examination ready',ready:validPublishedExam,details:validPublishedExam?'At least one published examination has a complete question set and valid marking configuration.':'A published examination with a complete, course-specific question set and marking configuration is required.'}
  ];
  return {
    courseId:course.id,courseTitle:course.title,status:course.status,ready:checklist.every(item=>item.ready),
    checklist,outline:modules.map(module=>({title:module.title,lessons:lessons.filter(lesson=>lesson.module_id===module.id).map(lesson=>lesson.title)}))
  };
}

app.get('/api/admin/academy/courses', requireSession('admin'), requirePermission('academy:read'), async (req,res)=>{
  const allowed=new Set(await managedCourseIdsAsync(req));
  const courses=await Promise.all((await academyDb.all('SELECT c.*,cat.name AS category_name FROM academy_courses c JOIN academy_categories cat ON c.id=c.category_id ORDER BY c.updated_at DESC'))
    .filter(course=>allowed.has(course.id)).map(async course=>({
      ...course,
      readiness:await evaluateAcademyCourseReadiness(course.id),
      instructors:await academyDb.all(`
        SELECT ai.id,ai.full_name FROM academy_course_instructors ci
        JOIN academy_instructors ai ON ai.id=ci.instructor_id WHERE ci.course_id=? AND ai.is_active=1 ORDER BY ai.full_name
      `,course.id),
      lesson_count:(await academyDb.get(`
        SELECT COUNT(*) AS count FROM academy_lessons l JOIN academy_modules m ON m.id=l.module_id
        WHERE m.course_id=? AND m.is_published=1 AND m.is_archived=0 AND l.is_published=1 AND l.is_archived=0
      `,course.id)).count,
      exam_count:(await academyDb.get("SELECT COUNT(*) AS count FROM academy_exams WHERE course_id=? AND status='PUBLISHED' AND is_published=1",course.id)).count,
      active_question_count:(await academyDb.get('SELECT COUNT(*) AS count FROM academy_question_bank_items WHERE course_id=? AND is_active=1',course.id)).count
    })));
  res.json({courses});
});
app.get('/api/admin/academy/courses/:id/readiness',requireSession('admin'),requirePermission('academy:read'),async (req,res)=>{
  const course=await academyDb.get('SELECT id FROM academy_courses WHERE id=? OR slug=?',req.params.id,req.params.id);
  if(!course)return res.status(404).json({error:'Course not found'});
  if(!await canManageCourseAsync(req,course.id))return res.status(403).json({error:'You can only view readiness for assigned courses'});
  res.json({readiness:await evaluateAcademyCourseReadiness(course.id)});
});
app.get('/api/admin/academy/courses/:id/requirements', requireSession('admin'), requirePermission('academy:read'), async (req,res)=>{
  const course=await academyDb.get('SELECT id FROM academy_courses WHERE id=? OR slug=?',req.params.id,req.params.id);
  if(!course)return res.status(404).json({error:'Course not found'});
  if(!await canManageCourseAsync(req,course.id))return res.status(403).json({error:'You can only view assigned courses'});
  const requirements=await academyDb.get('SELECT * FROM academy_course_requirements WHERE course_id=?',course.id)||{
    course_id:course.id,require_all_lessons:1,require_exam_pass:1,require_final_project:1,
    minimum_approved_assignments:0,minimum_overall_score:60,minimum_progress:100,minimum_attendance:0,minimum_final_score:60
  };
  res.json({requirements});
});
app.put('/api/admin/academy/courses/:id/requirements', requireSession('admin'), requirePermission('academy:manage'), requireCsrf, async (req,res)=>{
  const course=await academyDb.get('SELECT id FROM academy_courses WHERE id=? OR slug=?',req.params.id,req.params.id);
  if(!course)return res.status(404).json({error:'Course not found'});
  if(!await canManageCourseAsync(req,course.id))return res.status(403).json({error:'You can only manage assigned courses'});
  const approved=Number(req.body.minimumApprovedAssignments);
  const overall=Number(req.body.minimumOverallScore);
  const progress=Number(req.body.minimumProgress);
  const attendance=Number(req.body.minimumAttendance);
  const finalScore=Number(req.body.minimumFinalScore);
  if(!Number.isInteger(approved)||approved<0||approved>100||
      ![overall,progress,attendance,finalScore].every(value=>Number.isFinite(value)&&value>=0&&value<=100)){
    return res.status(400).json({error:'Certificate score and progress requirements must be between 0 and 100'});
  }
  const values=[
    req.body.requireAllLessons?1:0,req.body.requireExamPass?1:0,req.body.requireFinalProject?1:0,
    approved,overall,progress,attendance,finalScore,req.session.userId,new Date().toISOString(),course.id
  ];
  await academyDb.run(`
    INSERT INTO academy_course_requirements
      (course_id,require_all_lessons,require_exam_pass,require_final_project,minimum_approved_assignments,
       minimum_overall_score,minimum_progress,minimum_attendance,minimum_final_score,updated_by,updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(course_id) DO UPDATE SET
      require_all_lessons=excluded.require_all_lessons,require_exam_pass=excluded.require_exam_pass,
      require_final_project=excluded.require_final_project,minimum_approved_assignments=excluded.minimum_approved_assignments,
      minimum_overall_score=excluded.minimum_overall_score,minimum_progress=excluded.minimum_progress,
      minimum_attendance=excluded.minimum_attendance,minimum_final_score=excluded.minimum_final_score,
      updated_by=excluded.updated_by,updated_at=excluded.updated_at
  `,course.id,...values.slice(0,3),...values.slice(3,10));
  const enrolledStudents=await academyDb.all("SELECT DISTINCT recipient_id FROM academy_enrollments WHERE course_id=? AND status IN ('ACTIVE','COMPLETED')",course.id);
  for(const student of enrolledStudents)await autoCheckAcademyCertificates(student.recipient_id,req.session.userId,req);
  res.json({ok:true});
});
app.get('/api/admin/academy/enrollments', requireSession('admin'), requirePermission('academy:read'), async (req,res)=>{
  const allowed=new Set(await managedCourseIdsAsync(req));
  const enrollments=(await academyDb.all(`
    SELECT e.id,e.status,e.enrolled_at,r.id AS recipient_database_id,r.recipient_id,r.full_name,c.id AS course_id,c.slug AS course_slug,c.title AS course_title,
      (SELECT score FROM academy_enrollment_results result WHERE result.enrollment_id=e.id) AS final_score,
      (SELECT outcome FROM academy_enrollment_results result WHERE result.enrollment_id=e.id) AS final_outcome
    FROM academy_enrollments e JOIN recipients r ON r.id=e.recipient_id JOIN academy_courses c ON c.id=e.course_id
    ORDER BY e.enrolled_at DESC LIMIT 500
  `)).filter(row=>allowed.has(row.course_id));
  res.json({enrollments});
});
app.post('/api/admin/academy/enrollments', requireSession('admin'), requirePermission('academy:manage'), requireCsrf, async (req,res)=>{
  const courseId=Number(req.body.courseId),recipientId=Number(req.body.recipientId);
  if(!await canManageCourseAsync(req,courseId))return res.status(403).json({error:'You can only manage assigned courses'});
  const course=await academyDb.get("SELECT id FROM academy_courses WHERE id=? AND status='PUBLISHED'",courseId);
  const recipient=await academyDb.get('SELECT id FROM recipients WHERE id=?',recipientId);
  if(!course||!recipient)return res.status(400).json({error:'A published course and valid student account are required'});
  const existing=await academyDb.get('SELECT id,status FROM academy_enrollments WHERE recipient_id=? AND course_id=?',recipientId,courseId);
  if(existing)return res.status(409).json({error:'An enrollment already exists',enrollmentId:existing.id,status:existing.status});
  const now=new Date().toISOString();
  const result=await academyDb.run("INSERT INTO academy_enrollments (recipient_id,course_id,status,enrollment_source,started_at,approved_by,approved_at) VALUES (?, ?, 'ACTIVE', 'ADMIN', ?, ?, ?)",recipientId,courseId,now,req.session.userId,now);
  res.status(201).json({ok:true,enrollmentId:Number(result.lastInsertRowid),status:'ACTIVE'});
});
app.post('/api/admin/academy/enrollments/:id/status', requireSession('admin'), requirePermission('academy:manage'), requireCsrf, async (req,res)=>{
  const enrollment=await academyDb.get('SELECT * FROM academy_enrollments WHERE id=?',req.params.id);
  if(!enrollment)return res.status(404).json({error:'Enrollment not found'});
  if(!await canManageCourseAsync(req,enrollment.course_id))return res.status(403).json({error:'You can only manage assigned courses'});
  const status=String(req.body.status||'').toUpperCase();
  if(!['ACTIVE','SUSPENDED','CANCELLED'].includes(status))return res.status(400).json({error:'Enrollment status must be active, suspended or cancelled'});
  await academyDb.run('UPDATE academy_enrollments SET status=?,updated_at=? WHERE id=?',status,new Date().toISOString(),enrollment.id);
  const certificates=status==='ACTIVE'?await autoCheckAcademyCertificates(enrollment.recipient_id,req.session.userId,req):{individual:[],final:[]};
  res.json({ok:true,status,certificates});
});
app.get('/api/admin/academy/progress',requireSession('admin'),requirePermission('academy:read'),async (req,res)=>{
  const allowed=new Set(await managedCourseIdsAsync(req));
  const requestedCourse=req.query.courseId?Number(req.query.courseId):null;
  if(requestedCourse&&!allowed.has(requestedCourse))return res.status(403).json({error:'You can only view assigned courses'});
  const search=String(req.query.search||'').trim().toLowerCase();
  const rows=(await academyDb.all(`
    SELECT e.id,e.status AS enrollment_status,e.last_activity_at,r.recipient_id AS student_number,r.full_name,
      c.id AS course_id,c.title AS course_title,
      (SELECT COUNT(*) FROM academy_lessons l JOIN academy_modules m ON m.id=l.module_id
        WHERE m.course_id=c.id AND m.is_published=1 AND m.is_archived=0 AND l.is_published=1 AND l.is_archived=0) AS total_lessons,
      (SELECT COUNT(*) FROM academy_lesson_progress p JOIN academy_lessons l ON l.id=p.lesson_id JOIN academy_modules m ON m.id=l.module_id
        WHERE p.enrollment_id=e.id AND p.status='COMPLETED' AND m.is_published=1 AND m.is_archived=0 AND l.is_published=1 AND l.is_archived=0) AS completed_lessons
    FROM academy_enrollments e JOIN recipients r ON r.id=e.recipient_id JOIN academy_courses c ON c.id=e.course_id
    WHERE (? IS NULL OR c.id=?)
    ORDER BY r.full_name,c.title
  `,requestedCourse,requestedCourse))
    .filter(row=>allowed.has(row.course_id)&&(!search||row.full_name.toLowerCase().includes(search)||row.student_number.toLowerCase().includes(search)||row.course_title.toLowerCase().includes(search)))
    .map(row=>({...row,progressPercent:row.total_lessons?Math.round(row.completed_lessons/row.total_lessons*100):0}));
  res.json({students:rows,statistics:{
    enrollments:rows.length,
    completed:rows.filter(row=>row.enrollment_status==='COMPLETED').length,
    active:rows.filter(row=>row.enrollment_status==='ACTIVE').length
  }});
});
app.post('/api/admin/academy/courses', requireSession('admin'), requirePermission('academy:manage'), requireCsrf, async (req,res)=>{
  if(!await canManageAllAcademyCoursesAsync(req))return res.status(403).json({error:'Only Academy administrators can create courses'});
  const title=String(req.body.title||'').trim(),slug=String(req.body.slug||'').trim().toLowerCase().replace(/[^a-z0-9]+/g,'-');
  const description=String(req.body.description||'').trim(),categoryId=Number(req.body.categoryId);
  if(!title||!slug||!description||!categoryId)return res.status(400).json({error:'Title, slug, description and category are required'});
  if(await academyDb.get('SELECT id FROM academy_courses WHERE slug=?',slug))return res.status(409).json({error:'Course slug already exists'});
  const result=await academyDb.run(`
    INSERT INTO academy_courses (category_id,slug,title,description,learning_objectives,difficulty,duration_minutes,access_type,price_minor,currency,status,is_featured,created_by)
    VALUES (?, ?, ?, ?, '[]', 'BEGINNER', 0, 'FREE', 0, 'USD', 'DRAFT', 0, ?)
  `,categoryId,slug,title,description,req.session.userId);
  res.status(201).json({ok:true,courseId:Number(result.lastInsertRowid),slug,status:'DRAFT'});
});
app.put('/api/admin/academy/courses/:id', requireSession('admin'), requirePermission('academy:manage'), requireCsrf, async (req,res)=>{
  const course=await academyDb.get('SELECT * FROM academy_courses WHERE id=? OR slug=?',req.params.id,req.params.id);
  if(!course)return res.status(404).json({error:'Course not found'});
  if(!await canManageCourseAsync(req,course.id))return res.status(403).json({error:'You can only manage assigned courses'});
  const title=String(req.body.title||'').trim(),description=String(req.body.description||'').trim();
  const categoryId=Number(req.body.categoryId),duration=Number(req.body.durationMinutes);
  const difficulty=String(req.body.difficulty||'').toUpperCase();
  const objectives=Array.isArray(req.body.learningObjectives)?req.body.learningObjectives.map(item=>String(item).trim()).filter(Boolean):[];
  if(!title||!description||!Number.isInteger(categoryId)||!Number.isInteger(duration)||duration<0||
      !['BEGINNER','INTERMEDIATE','ADVANCED'].includes(difficulty)||objectives.length>50||
      !await academyDb.get('SELECT id FROM academy_categories WHERE id=? AND is_active=1',categoryId)){
    return res.status(400).json({error:'Provide a valid course title, description, category, difficulty, duration and learning outcomes'});
  }
  await academyDb.run(`
    UPDATE academy_courses SET title=?,description=?,category_id=?,difficulty=?,duration_minutes=?,
      learning_objectives=?,updated_at=? WHERE id=?
  `,title,description,categoryId,difficulty,duration,JSON.stringify(objectives),new Date().toISOString(),course.id);
  res.json({ok:true,courseId:course.id});
});
app.post('/api/admin/academy/courses/:id/status', requireSession('admin'), requirePermission('academy:manage'), requireCsrf, async (req,res)=>{
  const course=await academyDb.get('SELECT * FROM academy_courses WHERE id=? OR slug=?',req.params.id,req.params.id);
  if(!course)return res.status(404).json({error:'Course not found'});
  if(!await canManageCourseAsync(req,course.id))return res.status(403).json({error:'You can only manage assigned courses'});
  const status=String(req.body.status||'').toUpperCase();
  if(!['DRAFT','PUBLISHED','ARCHIVED'].includes(status))return res.status(400).json({error:'Invalid course status'});
  if(status==='PUBLISHED'){
    const readiness=await evaluateAcademyCourseReadiness(course.id);
    if(!readiness.ready)return res.status(409).json({error:'Course is not ready to publish',readiness});
  }
  await academyDb.run('UPDATE academy_courses SET status=?,updated_at=? WHERE id=?',status,new Date().toISOString(),course.id);
  res.json({ok:true,status});
});
app.get('/api/admin/academy/courses/:id/modules', requireSession('admin'), requirePermission('academy:read'), async (req,res)=>{
  const course=await academyDb.get('SELECT * FROM academy_courses WHERE id=? OR slug=?',req.params.id,req.params.id);
  if(!course)return res.status(404).json({error:'Course not found'});
  if(!await canManageCourseAsync(req,course.id))return res.status(403).json({error:'You can only view assigned courses'});
  const modules=await academyDb.all(`
    SELECT m.*,
      (SELECT COUNT(*) FROM academy_lessons l WHERE l.module_id=m.id AND l.is_archived=0) AS lesson_count,
      (SELECT COUNT(*) FROM academy_lesson_progress p JOIN academy_lessons l ON l.id=p.lesson_id
        WHERE l.module_id=m.id AND p.status='COMPLETED') AS completed_progress_records
    FROM academy_modules m WHERE m.course_id=? ORDER BY m.sort_order,m.id
  `,course.id);
  res.json({course,modules});
});
app.post('/api/admin/academy/courses/:id/modules', requireSession('admin'), requirePermission('academy:manage'), requireCsrf, async (req,res)=>{
  const course=await academyDb.get('SELECT * FROM academy_courses WHERE id=? OR slug=?',req.params.id,req.params.id);
  if(!course)return res.status(404).json({error:'Course not found'});
  if(!await canManageCourseAsync(req,course.id))return res.status(403).json({error:'You can only manage assigned courses'});
  const title=String(req.body.title||'').trim();
  if(!title)return res.status(400).json({error:'Module title is required'});
  const maximum=(await academyDb.get('SELECT COALESCE(MAX(sort_order),0) AS value FROM academy_modules WHERE course_id=?',course.id)).value;
  const sortOrder=req.body.sortOrder===undefined?maximum+10:Number(req.body.sortOrder);
  if(!Number.isInteger(sortOrder)||sortOrder<0)return res.status(400).json({error:'Module sequence must be a non-negative integer'});
  const prerequisites=Array.isArray(req.body.prerequisiteModuleIds)?req.body.prerequisiteModuleIds.map(Number):[];
  if(prerequisites.some(id=>!Number.isInteger(id)||id<=0)||new Set(prerequisites).size!==prerequisites.length)return res.status(400).json({error:'Invalid module prerequisite'});
  for(const prerequisiteId of prerequisites){
    if(prerequisiteId===Number(req.params.id)||!await academyDb.get('SELECT id FROM academy_modules WHERE id=? AND course_id=? AND is_archived=0',prerequisiteId,course.id)){
      return res.status(400).json({error:'Every prerequisite must be another active module in this course'});
    }
  }
  const result=await academyDb.run("INSERT INTO academy_modules (course_id,title,description,sort_order,is_published,is_archived,prerequisite_module_ids) VALUES (?, ?, ?, ?, ?, 0, ?)",course.id,title,String(req.body.description||''),sortOrder,req.body.isPublished?1:0,JSON.stringify(prerequisites));
  res.status(201).json({ok:true,moduleId:Number(result.lastInsertRowid)});
});
app.put('/api/admin/academy/modules/:id',requireSession('admin'),requirePermission('academy:manage'),requireCsrf,async (req,res)=>{
  const module=await academyDb.get('SELECT * FROM academy_modules WHERE id=?',req.params.id);
  if(!module)return res.status(404).json({error:'Module not found'});
  if(!await canManageCourseAsync(req,module.course_id))return res.status(403).json({error:'You can only manage assigned courses'});
  const title=req.body.title===undefined?module.title:String(req.body.title).trim();
  const description=req.body.description===undefined?module.description:String(req.body.description);
  const sortOrder=req.body.sortOrder===undefined?module.sort_order:Number(req.body.sortOrder);
  const prerequisites=req.body.prerequisiteModuleIds===undefined?safeJson(module.prerequisite_module_ids,[]):req.body.prerequisiteModuleIds.map(Number);
  if(!title||!Number.isInteger(sortOrder)||sortOrder<0||!Array.isArray(prerequisites)||prerequisites.some(id=>!Number.isInteger(id)||id<=0)||new Set(prerequisites).size!==prerequisites.length){
    return res.status(400).json({error:'Invalid module title, sequence or prerequisites'});
  }
  for(const prerequisiteId of prerequisites){
    if(prerequisiteId===module.id||!await academyDb.get('SELECT id FROM academy_modules WHERE id=? AND course_id=? AND is_archived=0',prerequisiteId,module.course_id)){
      return res.status(400).json({error:'Every prerequisite must be another active module in this course'});
    }
  }
  if(sortOrder!==module.sort_order&&await academyDb.get('SELECT id FROM academy_modules WHERE course_id=? AND sort_order=? AND id<>?',module.course_id,sortOrder,module.id)){
    return res.status(409).json({error:'That module sequence is already in use'});
  }
  await academyDb.run('UPDATE academy_modules SET title=?,description=?,sort_order=?,prerequisite_module_ids=?,updated_at=? WHERE id=?',
    title,description,sortOrder,JSON.stringify(prerequisites),new Date().toISOString(),module.id);
  res.json({ok:true,moduleId:module.id});
});
app.post('/api/admin/academy/courses/:id/modules/reorder',requireSession('admin'),requirePermission('academy:manage'),requireCsrf,async (req,res)=>{
  const course=await academyDb.get('SELECT id FROM academy_courses WHERE id=? OR slug=?',req.params.id,req.params.id);
  if(!course)return res.status(404).json({error:'Course not found'});
  if(!await canManageCourseAsync(req,course.id))return res.status(403).json({error:'You can only manage assigned courses'});
  const ids=req.body.moduleIds;
  if(!Array.isArray(ids)||ids.some(id=>!Number.isInteger(Number(id)))||new Set(ids.map(Number)).size!==ids.length)return res.status(400).json({error:'Provide a unique ordered list of module IDs'});
  const actual=(await academyDb.all('SELECT id FROM academy_modules WHERE course_id=?',course.id)).map(row=>row.id);
  if(ids.length!==actual.length||ids.some(id=>!actual.includes(Number(id))))return res.status(400).json({error:'The reorder list must include every module in this course'});
  await academyDb.transaction(async transaction=>{
    await transaction.run('UPDATE academy_modules SET sort_order=-sort_order-1 WHERE course_id=?',course.id);
    for(const [index,id] of ids.entries())await transaction.run('UPDATE academy_modules SET sort_order=?,updated_at=? WHERE id=? AND course_id=?',(index+1)*10,new Date().toISOString(),Number(id),course.id);
  });
  res.json({ok:true});
});
app.post('/api/admin/academy/modules/:id/status',requireSession('admin'),requirePermission('academy:manage'),requireCsrf,async (req,res)=>{
  const module=await academyDb.get('SELECT * FROM academy_modules WHERE id=?',req.params.id);
  if(!module)return res.status(404).json({error:'Module not found'});
  if(!await canManageCourseAsync(req,module.course_id))return res.status(403).json({error:'You can only manage assigned courses'});
  const action=String(req.body.action||'').toUpperCase();
  if(!['PUBLISH','UNPUBLISH','ARCHIVE','RESTORE'].includes(action))return res.status(400).json({error:'Invalid module action'});
  const changes={PUBLISH:[1,0],UNPUBLISH:[0,0],ARCHIVE:[0,1],RESTORE:[0,0]}[action];
  await academyDb.run('UPDATE academy_modules SET is_published=?,is_archived=?,updated_at=? WHERE id=?',changes[0],changes[1],new Date().toISOString(),module.id);
  res.json({ok:true,isPublished:changes[0]===1,isArchived:changes[1]===1});
});
app.get('/api/admin/academy/modules/:id/lessons', requireSession('admin'), requirePermission('academy:read'), async (req,res)=>{
  const module=await academyDb.get('SELECT * FROM academy_modules WHERE id=?',req.params.id);
  if(!module)return res.status(404).json({error:'Module not found'});
  if(!await canManageCourseAsync(req,module.course_id))return res.status(403).json({error:'You can only view assigned courses'});
  res.json({module,lessons:await academyDb.all('SELECT * FROM academy_lessons WHERE module_id=? AND is_archived=0 ORDER BY sort_order',module.id)});
});
app.post('/api/admin/academy/modules/:id/lessons',requireSession('admin'),requirePermission('academy:manage'),requireCsrf,async (req,res)=>{
  const module=await academyDb.get('SELECT * FROM academy_modules WHERE id=? AND is_archived=0',req.params.id);
  if(!module)return res.status(404).json({error:'Active module not found'});
  if(!await canManageCourseAsync(req,module.course_id))return res.status(403).json({error:'You can only manage assigned courses'});
  const title=String(req.body.title||'').trim();
  const lessonType=String(req.body.lessonType||'TEXT').toUpperCase();
  if(!title||!['TEXT','VIDEO','PDF','IMAGE','RESOURCE','PRACTICAL','EXTERNAL'].includes(lessonType))return res.status(400).json({error:'Lesson title and valid lesson type are required'});
  const maximum=(await academyDb.get('SELECT COALESCE(MAX(sort_order),0) AS value FROM academy_lessons WHERE module_id=?',module.id)).value;
  const sortOrder=req.body.sortOrder===undefined?maximum+10:Number(req.body.sortOrder);
  const duration=Number(req.body.durationMinutes||0);
  if(req.body.prerequisiteLessonIds!==undefined&&!Array.isArray(req.body.prerequisiteLessonIds))return res.status(400).json({error:'Lesson prerequisites must be an array'});
  const prerequisites=Array.isArray(req.body.prerequisiteLessonIds)?req.body.prerequisiteLessonIds.map(Number):[];
  if(!Number.isInteger(sortOrder)||sortOrder<0||!Number.isInteger(duration)||duration<0)return res.status(400).json({error:'Invalid lesson sequence or estimated duration'});
  for(const prerequisiteId of prerequisites){
    if(!await academyDb.get('SELECT id FROM academy_lessons WHERE id=? AND course_id=? AND is_archived=0',prerequisiteId,module.course_id))return res.status(400).json({error:'Every prerequisite must be an active lesson in this course'});
  }
  const objectives=Array.isArray(req.body.learningObjectives)?req.body.learningObjectives.map(String):[];
  const result=await academyDb.run(`
    INSERT INTO academy_lessons (module_id,course_id,title,summary,content,lesson_type,learning_objectives,prerequisite_lesson_ids,duration_minutes,sort_order,is_preview,is_published,is_archived)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
  `,module.id,module.course_id,title,String(req.body.description||req.body.summary||''),String(req.body.content||''),lessonType,JSON.stringify(objectives),JSON.stringify(prerequisites),duration,sortOrder,req.body.isPreview?1:0,req.body.isPublished?1:0);
  res.status(201).json({ok:true,lessonId:Number(result.lastInsertRowid)});
});
app.put('/api/admin/academy/lessons/:id',requireSession('admin'),requirePermission('academy:manage'),requireCsrf,async (req,res)=>{
  const lesson=await academyDb.get('SELECT * FROM academy_lessons WHERE id=?',req.params.id);
  if(!lesson)return res.status(404).json({error:'Lesson not found'});
  if(!await canManageCourseAsync(req,lesson.course_id))return res.status(403).json({error:'You can only manage assigned courses'});
  const title=req.body.title===undefined?lesson.title:String(req.body.title).trim();
  const type=req.body.lessonType===undefined?lesson.lesson_type:String(req.body.lessonType).toUpperCase();
  const duration=req.body.durationMinutes===undefined?lesson.duration_minutes:Number(req.body.durationMinutes);
  const sortOrder=req.body.sortOrder===undefined?lesson.sort_order:Number(req.body.sortOrder);
  if(req.body.prerequisiteLessonIds!==undefined&&!Array.isArray(req.body.prerequisiteLessonIds))return res.status(400).json({error:'Lesson prerequisites must be an array'});
  const prerequisites=req.body.prerequisiteLessonIds===undefined?safeJson(lesson.prerequisite_lesson_ids,[]):req.body.prerequisiteLessonIds.map(Number);
  if(!title||!['TEXT','VIDEO','PDF','IMAGE','RESOURCE','PRACTICAL','EXTERNAL'].includes(type)||!Number.isInteger(duration)||duration<0||!Number.isInteger(sortOrder)||sortOrder<0){
    return res.status(400).json({error:'Invalid lesson title, type, duration or sequence'});
  }
  for(const prerequisiteId of prerequisites){
    if(prerequisiteId===lesson.id||!await academyDb.get('SELECT id FROM academy_lessons WHERE id=? AND course_id=? AND is_archived=0',prerequisiteId,lesson.course_id)){
      return res.status(400).json({error:'Every prerequisite must be another active lesson in this course'});
    }
  }
  if(sortOrder!==lesson.sort_order&&await academyDb.get('SELECT id FROM academy_lessons WHERE module_id=? AND sort_order=? AND id<>?',lesson.module_id,sortOrder,lesson.id)){
    return res.status(409).json({error:'That lesson sequence is already in use'});
  }
  await academyDb.run(`
    UPDATE academy_lessons SET title=?,summary=?,content=?,lesson_type=?,learning_objectives=?,prerequisite_lesson_ids=?,
      duration_minutes=?,sort_order=?,updated_at=? WHERE id=?
  `,title,req.body.description===undefined?lesson.summary:String(req.body.description),req.body.content===undefined?lesson.content:String(req.body.content),
    type,JSON.stringify(req.body.learningObjectives===undefined?safeJson(lesson.learning_objectives,[]):req.body.learningObjectives),
    JSON.stringify(prerequisites),duration,sortOrder,new Date().toISOString(),lesson.id);
  res.json({ok:true,lessonId:lesson.id});
});
app.post('/api/admin/academy/lessons/:id/status',requireSession('admin'),requirePermission('academy:manage'),requireCsrf,async (req,res)=>{
  const lesson=await academyDb.get('SELECT * FROM academy_lessons WHERE id=?',req.params.id);
  if(!lesson)return res.status(404).json({error:'Lesson not found'});
  if(!await canManageCourseAsync(req,lesson.course_id))return res.status(403).json({error:'You can only manage assigned courses'});
  const action=String(req.body.action||'').toUpperCase();
  if(!['PUBLISH','UNPUBLISH','ARCHIVE','RESTORE'].includes(action))return res.status(400).json({error:'Invalid lesson action'});
  const changes={PUBLISH:[1,0],UNPUBLISH:[0,0],ARCHIVE:[0,1],RESTORE:[0,0]}[action];
  await academyDb.run('UPDATE academy_lessons SET is_published=?,is_archived=?,updated_at=? WHERE id=?',changes[0],changes[1],new Date().toISOString(),lesson.id);
  res.json({ok:true,isPublished:changes[0]===1,isArchived:changes[1]===1});
});
app.post('/api/admin/academy/modules/:moduleId/lessons/reorder',requireSession('admin'),requirePermission('academy:manage'),requireCsrf,async (req,res)=>{
  const module=await academyDb.get('SELECT * FROM academy_modules WHERE id=?',req.params.moduleId);
  if(!module)return res.status(404).json({error:'Module not found'});
  if(!await canManageCourseAsync(req,module.course_id))return res.status(403).json({error:'You can only manage assigned courses'});
  const ids=req.body.lessonIds;
  if(!Array.isArray(ids)||ids.some(id=>!Number.isInteger(Number(id)))||new Set(ids.map(Number)).size!==ids.length){
    return res.status(400).json({error:'Provide a unique ordered list of lesson IDs'});
  }
  const actual=(await academyDb.all('SELECT id FROM academy_lessons WHERE module_id=?',module.id)).map(row=>row.id);
  if(ids.length!==actual.length||ids.some(id=>!actual.includes(Number(id))))return res.status(400).json({error:'The reorder list must include every lesson in this module'});
  await academyDb.transaction(async transaction=>{
    await transaction.run('UPDATE academy_lessons SET sort_order=-sort_order-1 WHERE module_id=?',module.id);
    for(const [index,id] of ids.entries())await transaction.run('UPDATE academy_lessons SET sort_order=?,updated_at=? WHERE id=? AND module_id=?',(index+1)*10,new Date().toISOString(),Number(id),module.id);
  });
  res.json({ok:true});
});
app.delete('/api/admin/academy/lessons/:id',requireSession('admin'),requirePermission('academy:manage'),requireCsrf,async (req,res)=>{
  const lesson=await academyDb.get('SELECT * FROM academy_lessons WHERE id=?',req.params.id);
  if(!lesson)return res.status(404).json({error:'Lesson not found'});
  if(!await canManageCourseAsync(req,lesson.course_id))return res.status(403).json({error:'You can only manage assigned courses'});
  if(await academyDb.get('SELECT 1 FROM academy_lesson_progress WHERE lesson_id=? LIMIT 1',lesson.id)){
    await academyDb.run('UPDATE academy_lessons SET is_published=0,is_archived=1,updated_at=? WHERE id=?',new Date().toISOString(),lesson.id);
    return res.json({ok:true,archived:true});
  }
  const resources=await academyDb.all('SELECT storage_key FROM academy_learning_resources WHERE lesson_id=? AND storage_key IS NOT NULL',lesson.id);
  await academyDb.transaction(async transaction=>{
    await transaction.run('DELETE FROM academy_learning_resources WHERE lesson_id=?',lesson.id);
    await transaction.run('DELETE FROM academy_lessons WHERE id=?',lesson.id);
  });
  for(const resource of resources)await removeAcademyStoredFile('academy-resources',resource.storage_key);
  res.json({ok:true,deleted:true});
});

// Assignments
app.get('/api/admin/academy/assignments', requireSession('admin'), requirePermission('academy:read'), async (req,res)=>{
  const allowed=new Set(await managedCourseIdsAsync(req));
  const assignments=(await academyDb.all(`
    SELECT a.*,c.id AS course_id,c.title AS course_title,
      (SELECT COUNT(*) FROM academy_submissions s WHERE s.assignment_id=a.id) AS submission_count,
      (SELECT COUNT(*) FROM academy_submissions s WHERE s.assignment_id=a.id AND s.status IN ('SUBMITTED','UNDER_REVIEW')) AS pending_review_count
    FROM academy_assignments a JOIN academy_courses c ON c.id=a.course_id ORDER BY a.updated_at DESC
  `)).filter(row=>allowed.has(row.course_id));
  res.json({assignments});
});
app.post('/api/admin/academy/assignments', requireSession('admin'), requirePermission('academy:manage'), requireCsrf, async (req,res)=>{
  const courseId=Number(req.body.courseId),title=String(req.body.title||'').trim(),instructions=String(req.body.instructions||req.body.description||'').trim();
  if(!courseId||!title||!instructions)return res.status(400).json({error:'Course, title and instructions are required'});
  if(!await canManageCourseAsync(req,courseId))return res.status(403).json({error:'You can only manage assigned courses'});
  const max=Number(req.body.maximumMarks||100),passing=Number(req.body.passingMarks||0);
  if(!Number.isFinite(max)||max<=0||passing<0||passing>max)return res.status(400).json({error:'Invalid marks configuration'});
  const moduleId=req.body.moduleId?Number(req.body.moduleId):null;
  const lessonId=req.body.lessonId?Number(req.body.lessonId):null;
  if(moduleId&&!await academyDb.get('SELECT id FROM academy_modules WHERE id=? AND course_id=?',moduleId,courseId))return res.status(400).json({error:'Module must belong to the selected course'});
  if(lessonId&&!await academyDb.get('SELECT id FROM academy_lessons WHERE id=? AND course_id=? AND (? IS NULL OR module_id=?)',lessonId,courseId,moduleId,moduleId))return res.status(400).json({error:'Lesson must belong to the selected course and module'});
  const assignmentType=String(req.body.assignmentType||'WRITTEN').toUpperCase();
  if(!['WRITTEN','PRACTICAL','RESEARCH','PROGRAMMING','GRAPHIC_DESIGN','DOCUMENT_PREPARATION','FILE_SUBMISSION'].includes(assignmentType)){
    return res.status(400).json({error:'Invalid assignment type'});
  }
  const deadline=req.body.submissionDeadline?new Date(String(req.body.submissionDeadline)):null;
  if(deadline&&Number.isNaN(deadline.getTime()))return res.status(400).json({error:'Invalid submission deadline'});
  let assignmentId;
  do{assignmentId=`ASM-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;}
  while(await academyDb.get('SELECT id FROM academy_assignments WHERE assignment_id=?',assignmentId));
  const deadlineIso=deadline?deadline.toISOString():null;
  const status=req.body.status==='PUBLISHED'?'PUBLISHED':'DRAFT';
  const result=await academyDb.run(`
    INSERT INTO academy_assignments (assignment_id,course_id,module_id,lesson_id,title,instructions,description,learning_objective,submission_formats_json,allowed_file_formats,due_at,submission_deadline,max_score,passing_marks,issue_date,submission_limit,max_upload_size_bytes,late_policy,late_penalty_percent,assignment_type,is_final_project,status,is_published,created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, '', '[]', '[]', ?, ?, ?, ?, ?, 3, 26214400, 'ALLOW_WITHOUT_PENALTY', 0, ?, ?, ?, ?, ?)
  `,assignmentId,courseId,moduleId,lessonId,title,instructions,String(req.body.description||instructions),
    deadlineIso,deadlineIso,max,passing,new Date().toISOString(),assignmentType,
    req.body.isFinalProject?1:0,status,status==='PUBLISHED'?1:0,req.session.userId);
  res.status(201).json({ok:true,id:Number(result.lastInsertRowid),assignmentId,status});
});
app.get('/api/admin/academy/submissions', requireSession('admin'), requirePermission('academy:read'), async (req,res)=>{
  const allowed=new Set(await managedCourseIdsAsync(req));
  const status=String(req.query.status||'').trim().toUpperCase();
  const submissions=await Promise.all((await academyDb.all(`
    SELECT s.*,a.title AS assignment_title,a.max_score,c.id AS course_id,c.title AS course_title,
      r.full_name,r.recipient_id AS student_number,g.obtained_marks,g.maximum_marks,g.percentage,g.letter_grade,g.grading_status
    FROM academy_submissions s JOIN academy_assignments a ON a.id=s.assignment_id
    JOIN academy_enrollments e ON e.id=s.enrollment_id JOIN recipients r ON r.id=e.recipient_id JOIN academy_courses c ON c.id=a.course_id
    LEFT JOIN academy_assignment_grades g ON g.submission_id=s.id
    ORDER BY s.submitted_at DESC
  `)).filter(row=>allowed.has(row.course_id)&&(!status||row.status===status)).map(async row=>({
    ...row,
    files:(await academyDb.all('SELECT id,original_filename,mime_type,byte_size FROM academy_submission_files WHERE submission_id=? ORDER BY id',row.id))
      .map(file=>({...file,downloadUrl:`/api/admin/academy/submissions/files/${file.id}`}))
  })));
  res.json({submissions});
});
app.post('/api/admin/academy/submissions/:id/grade', requireSession('admin'), requirePermission('academy:manage'), requireCsrf, async (req,res)=>{
  const submission=await academyDb.get(`
    SELECT s.*,a.course_id,a.max_score,a.passing_marks,a.title AS assignment_title,e.recipient_id
    FROM academy_submissions s JOIN academy_assignments a ON a.id=s.assignment_id JOIN academy_enrollments e ON e.id=s.enrollment_id
    WHERE s.id=?
  `,req.params.id);
  if(!submission)return res.status(404).json({error:'Submission not found'});
  if(!await canManageCourseAsync(req,submission.course_id))return res.status(403).json({error:'You can only grade assigned courses'});
  const obtained=Number(req.body.obtainedMarks),maximum=Number(req.body.maximumMarks||submission.max_score);
  if(!Number.isFinite(obtained)||obtained<0||obtained>maximum)return res.status(400).json({error:'Invalid obtained marks'});
  const percentage=maximum?obtained/maximum*100:0;
  const publish=req.body.publish===true||req.body.publish==='true';
  const now=new Date().toISOString();
  await academyDb.transaction(async transaction=>{
    await transaction.run(`
    INSERT INTO academy_assignment_grades (submission_id,obtained_marks,maximum_marks,percentage,letter_grade,pass_status,feedback,private_notes,grading_status,graded_by,graded_at,published_at,updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(submission_id) DO UPDATE SET obtained_marks=excluded.obtained_marks,maximum_marks=excluded.maximum_marks,percentage=excluded.percentage,letter_grade=excluded.letter_grade,pass_status=excluded.pass_status,feedback=excluded.feedback,private_notes=excluded.private_notes,grading_status=excluded.grading_status,graded_by=excluded.graded_by,graded_at=excluded.graded_at,published_at=excluded.published_at,updated_at=excluded.updated_at
  `,submission.id,obtained,maximum,percentage,req.body.letterGrade||'',obtained>=submission.passing_marks?'PASSED':'FAILED',String(req.body.feedback||''),String(req.body.privateNotes||''),publish?'PUBLISHED':'DRAFT',req.session.userId,now,publish?now:null,now);
    await transaction.run("UPDATE academy_submissions SET status=?,reviewed_by=?,reviewed_at=?,updated_at=? WHERE id=?",publish?'APPROVED':'UNDER_REVIEW',req.session.userId,now,now,submission.id);
  });
  const certificates=publish?await autoCheckAcademyCertificates(submission.recipient_id,req.session.userId,req):{individual:[],final:[]};
  res.json({ok:true,percentage,letterGrade:String(req.body.letterGrade||''),passStatus:obtained>=submission.passing_marks?'PASSED':'FAILED',gradingStatus:publish?'PUBLISHED':'DRAFT',certificates});
});

app.get('/api/admin/academy/assignments/reports/statistics', requireSession('admin'), requirePermission('academy:read'), async (req,res)=>{
  const allowed=new Set(await managedCourseIdsAsync(req));
  const assignments=(await academyDb.all('SELECT id,course_id,status FROM academy_assignments')).filter(row=>allowed.has(row.course_id));
  const assignmentIds=new Set(assignments.map(row=>row.id));
  const submissions=(await academyDb.all(`
    SELECT s.id,s.assignment_id,s.status,s.late_status,g.grading_status
    FROM academy_submissions s LEFT JOIN academy_assignment_grades g ON g.submission_id=s.id
  `)).filter(row=>assignmentIds.has(row.assignment_id));
  const submissionIds=new Set(submissions.map(row=>row.id));
  const openResubmissions=(await academyDb.all("SELECT submission_id FROM academy_resubmission_requests WHERE status='OPEN'"))
    .filter(row=>submissionIds.has(row.submission_id)).length;
  res.json({statistics:{
    totalAssignments:assignments.length,
    publishedAssignments:assignments.filter(row=>row.status==='PUBLISHED').length,
    totalSubmissions:submissions.length,
    pendingReviews:submissions.filter(row=>['SUBMITTED','UNDER_REVIEW'].includes(row.status)).length,
    gradedSubmissions:submissions.filter(row=>row.grading_status==='PUBLISHED').length,
    lateSubmissions:submissions.filter(row=>row.late_status==='LATE').length,
    resubmissionRequests:openResubmissions
  }});
});
app.post('/api/admin/academy/submissions/:id/resubmit', requireSession('admin'), requirePermission('academy:manage'), requireCsrf, async (req,res)=>{
  const submission=await academyDb.get(`
    SELECT s.*,a.course_id,e.recipient_id FROM academy_submissions s
    JOIN academy_assignments a ON a.id=s.assignment_id JOIN academy_enrollments e ON e.id=s.enrollment_id WHERE s.id=?
  `,req.params.id);
  if(!submission)return res.status(404).json({error:'Submission not found'});
  if(!await canManageCourseAsync(req,submission.course_id))return res.status(403).json({error:'You can only review assigned courses'});
  const reason=String(req.body.reason||'').trim();
  if(!reason)return res.status(400).json({error:'A resubmission reason is required'});
  const now=new Date().toISOString();
  const result=await academyDb.transaction(async transaction=>{
    const inserted=await transaction.run("INSERT INTO academy_resubmission_requests (submission_id,requested_by,reason,feedback,new_deadline,status,requested_at) VALUES (?, ?, ?, ?, ?, 'OPEN', ?)",submission.id,req.session.userId,reason,String(req.body.feedback||''),req.body.newDeadline||null,now);
    await transaction.run("UPDATE academy_submissions SET status='REVISION_REQUIRED',reviewer_feedback=?,reviewed_by=?,reviewed_at=?,updated_at=? WHERE id=?",reason,req.session.userId,now,now,submission.id);
    return inserted;
  });
  res.status(201).json({ok:true,requestId:Number(result.lastInsertRowid),status:'OPEN'});
});

// Exam bank and instructor routes
app.get('/api/admin/academy/questions', requireSession('admin'), requirePermission('academy:read'), async (req,res)=>{
  const allowed=new Set(await managedCourseIdsAsync(req));
  const questions=await Promise.all((await academyDb.all(`
    SELECT q.*,c.id AS course_id,c.title AS course_title,(SELECT COUNT(*) FROM academy_question_options o WHERE o.question_id=q.id) AS option_count
    FROM academy_question_bank_items q JOIN academy_courses c ON c.id=q.course_id ORDER BY q.updated_at DESC
  `)).filter(row=>allowed.has(row.course_id)).map(async question=>({
    ...question,
    options:await academyDb.all('SELECT id,option_text,sort_order,is_correct FROM academy_question_options WHERE question_id=? ORDER BY sort_order,id',question.id)
  })));
  res.json({questions});
});
function normalizeAcademyQuestion(body) {
  const prompt=String(body.prompt||'').trim();
  const type=String(body.questionType||'').trim().toUpperCase();
  const supported=['MULTIPLE_CHOICE','TRUE_FALSE','FILL_BLANK','SHORT_ANSWER','LONG_ANSWER','MATCHING','IMAGE_BASED','CODE','PRACTICAL'];
  const marks=Number(body.marks);
  if(!prompt||prompt.length>10000)return {error:'A valid question prompt is required'};
  if(!supported.includes(type))return {error:'Invalid question type'};
  if(!Number.isFinite(marks)||marks<=0||marks>1000)return {error:'Question marks must be greater than zero'};
  const options=Array.isArray(body.options)?body.options.map((option,index)=>({
    text:String(option?.text??option??'').trim(),
    sortOrder:index,
    isCorrect:Boolean(option?.isCorrect)
  })): [];
  let answerKey=body.answerKey??null;
  if(['MULTIPLE_CHOICE','TRUE_FALSE'].includes(type)){
    if(options.length<2||options.some(option=>!option.text)||options.filter(option=>option.isCorrect).length!==1){
      return {error:'Multiple-choice and true/false questions require at least two options and exactly one correct answer'};
    }
    if(new Set(options.map(option=>option.text.toLowerCase())).size!==options.length)return {error:'Answer options must be unique'};
    answerKey=null;
  }else if(type==='FILL_BLANK'){
    const valid=typeof answerKey==='string'&&answerKey.trim()||
      Array.isArray(answerKey)&&answerKey.length>0&&answerKey.every(value=>String(value).trim());
    if(!valid)return {error:'Fill-in-the-blank questions require at least one accepted answer'};
  }else{
    answerKey=null;
  }
  return {prompt,type,marks,options,answerKey};
}

async function academyQuestionHasAttempts(questionId) {
  return Boolean(await academyDb.get(`
    SELECT 1 FROM academy_exam_questions eq
    JOIN academy_exam_attempts a ON a.exam_id=eq.exam_id
    WHERE eq.question_id=? LIMIT 1
  `,questionId));
}

app.post('/api/admin/academy/questions', requireSession('admin'), requirePermission('academy:manage'), requireCsrf, async (req,res)=>{
  const courseId=Number(req.body.courseId);
  if(!await canManageCourseAsync(req,courseId))return res.status(403).json({error:'You can only manage assigned courses'});
  const question=normalizeAcademyQuestion(req.body);
  if(question.error)return res.status(400).json({error:question.error});
  const result=await academyDb.transaction(async transaction=>{
    const result=await transaction.run(`
    INSERT INTO academy_question_bank_items (course_id,question_type,prompt,answer_key_json,explanation,difficulty,default_marks,created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `,courseId,question.type,question.prompt,question.answerKey===null?null:JSON.stringify(question.answerKey),
    String(req.body.explanation||''),['BEGINNER','INTERMEDIATE','ADVANCED'].includes(req.body.difficulty)?req.body.difficulty:'BEGINNER',
    question.marks,req.session.userId);
    const questionId=Number(result.lastInsertRowid);
    for(const option of question.options)await transaction.run('INSERT INTO academy_question_options (question_id,option_text,sort_order,is_correct) VALUES (?, ?, ?, ?)',questionId,option.text,option.sortOrder,option.isCorrect?1:0);
    return questionId;
  });
  const questionId=Number(result);
  res.status(201).json({ok:true,questionId});
});
app.put('/api/admin/academy/questions/:id', requireSession('admin'), requirePermission('academy:manage'), requireCsrf, async (req,res)=>{
  const existing=await academyDb.get('SELECT * FROM academy_question_bank_items WHERE id=?',req.params.id);
  if(!existing)return res.status(404).json({error:'Question not found'});
  if(!await canManageCourseAsync(req,existing.course_id))return res.status(403).json({error:'You can only manage assigned courses'});
  if(await academyQuestionHasAttempts(existing.id))return res.status(409).json({error:'Questions used in an examination attempt cannot be changed'});
  const question=normalizeAcademyQuestion(req.body);
  if(question.error)return res.status(400).json({error:question.error});
  await academyDb.transaction(async transaction=>{
    await transaction.run(`
      UPDATE academy_question_bank_items SET question_type=?,prompt=?,answer_key_json=?,explanation=?,
        difficulty=?,default_marks=?,is_active=?,updated_at=? WHERE id=?
    `,question.type,question.prompt,question.answerKey===null?null:JSON.stringify(question.answerKey),
      String(req.body.explanation||''),['BEGINNER','INTERMEDIATE','ADVANCED'].includes(req.body.difficulty)?req.body.difficulty:'BEGINNER',
      question.marks,req.body.isActive===false||req.body.isActive===0?0:1,new Date().toISOString(),existing.id);
    await transaction.run('DELETE FROM academy_question_options WHERE question_id=?',existing.id);
    for(const option of question.options)await transaction.run('INSERT INTO academy_question_options (question_id,option_text,sort_order,is_correct) VALUES (?, ?, ?, ?)',existing.id,option.text,option.sortOrder,option.isCorrect?1:0);
  });
  res.json({ok:true,questionId:existing.id});
});
app.get('/api/admin/academy/exams', requireSession('admin'), requirePermission('academy:read'), async (req,res)=>{
  const allowed=new Set(await managedCourseIdsAsync(req));
  const exams=await Promise.all((await academyDb.all('SELECT e.*,c.id AS course_id,c.title AS course_title,(SELECT COUNT(*) FROM academy_exam_attempts a WHERE a.exam_id=e.id) AS attempt_count FROM academy_exams e JOIN academy_courses c ON c.id=e.course_id ORDER BY e.updated_at DESC'))
    .filter(row=>allowed.has(row.course_id)).map(async exam=>({
      ...exam,
      linked_question_count:(await academyDb.get('SELECT COUNT(*) AS count FROM academy_exam_questions WHERE exam_id=?',exam.id)).count,
      linked_questions:await academyDb.all('SELECT question_id,marks_override FROM academy_exam_questions WHERE exam_id=? ORDER BY sort_order',exam.id),
      configuration_errors:(await getExamQuestionSet(exam)).errors
    })));
  res.json({exams});
});
app.get('/api/admin/academy/exams/:id/preview',requireSession('admin'),requirePermission('academy:read'),async (req,res)=>{
  const exam=await academyDb.get('SELECT * FROM academy_exams WHERE id=?',req.params.id);
  if(!exam)return res.status(404).json({error:'Exam not found'});
  if(!await canManageCourseAsync(req,exam.course_id))return res.status(403).json({error:'You can only preview examinations for assigned courses'});
  const course=await academyDb.get('SELECT title FROM academy_courses WHERE id=?',exam.course_id);
  const questionSet=await getExamQuestionSet(exam);
  const questions=await Promise.all(questionSet.questions.map(async question=>{
    let answerKey=null;
    try{answerKey=question.answer_key_json?JSON.parse(question.answer_key_json):null;}catch(_){}
    return {
      id:question.id,type:question.question_type,prompt:question.prompt,marks:question.marks,
      answerKey,
      options:await academyDb.all('SELECT option_text,is_correct FROM academy_question_options WHERE question_id=? ORDER BY sort_order,id',question.id)
    };
  }));
  res.json({
    exam:{id:exam.id,title:exam.title,courseTitle:course.title,status:exam.status,durationMinutes:exam.duration_minutes,
      totalMarks:exam.total_marks,passingPercent:exam.passing_score,attemptsAllowed:exam.attempts_allowed},
    questions,configurationErrors:questionSet.errors
  });
});
app.post('/api/admin/academy/exams', requireSession('admin'), requirePermission('academy:manage'), requireCsrf, async (req,res)=>{
  const courseId=Number(req.body.courseId);
  if(!await canManageCourseAsync(req,courseId))return res.status(403).json({error:'You can only manage assigned courses'});
  const title=String(req.body.title||'').trim(),duration=Number(req.body.durationMinutes),total=Number(req.body.totalMarks),passing=Number(req.body.passingMarks);
  const questionCount=Number(req.body.questionCount),attemptsAllowed=Number(req.body.attemptsAllowed||1),retakeWait=Number(req.body.retakeWaitMinutes||0);
  const negativeMarking=Number(req.body.negativeMarking||0);
  if(!title||duration<=0||total<=0||passing<0||passing>total||!Number.isInteger(questionCount)||questionCount<1||questionCount>200||
      !Number.isInteger(attemptsAllowed)||attemptsAllowed<1||attemptsAllowed>20||!Number.isInteger(retakeWait)||retakeWait<0||
      !Number.isFinite(negativeMarking)||negativeMarking<0){
    return res.status(400).json({error:'Valid examination title, duration, marks, question count and attempt settings are required'});
  }
  const course=await academyDb.get("SELECT id FROM academy_courses WHERE id=? AND status<>'ARCHIVED'",courseId);
  if(!course)return res.status(400).json({error:'Examinations can only be created for active courses'});
  const resultVisibility=['IMMEDIATE','AFTER_GRADING','MANUAL_RELEASE'].includes(req.body.resultVisibility)?req.body.resultVisibility:'AFTER_GRADING';
  const count=(await academyDb.get('SELECT COUNT(*) AS count FROM academy_exams')).count;
  const code=`EXAM-${String(count+1).padStart(6,'0')}`;
  const result=await academyDb.run(`
    INSERT INTO academy_exams
      (course_id,title,instructions,duration_minutes,total_marks,passing_score,question_count,attempts_allowed,retake_wait_minutes,
       negative_marking,randomize_questions,randomize_options,result_visibility,is_published,exam_code,scheduled_start,scheduled_end,
       status,assigned_student_ids,auto_submit,exam_type,created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 'DRAFT', ?, 1, ?, ?)
  `,courseId,title,String(req.body.instructions||''),duration,total,passing*100/total,questionCount,attemptsAllowed,retakeWait,
    negativeMarking,req.body.randomizeQuestions===false?0:1,req.body.randomizeOptions===false?0:1,
    resultVisibility,code,req.body.scheduledStart||null,req.body.scheduledEnd||null,JSON.stringify(Array.isArray(req.body.assignedStudentIds)?req.body.assignedStudentIds:[]),
    String(req.body.examType||'MIXED').toUpperCase(),req.session.userId);
  res.status(201).json({ok:true,examId:Number(result.lastInsertRowid),examCode:code,status:'DRAFT'});
});
app.put('/api/admin/academy/exams/:id', requireSession('admin'), requirePermission('academy:manage'), requireCsrf, async (req,res)=>{
  const exam=await academyDb.get('SELECT * FROM academy_exams WHERE id=?',req.params.id);
  if(!exam)return res.status(404).json({error:'Exam not found'});
  if(!await canManageCourseAsync(req,exam.course_id))return res.status(403).json({error:'You can only manage assigned courses'});
  if(await academyDb.get('SELECT 1 FROM academy_exam_attempts WHERE exam_id=? LIMIT 1',exam.id)){
    return res.status(409).json({error:'Examination settings cannot be changed after an attempt has started'});
  }
  const duration=Number(req.body.durationMinutes),total=Number(req.body.totalMarks),passing=Number(req.body.passingPercent);
  const questionCount=Number(req.body.questionCount),attemptsAllowed=Number(req.body.attemptsAllowed),retakeWait=Number(req.body.retakeWaitMinutes||0);
  if(!String(req.body.title||'').trim()||!Number.isInteger(duration)||duration<1||!Number.isFinite(total)||total<=0||
      !Number.isFinite(passing)||passing<0||passing>100||!Number.isInteger(questionCount)||questionCount<1||
      !Number.isInteger(attemptsAllowed)||attemptsAllowed<1||!Number.isInteger(retakeWait)||retakeWait<0){
    return res.status(400).json({error:'Invalid examination settings'});
  }
  const visibility=['IMMEDIATE','AFTER_GRADING','MANUAL_RELEASE'].includes(req.body.resultVisibility)?req.body.resultVisibility:'AFTER_GRADING';
  await academyDb.run(`
    UPDATE academy_exams SET title=?,instructions=?,duration_minutes=?,total_marks=?,passing_score=?,question_count=?,
      attempts_allowed=?,retake_wait_minutes=?,result_visibility=?,scheduled_start=?,scheduled_end=?,assigned_student_ids=?,
      status='DRAFT',is_published=0,updated_at=? WHERE id=?
  `,String(req.body.title).trim(),String(req.body.instructions||''),duration,total,passing,questionCount,attemptsAllowed,retakeWait,
    visibility,req.body.scheduledStart||null,req.body.scheduledEnd||null,
    JSON.stringify(Array.isArray(req.body.assignedStudentIds)?req.body.assignedStudentIds:[]),new Date().toISOString(),exam.id);
  res.json({ok:true,examId:exam.id});
});
app.put('/api/admin/academy/exams/:id/questions', requireSession('admin'), requirePermission('academy:manage'), requireCsrf, async (req,res)=>{
  const exam=await academyDb.get('SELECT * FROM academy_exams WHERE id=?',req.params.id);
  if(!exam)return res.status(404).json({error:'Exam not found'});
  if(!await canManageCourseAsync(req,exam.course_id))return res.status(403).json({error:'You can only manage assigned courses'});
  if(await academyDb.get('SELECT 1 FROM academy_exam_attempts WHERE exam_id=? LIMIT 1',exam.id)){
    return res.status(409).json({error:'Examination questions cannot be changed after an attempt has started'});
  }
  if(!Array.isArray(req.body.questions)||req.body.questions.length!==exam.question_count){
    return res.status(400).json({error:'Link exactly the configured number of questions'});
  }
  const ids=req.body.questions.map(item=>Number(item.questionId));
  if(ids.some(id=>!Number.isSafeInteger(id)||id<=0)||new Set(ids).size!==ids.length)return res.status(400).json({error:'Question IDs must be unique positive integers'});
  const links=[];
  for(const item of req.body.questions){
    const questionId=Number(item.questionId);
    const question=await academyDb.get('SELECT id,course_id,default_marks,is_active FROM academy_question_bank_items WHERE id=?',questionId);
    if(!question||question.course_id!==exam.course_id||question.is_active!==1)return res.status(400).json({error:'Every linked question must be active and belong to this exam course'});
    const marks=item.marks===undefined||item.marks===null||item.marks===''?Number(question.default_marks):Number(item.marks);
    if(!Number.isFinite(marks)||marks<=0)return res.status(400).json({error:'Question marks must be greater than zero'});
    links.push({questionId,marks});
  }
  if(Math.abs(links.reduce((sum,item)=>sum+item.marks,0)-Number(exam.total_marks))>0.001){
    return res.status(400).json({error:'Linked question marks must add up to the examination total'});
  }
  const validation=await academyDb.transaction(async transaction=>{
    await transaction.run('DELETE FROM academy_exam_questions WHERE exam_id=?',exam.id);
    for(const [index,link] of links.entries())await transaction.run('INSERT INTO academy_exam_questions (exam_id,question_id,marks_override,sort_order) VALUES (?, ?, ?, ?)',exam.id,link.questionId,link.marks,index);
    const configured=await getExamQuestionSet(exam,transaction);
    if(configured.errors.length){
      throw Object.assign(new Error('Examination questions are incomplete'),{details:configured.errors});
    }
  }).catch(error=>{
    if(error.message==='Examination questions are incomplete')return {error:error.message,details:error.details};
    throw error;
  });
  if(validation?.error)return res.status(400).json(validation);
  res.json({ok:true,questionCount:links.length});
});
app.post('/api/admin/academy/exams/:id/status', requireSession('admin'), requirePermission('academy:manage'), requireCsrf, async (req,res)=>{
  const exam=await academyDb.get('SELECT * FROM academy_exams WHERE id=?',req.params.id);
  if(!exam)return res.status(404).json({error:'Exam not found'});
  if(!await canManageCourseAsync(req,exam.course_id))return res.status(403).json({error:'You can only manage assigned courses'});
  const action=String(req.body.action||'').toUpperCase();
  if(!['PUBLISH','UNPUBLISH','ARCHIVE'].includes(action))return res.status(400).json({error:'Invalid exam action'});
  if(action==='PUBLISH'){
    const course=await academyDb.get("SELECT id FROM academy_courses WHERE id=? AND status<>'ARCHIVED'",exam.course_id);
    const configured=await getExamQuestionSet(exam);
    if(!course||configured.errors.length)return res.status(409).json({error:'Examination is not ready to publish',details:configured.errors});
  }
  const status=action==='PUBLISH'?'PUBLISHED':action==='UNPUBLISH'?'DRAFT':'ARCHIVED';
  await academyDb.run('UPDATE academy_exams SET status=?,is_published=?,updated_at=? WHERE id=?',status,status==='PUBLISHED'?1:0,new Date().toISOString(),exam.id);
  res.json({ok:true,status});
});
app.get('/api/admin/academy/exam-attempts', requireSession('admin'), requirePermission('academy:read'), async (req,res)=>{
  const allowed=new Set(await managedCourseIdsAsync(req));
  const courseId=req.query.courseId?Number(req.query.courseId):null;
  if(courseId&&!allowed.has(courseId))return res.status(403).json({error:'You can only view assigned courses'});
  const attempts=await Promise.all((await academyDb.all(`
    SELECT a.*,e.title AS exam_title,e.exam_code,e.course_id,e.result_visibility,
      c.title AS course_title,r.full_name AS student_name,r.recipient_id AS student_number
    FROM academy_exam_attempts a
    JOIN academy_exams e ON e.id=a.exam_id
    JOIN academy_courses c ON c.id=e.course_id
    JOIN academy_enrollments en ON en.id=a.enrollment_id AND en.course_id=e.course_id
    JOIN recipients r ON r.id=en.recipient_id
    WHERE (? IS NULL OR e.course_id=?)
    ORDER BY a.started_at DESC
  `,courseId,courseId)).filter(attempt=>allowed.has(attempt.course_id)).map(async attempt=>({
    ...attempt,
    answers:(await academyDb.all(`
      SELECT q.id AS question_id,q.prompt,q.question_type,COALESCE(eq.marks_override,q.default_marks) AS max_marks,
        a.answer_json,a.awarded_marks,a.is_auto_graded,a.feedback
      FROM academy_exam_questions eq
      JOIN academy_question_bank_items q ON q.id=eq.question_id
      LEFT JOIN academy_exam_answers a ON a.question_id=q.id AND a.attempt_id=?
      WHERE eq.exam_id=? ORDER BY eq.sort_order,q.id
    `,attempt.id,attempt.exam_id)).map(answer=>{
      let value=null;
      if(answer.answer_json!==null){try{value=JSON.parse(answer.answer_json);}catch(_){value=answer.answer_json;}}
      return {...answer,answer:value};
    })
  })));
  res.json({attempts});
});
app.post('/api/admin/academy/exam-attempts/:id/grade', requireSession('admin'), requirePermission('academy:manage'), requireCsrf, async (req,res)=>{
  const attempt=await academyDb.get(`
    SELECT a.*,e.course_id,e.total_marks,e.passing_score,en.recipient_id
    FROM academy_exam_attempts a JOIN academy_exams e ON e.id=a.exam_id
    JOIN academy_enrollments en ON en.id=a.enrollment_id WHERE a.id=?
  `,req.params.id);
  if(!attempt)return res.status(404).json({error:'Exam attempt not found'});
  if(!await canManageCourseAsync(req,attempt.course_id))return res.status(403).json({error:'You can only grade assigned courses'});
  if(attempt.status!=='SUBMITTED')return res.status(409).json({error:'Only submitted examinations awaiting grading can be graded'});
  if(!Array.isArray(req.body.answers))return res.status(400).json({error:'Answer marks are required'});
  const configured=await getExamQuestionSet(await academyDb.get('SELECT * FROM academy_exams WHERE id=?',attempt.exam_id));
  if(configured.errors.length)return res.status(409).json({error:'Examination configuration is no longer valid'});
  const manual=configured.questions.filter(question=>!['MULTIPLE_CHOICE','TRUE_FALSE','FILL_BLANK'].includes(question.question_type));
  const submitted=new Map();
  for(const item of req.body.answers){
    const questionId=Number(item.questionId),marks=Number(item.marks);
    if(!Number.isSafeInteger(questionId)||!Number.isFinite(marks)||marks<0)return res.status(400).json({error:'Question marks must be valid non-negative numbers'});
    if(submitted.has(questionId))return res.status(400).json({error:'Duplicate question grading entry'});
    submitted.set(questionId,{marks,feedback:String(item.feedback||'').slice(0,2000)});
  }
  if(manual.some(question=>!submitted.has(question.id)))return res.status(400).json({error:'Provide a mark for every manually graded question'});
  if([...submitted.keys()].some(id=>!manual.some(question=>question.id===id)))return res.status(400).json({error:'Only manually graded questions may be changed'});
  let score=0;
  const existingAnswers=new Map((await academyDb.all('SELECT question_id,awarded_marks FROM academy_exam_answers WHERE attempt_id=?',attempt.id)).map(answer=>[answer.question_id,Number(answer.awarded_marks||0)]));
  for(const question of configured.questions){
    if(['MULTIPLE_CHOICE','TRUE_FALSE','FILL_BLANK'].includes(question.question_type)){
      score+=existingAnswers.get(question.id)||0;
      continue;
    }
    const grade=submitted.get(question.id);
    if(grade.marks>question.marks)return res.status(400).json({error:`Question ${question.id} cannot receive more than ${question.marks} marks`});
    const response=await academyDb.get('SELECT answer_json FROM academy_exam_answers WHERE attempt_id=? AND question_id=?',attempt.id,question.id);
    if((!response||!hasExamAnswer(response.answer_json))&&grade.marks>0){
      return res.status(400).json({error:`Unanswered question ${question.id} cannot receive marks`});
    }
    score+=grade.marks;
  }
  const now=new Date().toISOString();
  await academyDb.transaction(async transaction=>{
    for(const question of manual){
      const grade=submitted.get(question.id);
      await transaction.run(`
        INSERT INTO academy_exam_answers (attempt_id,question_id,awarded_marks,is_auto_graded,feedback)
        VALUES (?, ?, ?, 0, ?)
        ON CONFLICT(attempt_id,question_id) DO UPDATE SET awarded_marks=excluded.awarded_marks,is_auto_graded=0,feedback=excluded.feedback
      `,attempt.id,question.id,grade.marks,grade.feedback);
    }
    const passed=score/Number(attempt.total_marks)*100>=Number(attempt.passing_score)?1:0;
    await transaction.run(`
      UPDATE academy_exam_attempts SET status='GRADED',score=?,passed=?,graded_by=?,graded_at=? WHERE id=? AND status='SUBMITTED'
    `,score,passed,req.session.userId,now,attempt.id);
  });
  const certificates=await autoCheckAcademyCertificates(attempt.recipient_id,req.session.userId,req);
  res.json({ok:true,attemptId:attempt.id,status:'GRADED',score,maxScore:attempt.total_marks,percentage:score/Number(attempt.total_marks)*100,passed:Boolean(score/Number(attempt.total_marks)*100>=Number(attempt.passing_score)),certificates});
});
app.post('/api/admin/academy/exams/:id/results/release', requireSession('admin'), requirePermission('academy:manage'), requireCsrf, async (req,res)=>{
  const exam=await academyDb.get('SELECT * FROM academy_exams WHERE id=?',req.params.id);
  if(!exam)return res.status(404).json({error:'Exam not found'});
  if(!await canManageCourseAsync(req,exam.course_id))return res.status(403).json({error:'You can only manage assigned courses'});
  await academyDb.run("UPDATE academy_exams SET result_visibility='AFTER_GRADING',updated_at=? WHERE id=?",new Date().toISOString(),exam.id);
  res.json({ok:true,resultVisibility:'AFTER_GRADING'});
});

app.get('/api/admin/academy/instructors', requireSession('admin'), requirePermission('academy:read'), async (req,res)=>{
  if(!await canManageAllAcademyCoursesAsync(req))return res.status(403).json({error:'Only Academy administrators can view instructor management'});
  const instructors=await Promise.all((await academyDb.all(`
    SELECT ai.*,a.full_name AS administrator_name,a.email AS administrator_email,a.is_active,
      (SELECT COUNT(*) FROM academy_course_instructors ci WHERE ci.instructor_id=ai.id) AS course_count
    FROM academy_instructors ai JOIN administrators a ON a.id=ai.administrator_id
  `)).map(async instructor=>({
    ...instructor,
    courses:await academyDb.all(`
      SELECT c.id,c.title FROM academy_course_instructors ci
      JOIN academy_courses c ON c.id=ci.course_id WHERE ci.instructor_id=? ORDER BY c.title
    `,instructor.id)
  })));
  res.json({instructors});
});
app.post('/api/admin/academy/instructors', requireSession('admin'), requirePermission('academy:manage'), requireCsrf, async (req,res)=>{
  if(!await canManageAllAcademyCoursesAsync(req))return res.status(403).json({error:'Only Academy administrators can create instructors'});
  const fullName=String(req.body.fullName||'').trim(),email=String(req.body.email||'').trim().toLowerCase();
  if(!fullName||!email)return res.status(400).json({error:'Instructor name and email are required'});
  if(await academyDb.get('SELECT id FROM administrators WHERE email=?',email))return res.status(409).json({error:'Administrator or instructor email already exists'});
  const role=await academyDb.get("SELECT id FROM roles WHERE name='INSTRUCTOR'");
  if(!role)return res.status(500).json({error:'Instructor role is not configured'});
  const password=String(req.body.password||'');
  if(password&&password.length<14)return res.status(400).json({error:'Temporary password must contain at least 14 characters'});
  const passwordHash=await bcrypt.hash(password||crypto.randomBytes(24).toString('base64url'),12);
  const created=await academyDb.transaction(async transaction=>{
    const admin=await transaction.run('INSERT INTO administrators (full_name,email,password_hash,role_id,is_active) VALUES (?, ?, ?, ?, 1)',fullName,email,passwordHash,role.id);
    const administratorId=Number(admin.lastInsertRowid);
    const instructor=await transaction.run('INSERT INTO academy_instructors (administrator_id,full_name,email,specialization,expertise_json,is_active,instructor_code) VALUES (?, ?, ?, ?, ?, 1, ?)',administratorId,fullName,email,String(req.body.specialization||''),'[]',`INS-${String(administratorId).padStart(6,'0')}`);
    return {administratorId,instructorId:Number(instructor.lastInsertRowid)};
  });
  res.status(201).json({ok:true,instructorId:created.instructorId,administratorId:created.administratorId});
});
app.post('/api/admin/academy/instructors/:id/courses', requireSession('admin'), requirePermission('academy:manage'), requireCsrf, async (req,res)=>{
  if(!await canManageAllAcademyCoursesAsync(req))return res.status(403).json({error:'Only Academy administrators can assign courses'});
  const instructor=await academyDb.get('SELECT * FROM academy_instructors WHERE id=?',req.params.id);
  if(!instructor)return res.status(404).json({error:'Instructor not found'});
  const courseId=Number(req.body.courseId);
  if(!await academyDb.get('SELECT id FROM academy_courses WHERE id=?',courseId))return res.status(400).json({error:'Valid course is required'});
  await academyDb.run('INSERT OR IGNORE INTO academy_course_instructors (course_id,instructor_id,assigned_by) VALUES (?, ?, ?)',courseId,instructor.id,req.session.userId);
  res.status(201).json({ok:true});
});
app.delete('/api/admin/academy/instructors/:id/courses/:courseId', requireSession('admin'), requirePermission('academy:manage'), requireCsrf, async (req,res)=>{
  if(!await canManageAllAcademyCoursesAsync(req))return res.status(403).json({error:'Only Academy administrators can assign courses'});
  const instructor=await academyDb.get('SELECT id FROM academy_instructors WHERE id=?',req.params.id);
  const course=await academyDb.get('SELECT id FROM academy_courses WHERE id=?',req.params.courseId);
  if(!instructor||!course)return res.status(404).json({error:'Instructor or course not found'});
  await academyDb.run('DELETE FROM academy_course_instructors WHERE instructor_id=? AND course_id=?',instructor.id,course.id);
  res.json({ok:true});
});

// Attendance
app.get('/api/admin/academy/attendance/sessions', requireSession('admin'), requirePermission('academy:read'), async (req,res)=>{
  const allowed=new Set(await managedCourseIdsAsync(req));
  const sessions=(await academyDb.all(`
    SELECT s.*,c.id AS course_id,c.title AS course_title,
      (SELECT COUNT(*) FROM academy_attendance a WHERE a.session_id=s.id) AS recorded_count
    FROM academy_class_sessions s JOIN academy_courses c ON c.id=s.course_id ORDER BY s.starts_at DESC
  `))
    .filter(row=>allowed.has(row.course_id));
  res.json({sessions});
});
app.get('/api/admin/academy/attendance/reports',requireSession('admin'),requirePermission('academy:read'),async (req,res)=>{
  const allowed=new Set(await managedCourseIdsAsync(req));
  const attendance=(await academyDb.all(`
    SELECT e.id AS enrollment_id,r.recipient_id AS student_number,r.full_name,
      c.id AS course_id,c.title AS course_title,
      SUM(CASE WHEN a.status='PRESENT' THEN 1 ELSE 0 END) AS present_classes,
      SUM(CASE WHEN a.status='ABSENT' THEN 1 ELSE 0 END) AS absent_classes,
      SUM(CASE WHEN a.status='LATE' THEN 1 ELSE 0 END) AS late_classes,
      SUM(CASE WHEN a.status='EXCUSED' THEN 1 ELSE 0 END) AS excused_classes,
      COUNT(DISTINCT CASE WHEN s.status<>'CANCELLED' THEN s.id END) AS scheduled_classes
    FROM academy_enrollments e JOIN recipients r ON r.id=e.recipient_id
    JOIN academy_courses c ON c.id=e.course_id
    LEFT JOIN academy_class_sessions s ON s.course_id=c.id AND s.status<>'CANCELLED'
    LEFT JOIN academy_attendance a ON a.session_id=s.id AND a.enrollment_id=e.id
    GROUP BY e.id,r.recipient_id,r.full_name,c.id,c.title
    ORDER BY r.full_name,c.title
  `)).filter(row=>allowed.has(row.course_id)).map(row=>{
    const counted=row.scheduled_classes-(row.excused_classes||0);
    const attended=row.present_classes+row.late_classes;
    return {...row,attendancePercent:counted>0?Math.round(attended/counted*100):0};
  });
  res.json({attendance});
});
app.get('/api/admin/academy/finance/reports',requireSession('admin'),requirePermission('academy:read'),async (req,res)=>{
  const orders=await academyDb.all(`
    SELECT id,amount_minor,status,coupon_id
    FROM academy_payment_orders
    WHERE test_mode=0 AND provider<>'SANDBOX'
  `);
  const orderIds=new Set(orders.map(order=>order.id));
  const refunds=(await academyDb.all("SELECT order_id,amount_minor FROM academy_payment_refunds WHERE status='COMPLETED'"))
    .filter(refund=>orderIds.has(refund.order_id));
  res.json({statistics:{
    totalRevenueMinor:orders.filter(order=>order.status==='SUCCESSFUL').reduce((sum,order)=>sum+order.amount_minor,0),
    pendingPayments:orders.filter(order=>['PENDING','PROCESSING'].includes(order.status)).length,
    failedPayments:orders.filter(order=>order.status==='FAILED').length,
    refundsMinor:refunds.reduce((sum,refund)=>sum+refund.amount_minor,0),
    totalOrders:orders.length,
    couponUsage:orders.filter(order=>order.coupon_id!==null).length
  }});
});
app.post('/api/admin/academy/attendance/sessions', requireSession('admin'), requirePermission('academy:manage'), requireCsrf, async (req,res)=>{
  const courseId=Number(req.body.courseId);
  if(!await canManageCourseAsync(req,courseId))return res.status(403).json({error:'You can only manage assigned courses'});
  const title=String(req.body.title||'').trim();
  if(!title||!req.body.startsAt)return res.status(400).json({error:'Session title and start time are required'});
  const sessionId=await centralInsertReturning("INSERT INTO academy_class_sessions (course_id,module_id,instructor_id,title,starts_at,ends_at,location,attendance_method,status,created_by) VALUES (?, NULL, NULL, ?, ?, ?, '', 'MANUAL', 'SCHEDULED', ?)",
    [courseId,title,new Date(String(req.body.startsAt)).toISOString(),req.body.endsAt?new Date(String(req.body.endsAt)).toISOString():null,req.session.userId]);
  res.status(201).json({ok:true,sessionId});
});
app.post('/api/admin/academy/attendance/sessions/:id/records', requireSession('admin'), requirePermission('academy:manage'), requireCsrf, async (req,res)=>{
  const session=await centralOne('SELECT * FROM academy_class_sessions WHERE id=?',[req.params.id]);
  if(!session)return res.status(404).json({error:'Attendance session not found'});
  if(!await canManageCourseAsync(req,session.course_id))return res.status(403).json({error:'You can only manage assigned courses'});
  if(!Array.isArray(req.body.records))return res.status(400).json({error:'Attendance records array is required'});
  const records=req.body.records.map(record=>({record,status:String(record.status||'').toUpperCase()}));
  if(records.some(item=>!['PRESENT','ABSENT','LATE','EXCUSED'].includes(item.status)))return res.status(400).json({error:'Invalid attendance status'});
  await centralTransaction(async transaction=>{
    for(const {record,status} of records){
      await transaction.run(`
        INSERT INTO academy_attendance (session_id,enrollment_id,status,correction_reason,recorded_by,recorded_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(session_id,enrollment_id) DO UPDATE SET status=excluded.status,correction_reason=excluded.correction_reason,recorded_by=excluded.recorded_by,recorded_at=excluded.recorded_at
      `,[session.id,Number(record.enrollmentId),status,String(record.correctionReason||''),req.session.userId,new Date().toISOString()]);
    }
  });
  const recipients=await centralAll(`
    SELECT DISTINCT e.recipient_id FROM academy_enrollments e
    JOIN academy_attendance a ON a.enrollment_id=e.id WHERE a.session_id=?
  `,[session.id]);
  for(const student of recipients)await autoCheckAcademyCertificates(student.recipient_id,req.session.userId,req);
  res.json({ok:true,count:req.body.records.length});
});

// Certificate eligibility and issuance
async function evaluateAcademyCertificateEligibility(enrollment) {
  const requirement=await centralOne(`
    SELECT COALESCE(require_all_lessons,1) AS require_all_lessons,
      COALESCE(require_exam_pass,1) AS require_exam_pass,
      COALESCE(require_final_project,1) AS require_final_project,
      COALESCE(minimum_approved_assignments,0) AS minimum_approved_assignments,
      COALESCE(minimum_overall_score,60) AS minimum_overall_score,
      COALESCE(minimum_progress,100) AS minimum_progress,
      COALESCE(minimum_attendance,0) AS minimum_attendance,
      COALESCE(minimum_final_score,60) AS minimum_final_score
    FROM academy_course_requirements WHERE course_id=?
  `,[enrollment.course_id])||{
    require_all_lessons:1,require_exam_pass:1,require_final_project:1,minimum_approved_assignments:0,
    minimum_overall_score:60,minimum_progress:100,minimum_attendance:0,minimum_final_score:60
  };
  const missing=[];
  if(!['ACTIVE','COMPLETED'].includes(enrollment.status))missing.push('Enrollment is not active');
  const total=(await centralOne(`
    SELECT COUNT(*) AS count FROM academy_lessons l JOIN academy_modules m ON m.id=l.module_id
    WHERE m.course_id=? AND m.is_published=1 AND m.is_archived=0 AND l.is_published=1 AND l.is_archived=0
  `,[enrollment.course_id])).count;
  const completed=(await centralOne(`
    SELECT COUNT(*) AS count FROM academy_lesson_progress p JOIN academy_lessons l ON l.id=p.lesson_id JOIN academy_modules m ON m.id=l.module_id
    WHERE p.enrollment_id=? AND m.course_id=? AND p.status='COMPLETED'
      AND m.is_published=1 AND m.is_archived=0 AND l.is_published=1 AND l.is_archived=0
  `,[enrollment.id,enrollment.course_id])).count;
  const progress=total?completed/total*100:0;
  if((requirement.require_all_lessons===1&&(!total||completed<total))||progress<requirement.minimum_progress){
    missing.push('Complete the required lessons');
  }
  const passed=await centralOne(`
    SELECT 1 FROM academy_exam_attempts a
    JOIN academy_exams ex ON ex.id=a.exam_id
    WHERE a.enrollment_id=? AND ex.course_id=? AND a.status='GRADED' AND a.passed=1 LIMIT 1
  `,[enrollment.id,enrollment.course_id]);
  if(requirement.require_exam_pass===1&&!passed)missing.push('Pass a required examination');
  const approvedAssignments=(await centralOne(`
    SELECT COUNT(*) AS count FROM academy_assignment_grades g
    JOIN academy_submissions s ON s.id=g.submission_id
    JOIN academy_assignments a ON a.id=s.assignment_id
    WHERE s.enrollment_id=? AND a.course_id=? AND g.grading_status='PUBLISHED' AND g.pass_status='PASSED'
  `,[enrollment.id,enrollment.course_id])).count;
  if(approvedAssignments<requirement.minimum_approved_assignments)missing.push('Pass the required number of assignments');
  if(requirement.require_final_project===1&&!await centralOne(`
    SELECT 1 FROM academy_assignment_grades g
    JOIN academy_submissions s ON s.id=g.submission_id
    JOIN academy_assignments a ON a.id=s.assignment_id
    WHERE s.enrollment_id=? AND a.course_id=? AND a.is_final_project=1
      AND g.grading_status='PUBLISHED' AND g.pass_status='PASSED' LIMIT 1
  `,[enrollment.id,enrollment.course_id]))missing.push('Pass the required final project');
  const sessions=await centralOne(`
    SELECT COUNT(*) AS total,
      SUM(CASE WHEN a.status IN ('PRESENT','LATE') THEN 1 ELSE 0 END) AS attended,
      SUM(CASE WHEN a.status='EXCUSED' THEN 1 ELSE 0 END) AS excused
    FROM academy_class_sessions s
    LEFT JOIN academy_attendance a ON a.session_id=s.id AND a.enrollment_id=?
    WHERE s.course_id=? AND s.status<>'CANCELLED'
  `,[enrollment.id,enrollment.course_id]);
  const attendanceDenominator=Math.max(0,sessions.total-(sessions.excused||0));
  const attendancePercent=attendanceDenominator?Math.round((sessions.attended||0)/attendanceDenominator*100):0;
  if(attendancePercent<requirement.minimum_attendance)missing.push('Meet the minimum attendance requirement');
  const result=await centralOne('SELECT score,outcome FROM academy_enrollment_results WHERE enrollment_id=?',[enrollment.id]);
  const calculatedResult=result?null:await calculateAcademyCourseResult(enrollment);
  const overallScore=result?.score??calculatedResult?.score??null;
  const overallPassed=result?result.outcome==='PASS':overallScore!==null&&overallScore>=requirement.minimum_overall_score;
  if(!overallPassed||overallScore<requirement.minimum_overall_score)missing.push('Meet the minimum overall score');
  const examScore=(await centralOne(`
    SELECT MAX(CASE WHEN a.max_score>0 THEN a.score*100/a.max_score ELSE 0 END) AS percentage
    FROM academy_exam_attempts a JOIN academy_exams ex ON ex.id=a.exam_id
    WHERE a.enrollment_id=? AND ex.course_id=? AND a.status='GRADED'
  `,[enrollment.id,enrollment.course_id])).percentage;
  if(examScore===null||examScore<requirement.minimum_final_score)missing.push('Meet the minimum final examination score');
  return {
    eligible:missing.length===0,missing,progressPercent:Math.round(progress),attendancePercent,
    overallScore,finalScore:examScore,requirement
  };
}

async function calculateAcademyCourseResult(enrollment) {
  const exams=await centralAll(`
    SELECT a.id,a.exam_id,a.score,a.max_score,a.passed,a.attempt_number,e.title AS exam_title
    FROM academy_exam_attempts a JOIN academy_exams e ON e.id=a.exam_id
    WHERE a.enrollment_id=? AND e.course_id=? AND a.status='GRADED'
      AND a.attempt_number=(
        SELECT MAX(latest.attempt_number) FROM academy_exam_attempts latest WHERE latest.exam_id=a.exam_id AND latest.enrollment_id=a.enrollment_id
      )
  `,[enrollment.id,enrollment.course_id]);
  const assignments=await centralAll(`
    SELECT g.submission_id,g.obtained_marks,g.maximum_marks,a.title AS assignment_title
    FROM academy_assignment_grades g
    JOIN academy_submissions s ON s.id=g.submission_id
    JOIN academy_assignments a ON a.id=s.assignment_id
    WHERE s.enrollment_id=? AND a.course_id=? AND g.grading_status='PUBLISHED'
      AND s.attempt_number=(
        SELECT MAX(latest.attempt_number) FROM academy_submissions latest
        WHERE latest.assignment_id=s.assignment_id AND latest.enrollment_id=s.enrollment_id
      )
  `,[enrollment.id,enrollment.course_id]);
  const components=[
    ...exams.map(item=>({type:'EXAM',title:item.exam_title,score:Number(item.score||0),maximum:Number(item.max_score),id:item.id})),
    ...assignments.map(item=>({type:'ASSIGNMENT',title:item.assignment_title,score:Number(item.obtained_marks||0),maximum:Number(item.maximum_marks),id:item.submission_id}))
  ].filter(item=>Number.isFinite(item.score)&&Number.isFinite(item.maximum)&&item.maximum>0);
  const earned=components.reduce((sum,item)=>sum+item.score,0);
  const maximum=components.reduce((sum,item)=>sum+item.maximum,0);
  return {score:maximum?earned/maximum*100:null,earned,maximum,components};
}

async function createAcademyCertificate(enrollment, administratorId, options = {}) {
  const category=await centralOne("SELECT id FROM document_categories WHERE name='Certificate'");
  if(!category)throw new Error('Certificate category is not configured');
  const certificateType=options.certificateType==='PROGRAMME'?'PROGRAMME':'COURSE';
  const programme=certificateType==='PROGRAMME'
    ?await centralOne("SELECT id,name FROM academy_programmes WHERE id=? AND status='ACTIVE'",[options.programmeId])
    :null;
  if(certificateType==='PROGRAMME'&&!programme)throw new Error('Active Academy programme is required for a programme certificate');
  const actor=await centralOne('SELECT id FROM administrators WHERE id=? AND is_active=1',[Number(administratorId)]);
  const courseIssuer=enrollment.course_created_by?await centralOne('SELECT id FROM administrators WHERE id=? AND is_active=1',[enrollment.course_created_by]):null;
  const superAdmin=await centralOne(`SELECT a.id FROM administrators a JOIN roles r ON r.id=a.role_id WHERE a.is_active=1 AND r.name='SUPER_ADMIN' ORDER BY a.id LIMIT 1`);
  const issuerId=actor?.id||courseIssuer?.id||superAdmin?.id||null;
  if(!issuerId)throw new Error('An active certificate issuer must be configured');
  const unique=crypto.randomBytes(5).toString('hex').toUpperCase();
  const sequence=Number((await centralOne('SELECT COUNT(*) AS count FROM academy_certificate_issuances'))?.count||0)+1;
  const certificateCode=`IC-CERT-ACA-${new Date().getFullYear()}-${String(sequence).padStart(6,'0')}-${unique}`;
  const certificateTitle=certificateType==='PROGRAMME'
    ?'INFINITY CREATORS — SKILLS ACADEMY PROGRAM COMPLETION CERTIFICATE'
    :`${enrollment.course_title} Course Completion Certificate`;
  const now=new Date().toISOString();
  return centralTransaction(async transaction=>{
    const active=await transaction.one(`
      SELECT ci.id,ci.certificate_code,d.document_id FROM academy_certificate_issuances ci
      JOIN documents d ON d.id=ci.document_id
      WHERE ci.enrollment_id=? AND ci.certificate_type=? AND COALESCE(ci.programme_id,0)=COALESCE(?,0)
        AND ci.status='APPROVED' AND ci.is_current=1
    `,[enrollment.id,certificateType,programme?.id??null]);
    if(active)return {existing:true,...active};
    const documentId=await transaction.insert(`
      INSERT INTO documents (document_id,document_number,verification_code,recipient_id,category_id,title,issue_date,status,public_display,qr_payload,created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'ISSUED', 1, ?, ?)
    `,[certificateCode,certificateCode,certificateCode,enrollment.recipient_database_id,category.id,
      certificateTitle,now.slice(0,10),`${appOrigin}/verify/${encodeURIComponent(certificateCode)}`,issuerId]);
    await transaction.run('INSERT INTO document_visibility (document_id,show_recipient_name,show_issue_date,show_document_title,show_category) VALUES (?,1,1,1,1) ON CONFLICT DO NOTHING',[documentId]);
    const certificateId=await transaction.insert(`
      INSERT INTO academy_certificate_issuances
        (enrollment_id,document_id,is_current,issued_by,issued_at,certificate_code,status,template_name,public_display,certificate_type,programme_id)
      VALUES (?, ?, 1, ?, ?, ?, 'APPROVED', 'DEFAULT', 1, ?, ?)
    `,[enrollment.id,documentId,issuerId,now,certificateCode,certificateType,programme?.id??null]);
    await transaction.run(`
      INSERT INTO document_lifecycle (document_id,event_name,previous_status,new_status,actor_type,actor_id,notes)
      VALUES (?, ?, NULL, 'ISSUED', ?, ?, ?)
    `,[documentId,'ACADEMY_CERTIFICATE_ISSUED',
      administratorId?'ADMIN':'SYSTEM',administratorId||null,
      certificateType==='PROGRAMME'?`Issued programme ${programme.name} certificate ${certificateCode}`:`Issued course certificate ${certificateCode}`]);
    return {existing:false,certificateId,certificateCode,documentId:certificateCode,certificateType,certificateTitle,programmeName:programme?.name||null};
  });
}

function getAcademyEnrollment(enrollmentId) {
  return centralOne(`
    SELECT e.*,r.id AS recipient_database_id,r.full_name,r.recipient_id,c.title AS course_title,
      c.id AS course_id,c.created_by AS course_created_by
    FROM academy_enrollments e JOIN recipients r ON r.id=e.recipient_id
    JOIN academy_courses c ON c.id=e.course_id WHERE e.id=?
  `,[enrollmentId]);
}

async function issueEligibleCourseCertificate(enrollment,actorAdministratorId=null) {
  if(!['ACTIVE','COMPLETED'].includes(enrollment.status))return null;
  const prior=await centralOne(`
    SELECT id,status,is_current FROM academy_certificate_issuances
    WHERE enrollment_id=? AND certificate_type='COURSE' ORDER BY id DESC LIMIT 1
  `,[enrollment.id]);
  if(prior&&!(prior.status==='APPROVED'&&prior.is_current===1))return null;
  const eligibility=await evaluateAcademyCertificateEligibility(enrollment);
  if(!eligibility.eligible)return null;
  let finalResult=await centralOne('SELECT id FROM academy_enrollment_results WHERE enrollment_id=?',[enrollment.id]);
  if(!finalResult){
    const calculated=await calculateAcademyCourseResult(enrollment);
    if(calculated.score===null)return null;
    const saved=await centralInsertReturning(`
      INSERT INTO academy_enrollment_results (enrollment_id,score,grade,outcome,assessment_summary_json,finalized_by)
      VALUES (?, ?, NULL, 'PASS', ?, ?)
    `,[enrollment.id,calculated.score,JSON.stringify({
      earnedMarks:calculated.earned,maximumMarks:calculated.maximum,
      assessments:calculated.components,automaticallyFinalized:true
    }),actorAdministratorId&&Number.isSafeInteger(Number(actorAdministratorId))?Number(actorAdministratorId):null]);
    finalResult={id:saved};
  }
  const currentEligibility=await evaluateAcademyCertificateEligibility(enrollment);
  if(!currentEligibility.eligible)return null;
  return createAcademyCertificate(enrollment,actorAdministratorId,{certificateType:'COURSE'});
}

async function getProgrammeProgress(studentProgrammeId) {
  const assignment=await centralOne(`
    SELECT sp.*,p.name AS programme_name
    FROM academy_student_programmes sp JOIN academy_programmes p ON p.id=sp.programme_id
    WHERE sp.id=?
  `,[studentProgrammeId]);
  if(!assignment)return null;
  const requiredCourseRows=await centralAll(`
    SELECT c.id,c.title,c.slug,pc.sort_order,e.id AS enrollment_id,e.status AS enrollment_status
    FROM academy_programme_courses pc JOIN academy_courses c ON c.id=pc.course_id
    LEFT JOIN academy_enrollments e ON e.course_id=c.id AND e.recipient_id=?
      AND e.status IN ('ACTIVE','COMPLETED')
    WHERE pc.programme_id=? AND pc.is_required=1
    ORDER BY pc.sort_order,c.title
  `,[assignment.recipient_id,assignment.programme_id]);
  const requiredCourses=[];
  for(const course of requiredCourseRows){
    const enrollment=course.enrollment_id?await getAcademyEnrollment(course.enrollment_id):null;
    const eligibility=enrollment?await evaluateAcademyCertificateEligibility(enrollment):{eligible:false,missing:['Enroll in this required course']};
    const certificate=course.enrollment_id?await centralOne(`
      SELECT ci.id,ci.certificate_code,ci.status,ci.is_current
      FROM academy_certificate_issuances ci JOIN documents d ON d.id=ci.document_id
      WHERE ci.enrollment_id=? AND ci.certificate_type='COURSE' AND ci.is_current=1
        AND ci.status='APPROVED' AND d.status IN ('APPROVED','ISSUED','VERIFIED')
      ORDER BY ci.id DESC LIMIT 1
    `,[course.enrollment_id]):null;
    requiredCourses.push({...course,eligible:Boolean(eligibility.eligible&&certificate),certificateId:certificate?.id||null,certificateCode:certificate?.certificate_code||null,missing:eligibility.missing});
  }
  const totalRequired=requiredCourses.length;
  const completedRequired=requiredCourses.filter(course=>course.eligible).length;
  const finalCertificate=await centralOne(`
    SELECT ci.id,ci.certificate_code,ci.status,ci.issued_at,d.document_id,d.issue_date,d.status AS document_status
    FROM academy_certificate_issuances ci JOIN documents d ON d.id=ci.document_id
    WHERE ci.programme_id=? AND ci.certificate_type='PROGRAMME' AND ci.is_current=1
      AND ci.status='APPROVED' AND d.status IN ('APPROVED','ISSUED','VERIFIED')
      AND ci.enrollment_id IN (SELECT id FROM academy_enrollments WHERE recipient_id=?)
    ORDER BY ci.id DESC LIMIT 1
  `,[assignment.programme_id,assignment.recipient_id]);
  return {
    ...assignment,totalRequired,completedRequired,
    progressPercent:totalRequired?Math.round(completedRequired/totalRequired*100):0,
    remainingCourses:requiredCourses.filter(course=>!course.eligible),
    requiredCourses,certificate:finalCertificate||null
  };
}

async function issueEligibleProgrammeCertificate(studentProgrammeId,actorAdministratorId=null) {
  const progress=await getProgrammeProgress(studentProgrammeId);
  if(!progress||progress.status==='CANCELLED'||progress.totalRequired===0||
      progress.completedRequired!==progress.totalRequired)return null;
  if(progress.certificate){
    await centralRun("UPDATE academy_student_programmes SET status='COMPLETED',completed_at=COALESCE(completed_at,?) WHERE id=?",
      [progress.certificate.issued_at,studentProgrammeId]);
    return {existing:true,...progress.certificate};
  }
  const previous=await centralOne(`
    SELECT id,status,is_current FROM academy_certificate_issuances
    WHERE programme_id=? AND certificate_type='PROGRAMME'
      AND enrollment_id IN (SELECT id FROM academy_enrollments WHERE recipient_id=?)
    ORDER BY id DESC LIMIT 1
  `,[progress.programme_id,progress.recipient_id]);
  if(previous)return null;
  const lastRequired=progress.requiredCourses[progress.requiredCourses.length-1];
  const enrollment=await getAcademyEnrollment(lastRequired.enrollment_id);
  if(!enrollment)return null;
  const certificate=await createAcademyCertificate(enrollment,actorAdministratorId,{
    certificateType:'PROGRAMME',programmeId:progress.programme_id
  });
  if(!certificate.existing){
    await centralRun("UPDATE academy_student_programmes SET status='COMPLETED',completed_at=? WHERE id=? AND status='ACTIVE'",
      [new Date().toISOString(),studentProgrammeId]);
  }
  return certificate;
}

async function autoCheckAcademyCertificates(recipientId,actorAdministratorId=null,request=null) {
  const enrollments=await centralAll(`
    SELECT id FROM academy_enrollments WHERE recipient_id=? AND status IN ('ACTIVE','COMPLETED')
    ORDER BY id
  `,[recipientId]);
  const individual=[];
  for(const row of enrollments){
    const enrollment=await getAcademyEnrollment(row.id);
    const certificate=await issueEligibleCourseCertificate(enrollment,actorAdministratorId);
    if(certificate&&!certificate.existing){
      individual.push(certificate);
      if(request)await auditAsync(actorAdministratorId,'academy.certificate.auto_issue','ACADEMY_CERTIFICATE',certificate.certificateId,request,{certificateCode:certificate.certificateCode,recipientId});
    }
  }
  const programmes=await centralAll(`
    SELECT id FROM academy_student_programmes
    WHERE recipient_id=? AND status IN ('ACTIVE','COMPLETED') ORDER BY id
  `,[recipientId]);
  const final=[];
  for(const programme of programmes){
    const certificate=await issueEligibleProgrammeCertificate(programme.id,actorAdministratorId);
    if(certificate&&!certificate.existing){
      final.push(certificate);
      if(request)await auditAsync(actorAdministratorId,'academy.programme_certificate.auto_issue','ACADEMY_CERTIFICATE',certificate.certificateId,request,{certificateCode:certificate.certificateCode,recipientId,programmeName:certificate.programmeName});
    }
  }
  return {individual,final};
}

async function sendAcademyCertificatePdf(res,certificate,disposition='attachment') {
  const verificationUrl=`${appOrigin}/verify/${encodeURIComponent(certificate.document_id)}`;
  const qr=await QRCode.toBuffer(verificationUrl,{type:'png',width:160,margin:1});
  const pdf=new PDFDocument({size:'A4',layout:'landscape',margin:54});
  res.setHeader('Content-Type','application/pdf');
  res.setHeader('Content-Disposition',`${disposition}; filename="${credentialFilename(certificate.certificate_code)}"`);
  pdf.on('error',error=>res.destroy(error));
  pdf.pipe(res);
  pdf.lineWidth(4).strokeColor('#102a56').rect(28,28,786,539).stroke();
  pdf.lineWidth(1.5).strokeColor('#c7a64b').rect(38,38,766,519).stroke();
  const logoPath=path.join(projectRoot,'logo','logo.png');
  if(fs.existsSync(logoPath))pdf.image(logoPath,382,60,{width:78,height:78,fit:[78,78]});
  pdf.fillColor('#102a56').fontSize(18).text('INFINITY CREATORS',0,142,{align:'center',characterSpacing:2});
  const isProgramme=certificate.certificate_type==='PROGRAMME';
  pdf.fillColor('#111827').fontSize(isProgramme?27:32)
    .text(isProgramme?'SKILLS ACADEMY PROGRAM COMPLETION CERTIFICATE':'COURSE COMPLETION CERTIFICATE',55,180,{width:732,align:'center'});
  pdf.fillColor('#374151').fontSize(15).text('This certificate is awarded to',0,246,{align:'center'});
  pdf.fillColor('#111827').fontSize(27).text(certificate.full_name,74,279,{width:694,align:'center'});
  pdf.moveTo(185,320).lineTo(657,320).strokeColor('#c7a64b').lineWidth(1.5).stroke();
  pdf.fillColor('#374151').fontSize(15).text(isProgramme?'for successfully completing the required courses in':'for successfully completing',0,344,{align:'center'});
  pdf.fillColor('#102a56').fontSize(23).text(isProgramme?certificate.programme_name:certificate.course_title,72,376,{width:698,align:'center'});
  pdf.fillColor('#374151').fontSize(12).text(`Certificate ID: ${certificate.certificate_code}`,60,436,{width:510});
  pdf.text(`Issue date: ${certificate.issue_date||certificate.issued_at.slice(0,10)}`,60,455);
  pdf.text(`Verify: ${verificationUrl}`,60,476,{width:590});
  pdf.moveTo(540,482).lineTo(665,482).strokeColor('#9ca3af').lineWidth(1).stroke();
  pdf.fillColor('#374151').fontSize(10).text('Authorized signatory',540,488,{width:125,align:'center'});
  pdf.image(qr,690,420,{width:84,height:84});
  pdf.end();
}

app.get('/api/admin/academy/enrollment-results', requireSession('admin'), requirePermission('academy:read'), async (req,res)=>{
  const allowed=new Set(await managedCourseIdsAsync(req));
  const results=(await centralAll(`
    SELECT r.*,e.course_id,e.status AS enrollment_status,c.title AS course_title,
      p.full_name AS student_name,p.recipient_id AS student_number
    FROM academy_enrollment_results r
    JOIN academy_enrollments e ON e.id=r.enrollment_id
    JOIN academy_courses c ON c.id=e.course_id
    JOIN recipients p ON p.id=e.recipient_id
    ORDER BY r.finalized_at DESC
  `)).filter(result=>allowed.has(result.course_id));
  res.json({results});
});
app.post('/api/admin/academy/enrollments/:id/result', requireSession('admin'), requirePermission('academy:manage'), requireCsrf, async (req,res)=>{
  const enrollment=await centralOne(`
    SELECT e.*,r.id AS recipient_database_id,r.full_name,r.recipient_id,c.title AS course_title,c.id AS course_id
    FROM academy_enrollments e JOIN recipients r ON r.id=e.recipient_id
    JOIN academy_courses c ON c.id=e.course_id WHERE e.id=?
  `,[req.params.id]);
  if(!enrollment)return res.status(404).json({error:'Enrollment not found'});
  if(!await canManageCourseAsync(req,enrollment.course_id))return res.status(403).json({error:'You can only finalize results for assigned courses'});
  if(!['ACTIVE','COMPLETED'].includes(enrollment.status))return res.status(409).json({error:'Only active or completed enrollments can receive a final result'});
  if(await centralOne('SELECT id FROM academy_enrollment_results WHERE enrollment_id=?',[enrollment.id])){
    return res.status(409).json({error:'A final course result already exists'});
  }
  if(req.body.score!==undefined)return res.status(400).json({error:'Course result scores are calculated from finalized examination and assignment marks'});
  const calculated=await calculateAcademyCourseResult(enrollment);
  if(calculated.score===null)return res.status(409).json({error:'No finalized examination or assignment scores are available'});
  const eligibility=await evaluateAcademyCertificateEligibility(enrollment);
  const missingExceptOverall=eligibility.missing.filter(reason=>reason!=='Meet the minimum overall score');
  const resultIsIncomplete=missingExceptOverall.some(reason=>[
    'Complete the required lessons','Pass the required number of assignments',
    'Pass the required final project','Meet the minimum attendance requirement'
  ].includes(reason));
  const resultIsNotPassed=missingExceptOverall.some(reason=>[
    'Pass a required examination','Meet the minimum final examination score'
  ].includes(reason));
  const outcome=resultIsIncomplete?'INCOMPLETE':resultIsNotPassed||calculated.score<eligibility.requirement.minimum_overall_score?'NOT_PASSED':'PASS';
  const resultId=await centralInsertReturning(`
    INSERT INTO academy_enrollment_results (enrollment_id,score,grade,outcome,assessment_summary_json,finalized_by)
    VALUES (?, ?, NULL, ?, ?, ?)
  `,[enrollment.id,calculated.score,outcome,JSON.stringify({
    earnedMarks:calculated.earned,maximumMarks:calculated.maximum,
    assessments:calculated.components,finalizedBy:req.session.userId
  }),req.session.userId]);
  const updatedEligibility=await evaluateAcademyCertificateEligibility(enrollment);
  await centralRun("INSERT INTO academy_eligibility_checks (enrollment_id,is_eligible,reasons_json,evidence_json,checked_by) VALUES (?, ?, ?, ?, ?)",[
    enrollment.id,updatedEligibility.eligible?1:0,JSON.stringify(updatedEligibility.missing),JSON.stringify(updatedEligibility),req.session.userId]);
  const certificates=await autoCheckAcademyCertificates(enrollment.recipient_database_id,req.session.userId,req);
  res.status(201).json({
    ok:true,resultId,score:calculated.score,outcome,
    certificate:certificates.individual[0]||null,programmeCertificates:certificates.final
  });
});

app.get('/api/admin/academy/certificates/eligibility', requireSession('admin'), requirePermission('academy:read'), async (req,res)=>{
  const courseId=req.query.courseId?Number(req.query.courseId):null;
  const allowed=new Set(await managedCourseIdsAsync(req));
  if(courseId&&!allowed.has(courseId))return res.status(403).json({error:'You can only view assigned courses'});
  const rows=(await centralAll(`
    SELECT e.*,r.recipient_id AS student_number,r.full_name,c.id AS course_id,c.title AS course_title
    FROM academy_enrollments e JOIN recipients r ON r.id=e.recipient_id JOIN academy_courses c ON c.id=e.course_id
    WHERE (?=0 OR c.id=?)
  `,[courseId||0,courseId||0])).filter(row=>allowed.has(row.course_id));
  const eligibility=[];
  for(const enrollment of rows){
    const result=await evaluateAcademyCertificateEligibility(enrollment);
    const certificate=await centralOne(`
      SELECT ci.certificate_code FROM academy_certificate_issuances ci
      WHERE ci.enrollment_id=? AND ci.certificate_type='COURSE' AND ci.is_current=1 AND ci.status='APPROVED' LIMIT 1
    `,[enrollment.id]);
    await centralRun("INSERT INTO academy_eligibility_checks (enrollment_id,is_eligible,reasons_json,evidence_json,checked_by) VALUES (?, ?, ?, ?, ?)",[
      enrollment.id,result.eligible?1:0,JSON.stringify(result.missing),JSON.stringify({progressPercent:result.progressPercent,attendancePercent:result.attendancePercent,overallScore:result.overallScore,finalScore:result.finalScore}),req.session.userId]);
    eligibility.push({...enrollment,...result,hasCertificate:Boolean(certificate),certificateCode:certificate?.certificate_code||null});
  }
  res.json({eligibility});
});
app.get('/api/admin/academy/certificates',requireSession('admin'),requirePermission('academy:read'),async (req,res)=>{
  const search=String(req.query.q||'').trim().slice(0,120);
  const status=String(req.query.status||'').trim().toUpperCase();
  const courseId=req.query.courseId?Number(req.query.courseId):null;
  const allowed=new Set(await managedCourseIdsAsync(req));
  if(status&&!['APPROVED','REVOKED','REJECTED','PENDING'].includes(status))return res.status(400).json({error:'Invalid certificate status filter'});
  if(req.query.courseId&&(!Number.isSafeInteger(courseId)||courseId<1))return res.status(400).json({error:'Invalid course filter'});
  if(courseId&&!allowed.has(courseId))return res.status(403).json({error:'You can only view assigned courses'});
  const allowedCourseIds=[...allowed];
  if(!allowedCourseIds.length)return res.json({certificates:[]});
  const pattern=`%${search}%`;
  const certificates=await centralAll(`
    SELECT ci.id,ci.enrollment_id,ci.document_id,ci.certificate_code,ci.certificate_type,ci.programme_id,ci.status,ci.is_current,ci.issued_at,
      d.document_id AS public_document_id,d.title AS certificate_title,d.status AS document_status,d.issue_date,
      e.course_id,c.title AS course_title,p.name AS programme_name,r.full_name,r.recipient_id AS student_number,
      a.full_name AS issuer_name
    FROM academy_certificate_issuances ci
    JOIN academy_enrollments e ON e.id=ci.enrollment_id
    JOIN academy_courses c ON c.id=e.course_id
    LEFT JOIN academy_programmes p ON p.id=ci.programme_id
    JOIN recipients r ON r.id=e.recipient_id
    JOIN documents d ON d.id=ci.document_id
    LEFT JOIN administrators a ON a.id=ci.issued_by
    WHERE e.course_id IN (${allowedCourseIds.map(()=>'?').join(',')})
      AND (?='' OR ci.status=?) AND (?=0 OR e.course_id=?)
      AND (?='' OR ci.certificate_code LIKE ? OR d.document_id LIKE ? OR c.title LIKE ? OR p.name LIKE ?
        OR r.full_name LIKE ? OR r.recipient_id LIKE ?)
    ORDER BY ci.issued_at DESC,ci.id DESC LIMIT 500
  `,[...allowedCourseIds,status,status,courseId||0,courseId||0,search,pattern,pattern,pattern,pattern,pattern,pattern]);
  const documentIds=certificates.map(certificate=>certificate.document_id);
  const histories=documentIds.length?await centralAll(`
    SELECT document_id,event_name,previous_status,new_status,actor_type,actor_id,notes,created_at
    FROM document_lifecycle WHERE document_id IN (${documentIds.map(()=>'?').join(',')})
    ORDER BY created_at DESC,id DESC
  `,documentIds):[];
  res.json({certificates:certificates.map(certificate=>({
    ...certificate,
    history:histories.filter(item=>item.document_id===certificate.document_id)
  }))});
});
function getActiveAcademyCertificate(id,recipientId=null) {
  return centralOne(`
    SELECT ci.id,ci.certificate_code,ci.certificate_type,ci.programme_id,ci.issued_at,
      d.document_id,d.issue_date,d.status,d.title AS certificate_title,d.qr_payload,
      c.title AS course_title,c.id AS course_id,p.name AS programme_name,r.full_name
    FROM academy_certificate_issuances ci
    JOIN academy_enrollments e ON e.id=ci.enrollment_id
    JOIN academy_courses c ON c.id=e.course_id
    LEFT JOIN academy_programmes p ON p.id=ci.programme_id
    JOIN recipients r ON r.id=e.recipient_id
    JOIN documents d ON d.id=ci.document_id
    WHERE ci.id=? AND (e.recipient_id=? OR ?=0)
      AND ci.status='APPROVED' AND ci.is_current=1
      AND d.status IN ('APPROVED','ISSUED','VERIFIED')
  `,[id,recipientId||0,recipientId||0]);
}
async function parseProgrammeCourses(requiredValues,optionalValues) {
  if(!Array.isArray(requiredValues)||!Array.isArray(optionalValues))return null;
  const normalize=values=>values.map(Number);
  const required=normalize(requiredValues),optional=normalize(optionalValues);
  if(required.some(id=>!Number.isSafeInteger(id)||id<1)||optional.some(id=>!Number.isSafeInteger(id)||id<1)||
      new Set([...required,...optional]).size!==required.length+optional.length||!required.length)return null;
  const ids=[...required,...optional];
  for(const id of ids)if(!await centralOne('SELECT id FROM academy_courses WHERE id=?',[id]))return null;
  return {required,optional};
}
app.get('/api/admin/academy/programmes',requireSession('admin'),requirePermission('academy:read'),async (req,res)=>{
  if(!await canManageAllAcademyCoursesAsync(req))return res.status(403).json({error:'Only Academy administrators can manage programmes'});
  const programmeRows=await centralAll('SELECT * FROM academy_programmes ORDER BY name');
  const programmes=[];
  for(const programme of programmeRows){
    const courses=await centralAll(`
      SELECT pc.course_id,pc.is_required,pc.sort_order,c.title,c.status AS course_status
      FROM academy_programme_courses pc JOIN academy_courses c ON c.id=pc.course_id
      WHERE pc.programme_id=? ORDER BY pc.is_required DESC,pc.sort_order,c.title
    `,[programme.id]);
    const studentRows=await centralAll(`
      SELECT sp.id,sp.recipient_id,sp.status,sp.assigned_at,sp.completed_at,r.full_name,r.recipient_id AS student_number
      FROM academy_student_programmes sp JOIN recipients r ON r.id=sp.recipient_id
      WHERE sp.programme_id=? ORDER BY r.full_name
    `,[programme.id]);
    const students=await Promise.all(studentRows.map(async student=>({
      ...student,progress:await getProgrammeProgress(student.id)
    })));
    programmes.push({...programme,courses,students});
  }
  const courses=await centralAll('SELECT id,title,status FROM academy_courses ORDER BY title');
  const students=await centralAll('SELECT id,recipient_id,full_name,email FROM recipients ORDER BY full_name');
  res.json({programmes,courses,students});
});
app.post('/api/admin/academy/programmes',requireSession('admin'),requirePermission('academy:manage'),requireCsrf,async (req,res)=>{
  if(!await canManageAllAcademyCoursesAsync(req))return res.status(403).json({error:'Only Academy administrators can create programmes'});
  const name=String(req.body.name||'').trim();
  const description=String(req.body.description||'').trim();
  const courses=await parseProgrammeCourses(req.body.requiredCourseIds,req.body.optionalCourseIds||[]);
  if(name.length<3||name.length>160||description.length>4000||!courses)return res.status(400).json({error:'Provide a programme name and at least one valid required course; optional courses must be distinct'});
  const slug=name.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
  if(!slug)return res.status(400).json({error:'Programme name must contain letters or numbers'});
  if(await centralOne('SELECT id FROM academy_programmes WHERE LOWER(name)=LOWER(?) OR slug=?',[name,slug]))return res.status(409).json({error:'Programme name already exists'});
  const programmeId=await centralTransaction(async transaction=>{
    const insertedId=await transaction.insert('INSERT INTO academy_programmes (name,slug,description,created_by) VALUES (?, ?, ?, ?)',[name,slug,description,req.session.userId]);
    for(let index=0;index<courses.required.length;index++){
      await transaction.run('INSERT INTO academy_programme_courses (programme_id,course_id,is_required,sort_order) VALUES (?, ?, ?, ?)',[insertedId,courses.required[index],1,index]);
    }
    for(let index=0;index<courses.optional.length;index++){
      await transaction.run('INSERT INTO academy_programme_courses (programme_id,course_id,is_required,sort_order) VALUES (?, ?, ?, ?)',[insertedId,courses.optional[index],0,index]);
    }
    return insertedId;
  });
  await auditAsync(req.session.userId,'academy.programme.create','ACADEMY_PROGRAMME',programmeId,req,{name});
  return res.status(201).json({ok:true,programmeId,slug});
});
app.put('/api/admin/academy/programmes/:id/courses',requireSession('admin'),requirePermission('academy:manage'),requireCsrf,async (req,res)=>{
  if(!await canManageAllAcademyCoursesAsync(req))return res.status(403).json({error:'Only Academy administrators can change programme requirements'});
  const programme=await centralOne("SELECT * FROM academy_programmes WHERE id=? AND status='ACTIVE'",[req.params.id]);
  if(!programme)return res.status(404).json({error:'Active programme not found'});
  const courses=await parseProgrammeCourses(req.body.requiredCourseIds,req.body.optionalCourseIds||[]);
  if(!courses)return res.status(400).json({error:'Provide at least one valid required course; optional courses must be distinct'});
  await centralTransaction(async transaction=>{
    await transaction.run('DELETE FROM academy_programme_courses WHERE programme_id=?',[programme.id]);
    for(let index=0;index<courses.required.length;index++){
      await transaction.run('INSERT INTO academy_programme_courses (programme_id,course_id,is_required,sort_order) VALUES (?, ?, ?, ?)',[programme.id,courses.required[index],1,index]);
    }
    for(let index=0;index<courses.optional.length;index++){
      await transaction.run('INSERT INTO academy_programme_courses (programme_id,course_id,is_required,sort_order) VALUES (?, ?, ?, ?)',[programme.id,courses.optional[index],0,index]);
    }
    await transaction.run('UPDATE academy_programmes SET updated_at=? WHERE id=?',[new Date().toISOString(),programme.id]);
  });
  await auditAsync(req.session.userId,'academy.programme.requirements.update','ACADEMY_PROGRAMME',programme.id,req,{requiredCourseIds:courses.required,optionalCourseIds:courses.optional});
  const assigned=await centralAll("SELECT recipient_id FROM academy_student_programmes WHERE programme_id=? AND status IN ('ACTIVE','COMPLETED')",[programme.id]);
  for(const student of assigned)await autoCheckAcademyCertificates(student.recipient_id,req.session.userId,req);
  res.json({ok:true,requiredCourseCount:courses.required.length,optionalCourseCount:courses.optional.length});
});
app.post('/api/admin/academy/programmes/:id/students',requireSession('admin'),requirePermission('academy:manage'),requireCsrf,async (req,res)=>{
  if(!await canManageAllAcademyCoursesAsync(req))return res.status(403).json({error:'Only Academy administrators can assign programmes'});
  const programme=await centralOne("SELECT id,name FROM academy_programmes WHERE id=? AND status='ACTIVE'",[req.params.id]);
  const recipientId=Number(req.body.recipientId);
  if(!programme)return res.status(404).json({error:'Active programme not found'});
  if(!Number.isSafeInteger(recipientId)||!await centralOne('SELECT id FROM recipients WHERE id=?',[recipientId]))return res.status(400).json({error:'Valid student account is required'});
  const existing=await centralOne('SELECT id,status FROM academy_student_programmes WHERE recipient_id=? AND programme_id=?',[recipientId,programme.id]);
  if(existing&&existing.status==='CANCELLED'){
    await centralRun("UPDATE academy_student_programmes SET status='ACTIVE',assigned_by=?,assigned_at=?,completed_at=NULL WHERE id=?",[req.session.userId,new Date().toISOString(),existing.id]);
  }else if(existing){
    return res.status(409).json({error:'Student is already assigned to this programme',status:existing.status});
  }else{
    await centralRun('INSERT INTO academy_student_programmes (recipient_id,programme_id,assigned_by) VALUES (?, ?, ?)',[recipientId,programme.id,req.session.userId]);
  }
  await autoCheckAcademyCertificates(recipientId,req.session.userId,req);
  await auditAsync(req.session.userId,'academy.programme.student.assign','ACADEMY_PROGRAMME',programme.id,req,{recipientId,programmeName:programme.name});
  res.status(201).json({ok:true,programmeId:programme.id,recipientId});
});
app.get('/api/recipient/academy/programme-progress',requireSession('recipient'),async (req,res)=>{
  const assignments=await centralAll(`
    SELECT id FROM academy_student_programmes WHERE recipient_id=? AND status IN ('ACTIVE','COMPLETED') ORDER BY assigned_at
  `,[req.session.userId]);
  res.json({programmes:await Promise.all(assignments.map(row=>getProgrammeProgress(row.id)))});
});
app.post('/api/admin/academy/certificates/recalculate',requireSession('admin'),requirePermission('academy:manage'),requireCsrf,async (req,res)=>{
  if(!await canManageAllAcademyCoursesAsync(req))return res.status(403).json({error:'Only Academy administrators can recalculate all Academy certificates'});
  const recipientId=req.body.recipientId===undefined?null:Number(req.body.recipientId);
  if(recipientId!==null&&(!Number.isSafeInteger(recipientId)||!await centralOne('SELECT id FROM recipients WHERE id=?',[recipientId])))return res.status(400).json({error:'Valid student account is required'});
  const recipients=recipientId!==null?[{recipient_id:recipientId}]:await centralAll(`
    SELECT DISTINCT e.recipient_id FROM academy_enrollments e WHERE e.status IN ('ACTIVE','COMPLETED')
    UNION SELECT recipient_id FROM academy_student_programmes WHERE status IN ('ACTIVE','COMPLETED')
  `);
  const totals={studentsChecked:recipients.length,individualCertificatesIssued:0,programmeCertificatesIssued:0};
  for(const student of recipients){
    const issued=await autoCheckAcademyCertificates(student.recipient_id,req.session.userId,req);
    totals.individualCertificatesIssued+=issued.individual.length;
    totals.programmeCertificatesIssued+=issued.final.length;
  }
  await auditAsync(req.session.userId,'academy.certificate.recalculate','ACADEMY_CERTIFICATE',recipientId||'ALL',req,totals);
  res.json({ok:true,...totals});
});
app.get('/api/admin/academy/certificates/:id/view',requireSession('admin'),requirePermission('academy:read'),async (req,res)=>{
  const certificate=await getActiveAcademyCertificate(req.params.id);
  if(!certificate)return res.status(404).json({error:'Certificate not found'});
  if(!await canManageCourseAsync(req,certificate.course_id))return res.status(403).json({error:'You can only view certificates for assigned courses'});
  return sendAcademyCertificatePdf(res,certificate,'inline').catch(error=>res.destroy(error));
});
app.get('/api/admin/academy/certificates/:id/download',requireSession('admin'),requirePermission('academy:read'),async (req,res)=>{
  const certificate=await getActiveAcademyCertificate(req.params.id);
  if(!certificate)return res.status(404).json({error:'Certificate not found'});
  if(!await canManageCourseAsync(req,certificate.course_id))return res.status(403).json({error:'You can only download certificates for assigned courses'});
  return sendAcademyCertificatePdf(res,certificate).catch(error=>res.destroy(error));
});
app.post('/api/admin/academy/certificates/issue', requireSession('admin'), requirePermission('academy:manage'), requireCsrf, async (req,res)=>{
  const enrollmentId=Number(req.body.enrollmentId);
  const enrollment=await centralOne(`
    SELECT e.*,r.id AS recipient_database_id,r.full_name,r.recipient_id,c.title AS course_title,c.id AS course_id
    FROM academy_enrollments e JOIN recipients r ON r.id=e.recipient_id JOIN academy_courses c ON c.id=e.course_id WHERE e.id=?
  `,[enrollmentId]);
  if(!enrollment)return res.status(404).json({error:'Enrollment not found'});
  if(!await canManageCourseAsync(req,enrollment.course_id))return res.status(403).json({error:'You can only issue certificates for assigned courses'});
  const eligibility=await evaluateAcademyCertificateEligibility(enrollment);
  await centralRun("INSERT INTO academy_eligibility_checks (enrollment_id,is_eligible,reasons_json,evidence_json,checked_by) VALUES (?, ?, ?, ?, ?)",[
    enrollmentId,eligibility.eligible?1:0,JSON.stringify(eligibility.missing),JSON.stringify(eligibility),req.session.userId]);
  if(!eligibility.eligible)return res.status(409).json({error:'Certificate requirements are not satisfied',missing:eligibility.missing});
  const certificate=await createAcademyCertificate(enrollment,req.session.userId);
  if(certificate.existing)return res.status(409).json({error:'An active certificate already exists',certificateCode:certificate.certificate_code,documentId:certificate.document_id});
  await auditAsync(req.session.userId,'academy.certificate.issue','ACADEMY_CERTIFICATE',certificate.certificateId,req,{certificateCode:certificate.certificateCode});
  await autoCheckAcademyCertificates(enrollment.recipient_id,req.session.userId,req);
  res.status(201).json({ok:true,...certificate});
});
app.post('/api/admin/academy/certificates/:id/revoke', requireSession('admin'), requirePermission('academy:manage'), requireCsrf, async (req,res)=>{
  const certificate=await centralOne(`
    SELECT ci.*,e.course_id FROM academy_certificate_issuances ci
    JOIN academy_enrollments e ON e.id=ci.enrollment_id WHERE ci.id=?
  `,[req.params.id]);
  if(!certificate)return res.status(404).json({error:'Certificate not found'});
  if(!await canManageCourseAsync(req,certificate.course_id))return res.status(403).json({error:'You can only revoke certificates for assigned courses'});
  const reason=String(req.body.reason||'').trim();
  if(!reason)return res.status(400).json({error:'Revocation reason is required'});
  if(certificate.status!=='APPROVED'||certificate.is_current!==1)return res.status(409).json({error:'Only a current approved certificate can be revoked'});
  const document=await centralOne('SELECT status FROM documents WHERE id=?',[certificate.document_id]);
  if(!document)return res.status(404).json({error:'Certificate document not found'});
  const now=new Date().toISOString();
  await centralTransaction(async transaction=>{
    await transaction.run("UPDATE academy_certificate_issuances SET status='REVOKED',is_current=0 WHERE id=? AND status='APPROVED' AND is_current=1",[certificate.id]);
    await transaction.run("UPDATE documents SET status='REVOKED',public_reason=?,revoked_at=?,revoked_by=?,updated_at=? WHERE id=?",
      [reason,now,req.session.userId,now,certificate.document_id]);
    await transaction.run(`
      INSERT INTO document_lifecycle (document_id,event_name,previous_status,new_status,actor_type,actor_id,notes,public_visible)
      VALUES (?, 'REVOKED', ?, 'REVOKED', 'ADMIN', ?, ?, 1)
    `,[certificate.document_id,document.status,req.session.userId,reason]);
  });
  await auditAsync(req.session.userId,'academy.certificate.revoke','ACADEMY_CERTIFICATE',certificate.id,req,{certificateCode:certificate.certificate_code,reason});
  res.json({ok:true,status:'REVOKED'});
});
app.get('/api/recipient/academy/certificates', requireSession('recipient'), async (req,res)=>{
  res.json({certificates:await centralAll(`
    SELECT ci.*,d.document_id,d.title AS certificate_title,d.status AS document_status,d.issue_date,
      c.title AS course_title,p.name AS programme_name
    FROM academy_certificate_issuances ci JOIN academy_enrollments e ON e.id=ci.enrollment_id
    JOIN academy_courses c ON c.id=e.course_id JOIN documents d ON d.id=ci.document_id
    LEFT JOIN academy_programmes p ON p.id=ci.programme_id
    WHERE e.recipient_id=? AND ci.status='APPROVED' AND ci.is_current=1
      AND d.status IN ('APPROVED','ISSUED','VERIFIED')
    ORDER BY ci.issued_at DESC
  `,[req.session.userId])});
});
app.get('/api/recipient/academy/certificates/:id/view',requireSession('recipient'),async (req,res)=>{
  const certificate=await getActiveAcademyCertificate(req.params.id,req.session.userId);
  if(!certificate)return res.status(404).json({error:'Certificate not found'});
  return sendAcademyCertificatePdf(res,certificate,'inline').catch(error=>res.destroy(error));
});
app.get('/api/recipient/academy/certificates/:id/download',requireSession('recipient'),async (req,res)=>{
  const certificate=await getActiveAcademyCertificate(req.params.id,req.session.userId);
  if(!certificate)return res.status(404).json({error:'Certificate not found'});
  return sendAcademyCertificatePdf(res,certificate).catch(error=>res.destroy(error));
});

// Unified identity and account APIs

app.post('/api/recipient/academy/checkout',requireSession('recipient'),requireCsrf,requireSandboxRoutes,async (req,res)=>{
  const courseId=Number(req.body.courseId);
  const course=await academyDb.get("SELECT id,price_minor,currency,status,access_type FROM academy_courses WHERE id=?",courseId);
  if(!course||course.status!=='PUBLISHED')return res.status(404).json({error:'Published course not found'});
  if(course.access_type!=='PAID'||!Number.isSafeInteger(course.price_minor)||course.price_minor<=0){
    return res.status(409).json({error:'This course does not require checkout'});
  }
  const idempotencyKey=String(req.body.idempotencyKey||'').trim();
  if(idempotencyKey.length<8||idempotencyKey.length>128)return res.status(400).json({error:'A valid idempotency key is required'});
  const existing=await academyDb.get('SELECT id,recipient_id,status FROM academy_payment_orders WHERE idempotency_key=?',idempotencyKey);
  if(existing){
    if(existing.recipient_id!==req.session.userId)return res.status(409).json({error:'Idempotency key is already in use'});
    return res.status(200).json({ok:true,orderId:existing.id,status:existing.status,duplicate:true});
  }
  const orderNumber=`IC-ACA-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const result=await academyDb.run(`
    INSERT INTO academy_payment_orders (order_number,recipient_id,course_id,amount_minor,currency,status,provider,idempotency_key,test_mode)
    VALUES (?, ?, ?, ?, ?, 'PENDING', 'SANDBOX', ?, 1)
  `,orderNumber,req.session.userId,course.id,course.price_minor,course.currency,idempotencyKey);
  res.status(201).json({ok:true,orderId:Number(result.lastInsertRowid),orderNumber,status:'PENDING',testMode:true});
});

app.post('/api/recipient/academy/payments/:id/confirm-sandbox',requireSession('recipient'),requireCsrf,requireSandboxRoutes,async (req,res)=>{
  const order=await academyDb.get('SELECT * FROM academy_payment_orders WHERE id=? AND recipient_id=?',req.params.id,req.session.userId);
  if(!order)return res.status(404).json({error:'Payment order not found'});
  if(order.test_mode!==1||order.provider!=='SANDBOX')return res.status(409).json({error:'Only sandbox orders may be confirmed by this endpoint'});
  if(order.status==='SUCCESSFUL')return res.json({ok:true,duplicate:true,status:order.status});
  if(order.status!=='PENDING')return res.status(409).json({error:'Payment order is not pending'});
  const now=new Date().toISOString();
  const updated=await academyDb.transaction(async transaction=>{
    const changed=await transaction.run('UPDATE academy_payment_orders SET status=?,provider_transaction_id=?,updated_at=? WHERE id=? AND status=?',
      'SUCCESSFUL',`SANDBOX-${crypto.randomBytes(12).toString('hex')}`,now,order.id,'PENDING');
    if(changed.changes!==1)return false;
    if(order.course_id){
      await transaction.run(`
        INSERT OR IGNORE INTO academy_enrollments (recipient_id,course_id,status,enrollment_source,started_at)
        VALUES (?, ?, 'ACTIVE', 'SELF', ?)
      `,order.recipient_id,order.course_id,now);
    }
    return true;
  });
  if(!updated)return res.status(409).json({error:'Payment order state changed; retry safely'});
  res.json({ok:true,status:'SUCCESSFUL',enrolled:Boolean(order.course_id),testMode:true});
});

app.get('/api/profile', requireSession(), async (req,res)=>{
  let identity=await unifiedIdentity(req);
  if(!identity&&req.session.userType==='recipient')identity=await centralOne('SELECT id FROM unified_user_identities WHERE recipient_id=?',[req.session.userId]);
  if(!identity)return res.status(404).json({error:'Unified identity not found'});
  res.json(identity);
});
app.put('/api/profile', requireSession(), requireCsrf, async (req,res)=>{
  const identity=await unifiedIdentity(req);
  if(!identity)return res.status(404).json({error:'Unified identity not found'});
  const username=req.body.username===undefined?identity.username:String(req.body.username).trim().toLowerCase();
  if(username&&await centralOne('SELECT id FROM unified_user_identities WHERE username=? AND id<>?',[username,identity.id]))return res.status(409).json({error:'Username already exists'});
  const result=await centralRun('UPDATE unified_user_identities SET username=?,phone=?,country=?,city=?,biography=?,profile_visibility=?,updated_at=? WHERE id=?',
    [username,req.body.phone===undefined?identity.phone:String(req.body.phone),req.body.country===undefined?identity.country:String(req.body.country),req.body.city===undefined?identity.city:String(req.body.city),req.body.biography===undefined?identity.biography:String(req.body.biography),req.body.profileVisibility===undefined?identity.profile_visibility:String(req.body.profileVisibility).toUpperCase(),new Date().toISOString(),identity.id]);
  if(result.changes!==1)return res.status(404).json({error:'Unified identity not found'});
  res.json({ok:true});
});
app.get('/api/members',async (req,res)=>{
  const search=`%${String(req.query.search||'').trim()}%`;
  res.json({members:await centralAll("SELECT username,full_name,profile_photo_path,biography,verified_member FROM unified_user_identities WHERE profile_visibility='PUBLIC' AND profile_approval_status='APPROVED' AND account_status='ACTIVE' AND (full_name LIKE ? OR username LIKE ?)",[search,search])});
});
app.get('/api/members/:username',async (req,res)=>{
  const member=await centralOne("SELECT id,username,full_name,profile_photo_path,biography,public_profile_url,verified_member,created_at FROM unified_user_identities WHERE LOWER(username)=LOWER(?) AND profile_visibility='PUBLIC' AND profile_approval_status='APPROVED' AND account_status='ACTIVE'",[req.params.username]);
  if(!member)return res.status(404).json({error:'Public member not found'});
  res.json({member:{...member,roles:[]}});
});
app.get('/api/account/sessions',requireSession(),async (req,res)=>{
  const sessions=await centralAll('SELECT id,user_type,user_id,expires_at,created_at FROM sessions WHERE user_type=? AND user_id=? AND expires_at>?',[req.session.userType,req.session.userId,new Date().toISOString()]);
  res.json({sessions:sessions.map(s=>({id:s.id,expiresAt:s.expires_at,createdAt:s.created_at}))});
});
app.delete('/api/account/sessions/:id',requireSession(),requireCsrf,async (req,res)=>{
  const session=await centralOne('SELECT id FROM sessions WHERE id=? AND user_type=? AND user_id=?',[Number(req.params.id),req.session.userType,req.session.userId]);
  if(!session)return res.status(404).json({error:'Session not found'});
  await centralRun('DELETE FROM sessions WHERE id=? AND user_type=? AND user_id=?',[session.id,req.session.userType,req.session.userId]);
  res.json({ok:true});
});
app.post('/api/account/logout-all',requireSession(),requireCsrf,async (req,res)=>{
  await centralRun('DELETE FROM sessions WHERE user_type=? AND user_id=?',[req.session.userType,req.session.userId]);
  res.clearCookie('ic_session',{path:'/'});
  res.json({ok:true});
});

app.post('/api/account/password', requireSession(), requireCsrf, async (req,res)=>{
  const current=String(req.body.currentPassword||''),next=String(req.body.newPassword||'');
  if(next.length<10)return res.status(400).json({error:'New password must contain at least 10 characters'});
  if(req.session.userType==='recipient'){
    const recipient=await centralOne('SELECT * FROM recipients WHERE id=?',[req.session.userId]);
    if(!recipient?.password_hash||!(await bcrypt.compare(current,recipient.password_hash)))return res.status(401).json({error:'Current password is incorrect'});
    const passwordHash=await bcrypt.hash(next,12);
    await centralTransaction(async transaction=>{
      const changed=await transaction.run('UPDATE recipients SET password_hash=?,updated_at=? WHERE id=?',[passwordHash,new Date().toISOString(),recipient.id]);
      if(changed.changes!==1)throw new Error('Recipient password update did not affect exactly one account');
      await transaction.run('DELETE FROM sessions WHERE user_type=? AND user_id=?',['recipient',recipient.id]);
    });
  }else{
    const admin=await centralOne('SELECT * FROM administrators WHERE id=?',[req.session.userId]);
    if(!admin||!(await bcrypt.compare(current,admin.password_hash)))return res.status(401).json({error:'Current password is incorrect'});
    const passwordHash=await bcrypt.hash(next,12);
    await centralTransaction(async transaction=>{
      const changed=await transaction.run('UPDATE administrators SET password_hash=?,updated_at=? WHERE id=?',[passwordHash,new Date().toISOString(),admin.id]);
      if(changed.changes!==1)throw new Error('Administrator password update did not affect exactly one account');
      await transaction.run('DELETE FROM sessions WHERE user_type=? AND user_id=?',['admin',admin.id]);
    });
  }
  res.clearCookie('ic_session',{path:'/'});res.json({ok:true,passwordChanged:true});
});
app.post('/api/auth/forgot-password', loginLimiter, async (req,res)=>{
  const email=String(req.body.email||'').trim().toLowerCase();
  const generic={ok:true,message:'If an account exists for this email, password reset instructions will be delivered.'};
  if(!email)return res.status(400).json({error:'Email is required'});
  const webhook=String(process.env.PASSWORD_RESET_DELIVERY_WEBHOOK_URL||'').trim();
  if(!webhook){
    console.error('Password reset requested, but no delivery provider is configured');
    return res.status(503).json({error:'Password reset delivery is unavailable'});
  }
  let accountType=null,account=null;
  account=await centralOne('SELECT id,recipient_id,full_name,email,password_hash FROM recipients WHERE LOWER(email)=LOWER(?)',[email]);
  if(account){accountType='recipient';}
  if(!account){account=await centralOne('SELECT id,full_name,email,password_hash FROM administrators WHERE LOWER(email)=LOWER(?)',[email]);if(account)accountType='admin';}
  if(!account||!accountType)return res.json(generic);
  const identity=await ensurePasswordResetIdentity(accountType,account.id);
  if(!identity)return res.json(generic);
  const ttlMinutes=Math.max(5,Math.min(60,Number(process.env.PASSWORD_RESET_TTL_MINUTES||30)));
  const token=crypto.randomBytes(32).toString('base64url');
  const tokenHash=crypto.createHash('sha256').update(token).digest('hex');
  const expiresAt=new Date(Date.now()+ttlMinutes*60*1000).toISOString();
  await centralTransaction(async transaction=>{
    await transaction.run("UPDATE unified_verification_tokens SET used_at=? WHERE identity_id=? AND token_type='PASSWORD_RESET' AND used_at IS NULL",
      [new Date().toISOString(),identity.id]);
    await transaction.run("INSERT INTO unified_verification_tokens (identity_id,token_hash,token_type,expires_at) VALUES (?, ?, 'PASSWORD_RESET', ?)",
      [identity.id,tokenHash,expiresAt]);
  });
  const resetUrl=`${process.env.APP_URL||'http://localhost:3000'}/reset-password?token=${encodeURIComponent(token)}`;
  try{
    const response=await fetch(webhook,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({to:email,subject:'Infinity Creators password reset',resetUrl,expiresAt})});
    if(!response.ok)console.error(`Password reset webhook returned ${response.status}`);
  }catch(error){
    console.error('Password reset webhook delivery failed:',error.message);
  }
  return res.json(generic);
});
app.post('/api/auth/reset-password',loginLimiter,async (req,res)=>{
  const token=String(req.body.token||'');
  const password=String(req.body.password||'');
  if(!token)return res.status(400).json({error:'Reset token is required'});
  if(password.length<14)return res.status(400).json({error:'Password must contain at least 14 characters'});
  const tokenHash=crypto.createHash('sha256').update(token).digest('hex');
  const reset=await centralOne(`
    SELECT t.*,i.recipient_id,i.administrator_id
    FROM unified_verification_tokens t JOIN unified_user_identities i ON i.id=t.identity_id
    WHERE t.token_hash=? AND t.token_type='PASSWORD_RESET' AND t.used_at IS NULL AND t.expires_at>?
  `,[tokenHash,new Date().toISOString()]);
  if(!reset)return res.status(400).json({error:'Reset token is invalid or has expired'});
  const now=new Date().toISOString();
  const passwordHash=await bcrypt.hash(password,12);
  try{
    await centralTransaction(async transaction=>{
      const current=await transaction.one(`SELECT id,used_at,expires_at FROM unified_verification_tokens WHERE id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[reset.id]);
      if(!current||current.used_at||!(new Date(current.expires_at)>new Date(now))){
        const error=new Error('Reset token is invalid or has expired');
        error.status=400;
        throw error;
      }
    if(reset.recipient_id){
      await transaction.run('UPDATE recipients SET password_hash=?,updated_at=? WHERE id=?',[passwordHash,now,reset.recipient_id]);
      await transaction.run('DELETE FROM sessions WHERE user_type=? AND user_id=?',['recipient',reset.recipient_id]);
    }else if(reset.administrator_id){
      await transaction.run('UPDATE administrators SET password_hash=?,updated_at=? WHERE id=?',[passwordHash,now,reset.administrator_id]);
      await transaction.run('DELETE FROM sessions WHERE user_type=? AND user_id=?',['admin',reset.administrator_id]);
    }else{
      const error=new Error('Reset account is unavailable');
      error.status=400;
      throw error;
    }
      const changed=await transaction.run("UPDATE unified_verification_tokens SET used_at=? WHERE id=? AND used_at IS NULL",[now,reset.id]);
      if(changed.changes!==1){
        const error=new Error('Reset token is invalid or has expired');
        error.status=400;
        throw error;
      }
      await transaction.run('UPDATE unified_user_identities SET email_verified=1,updated_at=? WHERE id=?',[now,reset.identity_id]);
    });
    return res.json({ok:true,message:'Password reset successfully.'});
  }catch(error){
    if(error.status===400)return res.status(400).json({error:error.message});
    throw error;
  }
});

// Notifications and dashboard
app.get('/api/notifications',requireSession(),async (req,res)=>{
  const identity=await unifiedIdentity(req);
  if(!identity)return res.json({notifications:[],unread:0,page:1,pageSize:20,total:0,categories:[]});
  const page=Math.max(1,Number(req.query.page)||1);
  const pageSize=Math.max(1,Math.min(100,Number(req.query.pageSize)||20));
  const offset=(page-1)*pageSize;
  const search=String(req.query.search||'').trim().slice(0,100);
  const category=String(req.query.category||'').trim().slice(0,50);
  const clauses=['identity_id=?'];
  const params=[identity.id];
  if(search){clauses.push('(title LIKE ? OR message LIKE ? OR category LIKE ?)');params.push(`%${search}%`,`%${search}%`,`%${search}%`);}
  if(category){clauses.push('category=?');params.push(category);}
  if(req.query.unread==='true'){clauses.push('is_read=0');}
  const where=clauses.join(' AND ');
  const total=Number((await centralOne(`SELECT COUNT(*) AS count FROM unified_notifications WHERE ${where}`,params))?.count||0);
  const notifications=await centralAll(`SELECT * FROM unified_notifications WHERE ${where} ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?`,[...params,pageSize,offset]);
  const unread=Number((await centralOne('SELECT COUNT(*) AS count FROM unified_notifications WHERE identity_id=? AND is_read=0',[identity.id]))?.count||0);
  const categories=(await centralAll("SELECT DISTINCT category FROM unified_notifications WHERE identity_id=? AND category IS NOT NULL AND category<>'' ORDER BY category",[identity.id])).map(row=>row.category);
  res.json({notifications,unread,page,pageSize,total,categories});
});
app.post('/api/notifications/:id/read',requireSession(),requireCsrf,async (req,res)=>{
  const identity=await unifiedIdentity(req);
  if(!identity)return res.status(403).json({error:'Unified identity is required'});
  const id=Number(req.params.id);
  if(!Number.isSafeInteger(id)||id<=0)return res.status(404).json({error:'Notification not found'});
  await centralRun('UPDATE unified_notifications SET is_read=1 WHERE id=? AND identity_id=?',[id,identity.id]);
  res.json({ok:true});
});
app.post('/api/notifications/read-all',requireSession(),requireCsrf,async (req,res)=>{
  const identity=await unifiedIdentity(req);
  if(identity)await centralRun('UPDATE unified_notifications SET is_read=1 WHERE identity_id=?',[identity.id]);
  res.json({ok:true});
});
app.delete('/api/notifications/:id',requireSession(),requireCsrf,async (req,res)=>{
  const identity=await unifiedIdentity(req);
  if(!identity)return res.status(403).json({error:'Unified identity is required'});
  const result=await centralRun('DELETE FROM unified_notifications WHERE id=? AND identity_id=?',[Number(req.params.id),identity.id]);
  if(result.changes!==1)return res.status(404).json({error:'Notification not found'});
  res.json({ok:true,deleted:true});
});

app.get('/api/recipient/experience/orders',requireSession('recipient'),async (req,res)=>{
  const search=String(req.query.search||'').trim().slice(0,100);
  const status=String(req.query.status||'').trim().toUpperCase().slice(0,50);
  const page=Math.max(1,Number(req.query.page)||1);
  const pageSize=Math.max(1,Math.min(100,Number(req.query.pageSize)||25));
  const clauses=['o.recipient_id=?'];
  const params=[req.session.userId];
  if(search){clauses.push('(o.order_number LIKE ? OR o.project_title LIKE ? OR o.project_description LIKE ?)');params.push(`%${search}%`,`%${search}%`,`%${search}%`);}
  if(status){clauses.push('o.status=?');params.push(status);}
  const where=clauses.join(' AND ');
  const total=Number((await centralOne(`SELECT COUNT(*) AS count FROM crm_orders o WHERE ${where}`,params)).count);
  const orders=await centralAll(`
    SELECT o.*,s.name AS service_name,c.name AS category_name,a.full_name AS assigned_staff_name,
      p.id AS project_id,p.project_number,p.status AS project_status,p.progress_percent,
      (SELECT COUNT(*) FROM crm_project_milestones m WHERE m.project_id=p.id) AS milestone_count,
      (SELECT COUNT(*) FROM crm_quotations q WHERE q.order_id=o.id) AS quotation_count
    FROM crm_orders o
    LEFT JOIN crm_services s ON s.id=o.service_id
    LEFT JOIN crm_service_categories c ON c.id=o.category_id
    LEFT JOIN administrators a ON a.id=o.assigned_staff_id
    LEFT JOIN crm_projects p ON p.order_id=o.id
    WHERE ${where} ORDER BY o.created_at DESC,o.id DESC LIMIT ? OFFSET ?
  `,[...params,pageSize,(page-1)*pageSize]);
  res.json({orders,page,pageSize,total});
});
app.get('/api/recipient/experience/orders/:id',requireSession('recipient'),async (req,res)=>{
  const order=await centralOne('SELECT * FROM crm_orders WHERE id=? AND recipient_id=?',[req.params.id,req.session.userId]);
  if(!order)return res.status(404).json({error:'Order not found'});
  const [service,staff,project,history,quotations,payments,documents]=await Promise.all([
    centralOne('SELECT s.*,c.name AS category_name FROM crm_services s LEFT JOIN crm_service_categories c ON c.id=s.category_id WHERE s.id=?',[order.service_id]),
    order.assigned_staff_id?centralOne('SELECT id,full_name,email FROM administrators WHERE id=?',[order.assigned_staff_id]):null,
    centralOne('SELECT * FROM crm_projects WHERE order_id=?',[order.id]),
    centralAll('SELECT h.*,a.full_name AS actor_name FROM crm_order_status_history h LEFT JOIN administrators a ON a.id=h.changed_by WHERE h.order_id=? ORDER BY h.created_at,h.id',[order.id]),
    centralAll('SELECT * FROM crm_quotations WHERE order_id=? ORDER BY created_at DESC',[order.id]),
    centralAll('SELECT id,transaction_id,status,amount_minor,currency,confirmed_at AS paid_at,created_at FROM finance_payments WHERE recipient_id=? AND (order_id=? OR invoice_id IN (SELECT id FROM finance_invoices WHERE recipient_id=? AND order_id=?)) ORDER BY created_at DESC',[req.session.userId,order.id,req.session.userId,order.id]),
    centralAll('SELECT id,original_filename,mime_type,byte_size,created_at FROM crm_customer_documents WHERE recipient_id=? AND order_id=? ORDER BY created_at DESC',[req.session.userId,order.id])
  ]);
  let projectDetails=null;
  if(project){
    const [milestones,tasks,projectHistory,deliveries]=await Promise.all([
      centralAll('SELECT * FROM crm_project_milestones WHERE project_id=? ORDER BY sort_order,id',[project.id]),
      centralAll('SELECT id,milestone_id,title,description,assigned_to,due_date,status,completed_at,sort_order FROM crm_project_tasks WHERE project_id=? ORDER BY sort_order,id',[project.id]),
      centralAll('SELECT h.*,a.full_name AS actor_name FROM crm_project_status_history h LEFT JOIN administrators a ON a.id=h.actor_administrator_id WHERE h.project_id=? ORDER BY h.created_at,h.id',[project.id]),
      centralAll('SELECT id,version_number,title,status,submitted_at,accepted_at,rejected_at,rejection_reason FROM crm_project_deliveries WHERE project_id=? ORDER BY version_number DESC',[project.id])
    ]);
    projectDetails={...project,milestones,tasks,history:projectHistory,deliveries};
  }
  res.json({
    order,
    service:service||null,
    staff:staff?{id:staff.id,full_name:staff.full_name}:null,
    history,
    quotations,
    payments,
    documents,
    project:projectDetails
  });
});

app.get('/api/recipient/experience/projects',requireSession('recipient'),async (req,res)=>{
  const search=String(req.query.search||'').trim().slice(0,100);
  const clauses=['o.recipient_id=?'];
  const params=[req.session.userId];
  if(search){clauses.push('(p.project_number LIKE ? OR p.title LIKE ? OR p.description LIKE ?)');params.push(`%${search}%`,`%${search}%`,`%${search}%`);}
  const where=clauses.join(' AND ');
  const projects=await centralAll(`
    SELECT p.*,o.order_number,o.project_title,o.status AS order_status,
      (SELECT COUNT(*) FROM crm_project_milestones m WHERE m.project_id=p.id) AS milestone_count,
      (SELECT COUNT(*) FROM crm_project_tasks t WHERE t.project_id=p.id) AS task_count
    FROM crm_projects p JOIN crm_orders o ON o.id=p.order_id
    WHERE ${where} ORDER BY p.updated_at DESC,p.id DESC
  `,params);
  res.json({projects});
});
app.get('/api/recipient/experience/projects/:id',requireSession('recipient'),async (req,res)=>{
  const project=await centralOne(`
    SELECT p.*,o.id AS order_id,o.order_number,o.project_title,o.recipient_id
    FROM crm_projects p JOIN crm_orders o ON o.id=p.order_id
    WHERE p.id=? AND o.recipient_id=?
  `,[req.params.id,req.session.userId]);
  if(!project)return res.status(404).json({error:'Project not found'});
  const [milestones,tasks,updates,deliveries,revisionHistory]=await Promise.all([
    centralAll('SELECT * FROM crm_project_milestones WHERE project_id=? ORDER BY sort_order,id',[project.id]),
    centralAll('SELECT id,milestone_id,title,description,due_date,status,completed_at,sort_order FROM crm_project_tasks WHERE project_id=? ORDER BY sort_order,id',[project.id]),
    centralAll('SELECT h.*,a.full_name AS actor_name FROM crm_project_status_history h LEFT JOIN administrators a ON a.id=h.actor_administrator_id WHERE h.project_id=? ORDER BY h.created_at,h.id',[project.id]),
    centralAll('SELECT id,version_number,title,status,submitted_at,accepted_at,rejected_at,rejection_reason,description FROM crm_project_deliveries WHERE project_id=? ORDER BY version_number DESC',[project.id]),
    centralAll("SELECT h.* FROM crm_project_delivery_history h JOIN crm_project_deliveries d ON d.id=h.delivery_id WHERE d.project_id=? ORDER BY h.created_at,h.id",[project.id])
  ]);
  res.json({project,milestones,tasks,updates,deliveries,revisionHistory});
});

app.get('/api/recipient/experience/messages',requireSession('recipient'),async (req,res)=>{
  const identity=await unifiedIdentity(req);
  const crm=await centralAll(`
    SELECT c.id,c.order_id,c.subject,c.created_at,
      o.order_number,o.project_title,
      (SELECT COUNT(*) FROM crm_messages m WHERE m.conversation_id=c.id AND m.sender_type='STAFF' AND m.is_read=0) AS unread_count,
      (SELECT COUNT(*) FROM crm_messages m WHERE m.conversation_id=c.id) AS message_count
    FROM crm_conversations c JOIN crm_orders o ON o.id=c.order_id
    WHERE c.recipient_id=? ORDER BY c.created_at DESC
  `,[req.session.userId]);
  const support=identity?await centralAll(`
    SELECT t.id,t.ticket_number,t.subject,t.status,t.updated_at,
      (SELECT COUNT(*) FROM support_ticket_messages m WHERE m.ticket_id=t.id AND m.is_internal=0 AND m.author_identity_id<>? AND m.is_read=0) AS unread_count
    FROM support_tickets t WHERE t.identity_id=? ORDER BY t.updated_at DESC,t.id DESC
  `,[identity.id,identity.id]):[];
  res.json({crm, support});
});
app.get('/api/recipient/experience/messages/crm/:conversationId',requireSession('recipient'),async (req,res)=>{
  const conversation=await centralOne('SELECT c.*,o.order_number,o.project_title FROM crm_conversations c JOIN crm_orders o ON o.id=c.order_id WHERE c.id=? AND c.recipient_id=?',[req.params.conversationId,req.session.userId]);
  if(!conversation)return res.status(404).json({error:'Conversation not found'});
  await centralRun("UPDATE crm_messages SET is_read=1 WHERE conversation_id=? AND sender_type='STAFF'",[conversation.id]);
  res.json({conversation,messages:await centralAll('SELECT * FROM crm_messages WHERE conversation_id=? ORDER BY created_at,id',[conversation.id])});
});
app.post('/api/recipient/experience/projects/:id/comments',requireSession('recipient'),requireCsrf,async (req,res)=>{
  const project=await centralOne('SELECT p.*,o.recipient_id,o.order_number FROM crm_projects p JOIN crm_orders o ON o.id=p.order_id WHERE p.id=? AND o.recipient_id=?',[req.params.id,req.session.userId]);
  if(!project)return res.status(404).json({error:'Project not found'});
  const body=String(req.body.body||req.body.message||'').trim();
  if(!body||body.length>20000)return res.status(400).json({error:'A project comment is required and must be within 20,000 characters'});
  const identity=await unifiedIdentity(req);
  const messageId=await centralTransaction(async transaction=>{
    let conversation=await transaction.one('SELECT id FROM crm_conversations WHERE order_id=? AND recipient_id=?',[project.order_id,req.session.userId]);
    if(!conversation){
      const id=await transaction.insert('INSERT INTO crm_conversations (order_id,recipient_id,subject) VALUES (?, ?, ?)',
        [project.order_id,req.session.userId,`Project ${project.project_number}`]);
      conversation={id:Number(id)};
    }
    return Number(await transaction.insert("INSERT INTO crm_messages (conversation_id,sender_type,sender_id,body,is_read) VALUES (?, 'CUSTOMER', ?, ?, 0)",
      [conversation.id,req.session.userId,`[Project ${project.project_number}] ${body}`]));
  });
  if(identity)await notifyUnifiedOnce(identity.id,'MESSAGES','Project comment added',`A comment was added to project ${project.project_number}.`,`/projects/${project.id}`);
  res.status(201).json({ok:true,messageId});
});
app.get('/api/dashboard',requireSession(),async (req,res)=>{
  const identity=await centralOne(
    req.session.userType==='recipient'
      ? 'SELECT * FROM unified_user_identities WHERE recipient_id=?'
      : 'SELECT * FROM unified_user_identities WHERE administrator_id=?',
    [req.session.userId]
  );
  if(!identity)return res.json({roles:[],quickActions:[],widgets:[],recentActivity:[],notifications:{total:0,unread:0}});
  const roles=(await centralAll('SELECT r.name FROM unified_user_roles ur JOIN unified_role_definitions r ON r.id=ur.role_id WHERE ur.identity_id=?',[identity.id])).map(r=>r.name);
  if(req.session.userType==='admin'){
    const admin=await administrator(req);
    if(admin?.role_name&&!roles.includes(admin.role_name))roles.push(admin.role_name);
  }
  const quickActions=[{label:'Account settings',url:'/profile'}];
  const widgets=[];
  const recentActivity=[];
  let recipientId=null;
  if(identity.recipient_id){
    recipientId=(await centralOne('SELECT id FROM recipients WHERE id=?',[identity.recipient_id]))?.id;
  }

  if(roles.includes('CUSTOMER')&&identity.recipient_id){
    recipientId=identity.recipient_id;
    const activeOrders=(await centralOne("SELECT COUNT(*) AS count FROM crm_orders WHERE recipient_id=? AND status NOT IN ('COMPLETED','CANCELLED','CLOSED')",[recipientId])).count;
    const projects=(await centralOne("SELECT COUNT(*) AS count FROM crm_projects p JOIN crm_orders o ON o.id=p.order_id WHERE o.recipient_id=?",[recipientId])).count;
    const quotations=(await centralOne("SELECT COUNT(*) AS count FROM crm_quotations q JOIN crm_orders o ON o.id=q.order_id WHERE o.recipient_id=? AND q.status='PUBLISHED'",[recipientId])).count;
    const invoices=(await centralOne("SELECT COUNT(*) AS count FROM finance_invoices WHERE recipient_id=? AND status NOT IN ('PAID','CANCELLED','VOID')",[recipientId])).count;
    const tickets=(await centralOne("SELECT COUNT(*) AS count FROM support_tickets WHERE identity_id=? AND status NOT IN ('RESOLVED','CLOSED')",[identity.id])).count;
    const unreadMessages=(await centralOne("SELECT COUNT(*) AS count FROM crm_messages m JOIN crm_conversations c ON c.id=m.conversation_id WHERE c.recipient_id=? AND m.sender_type<>'CUSTOMER' AND m.is_read=0",[recipientId])).count;
    widgets.push(
      {id:'active-orders',title:'Active orders',value:activeOrders,url:'/account'},
      {id:'projects',title:'Projects',value:projects,url:'/account'},
      {id:'quotations',title:'Published quotations',value:quotations,url:'/account'},
      {id:'invoices',title:'Open invoices',value:invoices,url:'/account'},
      {id:'support-tickets',title:'Open support tickets',value:tickets,url:'/support'},
      {id:'messages',title:'Unread customer messages',value:unreadMessages,url:'/account'}
    );
    quickActions.push({label:'My orders',url:'/account'},{label:'My projects',url:'/account'},{label:'Support',url:'/support'});
  }

  if(roles.includes('STUDENT')&&identity.recipient_id){
    recipientId=identity.recipient_id;
    const enrollments=(await centralOne("SELECT COUNT(*) AS count FROM academy_enrollments WHERE recipient_id=? AND status IN ('ACTIVE','PENDING_APPROVAL','PENDING_PAYMENT')",[recipientId])).count;
    const progress=(await centralOne('SELECT COALESCE(AVG(p.progress_percent),0) AS average FROM academy_lesson_progress p JOIN academy_enrollments e ON e.id=p.enrollment_id WHERE e.recipient_id=?',[recipientId])).average;
    const assignments=(await centralOne("SELECT COUNT(*) AS count FROM academy_submissions s JOIN academy_enrollments e ON e.id=s.enrollment_id WHERE e.recipient_id=? AND s.status IN ('SUBMITTED','UNDER_REVIEW','REVISION_REQUIRED')",[recipientId])).count;
    const exams=(await centralOne("SELECT COUNT(*) AS count FROM academy_exam_attempts a JOIN academy_enrollments e ON e.id=a.enrollment_id WHERE e.recipient_id=? AND a.status IN ('IN_PROGRESS','STARTED')",[recipientId])).count;
    const results=(await centralOne("SELECT COUNT(*) AS count FROM academy_exam_attempts a JOIN academy_enrollments e ON e.id=a.enrollment_id WHERE e.recipient_id=? AND a.status IN ('SUBMITTED','GRADED')",[recipientId])).count;
    const certificates=(await centralOne("SELECT COUNT(*) AS count FROM academy_certificate_issuances ci JOIN academy_enrollments e ON e.id=ci.enrollment_id WHERE e.recipient_id=? AND ci.status!='REJECTED'",[recipientId])).count;
    widgets.push(
      {id:'enrolled-courses',title:'Active enrollments',value:enrollments,url:'/INFINITY-CREATORS/divisions/academy/student-dashboard.html'},
      {id:'learning-progress',title:'Average lesson progress',value:`${Math.round(progress)}%`,url:'/INFINITY-CREATORS/divisions/academy/student-dashboard.html'},
      {id:'assignments',title:'Assignments needing action',value:assignments,url:'/INFINITY-CREATORS/divisions/academy/student-dashboard.html'},
      {id:'exams',title:'Exams in progress',value:exams,url:'/INFINITY-CREATORS/divisions/academy/student-dashboard.html'},
      {id:'results',title:'Submitted/graded results',value:results,url:'/INFINITY-CREATORS/divisions/academy/student-dashboard.html'},
      {id:'certificates',title:'Certificates',value:certificates,url:'/account'}
    );
    quickActions.push({label:'Student dashboard',url:'/INFINITY-CREATORS/divisions/academy/student-dashboard.html'});
  }

  if(roles.includes('INSTRUCTOR')&&req.session.userType==='admin'){
    const courseIds=await managedCourseIdsAsync(req);
    const courseCount=courseIds.length;
    const placeholders=courseIds.map(()=>'?').join(',');
    const students=courseIds.length?(await centralOne(`SELECT COUNT(DISTINCT recipient_id) AS count FROM academy_enrollments WHERE course_id IN (${placeholders}) AND status!='CANCELLED'`,courseIds)).count:0;
    const pending=courseIds.length?(await centralOne(`SELECT COUNT(*) AS count FROM academy_submissions s JOIN academy_assignments a ON a.id=s.assignment_id WHERE a.course_id IN (${placeholders}) AND s.status IN ('SUBMITTED','UNDER_REVIEW')`,courseIds)).count:0;
    widgets.push({id:'assigned-courses',title:'Assigned courses',value:courseCount,url:'/admin'},{id:'students',title:'Enrolled students',value:students,url:'/admin'},{id:'pending-assessments',title:'Pending assessments',value:pending,url:'/admin'});
    quickActions.push({label:'Academy management',url:'/admin'});
  }

  if(roles.includes('STAFF')||roles.includes('DEPARTMENT_MANAGER')){
    const tasks=(await centralOne("SELECT COUNT(*) AS count FROM organization_tasks WHERE assigned_identity_id=? AND status NOT IN ('COMPLETED','CANCELLED')",[identity.id])).count;
    const projects=(await centralOne("SELECT COUNT(*) AS count FROM crm_project_tasks t JOIN crm_projects p ON p.id=t.project_id WHERE t.assigned_to=? AND t.status NOT IN ('COMPLETED','CANCELLED')",[req.session.userId])).count;
    const deadlines=(await centralOne("SELECT COUNT(*) AS count FROM organization_tasks WHERE assigned_identity_id=? AND deadline IS NOT NULL AND deadline>=? AND status NOT IN ('COMPLETED','CANCELLED')",[identity.id,new Date().toISOString()])).count;
    widgets.push({id:'assigned-tasks',title:'Assigned tasks',value:tasks,url:'/admin'},{id:'active-projects',title:'Assigned project work',value:projects,url:'/admin'},{id:'deadlines',title:'Tasks with deadlines',value:deadlines,url:'/admin'});
  }

  if(roles.includes('DEPARTMENT_MANAGER')){
    const departmentIds=(await centralAll('SELECT department_id FROM unified_department_memberships WHERE identity_id=?',[identity.id])).map(row=>row.department_id);
    const placeholders=departmentIds.map(()=>'?').join(',');
    const workload=departmentIds.length?(await centralOne(`SELECT COUNT(*) AS count FROM organization_tasks WHERE department_id IN (${placeholders}) AND status NOT IN ('COMPLETED','CANCELLED')`,departmentIds)).count:0;
    const pendingApprovals=departmentIds.length?(await centralOne(`SELECT COUNT(*) AS count FROM organization_approval_requests WHERE department_id IN (${placeholders}) AND status IN ('PENDING','RESUBMITTED')`,departmentIds)).count:0;
    widgets.push({id:'department-workload',title:'Department workload',value:workload,url:'/admin'},{id:'pending-approvals',title:'Pending approvals',value:pendingApprovals,url:'/admin'});
  }

  if(roles.includes('PARTNER')){
    widgets.push({id:'partner-profile',title:'Partner account',value:'Active role',detail:'No separate partnership ledger is configured.',url:'/profile'});
  }

  if(req.session.userType==='admin'){
    const admin=await administrator(req);
    const permissions=safeJson(admin?.permissions,[]);
    const adminFull=Boolean(admin&&(admin.role_name==='SUPER_ADMIN'||admin.role_name==='ADMIN'||permissions.includes('*')));
    if(adminFull||permissions.includes('account.view')||permissions.includes('reports.view')){
      widgets.push(
        {id:'pending-approvals-admin',title:'Pending approvals',value:(await centralOne("SELECT COUNT(*) AS count FROM organization_approval_requests WHERE status IN ('PENDING','RESUBMITTED')")).count,url:'/admin'},
        {id:'open-support',title:'Open support tickets',value:(await centralOne("SELECT COUNT(*) AS count FROM support_tickets WHERE status NOT IN ('RESOLVED','CLOSED')")).count,url:'/admin'},
        {id:'pending-documents',title:'Pending credentials',value:(await centralOne("SELECT COUNT(*) AS count FROM documents WHERE status IN ('PENDING_APPROVAL','SUBMITTED','UNDER_REVIEW')")).count,url:'/admin'}
      );
      recentActivity.push(...await centralAll('SELECT action AS title,created_at AS createdAt,entity_type AS detail FROM audit_logs ORDER BY created_at DESC LIMIT 8'));
      quickActions.push({label:'Administration',url:'/admin'});
      if(adminFull&&admin.role_name==='SUPER_ADMIN')quickActions.push({label:'Owner Setup',url:'/admin'});
    }
  }

  const notifications=identity?{
    total:(await centralOne('SELECT COUNT(*) AS count FROM unified_notifications WHERE identity_id=?',[identity.id])).count,
    unread:(await centralOne('SELECT COUNT(*) AS count FROM unified_notifications WHERE identity_id=? AND is_read=0',[identity.id])).count
  }:{total:0,unread:0};
  recentActivity.push(...await centralAll('SELECT title,created_at AS createdAt,category AS detail FROM unified_notifications WHERE identity_id=? ORDER BY created_at DESC LIMIT 8',[identity.id]));
  res.json({identity,roles,quickActions,widgets,recentActivity,notifications});
});

app.get('/api/preferences',requireSession(),async (req,res)=>{
  const identity=await centralOne(
    req.session.userType==='recipient'
      ? 'SELECT * FROM unified_user_identities WHERE recipient_id=?'
      : 'SELECT * FROM unified_user_identities WHERE administrator_id=?',
    [req.session.userId]
  );
  if(!identity)return res.status(403).json({error:'Unified identity is required'});
  const row=await centralOne('SELECT * FROM unified_user_preferences WHERE identity_id=?',[identity.id]);
  if(!row){
    await centralRun('INSERT INTO unified_user_preferences (identity_id) VALUES (?)',[identity.id]);
  }
  const preferences=await centralOne('SELECT * FROM unified_user_preferences WHERE identity_id=?',[identity.id]);
  let dashboardLayout={},accessibility={};
  try{dashboardLayout=JSON.parse(preferences.dashboard_layout||'{}')}catch(_){}
  try{accessibility=JSON.parse(preferences.accessibility_preferences||'{}')}catch(_){}
  res.json({preferences:{
    language:preferences.language,timezone:preferences.timezone,theme:preferences.theme,
    dashboardLayout,accessibility,emailNotifications:Boolean(preferences.email_notifications),
    inAppNotifications:Boolean(preferences.in_app_notifications),smsNotifications:Boolean(preferences.sms_notifications),
    whatsappNotifications:Boolean(preferences.whatsapp_notifications),publicProfile:Boolean(preferences.public_profile)
  }});
});
app.put('/api/preferences',requireSession(),requireCsrf,async (req,res)=>{
  const identity=await centralOne(
    req.session.userType==='recipient'
      ? 'SELECT * FROM unified_user_identities WHERE recipient_id=?'
      : 'SELECT * FROM unified_user_identities WHERE administrator_id=?',
    [req.session.userId]
  );
  if(!identity)return res.status(403).json({error:'Unified identity is required'});
  const current=await centralOne('SELECT * FROM unified_user_preferences WHERE identity_id=?',[identity.id]);
  const language=['en','ur','auto'].includes(String(req.body.language||'en'))?String(req.body.language):null;
  const theme=['light','dark','system'].includes(String(req.body.theme||'light'))?String(req.body.theme):null;
  const timezone=String(req.body.timezone||current?.timezone||'UTC');
  if(!language||!theme)return res.status(400).json({error:'Invalid language or theme preference'});
  try{new Intl.DateTimeFormat('en',{timeZone:timezone}).format(new Date())}catch(_){return res.status(400).json({error:'A valid IANA timezone is required'});}
  for(const key of ['emailNotifications','inAppNotifications','smsNotifications','whatsappNotifications','publicProfile']){
    if(req.body[key]!==undefined&&typeof req.body[key]!=='boolean')return res.status(400).json({error:`${key} must be true or false`});
  }
  if(req.body.dashboardLayout!==undefined&&(!req.body.dashboardLayout||typeof req.body.dashboardLayout!=='object'||Array.isArray(req.body.dashboardLayout)))return res.status(400).json({error:'dashboardLayout must be an object'});
  if(req.body.accessibility!==undefined&&(!req.body.accessibility||typeof req.body.accessibility!=='object'||Array.isArray(req.body.accessibility)))return res.status(400).json({error:'accessibility must be an object'});
  const next={
    language,timezone,theme,
    dashboardLayout:JSON.stringify(req.body.dashboardLayout??safeJson(current?.dashboard_layout,{})),
    accessibility:JSON.stringify(req.body.accessibility??safeJson(current?.accessibility_preferences,{})),
    emailNotifications:req.body.emailNotifications===undefined?(current?.email_notifications??1):(req.body.emailNotifications?1:0),
    inAppNotifications:req.body.inAppNotifications===undefined?(current?.in_app_notifications??1):(req.body.inAppNotifications?1:0),
    smsNotifications:req.body.smsNotifications===undefined?(current?.sms_notifications??0):(req.body.smsNotifications?1:0),
    whatsappNotifications:req.body.whatsappNotifications===undefined?(current?.whatsapp_notifications??0):(req.body.whatsappNotifications?1:0),
    publicProfile:req.body.publicProfile===undefined?(current?.public_profile??0):(req.body.publicProfile?1:0)
  };
  await centralRun(`
    INSERT INTO unified_user_preferences
      (identity_id,language,timezone,theme,dashboard_layout,accessibility_preferences,email_notifications,in_app_notifications,sms_notifications,whatsapp_notifications,public_profile,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(identity_id) DO UPDATE SET language=excluded.language,timezone=excluded.timezone,theme=excluded.theme,
      dashboard_layout=excluded.dashboard_layout,accessibility_preferences=excluded.accessibility_preferences,
      email_notifications=excluded.email_notifications,in_app_notifications=excluded.in_app_notifications,
      sms_notifications=excluded.sms_notifications,whatsapp_notifications=excluded.whatsapp_notifications,
      public_profile=excluded.public_profile,updated_at=excluded.updated_at
  `,[identity.id,next.language,next.timezone,next.theme,next.dashboardLayout,next.accessibility,next.emailNotifications,next.inAppNotifications,next.smsNotifications,next.whatsappNotifications,next.publicProfile,new Date().toISOString()]);
  res.json({ok:true,preferences:{
    language:next.language,timezone:next.timezone,theme:next.theme,
    dashboardLayout:JSON.parse(next.dashboardLayout),accessibility:JSON.parse(next.accessibility),
    emailNotifications:Boolean(next.emailNotifications),inAppNotifications:Boolean(next.inAppNotifications),
    smsNotifications:Boolean(next.smsNotifications),whatsappNotifications:Boolean(next.whatsappNotifications),
    publicProfile:Boolean(next.publicProfile)
  }});
});

app.get('/api/search',async (req,res)=>{
  const query=String(req.query.q||req.query.query||'').trim().slice(0,100);
  const category=String(req.query.category||'all').trim().toLowerCase();
  const limit=Math.max(1,Math.min(30,Number(req.query.limit)||12));
  if(!query)return res.json({query:'',category,counts:{total:0},results:[],suggestions:[]});
  const needle=`%${query}%`;
  const allowedCategories=new Set(['all','pages','services','courses','profiles','verification','orders','projects','documents','support','administration']);
  if(!allowedCategories.has(category))return res.status(400).json({error:'Invalid search category'});
  const results=[];
  const add=(categoryName,resultCategory,item)=>{results.push({category:categoryName,resultCategory,url:item.url,title:item.title,description:item.description||''})};

  const publicPages=[
    {title:'Verification',description:'Verify a public official credential',url:'/verify',terms:'verification certificate diploma award qr document'},
    {title:'Skills Academy',description:'Browse courses and learning',url:'/INFINITY-CREATORS/divisions/academy/index.html',terms:'academy learning courses student instructor'},
    {title:'Customer services',description:'Browse the creative and digital catalogue',url:'/services',terms:'creative digital website logo design marketing'},
    {title:'Public profiles',description:'Browse published member profiles',url:'/members',terms:'members profiles users directory'},
    {title:'Customer support',description:'Get help or submit a ticket',url:'/support',terms:'support tickets complaints help faq'},
    {title:'AI Assistant',description:'Get platform guidance',url:'/ai-assistant',terms:'assistant ai guidance'},
    {title:'Account settings',description:'Manage your account and preferences',url:'/profile',terms:'account profile preferences settings'}
  ];
  if(['all','pages'].includes(category)){
    publicPages.filter(item=>`${item.title} ${item.description} ${item.terms}`.toLowerCase().includes(query.toLowerCase())).slice(0,limit)
      .forEach(item=>add('Pages','pages',item));
  }
  if(['all','services'].includes(category)){
    (await centralAll(`
      SELECT name,slug,description,category_name FROM (
        SELECT s.name,s.slug,s.description,c.name AS category_name
        FROM crm_services s LEFT JOIN crm_service_categories c ON c.id=s.category_id
        WHERE s.is_active=1
      ) WHERE LOWER(name) LIKE LOWER(?) OR LOWER(description) LIKE LOWER(?) OR LOWER(category_name) LIKE LOWER(?) LIMIT ?
    `,[needle,needle,needle,limit])).forEach(row=>add('Service','services',{title:row.name,description:row.category_name||row.description||'Available service',url:'/services'}));
  }
  if(['all','courses'].includes(category)){
    (await centralAll("SELECT title,slug,description FROM academy_courses WHERE status='PUBLISHED' AND (LOWER(title) LIKE LOWER(?) OR LOWER(description) LIKE LOWER(?)) LIMIT ?",[needle,needle,limit]))
      .forEach(row=>add('Course','courses',{title:row.title,description:row.description||'Published course',url:`/academy/learn/${encodeURIComponent(row.slug)}`}));
  }
  if(['all','profiles'].includes(category)){
    (await centralAll("SELECT username,full_name,biography FROM unified_user_identities WHERE profile_visibility='PUBLIC' AND account_status='ACTIVE' AND (LOWER(full_name) LIKE LOWER(?) OR LOWER(username) LIKE LOWER(?) OR LOWER(biography) LIKE LOWER(?)) LIMIT ?",[needle,needle,needle,limit]))
      .forEach(row=>add('Public profile','profiles',{title:row.full_name||row.username,description:'Public member profile',url:`/member-profile.html?username=${encodeURIComponent(row.username)}`}));
  }
  if(['all','verification'].includes(category)){
    (await centralAll(`
      SELECT d.document_id,d.title,d.status,c.name AS category_name
      FROM documents d JOIN document_categories c ON c.id=d.category_id
      WHERE d.public_display=1 AND d.status IN ('APPROVED','ISSUED','VERIFIED')
        AND (LOWER(d.document_id) LIKE LOWER(?) OR LOWER(d.document_number) LIKE LOWER(?) OR LOWER(d.verification_code) LIKE LOWER(?) OR LOWER(d.title) LIKE LOWER(?))
      LIMIT ?
    `,[needle,needle,needle,needle,limit]))
      .forEach(row=>add('Public verification','verification',{title:row.title||row.document_id,description:`${row.category_name} · ${row.status}`,url:`/verify/${encodeURIComponent(row.document_id)}`}));
  }

  const session=sessionFrom(req);
  if(session){
    if(session.userType==='recipient'){
      const identity=await centralOne('SELECT * FROM unified_user_identities WHERE recipient_id=?',[session.userId]);
      const recipientId=session.userId;
      if(['all','orders','projects'].includes(category)){
        (await centralAll("SELECT id,order_number,project_title,status FROM crm_orders WHERE recipient_id=? AND (LOWER(order_number) LIKE LOWER(?) OR LOWER(project_title) LIKE LOWER(?) OR LOWER(project_description) LIKE LOWER(?)) LIMIT ?",[recipientId,needle,needle,needle,limit]))
          .forEach(row=>{
            add('Order','orders',{title:row.project_title||row.order_number,description:`${row.order_number} · ${row.status}`,url:'/account'});
          });
      }
      if(['all','projects'].includes(category)){
        (await centralAll("SELECT p.id,p.project_number,p.title,p.status,o.order_number FROM crm_projects p JOIN crm_orders o ON o.id=p.order_id WHERE o.recipient_id=? AND (LOWER(p.project_number) LIKE LOWER(?) OR LOWER(p.title) LIKE LOWER(?) OR LOWER(p.description) LIKE LOWER(?)) LIMIT ?",[recipientId,needle,needle,needle,limit]))
          .forEach(row=>add('Project','projects',{title:row.title||row.project_number,description:`${row.project_number} · ${row.status}`,url:'/account'}));
      }
      if(['all','documents'].includes(category)){
        (await centralAll("SELECT d.id,d.document_id,d.title,d.status FROM documents d WHERE d.recipient_id=? AND (LOWER(d.document_id) LIKE LOWER(?) OR LOWER(d.document_number) LIKE LOWER(?) OR LOWER(d.title) LIKE LOWER(?)) LIMIT ?",[recipientId,needle,needle,needle,limit]))
          .forEach(row=>add('Document','documents',{title:row.title||row.document_id,description:`${row.document_id} · ${row.status}`,url:'/account'}));
        (await centralAll("SELECT id,original_filename,created_at FROM crm_customer_documents WHERE recipient_id=? AND LOWER(original_filename) LIKE LOWER(?) LIMIT ?",[recipientId,needle,limit]))
          .forEach(row=>add('Customer document','documents',{title:row.original_filename,description:'Customer project document',url:'/account'}));
      }
      if(['all','support'].includes(category)&&identity){
        (await centralAll("SELECT id,ticket_number,subject,status FROM support_tickets WHERE identity_id=? AND (LOWER(ticket_number) LIKE LOWER(?) OR LOWER(subject) LIKE LOWER(?) OR LOWER(description) LIKE LOWER(?)) LIMIT ?",[identity.id,needle,needle,needle,limit]))
          .forEach(row=>add('Support ticket','support',{title:row.subject,description:`${row.ticket_number} · ${row.status}`,url:'/support'}));
      }
    }else if(session.userType==='admin'){
      const admin=await administrator({session});
      const permissions=safeJson(admin?.permissions,[]);
      const global=Boolean(admin&&(admin.role_name==='SUPER_ADMIN'||admin.role_name==='ADMIN'||permissions.includes('*')));
      if((global||permissions.includes('account.view')||permissions.includes('recipients:*'))&&['all','profiles','administration'].includes(category)){
        (await centralAll("SELECT id,recipient_id,full_name,email FROM recipients WHERE LOWER(full_name) LIKE LOWER(?) OR LOWER(email) LIKE LOWER(?) OR LOWER(recipient_id) LIKE LOWER(?) LIMIT ?",[needle,needle,needle,limit]))
          .forEach(row=>add('Recipient record','administration',{title:row.full_name,description:`Recipient · ${row.recipient_id}`,url:'/admin'}));
      }
      if((global||permissions.includes('crm:manage'))&&['all','orders','projects','administration'].includes(category)){
        (await centralAll("SELECT o.id,o.order_number,o.project_title,o.status,r.full_name FROM crm_orders o JOIN recipients r ON r.id=o.recipient_id WHERE LOWER(o.order_number) LIKE LOWER(?) OR LOWER(o.project_title) LIKE LOWER(?) OR LOWER(r.full_name) LIKE LOWER(?) LIMIT ?",[needle,needle,needle,limit]))
          .forEach(row=>add('Administrative order','administration',{title:row.project_title||row.order_number,description:`${row.order_number} · ${row.status}`,url:'/admin'}));
      }
      if((global||permissions.includes('support.manage')||permissions.includes('support:*'))&&['all','support','administration'].includes(category)){
        (await centralAll("SELECT id,ticket_number,subject,status FROM support_tickets WHERE LOWER(ticket_number) LIKE LOWER(?) OR LOWER(subject) LIKE LOWER(?) OR LOWER(description) LIKE LOWER(?) LIMIT ?",[needle,needle,needle,limit]))
          .forEach(row=>add('Support ticket','administration',{title:row.subject,description:`${row.ticket_number} · ${row.status}`,url:'/admin'}));
      }
    }
  }

  const counts={total:results.length};
  results.forEach(row=>{counts[row.resultCategory]=(counts[row.resultCategory]||0)+1});
  const suggestions=results.slice(0,6).map(row=>row.title);
  res.json({query,category,counts,results:suggestions.length?results.slice(0,limit):[],suggestions});
});

// Organization and finance administration
app.get('/api/admin/organization',requireSession('admin'),requirePermission('account.view'),async (req,res)=>{
  const [departments,activeDepartments,employees,activeEmployees,managers,openTasks,pendingApprovals,recentActivity]=await Promise.all([
    centralOne('SELECT COUNT(*) AS count FROM unified_departments'),
    centralOne("SELECT COUNT(*) AS count FROM unified_departments WHERE status='ACTIVE'"),
    centralOne('SELECT COUNT(*) AS count FROM organization_employees'),
    centralOne("SELECT COUNT(*) AS count FROM organization_employees WHERE employment_status='ACTIVE'"),
    centralOne("SELECT COUNT(DISTINCT identity_id) AS count FROM unified_department_memberships WHERE UPPER(membership_role) IN ('MANAGER','HEAD')"),
    centralOne("SELECT COUNT(*) AS count FROM organization_tasks WHERE status NOT IN ('COMPLETED','CANCELLED')"),
    centralOne("SELECT COUNT(*) AS count FROM organization_approval_requests WHERE status='PENDING'"),
    centralAll(`
    SELECT action,created_at FROM audit_logs WHERE action LIKE 'organization.%'
    ORDER BY created_at DESC LIMIT 20
  `)
  ]);
  const statistics={
    departments:Number(departments?.count||0),
    activeDepartments:Number(activeDepartments?.count||0),
    employees:Number(employees?.count||0),
    activeEmployees:Number(activeEmployees?.count||0),
    managers:Number(managers?.count||0),
    openTasks:Number(openTasks?.count||0),
    pendingApprovals:Number(pendingApprovals?.count||0)
  };
  res.json({statistics,recentActivity});
});
app.get('/api/admin/organization/departments',requireSession('admin'),requirePermission('account.view'),async (req,res)=>{
  const departments=await centralAll(`
    SELECT d.*,v.name AS division_name,
      COALESCE(h.full_name,m.full_name) AS head_name,m.full_name AS manager_name,
      (SELECT COUNT(*) FROM organization_employees e WHERE e.department_id=d.id AND e.employment_status<>'TERMINATED') AS employee_count
    FROM unified_departments d
    LEFT JOIN organization_divisions v ON v.id=d.division_id
    LEFT JOIN unified_user_identities h ON h.id=d.head_identity_id
    LEFT JOIN unified_user_identities m ON m.id=d.manager_identity_id
    ORDER BY d.name
  `);
  res.json({departments:departments.map(department=>({...department,employee_count:Number(department.employee_count||0)}))});
});
app.get('/api/admin/organization/positions',requireSession('admin'),requirePermission('account.view'),async (req,res)=>{
  res.json({positions:await centralAll(`
    SELECT p.*,d.name AS department_name,r.title AS reporting_position
    FROM organization_positions p LEFT JOIN unified_departments d ON d.id=p.department_id
    LEFT JOIN organization_positions r ON r.id=p.reporting_position_id
    ORDER BY d.name,p.title
  `)});
});
app.get('/api/admin/organization/staff',requireSession('admin'),requirePermission('account.view'),async (req,res)=>{
  res.json({staff:await centralAll(`
    SELECT e.*,u.full_name,d.name AS department_name,p.title AS position_title,m.full_name AS manager_name
    FROM organization_employees e JOIN unified_user_identities u ON u.id=e.identity_id
    LEFT JOIN unified_departments d ON d.id=e.department_id
    LEFT JOIN organization_positions p ON p.id=e.position_id
    LEFT JOIN unified_user_identities m ON m.id=e.manager_identity_id
    ORDER BY u.full_name
  `)});
});
app.get('/api/admin/organization/tasks',requireSession('admin'),requirePermission('account.view'),async (req,res)=>{
  res.json({tasks:await centralAll(`
    SELECT t.*,d.name AS department_name,u.full_name AS assigned_name
    FROM organization_tasks t LEFT JOIN unified_departments d ON d.id=t.department_id
    LEFT JOIN unified_user_identities u ON u.id=t.assigned_identity_id
    ORDER BY CASE t.priority WHEN 'URGENT' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'NORMAL' THEN 2 ELSE 3 END,t.deadline,t.created_at DESC
  `)});
});
app.get('/api/organization/approvals',requireSession(),async (req,res)=>{
  if(req.session.userType==='admin'){
    const permissions=await centralOne('SELECT r.permissions FROM administrators a JOIN roles r ON r.id=a.role_id WHERE a.id=?',[req.session.userId]);
    const allowed=permissions&&safeJson(permissions.permissions,[]).some(p=>p==='*'||p==='account.view'||p==='account:*');
    if(!allowed)return res.status(403).json({error:'Insufficient permission'});
    const approvals=await centralAll(`
      SELECT a.*,u.full_name AS requester_name,r.full_name AS reviewer_name,
        (SELECT COUNT(*) FROM organization_approval_documents d WHERE d.request_id=a.id) AS document_count
      FROM organization_approval_requests a JOIN unified_user_identities u ON u.id=a.requester_identity_id
      LEFT JOIN unified_user_identities r ON r.id=a.reviewer_identity_id
      ORDER BY a.created_at DESC
    `);
    return res.json({approvals:approvals.map(approval=>({...approval,document_count:Number(approval.document_count||0)}))});
  }
  const identity=req.session.userType==='recipient'
    ? await centralOne('SELECT * FROM unified_user_identities WHERE recipient_id=?',[req.session.userId])
    : null;
  if(!identity)return res.status(403).json({error:'Unified identity required'});
  res.json({approvals:await centralAll(`
    SELECT a.*,u.full_name AS requester_name,r.full_name AS reviewer_name
    FROM organization_approval_requests a JOIN unified_user_identities u ON u.id=a.requester_identity_id
    LEFT JOIN unified_user_identities r ON r.id=a.reviewer_identity_id
    WHERE a.requester_identity_id=? ORDER BY a.created_at DESC
  `,[identity.id])});
});
app.post('/api/organization/approvals',requireSession('recipient'),requireCsrf,async (req,res)=>{
  const identity=await centralOne('SELECT id FROM unified_user_identities WHERE recipient_id=?',[req.session.userId]);
  if(!identity)return res.status(404).json({error:'Unified identity not found'});
  const requestType=String(req.body.requestType||'').trim();
  const title=String(req.body.title||'').trim();
  if(!requestType||!title)return res.status(400).json({error:'Request type and title are required'});
  const departmentId=req.body.departmentId?Number(req.body.departmentId):null;
  if(departmentId&&!await centralOne('SELECT id FROM unified_departments WHERE id=?',[departmentId]))return res.status(400).json({error:'Department not found'});
  const requestId=await centralTransaction(async transaction=>{
    const id=await transaction.insert(`
      INSERT INTO organization_approval_requests (request_type,title,description,requester_identity_id,department_id,status)
      VALUES (?, ?, ?, ?, ?, 'PENDING')
    `,[requestType,title,String(req.body.description||''),identity.id,departmentId]);
    await transaction.run('INSERT INTO organization_approval_history (request_id,previous_status,new_status,actor_identity_id,comment) VALUES (?, NULL, \'PENDING\', ?, ?)',
      [id,identity.id,'Approval request created']);
    await financeAuditAsync(transaction,null,'organization.approval.create','APPROVAL_REQUEST',id,req);
    return Number(id);
  });
  res.status(201).json({ok:true,requestId,status:'PENDING'});
});
app.post('/api/organization/approvals/:id/documents',requireSession('recipient'),requireCsrf,memoryUpload.single('document'),async (req,res)=>{
  const identity=await centralOne('SELECT id FROM unified_user_identities WHERE recipient_id=?',[req.session.userId]);
  const request=identity?await centralOne('SELECT * FROM organization_approval_requests WHERE id=? AND requester_identity_id=?',[req.params.id,identity.id]):null;
  if(!request)return res.status(404).json({error:'Approval request not found'});
  if(!['PENDING','RESUBMITTED','REJECTED','CANCELLED'].includes(request.status))return res.status(409).json({error:'Supporting documents cannot be changed at this stage'});
  if(!req.file)return res.status(400).json({error:'Supporting document is required'});
  const extension=path.extname(req.file.originalname).toLowerCase();
  const allowed={'.pdf':'application/pdf','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.doc':'application/msword','.docx':'application/vnd.openxmlformats-officedocument.wordprocessingml.document'};
  if(!allowed[extension]||req.file.mimetype!==allowed[extension])return res.status(400).json({error:'Invalid supporting document type'});
  if(req.file.size>10*1024*1024)return res.status(413).json({error:'Supporting document exceeds 10 MB'});
  if(!academyStorageProvider)return res.status(503).json({error:'Private document storage is unavailable in PostgreSQL mode'});
  let stored;
  try{
    stored=await academyStorageProvider.put({category:'organization-approvals',buffer:req.file.buffer,extension});
  }catch(error){
    return res.status(503).json({error:'Private document storage is unavailable'});
  }
  try{
    const documentId=await centralTransaction(async transaction=>{
      const id=await transaction.insert(`
        INSERT INTO organization_approval_documents (request_id,original_filename,storage_key,mime_type,byte_size,sha256_hash,uploaded_by_identity_id)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `,[request.id,req.file.originalname,stored.storageKey,req.file.mimetype,req.file.size,
        crypto.createHash('sha256').update(req.file.buffer).digest('hex'),identity.id]);
      await financeAuditAsync(transaction,null,'organization.approval.document.upload','APPROVAL_REQUEST',request.id,req,{documentId:id});
      return Number(id);
    });
    res.status(201).json({ok:true,documentId});
  }catch(error){
    await academyStorageProvider.remove({category:'organization-approvals',storageKey:stored.storageKey}).catch(()=>{});
    throw error;
  }
});
app.get('/api/organization/approvals/:id/documents/:documentId',requireSession(),async (req,res)=>{
  const identity=await centralOne(req.session.userType==='recipient'
    ? 'SELECT * FROM unified_user_identities WHERE recipient_id=?'
    : 'SELECT * FROM unified_user_identities WHERE administrator_id=?',[req.session.userId]);
  if(!identity)return res.status(403).json({error:'Unified identity required'});
  const request=await centralOne('SELECT * FROM organization_approval_requests WHERE id=?',[req.params.id]);
  const document=request?await centralOne('SELECT * FROM organization_approval_documents WHERE id=? AND request_id=?',[req.params.documentId,request.id]):null;
  if(!request||!document)return res.status(404).json({error:'Approval document not found'});
  let authorized=request.requester_identity_id===identity.id;
  if(req.session.userType==='admin'){
    const permissions=await centralOne('SELECT r.permissions FROM administrators a JOIN roles r ON r.id=a.role_id WHERE a.id=?',[req.session.userId]);
    authorized=Boolean(permissions&&safeJson(permissions.permissions,[]).some(p=>p==='*'||p==='account.view'||p==='account:*'))||
      request.reviewer_identity_id===identity.id;
  }
  if(!authorized)return res.status(404).json({error:'Approval document not found'});
  if(!academyStorageProvider)return res.status(503).json({error:'Private document storage is unavailable'});
  let buffer;
  try{buffer=await academyStorageProvider.get({category:'organization-approvals',storageKey:document.storage_key});}
  catch(error){return res.status(503).json({error:'Private document storage is unavailable'});}
  if(!buffer)return res.status(404).json({error:'Approval document not found'});
  res.set('Cache-Control','private, no-store');
  res.set('X-Content-Type-Options','nosniff');
  res.type(document.mime_type);
  res.set('Content-Disposition',`attachment; filename="${safeDownloadFilename(document.original_filename).replace(/["\\]/g,'_')}"`);
  res.send(buffer);
});
app.get('/api/organization/approvals/:id/documents',requireSession(),async (req,res)=>{
  const identity=await centralOne(req.session.userType==='recipient'
    ? 'SELECT * FROM unified_user_identities WHERE recipient_id=?'
    : 'SELECT * FROM unified_user_identities WHERE administrator_id=?',[req.session.userId]);
  if(!identity)return res.status(403).json({error:'Unified identity required'});
  const request=await centralOne('SELECT * FROM organization_approval_requests WHERE id=?',[req.params.id]);
  if(!request)return res.status(404).json({error:'Approval request not found'});
  let authorized=request.requester_identity_id===identity.id;
  if(req.session.userType==='admin'){
    const permissions=await centralOne('SELECT r.permissions FROM administrators a JOIN roles r ON r.id=a.role_id WHERE a.id=?',[req.session.userId]);
    authorized=Boolean(permissions&&safeJson(permissions.permissions,[]).some(p=>p==='*'||p==='account.view'||p==='account:*'))||request.reviewer_identity_id===identity.id;
  }
  if(!authorized)return res.status(404).json({error:'Approval request not found'});
  res.json({documents:await centralAll('SELECT id,original_filename,mime_type,byte_size,created_at FROM organization_approval_documents WHERE request_id=? ORDER BY created_at',[request.id])});
});
app.post('/api/organization/approvals/:id/cancel',requireSession('recipient'),requireCsrf,async (req,res)=>{
  const identity=await centralOne('SELECT id FROM unified_user_identities WHERE recipient_id=?',[req.session.userId]);
  const request=identity?await centralOne('SELECT * FROM organization_approval_requests WHERE id=? AND requester_identity_id=?',[req.params.id,identity.id]):null;
  if(!request)return res.status(404).json({error:'Approval request not found'});
  if(!['PENDING','RESUBMITTED'].includes(request.status))return res.status(409).json({error:'Only pending requests can be cancelled'});
  await centralTransaction(async transaction=>{
    const changed=await transaction.run("UPDATE organization_approval_requests SET status='CANCELLED',completed_at=? WHERE id=? AND status IN ('PENDING','RESUBMITTED')",
      [new Date().toISOString(),request.id]);
    if(changed.changes!==1){
      const error=new Error('Only pending requests can be cancelled');
      error.status=409;
      throw error;
    }
    await transaction.run("INSERT INTO organization_approval_history (request_id,previous_status,new_status,actor_identity_id,comment) VALUES (?, ?, 'CANCELLED', ?, ?)",
      [request.id,request.status,identity.id,String(req.body.reason||'Cancelled by requester')]);
  });
  res.json({ok:true,status:'CANCELLED'});
});
app.post('/api/organization/approvals/:id/resubmit',requireSession('recipient'),requireCsrf,async (req,res)=>{
  const identity=await centralOne('SELECT id FROM unified_user_identities WHERE recipient_id=?',[req.session.userId]);
  const request=identity?await centralOne('SELECT * FROM organization_approval_requests WHERE id=? AND requester_identity_id=?',[req.params.id,identity.id]):null;
  if(!request)return res.status(404).json({error:'Approval request not found'});
  if(!['REJECTED','CANCELLED'].includes(request.status))return res.status(409).json({error:'Only rejected or cancelled requests can be resubmitted'});
  await centralTransaction(async transaction=>{
    const changed=await transaction.run("UPDATE organization_approval_requests SET status='RESUBMITTED',reviewer_identity_id=NULL,completed_at=NULL WHERE id=? AND status IN ('REJECTED','CANCELLED')",[request.id]);
    if(changed.changes!==1){
      const error=new Error('Only rejected or cancelled requests can be resubmitted');
      error.status=409;
      throw error;
    }
    await transaction.run("INSERT INTO organization_approval_history (request_id,previous_status,new_status,actor_identity_id,comment) VALUES (?, ?, 'RESUBMITTED', ?, ?)",
      [request.id,request.status,identity.id,String(req.body.comment||'Requester resubmitted')]);
  });
  res.json({ok:true,status:'RESUBMITTED'});
});
app.post('/api/admin/organization/approvals/:id/decision',requireSession('admin'),requirePermission('account.view'),requireCsrf,async (req,res)=>{
  const request=await centralOne('SELECT * FROM organization_approval_requests WHERE id=?',[req.params.id]);
  if(!request)return res.status(404).json({error:'Approval request not found'});
  if(!['PENDING','RESUBMITTED'].includes(request.status))return res.status(409).json({error:'This approval request has already been decided'});
  const decision=String(req.body.decision||'').toUpperCase();
  if(!['APPROVED','REJECTED','CANCELLED'].includes(decision))return res.status(400).json({error:'Invalid approval decision'});
  if(decision==='REJECTED'&&!String(req.body.comment||'').trim())return res.status(400).json({error:'A rejection reason is required'});
  const actorAdmin=await centralOne('SELECT id,full_name,email FROM administrators WHERE id=?',[req.session.userId]);
  if(!actorAdmin)return res.status(403).json({error:'Unified administrator identity required'});
  const now=new Date().toISOString();
  await centralTransaction(async transaction=>{
    let actor=await transaction.one('SELECT id FROM unified_user_identities WHERE administrator_id=?',[req.session.userId]);
    if(!actor){
      const prefix=String(actorAdmin.email).split('@')[0].replace(/[^a-z0-9_-]/gi,'-').toLowerCase();
      const username=`${prefix}-admin-${actorAdmin.id}`;
      const actorId=await transaction.insert("INSERT INTO unified_user_identities (username,normalized_email,administrator_id,full_name,profile_visibility,account_status,email_verified) VALUES (?, ?, ?, ?, 'PRIVATE', 'ACTIVE', 0)",
        [username,String(actorAdmin.email).toLowerCase(),actorAdmin.id,actorAdmin.full_name]);
      actor={id:Number(actorId)};
    }
    if(request.reviewer_identity_id&&request.reviewer_identity_id!==actor.id){
      const error=new Error('This request is assigned to another approver');
      error.status=403;
      throw error;
    }
    const changed=await transaction.run('UPDATE organization_approval_requests SET reviewer_identity_id=?,status=?,completed_at=? WHERE id=? AND status IN (\'PENDING\',\'RESUBMITTED\')',
      [actor.id,decision,now,request.id]);
    if(changed.changes!==1){
      const error=new Error('This approval request has already been decided');
      error.status=409;
      throw error;
    }
    await transaction.run('INSERT INTO organization_approval_history (request_id,previous_status,new_status,actor_identity_id,comment) VALUES (?, ?, ?, ?, ?)',
      [request.id,request.status,decision,actor.id,String(req.body.comment||'')]);
    await transaction.run(`
      INSERT INTO unified_notifications (identity_id,category,title,message,relevant_url)
      VALUES (?, 'APPROVAL', ?, ?, '/dashboard')
    `,[request.requester_identity_id,`Approval ${decision.toLowerCase()}`,`${request.title}: ${decision}.`]);
  });
  res.json({ok:true,status:decision});
});
app.post('/api/admin/organization/approvals/:id/assign',requireSession('admin'),requirePermission('account.view'),requireCsrf,async (req,res)=>{
  const request=await centralOne('SELECT * FROM organization_approval_requests WHERE id=?',[req.params.id]);
  if(!request)return res.status(404).json({error:'Approval request not found'});
  if(!['PENDING','RESUBMITTED'].includes(request.status))return res.status(409).json({error:'A decided request cannot be reassigned'});
  const identityId=Number(req.body.approverIdentityId);
  if(!identityId||!await centralOne('SELECT id FROM unified_user_identities WHERE id=?',[identityId]))return res.status(400).json({error:'Valid approver identity is required'});
  const admin=await centralOne('SELECT id,full_name,email FROM administrators WHERE id=?',[req.session.userId]);
  await centralTransaction(async transaction=>{
    let actor=await transaction.one('SELECT id FROM unified_user_identities WHERE administrator_id=?',[req.session.userId]);
    if(!actor&&admin){
      const prefix=String(admin.email).split('@')[0].replace(/[^a-z0-9_-]/gi,'-').toLowerCase();
      const username=`${prefix}-admin-${admin.id}`;
      const actorId=await transaction.insert("INSERT INTO unified_user_identities (username,normalized_email,administrator_id,full_name,profile_visibility,account_status,email_verified) VALUES (?, ?, ?, ?, 'PRIVATE', 'ACTIVE', 0)",
        [username,String(admin.email).toLowerCase(),admin.id,admin.full_name]);
      actor={id:Number(actorId)};
    }
    const changed=await transaction.run('UPDATE organization_approval_requests SET reviewer_identity_id=? WHERE id=? AND status IN (\'PENDING\',\'RESUBMITTED\')',[identityId,request.id]);
    if(changed.changes!==1){
      const error=new Error('A decided request cannot be reassigned');
      error.status=409;
      throw error;
    }
    await transaction.run('INSERT INTO organization_approval_history (request_id,previous_status,new_status,actor_identity_id,comment) VALUES (?, ?, ?, ?, ?)',
      [request.id,request.status,request.status,actor?.id||null,String(req.body.comment||'Assigned approver')]);
    await transaction.run(`
      INSERT INTO unified_notifications (identity_id,category,title,message,relevant_url)
      VALUES (?, 'APPROVAL', 'Approval assigned', ?, '/dashboard')
    `,[identityId,`${request.title} was assigned to you.`]);
  });
  res.json({ok:true,approverIdentityId:identityId});
});
app.get('/api/admin/organization/approvals/:id/history',requireSession('admin'),requirePermission('account.view'),async (req,res)=>{
  const request=await centralOne('SELECT id FROM organization_approval_requests WHERE id=?',[req.params.id]);
  if(!request)return res.status(404).json({error:'Approval request not found'});
  res.json({history:await centralAll(`
    SELECT h.*,u.full_name AS actor_name FROM organization_approval_history h
    LEFT JOIN unified_user_identities u ON u.id=h.actor_identity_id
    WHERE h.request_id=? ORDER BY h.created_at,h.id
  `,[request.id])});
});
app.get('/api/organization/documents',requireSession('admin'),requirePermission('account.view'),async (req,res)=>{
  res.json({documents:await centralAll(`
    SELECT d.id,d.title,d.category,d.approval_status,d.original_filename,d.mime_type,d.byte_size,d.created_at,
      u.full_name AS owner_name
    FROM organization_internal_documents d LEFT JOIN unified_user_identities u ON u.id=d.owner_identity_id
    WHERE d.is_archived=0 ORDER BY d.created_at DESC
  `)});
});
app.get('/api/organization/meetings',requireSession('admin'),requirePermission('account.view'),async (req,res)=>{
  res.json({meetings:await centralAll('SELECT id,title,starts_at,ends_at,location,status FROM organization_meetings ORDER BY starts_at DESC')});
});
app.post('/api/admin/organization/departments',requireSession('admin'),requirePermission('account.view'),requireCsrf,async (req,res)=>{
  const name=String(req.body.name||'').trim();
  const code=String(req.body.departmentCode||'').trim().toUpperCase();
  if(name.length<2)return res.status(400).json({error:'Department name is required'});
  if(await centralOne('SELECT id FROM unified_departments WHERE LOWER(name)=LOWER(?)',[name]))return res.status(409).json({error:'Department already exists'});
  if(code&&await centralOne('SELECT id FROM unified_departments WHERE department_code=?',[code]))return res.status(409).json({error:'Department code already exists'});
  const slug=name.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
  if(await centralOne('SELECT id FROM unified_departments WHERE slug=?',[slug]))return res.status(409).json({error:'Department slug already exists'});
  const status=String(req.body.status||'ACTIVE').toUpperCase();
  if(!['ACTIVE','INACTIVE','SUSPENDED'].includes(status))return res.status(400).json({error:'Invalid department status'});
  const departmentId=await centralTransaction(async transaction=>{
    const id=await transaction.insert(`
      INSERT INTO unified_departments (name,slug,description,is_active,department_code,status,objectives)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `,[name,slug,String(req.body.objectives||''),status==='ACTIVE'?1:0,code||null,status,String(req.body.objectives||'')]);
    await financeAuditAsync(transaction,req.session.userId,'organization.department.create','DEPARTMENT',id,req);
    return Number(id);
  });
  res.status(201).json({ok:true,departmentId});
});
app.put('/api/admin/organization/departments/:id',requireSession('admin'),requirePermission('account.view'),requireCsrf,async (req,res)=>{
  const department=await centralOne('SELECT * FROM unified_departments WHERE id=?',[req.params.id]);
  if(!department)return res.status(404).json({error:'Department not found'});
  const name=String(req.body.name||department.name).trim();
  const slug=name.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
  if(!name||await centralOne('SELECT id FROM unified_departments WHERE id<>? AND (LOWER(name)=LOWER(?) OR slug=?)',[department.id,name,slug])){
    return res.status(409).json({error:'Department name already exists or is invalid'});
  }
  const status=String(req.body.status||department.status).toUpperCase();
  if(!['ACTIVE','INACTIVE','SUSPENDED'].includes(status))return res.status(400).json({error:'Invalid department status'});
  await centralTransaction(async transaction=>{
    await transaction.run('UPDATE unified_departments SET name=?,slug=?,description=?,objectives=?,status=?,is_active=? WHERE id=?',
      [name,slug,req.body.description===undefined?department.description:String(req.body.description),
        req.body.objectives===undefined?department.objectives:String(req.body.objectives),status,status==='ACTIVE'?1:0,department.id]);
    await financeAuditAsync(transaction,req.session.userId,'organization.department.update','DEPARTMENT',department.id,req);
  });
  res.json({ok:true,departmentId:department.id,status});
});
app.post('/api/admin/organization/positions',requireSession('admin'),requirePermission('account.view'),requireCsrf,async (req,res)=>{
  const title=String(req.body.title||'').trim();
  const departmentId=Number(req.body.departmentId);
  if(!title||!await centralOne('SELECT id FROM unified_departments WHERE id=?',[departmentId]))return res.status(400).json({error:'Position title and valid department are required'});
  if(await centralOne('SELECT id FROM organization_positions WHERE department_id=? AND LOWER(title)=LOWER(?)',[departmentId,title]))return res.status(409).json({error:'Position already exists in this department'});
  const positionId=await centralTransaction(async transaction=>{
    const id=await transaction.insert(`
      INSERT INTO organization_positions (title,department_id,description,status,created_by)
      VALUES (?, ?, ?, 'ACTIVE', ?)
    `,[title,departmentId,String(req.body.description||''),req.session.userId]);
    await financeAuditAsync(transaction,req.session.userId,'organization.position.create','POSITION',id,req);
    return Number(id);
  });
  res.status(201).json({ok:true,positionId});
});
app.post('/api/admin/organization/staff',requireSession('admin'),requirePermission('account.view'),requireCsrf,async (req,res)=>{
  const identityId=Number(req.body.identityId);
  if(!await centralOne('SELECT id FROM unified_user_identities WHERE id=?',[identityId]))return res.status(400).json({error:'A valid user identity is required'});
  const departmentId=req.body.departmentId?Number(req.body.departmentId):null;
  const positionId=req.body.positionId?Number(req.body.positionId):null;
  if(departmentId&&!await centralOne('SELECT id FROM unified_departments WHERE id=?',[departmentId]))return res.status(400).json({error:'Department not found'});
  if(positionId&&!await centralOne('SELECT id FROM organization_positions WHERE id=? AND (? IS NULL OR department_id=?)',[positionId,departmentId,departmentId]))return res.status(400).json({error:'Position does not belong to the selected department'});
  if(await centralOne('SELECT id FROM organization_employees WHERE identity_id=?',[identityId]))return res.status(409).json({error:'User already has an employee record'});
  const type=String(req.body.employmentType||'FULL_TIME').toUpperCase();
  const status=String(req.body.employmentStatus||'ACTIVE').toUpperCase();
  if(!['FULL_TIME','PART_TIME','CONTRACT','INTERN','VOLUNTEER'].includes(type))return res.status(400).json({error:'Invalid employment type'});
  if(!['ACTIVE','ON_LEAVE','SUSPENDED','TERMINATED'].includes(status))return res.status(400).json({error:'Invalid employment status'});
  const employeeCode=`IC-EMP-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const employeeId=await centralTransaction(async transaction=>{
    const id=await transaction.insert(`
      INSERT INTO organization_employees (employee_id,identity_id,department_id,position_id,employment_type,employment_status,joining_date)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `,[employeeCode,identityId,departmentId,positionId,type,status,req.body.joiningDate||null]);
    await transaction.run('INSERT INTO organization_employee_history (employee_id,change_type,department_id,position_id,employment_status,changed_by) VALUES (?, ?, ?, ?, ?, ?)',
      [id,'CREATED',departmentId,positionId,status,req.session.userId]);
    if(departmentId){
      await transaction.run('INSERT INTO unified_department_memberships (identity_id,department_id,membership_role,assigned_by) VALUES (?, ?, ?, ?) '
        + 'ON CONFLICT(identity_id,department_id) DO UPDATE SET membership_role=excluded.membership_role,assigned_by=excluded.assigned_by',
        [identityId,departmentId,'EMPLOYEE',req.session.userId]);
    }
    await financeAuditAsync(transaction,req.session.userId,'organization.staff.create','EMPLOYEE',id,req);
    return Number(id);
  });
  res.status(201).json({ok:true,employeeId,employeeCode});
});
app.post('/api/admin/organization/tasks',requireSession('admin'),requirePermission('account.view'),requireCsrf,async (req,res)=>{
  const title=String(req.body.title||'').trim();
  if(!title)return res.status(400).json({error:'Task title is required'});
  const departmentId=req.body.departmentId?Number(req.body.departmentId):null;
  const assignedIdentityId=req.body.assignedIdentityId?Number(req.body.assignedIdentityId):null;
  if(departmentId&&!await centralOne('SELECT id FROM unified_departments WHERE id=?',[departmentId]))return res.status(400).json({error:'Department not found'});
  if(assignedIdentityId&&!await centralOne('SELECT id FROM unified_user_identities WHERE id=?',[assignedIdentityId]))return res.status(400).json({error:'Assigned user not found'});
  const priority=String(req.body.priority||'NORMAL').toUpperCase();
  const status=String(req.body.status||'BACKLOG').toUpperCase();
  if(!['LOW','NORMAL','HIGH','URGENT'].includes(priority))return res.status(400).json({error:'Invalid task priority'});
  if(!['BACKLOG','TO_DO','IN_PROGRESS','BLOCKED','COMPLETED','CANCELLED'].includes(status))return res.status(400).json({error:'Invalid task status'});
  const taskId=await centralTransaction(async transaction=>{
    const id=await transaction.insert(`
      INSERT INTO organization_tasks (title,description,department_id,assigned_identity_id,priority,status,deadline)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `,[title,String(req.body.description||''),departmentId,assignedIdentityId,priority,status,req.body.deadline||null]);
    await transaction.run('INSERT INTO organization_task_history (task_id,new_status,comment) VALUES (?, ?, ?)',[id,status,'Task created']);
    await financeAuditAsync(transaction,req.session.userId,'organization.task.create','TASK',id,req);
    return Number(id);
  });
  res.status(201).json({ok:true,taskId});
});
app.post('/api/organization/leave',requireSession('recipient'),requireCsrf,async (req,res)=>{
  const identity=await centralOne('SELECT id FROM unified_user_identities WHERE recipient_id=?',[req.session.userId]);
  const employee=identity?await centralOne("SELECT id FROM organization_employees WHERE identity_id=? AND employment_status IN ('ACTIVE','ON_LEAVE')",[identity.id]):null;
  if(!employee)return res.status(403).json({error:'An active employee record is required to request leave'});
  const category=String(req.body.leaveCategory||'').trim().toUpperCase();
  const startDate=String(req.body.startDate||'');
  const endDate=String(req.body.endDate||'');
  const reason=String(req.body.reason||'').trim();
  if(!category||!reason||!/^\d{4}-\d{2}-\d{2}$/.test(startDate)||!/^\d{4}-\d{2}-\d{2}$/.test(endDate)||endDate<startDate){
    return res.status(400).json({error:'Valid leave category, date range and reason are required'});
  }
  const leaveId=await centralTransaction(async transaction=>{
    const id=await transaction.insert("INSERT INTO organization_leave_requests (employee_id,leave_category,start_date,end_date,reason,status) VALUES (?, ?, ?, ?, ?, 'PENDING')",
      [employee.id,category,startDate,endDate,reason]);
    await financeAuditAsync(transaction,null,'organization.leave.request','LEAVE_REQUEST',id,req,{category,startDate,endDate});
    return Number(id);
  });
  res.status(201).json({ok:true,leaveId,status:'PENDING'});
});

app.get('/api/admin/organization/leaves',requireSession('admin'),requirePermission('account.view'),async (req,res)=>{
  res.json({leaves:await centralAll(`
    SELECT lr.*,e.employee_id,u.full_name,d.name AS department_name
    FROM organization_leave_requests lr JOIN organization_employees e ON e.id=lr.employee_id
    JOIN unified_user_identities u ON u.id=e.identity_id
    LEFT JOIN unified_departments d ON d.id=e.department_id
    ORDER BY lr.created_at DESC
  `)});
});
app.post('/api/admin/organization/leaves/:id/decision',requireSession('admin'),requirePermission('account.view'),requireCsrf,async (req,res)=>{
  const leave=await centralOne('SELECT * FROM organization_leave_requests WHERE id=?',[req.params.id]);
  if(!leave)return res.status(404).json({error:'Leave request not found'});
  if(leave.status!=='PENDING')return res.status(409).json({error:'Leave request has already been decided'});
  const decision=String(req.body.decision||'').toUpperCase();
  if(!['APPROVED','REJECTED','CANCELLED'].includes(decision))return res.status(400).json({error:'Invalid leave decision'});
  if(decision==='REJECTED'&&!String(req.body.comment||'').trim())return res.status(400).json({error:'Rejection reason is required'});
  await centralTransaction(async transaction=>{
    const changed=await transaction.run("UPDATE organization_leave_requests SET status=?,reviewer_identity_id=?,reviewer_comment=?,reviewed_at=? WHERE id=? AND status='PENDING'",
      [decision,(await transaction.one('SELECT id FROM unified_user_identities WHERE administrator_id=?',[req.session.userId]))?.id||null,
        String(req.body.comment||''),new Date().toISOString(),leave.id]);
    if(changed.changes!==1){
      const error=new Error('Leave request has already been decided');
      error.status=409;
      throw error;
    }
    await financeAuditAsync(transaction,req.session.userId,'organization.leave.decision','LEAVE_REQUEST',leave.id,req,{decision});
  });
  res.json({ok:true,status:decision});
});

app.get('/api/admin/organization/announcements',requireSession('admin'),requirePermission('account.view'),async (req,res)=>{
  res.json({announcements:await centralAll('SELECT * FROM organization_announcements ORDER BY created_at DESC')});
});
app.post('/api/admin/organization/announcements',requireSession('admin'),requirePermission('account.view'),requireCsrf,async (req,res)=>{
  const title=String(req.body.title||'').trim(),content=String(req.body.content||'').trim();
  if(!title||!content)return res.status(400).json({error:'Announcement title and content are required'});
  const actor=await centralOne('SELECT id FROM unified_user_identities WHERE administrator_id=?',[req.session.userId]);
  const announcementId=await centralTransaction(async transaction=>{
    const id=await transaction.insert("INSERT INTO organization_announcements (title,content,audience,department_id,publish_at,expires_at,is_pinned,status,created_by_identity_id) VALUES (?, ?, ?, ?, ?, ?, ?, 'PUBLISHED', ?)",
      [title,content,String(req.body.audience||'ORGANIZATION'),req.body.departmentId?Number(req.body.departmentId):null,
        req.body.publishAt||null,req.body.expiresAt||null,req.body.isPinned?1:0,actor?.id||null]);
    await financeAuditAsync(transaction,req.session.userId,'organization.announcement.create','ANNOUNCEMENT',id,req);
    return Number(id);
  });
  res.status(201).json({ok:true,announcementId,status:'PUBLISHED'});
});

app.post('/api/admin/organization/meetings',requireSession('admin'),requirePermission('account.view'),requireCsrf,async (req,res)=>{
  const title=String(req.body.title||'').trim(),startsAt=String(req.body.startsAt||'');
  if(!title||!startsAt)return res.status(400).json({error:'Meeting title and start time are required'});
  const actor=await centralOne('SELECT id FROM unified_user_identities WHERE administrator_id=?',[req.session.userId]);
  const meetingId=await centralTransaction(async transaction=>{
    const id=await transaction.insert("INSERT INTO organization_meetings (title,description,department_id,organizer_identity_id,starts_at,ends_at,timezone,location,agenda,status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'SCHEDULED')",
      [title,String(req.body.description||''),req.body.departmentId?Number(req.body.departmentId):null,actor?.id||null,
        startsAt,req.body.endsAt||null,String(req.body.timezone||'UTC'),String(req.body.location||''),String(req.body.agenda||'')]);
    await financeAuditAsync(transaction,req.session.userId,'organization.meeting.create','MEETING',id,req);
    return Number(id);
  });
  res.status(201).json({ok:true,meetingId,status:'SCHEDULED'});
});

// Unified admin user management
app.get('/api/admin/users',requireSession('admin'),requirePermission('account.view'),async (req,res)=>{
  const roleAggregate=postgresDatabaseMode
    ? "STRING_AGG(r.name, ', ' ORDER BY r.name)"
    : "GROUP_CONCAT(r.name, ', ')";
  res.json({users:await centralAll(`
    SELECT u.*,(SELECT ${roleAggregate} FROM unified_user_roles ur JOIN unified_role_definitions r ON r.id=ur.role_id WHERE ur.identity_id=u.id) AS roles
    FROM unified_user_identities u ORDER BY u.created_at DESC LIMIT 1000
  `)});
});
app.post('/api/admin/users/:id/verify-email-manually',requireSession('admin'),requirePermission('account.update.any'),requireCsrf,async (req,res)=>{
  const identityId=Number(req.params.id);
  const method=String(req.body.verificationMethod||'');
  const evidenceRecordId=String(req.body.evidenceRecordId||'').trim();
  if(!Number.isSafeInteger(identityId)||identityId<=0||
      Object.prototype.hasOwnProperty.call(req.body,'token')||
      Object.prototype.hasOwnProperty.call(req.body,'verificationToken')||
      method!=='IN_PERSON_MAILBOX_ACCESS'||
      !/^[A-Za-z0-9][A-Za-z0-9._/-]{2,79}$/.test(evidenceRecordId)||
      req.body.attestedMailboxAccess!==true){
    return res.status(400).json({error:'A witnessed mailbox-access attestation and valid evidence record reference are required'});
  }
  const identity=await centralOne(`
    SELECT id,recipient_id,normalized_email,email_verified,account_status
    FROM unified_user_identities WHERE id=?
  `,[identityId]);
  if(!identity||!identity.recipient_id||!identity.normalized_email)return res.status(404).json({error:'Customer account not found'});
  if(identity.account_status!=='ACTIVE')return res.status(409).json({error:'Only active customer accounts can be verified'});
  if(identity.email_verified)return res.status(409).json({error:'Email is already verified'});
  const now=new Date().toISOString();
  try{
    await centralTransaction(async transaction=>{
      const current=await transaction.one(`SELECT email_verified,account_status FROM unified_user_identities WHERE id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[identity.id]);
      if(!current||current.email_verified||current.account_status!=='ACTIVE'){
        const error=new Error('Account verification state changed; reload and review it');
        error.status=409;
        throw error;
      }
      const changed=await transaction.run('UPDATE unified_user_identities SET email_verified=1,updated_at=? WHERE id=? AND email_verified=0',[now,identity.id]);
      if(changed.changes!==1){
        const error=new Error('Account verification state changed; reload and review it');
        error.status=409;
        throw error;
      }
      await auditAsync(req.session.userId,'account.email.verify.manual','USER',identity.id,req,{
        method,evidenceRecordId,attestedMailboxAccess:true
      },transaction);
    });
  }catch(error){
    if(error.status===409)return res.status(409).json({error:error.message});
    throw error;
  }
  res.json({ok:true,emailVerified:true,verificationMethod:method});
});
app.get('/api/admin/users/:id',requireSession('admin'),requirePermission('account.view'),async (req,res)=>{
  const identity=await centralOne('SELECT * FROM unified_user_identities WHERE id=?',[req.params.id]);if(!identity)return res.status(404).json({error:'User not found'});
  const [logins,activity]=await Promise.all([
    centralAll('SELECT * FROM unified_login_history WHERE identity_id=? ORDER BY created_at DESC LIMIT 100',[identity.id]),
    centralAll('SELECT * FROM unified_activity_log WHERE identity_id=? ORDER BY created_at DESC LIMIT 100',[identity.id])
  ]);
  res.json({identity,logins,activity});
});
app.post('/api/admin/users/:id/suspend',requireSession('admin'),requirePermission('account.suspend'),requireCsrf,async (req,res)=>{
  const identity=await centralOne('SELECT * FROM unified_user_identities WHERE id=?',[req.params.id]);if(!identity)return res.status(404).json({error:'User not found'});
  await centralTransaction(async transaction=>{
    await transaction.run("UPDATE unified_user_identities SET account_status='SUSPENDED',updated_at=? WHERE id=?",[new Date().toISOString(),identity.id]);
    if(identity.administrator_id)await transaction.run('UPDATE administrators SET is_active=0 WHERE id=?',[identity.administrator_id]);
    await transaction.run('DELETE FROM sessions WHERE (user_type=? AND user_id=?) OR (user_type=? AND user_id=?)',
      ['admin',identity.administrator_id||-1,'recipient',identity.recipient_id||-1]);
    await auditAsync(req.session.userId,'account.suspend','USER',identity.id,req,{},transaction);
  });
  res.json({ok:true,status:'SUSPENDED'});
});
app.post('/api/admin/users/:id/restore',requireSession('admin'),requirePermission('account.restore'),requireCsrf,async (req,res)=>{
  const identity=await centralOne('SELECT * FROM unified_user_identities WHERE id=?',[req.params.id]);if(!identity)return res.status(404).json({error:'User not found'});
  await centralTransaction(async transaction=>{
    await transaction.run("UPDATE unified_user_identities SET account_status='ACTIVE',updated_at=? WHERE id=?",[new Date().toISOString(),identity.id]);
    if(identity.administrator_id)await transaction.run('UPDATE administrators SET is_active=1 WHERE id=?',[identity.administrator_id]);
    await auditAsync(req.session.userId,'account.restore','USER',identity.id,req,{},transaction);
  });
  res.json({ok:true,status:'ACTIVE'});
});

// Finance operations
app.get('/api/admin/finance/accounts',requireSession('admin'),requirePermission('finance.view'),async (req,res)=>{
  res.json({accounts:await centralAll('SELECT * FROM finance_accounts ORDER BY code')});
});
app.post('/api/admin/finance/accounts',requireSession('admin'),requirePermission('finance.manage'),requireCsrf,async (req,res)=>{
  const code=String(req.body.code||'').trim(),name=String(req.body.name||'').trim();
  const category=String(req.body.category||'').toUpperCase(),normalBalance=String(req.body.normalBalance||'').toUpperCase();
  if(!/^[0-9A-Z-]{2,20}$/.test(code)||!name||name.length>120||
     !['ASSET','LIABILITY','EQUITY','INCOME','EXPENSE'].includes(category)||!['DEBIT','CREDIT'].includes(normalBalance))return res.status(400).json({error:'Valid account code, name, category and normal balance are required'});
  if(await centralOne('SELECT id FROM finance_accounts WHERE code=?',[code]))return res.status(409).json({error:'Account code already exists'});
  const accountId=await centralInsertReturning('INSERT INTO finance_accounts (code,name,category,normal_balance,currency,is_active) VALUES (?, ?, ?, ?, \'PKR\', 1)',
    [code,name,category,normalBalance]);
  await auditAsync(req.session.userId,'finance.account.create','ACCOUNT',accountId,req,{code,category});
  res.status(201).json({ok:true,accountId});
});
app.put('/api/admin/finance/accounts/:id',requireSession('admin'),requirePermission('finance.manage'),requireCsrf,async (req,res)=>{
  const account=await centralOne('SELECT * FROM finance_accounts WHERE id=?',[req.params.id]);
  if(!account)return res.status(404).json({error:'Account not found'});
  const name=String(req.body.name||'').trim(),active=req.body.isActive===false||req.body.isActive===0?0:1;
  const used=await centralOne('SELECT 1 FROM finance_journal_lines WHERE account_id=? LIMIT 1',[account.id]);
  if(used&&req.body.code!==undefined&&String(req.body.code)!==account.code)return res.status(409).json({error:'Accounts used in journals cannot be renumbered'});
  if(used&&req.body.category!==undefined&&String(req.body.category).toUpperCase()!==account.category)return res.status(409).json({error:'Accounts used in journals cannot change category'});
  if(!name||name.length>120)return res.status(400).json({error:'A valid account name is required'});
  const newCode=String(req.body.code??account.code).trim();
  const category=String(req.body.category??account.category).toUpperCase();
  const normalBalance=String(req.body.normalBalance??account.normal_balance).toUpperCase();
  if(!/^[0-9A-Z-]{2,20}$/.test(newCode)||!['ASSET','LIABILITY','EQUITY','INCOME','EXPENSE'].includes(category)||!['DEBIT','CREDIT'].includes(normalBalance))return res.status(400).json({error:'Invalid account code, category or normal balance'});
  const duplicate=await centralOne('SELECT id FROM finance_accounts WHERE code=? AND id<>?',[newCode,account.id]);
  if(duplicate)return res.status(409).json({error:'Account code already exists'});
  await centralRun('UPDATE finance_accounts SET code=?,name=?,category=?,normal_balance=?,is_active=?,updated_at=? WHERE id=?',
    [newCode,name,category,normalBalance,active,new Date().toISOString(),account.id]);
  await auditAsync(req.session.userId,'finance.account.update','ACCOUNT',account.id,req,{isActive:active});
  res.json({ok:true,accountId:account.id});
});
app.get('/api/admin/finance/overview',requireSession('admin'),requirePermission('finance.view'),async (req,res)=>{
  if(await financeDepartmentScopeAsync(req)!==null)return res.status(403).json({error:'Finance-wide overview is not available to department-scoped managers'});
  const revenue=(await centralOne("SELECT COALESCE(SUM(amount_minor),0) AS total FROM finance_payments WHERE status IN ('SUCCESSFUL','PARTIALLY_REFUNDED','REFUNDED') AND test_mode=0")).total;
  const expenses=(await centralOne("SELECT COALESCE(SUM(amount_minor),0) AS total FROM finance_expenses WHERE status='PAID'")).total;
  const outstanding=(await centralOne("SELECT COALESCE(SUM(outstanding_minor),0) AS total FROM finance_invoices WHERE status NOT IN ('CANCELLED','VOID')")).total;
  const refunds=(await centralOne(`
    SELECT COALESCE(SUM(r.amount_minor),0) AS total FROM finance_refunds r
    JOIN finance_payments p ON p.id=r.payment_id
    WHERE r.status='COMPLETED' AND p.test_mode=0
  `)).total;
  const pending=(await centralOne("SELECT COUNT(*) AS count FROM finance_payments WHERE test_mode=0 AND status IN ('INITIATED','PENDING','PROCESSING')")).count;
  res.json({statistics:{totalRevenueMinor:revenue,totalExpensesMinor:expenses,netResultMinor:revenue-expenses-refunds,outstandingInvoicesMinor:outstanding,refundsMinor:refunds,pendingPayments:pending}});
});
app.get('/api/admin/finance/invoices',requireSession('admin'),requirePermission('finance.view'),async (req,res)=>{
  if(await financeDepartmentScopeAsync(req)!==null)return res.status(403).json({error:'Customer invoice details require finance-wide permission'});
  res.json({invoices:await centralAll(`
    SELECT i.*,r.full_name FROM finance_invoices i LEFT JOIN recipients r ON r.id=i.recipient_id
    ORDER BY i.created_at DESC LIMIT 1000
  `)});
});
app.get('/api/admin/finance/invoices/:id',requireSession('admin'),requirePermission('finance.view'),async (req,res)=>{
  if(await financeDepartmentScopeAsync(req)!==null)return res.status(403).json({error:'Customer invoice details require finance-wide permission'});
  const invoice=await centralOne('SELECT i.*,r.full_name,r.email FROM finance_invoices i LEFT JOIN recipients r ON r.id=i.recipient_id WHERE i.id=?',[req.params.id]);
  if(!invoice)return res.status(404).json({error:'Invoice not found'});
  res.json({invoice,items:await centralAll('SELECT * FROM finance_invoice_items WHERE invoice_id=? ORDER BY id',[invoice.id])});
});
app.get('/api/admin/finance/invoices/:id/pdf',requireSession('admin'),requirePermission('finance.view'),async(req,res)=>{
  if(await financeDepartmentScopeAsync(req)!==null)return res.status(403).json({error:'Customer invoice details require finance-wide permission'});
  const invoice=await centralOne('SELECT i.*,r.full_name,r.email FROM finance_invoices i LEFT JOIN recipients r ON r.id=i.recipient_id WHERE i.id=?',[req.params.id]);
  if(!invoice)return res.status(404).json({error:'Invoice not found'});
  const items=await centralAll('SELECT * FROM finance_invoice_items WHERE invoice_id=? ORDER BY id',[invoice.id]);
  res.type('application/pdf');
  res.setHeader('Content-Disposition',`attachment; filename="${invoice.invoice_number}.pdf"`);
  const pdf=new PDFDocument({margin:50});
  pdf.pipe(res);
  pdf.fontSize(20).text('INFINITY CREATORS',{align:'center'});
  pdf.moveDown().fontSize(14).text(`Invoice ${invoice.invoice_number}`);
  pdf.fontSize(10).text(`Customer: ${invoice.full_name||'—'}`);
  pdf.text(`Invoice date: ${invoice.invoice_date||'—'} · Due date: ${invoice.due_date||'—'}`);
  pdf.text(`Status: ${invoice.status}`);
  for(const item of items)pdf.moveDown().text(`${item.description} · Qty ${item.quantity} · ${invoice.currency} ${(item.total_minor/100).toFixed(2)}`);
  pdf.moveDown().text(`Subtotal: ${invoice.currency} ${(invoice.subtotal_minor/100).toFixed(2)}`);
  pdf.text(`Discount: ${invoice.currency} ${(invoice.discount_minor/100).toFixed(2)}`);
  pdf.text(`Tax: ${invoice.currency} ${(invoice.tax_minor/100).toFixed(2)}`);
  pdf.text(`Total: ${invoice.currency} ${(invoice.total_minor/100).toFixed(2)}`);
  pdf.text(`Paid: ${invoice.currency} ${(invoice.amount_paid_minor/100).toFixed(2)} · Outstanding: ${invoice.currency} ${(invoice.outstanding_minor/100).toFixed(2)}`);
  pdf.end();
});
app.get('/api/admin/finance/approved-quotations',requireSession('admin'),requirePermission('finance.view'),async (req,res)=>{
  if(await financeDepartmentScopeAsync(req)!==null)return res.status(403).json({error:'Approved quotation details require finance-wide permission'});
  res.json({quotations:await centralAll(`
    SELECT q.id,q.quotation_number,q.total_minor,q.created_at,o.order_number,o.project_title,r.full_name AS customer_name
    FROM crm_quotations q JOIN crm_orders o ON o.id=q.order_id JOIN recipients r ON r.id=o.recipient_id
    LEFT JOIN finance_invoices i ON i.crm_quotation_id=q.id
    WHERE q.status='APPROVED' AND i.id IS NULL
    ORDER BY q.approved_at DESC,q.id DESC LIMIT 500
  `)});
});
app.get('/api/admin/finance/payments',requireSession('admin'),requirePermission('finance.view'),async (req,res)=>{
  if(await financeDepartmentScopeAsync(req)!==null)return res.status(403).json({error:'Customer payment details require finance-wide permission'});
  res.json({payments:await centralAll(`
    SELECT p.*,r.full_name FROM finance_payments p LEFT JOIN recipients r ON r.id=p.recipient_id
    ORDER BY p.created_at DESC LIMIT 1000
  `)});
});
app.get('/api/admin/finance/expenses',requireSession('admin'),requirePermission('finance.view'),async (req,res)=>{
  const scope=await financeDepartmentScopeAsync(req);
  if(scope===false)return res.status(403).json({error:'Finance department access is not configured'});
  const expenses=await centralAll(`
    SELECT e.*,d.name AS department_name FROM finance_expenses e
    LEFT JOIN unified_departments d ON d.id=e.department_id
    WHERE (?=1 OR e.department_id=?)
    ORDER BY e.expense_date DESC,e.created_at DESC LIMIT 1000
  `,[scope===null?1:0,scope===null?0:scope]);
  res.json({expenses:await Promise.all(expenses.map(async expense=>({...expense,history:await centralAll('SELECT previous_status,new_status,comment,created_at FROM finance_expense_history WHERE expense_id=? ORDER BY created_at,id',[expense.id])})))});
});
app.get('/api/admin/finance/budgets',requireSession('admin'),requirePermission('finance.view'),async (req,res)=>{
  const departmentScope=await financeDepartmentScopeAsync(req);
  if(departmentScope===false)return res.status(403).json({error:'Finance department access is not configured'});
  const budgets=await centralAll(`
    SELECT b.*,d.name AS department_name,
      (SELECT COALESCE(SUM(e.amount_minor),0) FROM finance_expenses e
        WHERE e.department_id=b.department_id AND e.currency=b.currency
          AND e.status='PAID'
          AND e.expense_date>=date(b.starts_at) AND e.expense_date<=date(b.ends_at)
      ) AS actual_expense_minor,
      (SELECT COALESCE(SUM(e.amount_minor),0) FROM finance_expenses e
        WHERE e.department_id=b.department_id AND e.currency=b.currency
          AND e.status='APPROVED'
          AND e.expense_date>=date(b.starts_at) AND e.expense_date<=date(b.ends_at)
      ) AS committed_expense_minor,
      (SELECT COALESCE(SUM(e.amount_minor),0) FROM finance_expenses e
        WHERE e.department_id=b.department_id AND e.currency=b.currency
          AND e.status='PENDING'
          AND e.expense_date>=date(b.starts_at) AND e.expense_date<=date(b.ends_at)
      ) AS pending_expense_minor
    FROM finance_budgets b JOIN unified_departments d ON d.id=b.department_id
    WHERE (?=1 OR b.department_id=?)
    ORDER BY b.starts_at DESC,b.name
  `,[departmentScope===null?1:0,departmentScope===null?0:departmentScope]);
  res.json({budgets:await Promise.all(budgets.map(async budget=>({
    ...budget,
    remaining_minor:budget.total_minor-budget.actual_expense_minor-budget.committed_expense_minor,
    utilization_percent:budget.total_minor===0?0:Math.round(budget.actual_expense_minor*10000/budget.total_minor)/100,
    committed_utilization_percent:budget.total_minor===0?0:Math.round((budget.actual_expense_minor+budget.committed_expense_minor)*10000/budget.total_minor)/100,
    overspending:budget.actual_expense_minor+budget.committed_expense_minor>budget.total_minor,
    allocations:await centralAll('SELECT category,amount_minor FROM finance_budget_allocations WHERE budget_id=? ORDER BY category',[budget.id])
  })))});
});
app.post('/api/admin/finance/budgets',requireSession('admin'),requirePermission('finance.manage'),requireCsrf,async (req,res)=>{
  const departmentId=Number(req.body.departmentId),total=Number(req.body.totalMinor),starts=String(req.body.startsAt||''),ends=String(req.body.endsAt||'');
  const name=String(req.body.name||'').trim();
  const currency=String(req.body.currency||'PKR').toUpperCase();
  const periodType=String(req.body.periodType||'CUSTOM').toUpperCase();
  const allocations=Array.isArray(req.body.allocations)?req.body.allocations:[];
  if(!await centralOne('SELECT id FROM unified_departments WHERE id=?',[departmentId]))return res.status(400).json({error:'A valid department is required'});
  if(!await financeCanAccessDepartmentAsync(req,departmentId))return res.status(403).json({error:'Budget is outside your department'});
  if(!Number.isSafeInteger(total)||total<=0||!name||name.length>160||!validIsoDate(starts)||!validIsoDate(ends)||ends<starts||
    !['MONTHLY','ANNUAL','CUSTOM'].includes(periodType)||currency!=='PKR')return res.status(400).json({error:'Valid department, name, period, PKR currency and positive budget total are required'});
  let allocationTotal=0;
  const normalized=[],categories=new Set();
  for(const allocation of allocations){
    const category=String(allocation.category||'').trim(),amount=Number(allocation.amountMinor);
    if(!category||category.length>100||categories.has(category.toLowerCase())||!Number.isSafeInteger(amount)||amount<0)return res.status(400).json({error:'Budget allocations must have unique categories and non-negative whole-number amounts'});
    categories.add(category.toLowerCase());allocationTotal+=amount;normalized.push({category,amount});
  }
  if(!Number.isSafeInteger(allocationTotal)||allocationTotal>total)return res.status(400).json({error:'Budget category allocations cannot exceed the total budget'});
  const budgetId=await centralTransaction(async transaction=>{
      const id=await transaction.insert("INSERT INTO finance_budgets (department_id,name,period_type,starts_at,ends_at,total_minor,currency,status) VALUES (?, ?, ?, ?, ?, ?, ?, 'DRAFT')",
        [departmentId,name,periodType,starts,ends,total,currency]);
      for(const allocation of normalized)await transaction.run('INSERT INTO finance_budget_allocations (budget_id,category,amount_minor) VALUES (?, ?, ?)',[id,allocation.category,allocation.amount]);
      await transaction.run("INSERT INTO finance_budget_history (budget_id,previous_status,new_status,actor_administrator_id,comment) VALUES (?, NULL, 'DRAFT', ?, 'Budget created')",[id,req.session.userId]);
      return Number(id);
  });
  await auditAsync(req.session.userId,'finance.budget.create','BUDGET',budgetId,req,{departmentId,totalMinor:total,currency});
  res.status(201).json({ok:true,budgetId,status:'DRAFT'});
});
app.post('/api/admin/finance/budgets/:id/decision',requireSession('admin'),requirePermission('finance.manage'),requireCsrf,async (req,res)=>{
  const budget=await centralOne('SELECT * FROM finance_budgets WHERE id=?',[req.params.id]);
  if(!budget)return res.status(404).json({error:'Budget not found'});
  if(!await financeCanAccessDepartmentAsync(req,budget.department_id))return res.status(403).json({error:'Budget is outside your department'});
  if(!['DRAFT','AMENDED'].includes(budget.status))return res.status(409).json({error:'Budget cannot be decided in its current status'});
  const decision=String(req.body.decision||'').toUpperCase();
  if(!['APPROVED','REJECTED'].includes(decision))return res.status(400).json({error:'Invalid budget decision'});
  if(decision==='REJECTED'&&!String(req.body.comment||'').trim())return res.status(400).json({error:'A rejection reason is required'});
  const changed=await centralTransaction(async transaction=>{
    const result=await transaction.run("UPDATE finance_budgets SET status=?,approved_by=?,approved_at=? WHERE id=? AND status=?",
      [decision,req.session.userId,new Date().toISOString(),budget.id,budget.status]);
    if(result.changes!==1)return false;
    await transaction.run("INSERT INTO finance_budget_history (budget_id,previous_status,new_status,actor_administrator_id,comment) VALUES (?, ?, ?, ?, ?)",
      [budget.id,budget.status,decision,req.session.userId,String(req.body.comment||'')]);
    return true;
  });
  if(!changed)return res.status(409).json({error:'Budget was already decided'});
  await auditAsync(req.session.userId,'finance.budget.decision','BUDGET',budget.id,req,{status:decision});
  res.json({ok:true,status:decision});
});
app.post('/api/admin/finance/budgets/:id/amend',requireSession('admin'),requirePermission('finance.manage'),requireCsrf,async (req,res)=>{
  const budget=await centralOne('SELECT * FROM finance_budgets WHERE id=?',[req.params.id]);
  if(!budget)return res.status(404).json({error:'Budget not found'});
  if(!await financeCanAccessDepartmentAsync(req,budget.department_id))return res.status(403).json({error:'Budget is outside your department'});
  if(!['DRAFT','APPROVED','REJECTED'].includes(budget.status))return res.status(409).json({error:'Budget cannot be amended in its current status'});
  const total=Number(req.body.totalMinor);
  if(!Number.isSafeInteger(total)||total<=0)return res.status(400).json({error:'Valid positive amended budget total is required'});
  const starts=String(req.body.startsAt||budget.starts_at),ends=String(req.body.endsAt||budget.ends_at);
  const allocations=Array.isArray(req.body.allocations)?req.body.allocations:null;
  if(!validIsoDate(starts)||!validIsoDate(ends)||ends<starts)return res.status(400).json({error:'Valid amended budget dates are required'});
  const actual=(await centralOne("SELECT COALESCE(SUM(amount_minor),0) total FROM finance_expenses WHERE department_id=? AND currency=? AND status IN ('APPROVED','PAID') AND expense_date BETWEEN date(?) AND date(?)",
    [budget.department_id,budget.currency,starts,ends])).total;
  if(actual>total)return res.status(409).json({error:'Amended budget cannot be below approved expenditure'});
  let normalized=null;
  if(allocations){
    const categories=new Set();let sum=0;normalized=[];
    for(const allocation of allocations){
      const category=String(allocation.category||'').trim(),amount=Number(allocation.amountMinor);
      if(!category||categories.has(category.toLowerCase())||!Number.isSafeInteger(amount)||amount<0)return res.status(400).json({error:'Invalid budget allocation'});
      categories.add(category.toLowerCase());sum+=amount;normalized.push({category,amount});
    }
    if(!Number.isSafeInteger(sum)||sum>total)return res.status(400).json({error:'Budget category allocations cannot exceed the total budget'});
  }
  if(!normalized){
    const allocationTotal=(await centralOne('SELECT COALESCE(SUM(amount_minor),0) total FROM finance_budget_allocations WHERE budget_id=?',[budget.id])).total;
    if(allocationTotal>total)return res.status(400).json({error:'Budget category allocations cannot exceed the total budget'});
  }
  await centralTransaction(async transaction=>{
    await transaction.run("UPDATE finance_budgets SET total_minor=?,starts_at=?,ends_at=?,status='AMENDED',approved_by=NULL,approved_at=NULL WHERE id=?",
      [total,starts,ends,budget.id]);
    if(normalized){
      await transaction.run('DELETE FROM finance_budget_allocations WHERE budget_id=?',[budget.id]);
      for(const allocation of normalized)await transaction.run('INSERT INTO finance_budget_allocations (budget_id,category,amount_minor) VALUES (?, ?, ?)',[budget.id,allocation.category,allocation.amount]);
    }
    await transaction.run("INSERT INTO finance_budget_history (budget_id,previous_status,new_status,actor_administrator_id,comment) VALUES (?, ?, 'AMENDED', ?, ?)",
      [budget.id,budget.status,req.session.userId,String(req.body.comment||'Budget amended')]);
  });
  await auditAsync(req.session.userId,'finance.budget.amend','BUDGET',budget.id,req,{totalMinor:total});
  res.json({ok:true,status:'AMENDED'});
});
app.get('/api/admin/finance/budgets/:id/history',requireSession('admin'),requirePermission('finance.view'),async (req,res)=>{
  const budget=await centralOne('SELECT id,department_id FROM finance_budgets WHERE id=?',[req.params.id]);
  if(!budget)return res.status(404).json({error:'Budget not found'});
  if(!await financeCanAccessDepartmentAsync(req,budget.department_id))return res.status(403).json({error:'Budget is outside your department'});
  res.json({history:await centralAll(`
    SELECT h.*,a.full_name AS actor_name FROM finance_budget_history h
    LEFT JOIN administrators a ON a.id=h.actor_administrator_id
    WHERE h.budget_id=? ORDER BY h.created_at,h.id
  `,[budget.id])});
});
app.get('/api/admin/finance/periods',requireSession('admin'),requirePermission('finance.view'),async (req,res)=>{
  if(await financeDepartmentScopeAsync(req)!==null)return res.status(403).json({error:'Financial periods require finance-wide permission'});
  res.json({periods:await centralAll('SELECT * FROM finance_financial_periods ORDER BY starts_at DESC')});
});
app.post('/api/admin/finance/periods',requireSession('admin'),requirePermission('finance.manage'),requireCsrf,async (req,res)=>{
  if(await financeDepartmentScopeAsync(req)!==null)return res.status(403).json({error:'Financial periods require finance-wide permission'});
  const name=String(req.body.name||'').trim(),starts=String(req.body.startsAt||''),ends=String(req.body.endsAt||'');
  if(!name||name.length>80||!validIsoDate(starts)||!validIsoDate(ends)||ends<starts)return res.status(400).json({error:'Valid unique period name and date range are required'});
  const overlap=await centralOne("SELECT id FROM finance_financial_periods WHERE status IN ('OPEN','CLOSED') AND date(starts_at)<=date(?) AND date(ends_at)>=date(?)",[ends,starts]);
  if(overlap)return res.status(409).json({error:'Financial period overlaps an existing open or closed period'});
  const periodId=await centralInsertReturning("INSERT INTO finance_financial_periods (name,starts_at,ends_at,status) VALUES (?, ?, ?, 'OPEN')",[name,starts,ends]);
  await auditAsync(req.session.userId,'finance.period.create','FINANCIAL_PERIOD',periodId,req,{starts,ends});
  res.status(201).json({ok:true,periodId:Number(periodId),status:'OPEN'});
});
app.post('/api/admin/finance/periods/:id/close',requireSession('admin'),requirePermission('finance.manage'),requireCsrf,async (req,res)=>{
  if(await financeDepartmentScopeAsync(req)!==null)return res.status(403).json({error:'Financial periods require finance-wide permission'});
  const period=await centralOne('SELECT * FROM finance_financial_periods WHERE id=?',[req.params.id]);
  if(!period)return res.status(404).json({error:'Financial period not found'});
  if(period.status!=='OPEN')return res.status(409).json({error:'Only open financial periods can be closed'});
  const drafts=(await centralOne("SELECT COUNT(*) count FROM finance_journal_entries WHERE period_id=? AND status='DRAFT'",[period.id])).count;
  if(drafts)return res.status(409).json({error:'Post or remove draft entries before closing this period'});
  const invalid=await centralOne(`
    SELECT e.id FROM finance_journal_entries e
    LEFT JOIN finance_journal_lines l ON l.entry_id=e.id
    WHERE e.period_id=? AND e.status='POSTED'
    GROUP BY e.id HAVING COUNT(l.id)<2 OR SUM(l.debit_minor)<>SUM(l.credit_minor)
    LIMIT 1
  `,[period.id]);
  if(invalid)return res.status(409).json({error:'An unbalanced journal prevents period close'});
  const changed=await centralRun("UPDATE finance_financial_periods SET status='CLOSED' WHERE id=? AND status='OPEN'",[period.id]);
  if(changed.changes!==1)return res.status(409).json({error:'Only open financial periods can be closed'});
  await auditAsync(req.session.userId,'finance.period.close','FINANCIAL_PERIOD',period.id,req);
  res.json({ok:true,status:'CLOSED'});
});
app.post('/api/admin/finance/periods/:id/lock',requireSession('admin'),requirePermission('finance.manage'),requireCsrf,async (req,res)=>{
  if(await financeDepartmentScopeAsync(req)!==null)return res.status(403).json({error:'Financial periods require finance-wide permission'});
  const changed=await centralRun("UPDATE finance_financial_periods SET status='LOCKED' WHERE id=? AND status='CLOSED'",[req.params.id]);
  if(!changed.changes)return res.status(409).json({error:'Only closed periods can be locked'});
  await auditAsync(req.session.userId,'finance.period.lock','FINANCIAL_PERIOD',req.params.id,req);
  res.json({ok:true,status:'LOCKED'});
});
app.post('/api/admin/finance/journals',requireSession('admin'),requirePermission('finance.manage'),requireCsrf,async (req,res)=>{
  const description=String(req.body.description||'').trim();
  const lines=Array.isArray(req.body.lines)?req.body.lines:[];
  if(!description||lines.length<2)return res.status(400).json({error:'Description and at least two journal lines are required'});
  let debit=0,credit=0;
  const normalized=[];
  for(const line of lines){
    const accountId=Number(line.accountId),debitMinor=Number(line.debitMinor||0),creditMinor=Number(line.creditMinor||0);
    if(!await centralOne('SELECT id FROM finance_accounts WHERE id=? AND is_active=1',[accountId])||
      !Number.isSafeInteger(debitMinor)||!Number.isSafeInteger(creditMinor)||debitMinor<0||creditMinor<0||
      (debitMinor>0)===(creditMinor>0))return res.status(400).json({error:'Each journal line must use an active account and have exactly one positive debit or credit'});
    debit+=debitMinor;credit+=creditMinor;
    if(!Number.isSafeInteger(debit)||!Number.isSafeInteger(credit))return res.status(400).json({error:'Journal totals exceed the supported PKR minor-unit range'});
    normalized.push({accountId,debitMinor,creditMinor,description:String(line.description||'')});
  }
  if(debit<=0||debit!==credit)return res.status(400).json({error:'Journal debits and credits must be equal and greater than zero'});
  const sourceType=req.body.sourceType?String(req.body.sourceType).trim().toUpperCase():null;
  const sourceReference=req.body.sourceReference?String(req.body.sourceReference).trim():null;
  const entryDate=String(req.body.entryDate||new Date().toISOString().slice(0,10));
  const currency=String(req.body.currency||'PKR').toUpperCase();
  if(!validIsoDate(entryDate)||!/^[A-Z]{3}$/.test(currency))return res.status(400).json({error:'Valid journal date and ISO currency code are required'});
  const closedPeriod=await centralOne("SELECT id FROM finance_financial_periods WHERE status IN ('CLOSED','LOCKED') AND date(?) BETWEEN date(starts_at) AND date(ends_at) LIMIT 1",[entryDate]);
  if(closedPeriod)return res.status(409).json({error:'Journal date falls in a closed or locked financial period'});
  if(sourceType&&sourceReference&&await centralOne('SELECT id FROM finance_journal_entries WHERE source_type=? AND source_reference=?',[sourceType,sourceReference])){
    return res.status(409).json({error:'A journal entry already exists for this source'});
  }
  const now=new Date().toISOString();
  const entryNumber=`IC-JE-${entryDate.replace(/-/g,'')}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const posted=req.body.post===true||req.body.post==='true';
  try{
    const outcome=await centralTransaction(async transaction=>{
      if(await transaction.one("SELECT id FROM finance_financial_periods WHERE status IN ('CLOSED','LOCKED') AND date(?) BETWEEN date(starts_at) AND date(ends_at) LIMIT 1",[entryDate]))return {conflict:'Journal date falls in a closed or locked financial period'};
      if(sourceType&&sourceReference&&await transaction.one('SELECT id FROM finance_journal_entries WHERE source_type=? AND source_reference=?',[sourceType,sourceReference]))return {conflict:'A journal entry already exists for this source'};
      for(const line of normalized){
        if(!await transaction.one('SELECT id FROM finance_accounts WHERE id=? AND is_active=1',[line.accountId]))return {invalidAccount:true};
      }
      const period=await transaction.one("SELECT id FROM finance_financial_periods WHERE status='OPEN' AND date(?) BETWEEN date(starts_at) AND date(ends_at) ORDER BY starts_at DESC LIMIT 1",[entryDate]);
      const entryId=await transaction.insert(`
      INSERT INTO finance_journal_entries (entry_number,period_id,entry_date,description,currency,source_type,source_reference,status,created_by,posted_by,posted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,[entryNumber,period?.id||null,entryDate,description,currency,sourceType,sourceReference,posted?'POSTED':'DRAFT',req.session.userId,posted?req.session.userId:null,posted?now:null]);
      for(const line of normalized)await transaction.run('INSERT INTO finance_journal_lines (entry_id,account_id,debit_minor,credit_minor,description) VALUES (?, ?, ?, ?, ?)',
        [entryId,line.accountId,line.debitMinor,line.creditMinor,line.description||null]);
      return {entryId:Number(entryId)};
    });
    if(outcome.conflict)return res.status(409).json({error:outcome.conflict});
    if(outcome.invalidAccount)return res.status(400).json({error:'Each journal line must use an active account and have exactly one positive debit or credit'});
    await auditAsync(req.session.userId,'finance.journal.create','JOURNAL_ENTRY',outcome.entryId,req,{posted,debitMinor:debit});
    return res.status(201).json({ok:true,entryId:outcome.entryId,entryNumber,status:posted?'POSTED':'DRAFT'});
  }catch(error){
    if(error.code==='ERR_SQLITE_CONSTRAINT_UNIQUE'||error.code==='23505')return res.status(409).json({error:'Journal entry number or source already exists'});
    throw error;
  }
});
app.get('/api/admin/finance/journals',requireSession('admin'),requirePermission('finance.view'),async (req,res)=>{
  const scope=await financeDepartmentScopeAsync(req);
  if(scope!==null)return res.status(403).json({error:'Journal detail access requires finance-wide permission'});
  const entries=await centralAll(`
    SELECT e.*,a.full_name AS created_by_name,p.full_name AS posted_by_name
    FROM finance_journal_entries e
    LEFT JOIN administrators a ON a.id=e.created_by
    LEFT JOIN administrators p ON p.id=e.posted_by
    ORDER BY e.entry_date DESC,e.id DESC LIMIT 1000
  `);
  res.json({journals:await Promise.all(entries.map(async entry=>({...entry,lines:await centralAll(`
    SELECT l.*,a.code AS account_code,a.name AS account_name
    FROM finance_journal_lines l JOIN finance_accounts a ON a.id=l.account_id
    WHERE l.entry_id=? ORDER BY l.id
  `,[entry.id])})))});
});
app.post('/api/admin/finance/journals/:id/post',requireSession('admin'),requirePermission('finance.manage'),requireCsrf,async (req,res)=>{
  const entry=await centralOne('SELECT * FROM finance_journal_entries WHERE id=?',[req.params.id]);
  if(!entry)return res.status(404).json({error:'Journal entry not found'});
  if(entry.status!=='DRAFT')return res.status(409).json({error:'Only draft journals can be posted'});
  const totals=await centralOne('SELECT COALESCE(SUM(debit_minor),0) debit,COALESCE(SUM(credit_minor),0) credit,COUNT(*) line_count FROM finance_journal_lines WHERE entry_id=?',[entry.id]);
  if(totals.line_count<2||totals.debit<=0||totals.debit!==totals.credit)return res.status(400).json({error:'Journal entry is not balanced'});
  const closed=await centralOne("SELECT id FROM finance_financial_periods WHERE status IN ('CLOSED','LOCKED') AND date(?) BETWEEN date(starts_at) AND date(ends_at) LIMIT 1",[entry.entry_date]);
  if(closed)return res.status(409).json({error:'Journal date falls in a closed or locked financial period'});
  const now=new Date().toISOString();
  const changed=await centralRun("UPDATE finance_journal_entries SET status='POSTED',posted_by=?,posted_at=? WHERE id=? AND status='DRAFT'",
    [req.session.userId,now,entry.id]);
  if(changed.changes!==1)return res.status(409).json({error:'Journal entry was changed by another request'});
  await auditAsync(req.session.userId,'finance.journal.post','JOURNAL_ENTRY',entry.id,req);
  res.json({ok:true,status:'POSTED'});
});
app.post('/api/admin/finance/journals/:id/reverse',requireSession('admin'),requirePermission('finance.manage'),requireCsrf,async (req,res)=>{
  const entry=await centralOne('SELECT * FROM finance_journal_entries WHERE id=?',[req.params.id]);
  if(!entry)return res.status(404).json({error:'Journal entry not found'});
  if(entry.status!=='POSTED')return res.status(409).json({error:'Only posted journals can be reversed'});
  if(await centralOne('SELECT id FROM finance_journal_entries WHERE reversing_entry_id=?',[entry.id]))return res.status(409).json({error:'Journal entry has already been reversed'});
  const lines=await centralAll('SELECT account_id,debit_minor,credit_minor,description FROM finance_journal_lines WHERE entry_id=? ORDER BY id',[entry.id]);
  if(lines.length<2)return res.status(409).json({error:'Posted journal has no reversible lines'});
  const today=new Date().toISOString().slice(0,10);
  const closed=await centralOne("SELECT id FROM finance_financial_periods WHERE status IN ('CLOSED','LOCKED') AND date(?) BETWEEN date(starts_at) AND date(ends_at) LIMIT 1",[today]);
  if(closed)return res.status(409).json({error:'Current financial period is closed or locked'});
  try{
    const reversal=await centralTransaction(async transaction=>{
      const current=await transaction.one(`SELECT * FROM finance_journal_entries WHERE id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[entry.id]);
      if(!current||current.status!=='POSTED')return {conflict:'Journal entry was already changed'};
      if(await transaction.one('SELECT id FROM finance_journal_entries WHERE reversing_entry_id=?',[entry.id]))return {conflict:'Journal entry has already been reversed'};
      const currentLines=await transaction.all('SELECT account_id,debit_minor,credit_minor,description FROM finance_journal_lines WHERE entry_id=? ORDER BY id',[entry.id]);
      const changed=await transaction.run("UPDATE finance_journal_entries SET status='REVERSED' WHERE id=? AND status='POSTED'",[entry.id]);
      if(changed.changes!==1)return {conflict:'Journal entry was already changed'};
      const created=await createPostedJournalAsync({
        date:today,
        description:`Reversal of ${entry.entry_number}: ${String(req.body.reason||'').trim() || 'Correction'}`,
        currency:entry.currency,
        sourceType:'REVERSAL',
        sourceReference:`journal-${entry.id}`,
        administratorId:req.session.userId,
        lines:currentLines.map(line=>({accountId:line.account_id,debitMinor:line.credit_minor,creditMinor:line.debit_minor,description:line.description}))
      },transaction);
      await transaction.run('UPDATE finance_journal_entries SET reversing_entry_id=? WHERE id=?',[entry.id,created.entryId]);
      return created;
    });
    if(reversal.conflict)return res.status(409).json({error:reversal.conflict});
    await auditAsync(req.session.userId,'finance.journal.reverse','JOURNAL_ENTRY',entry.id,req,{reversalEntryId:reversal.entryId});
    return res.status(201).json({ok:true,status:'REVERSED',reversalEntryId:reversal.entryId,entryNumber:reversal.entryNumber});
  }catch(error){
    if(error.status)return res.status(error.status).json({error:error.message});
    if(error.code==='ERR_SQLITE_CONSTRAINT_UNIQUE'||error.code==='23505')return res.status(409).json({error:'Journal entry has already been reversed'});
    throw error;
  }
});
app.post('/api/admin/finance/invoices',requireSession('admin'),requirePermission('finance.manage'),requireCsrf,async (req,res)=>{
  const quotationId=req.body.quotationId?Number(req.body.quotationId):null;
  const quotation=quotationId?await centralOne(`
    SELECT q.*,o.id AS crm_order_id,o.recipient_id AS order_recipient_id
    FROM crm_quotations q JOIN crm_orders o ON o.id=q.order_id WHERE q.id=?
  `,[quotationId]):null;
  if(quotationId&&!quotation)return res.status(404).json({error:'Approved quotation not found'});
  if(quotation&&quotation.status!=='APPROVED')return res.status(409).json({error:'Only customer-approved quotations can be converted to invoices'});
  if(quotation&&(req.body.enrollmentId||Number(req.body.recipientId||quotation.order_recipient_id)!==quotation.order_recipient_id||
      Number(req.body.orderId||quotation.crm_order_id)!==quotation.crm_order_id))return res.status(400).json({error:'Quotation invoice customer and order are fixed by the approved quotation'});
  let recipientId=quotation?quotation.order_recipient_id:Number(req.body.recipientId);
  const recipient=await centralOne('SELECT id FROM recipients WHERE id=?',[recipientId]);
  const orderId=quotation?quotation.crm_order_id:(req.body.orderId?Number(req.body.orderId):null);
  const enrollmentId=req.body.enrollmentId?Number(req.body.enrollmentId):null;
  let items=Array.isArray(req.body.items)?req.body.items:[];
  const status=String(req.body.status||(quotation?'DRAFT':'ISSUED')).toUpperCase();
  const currency=quotation?'PKR':String(req.body.currency||'PKR').toUpperCase();
  if(quotation){
    if(await centralOne('SELECT id FROM finance_invoices WHERE crm_quotation_id=?',[quotation.id]))return res.status(409).json({error:'An invoice already exists for this approved quotation'});
    const quotationItems=await centralAll('SELECT description,quantity,unit_price_minor,total_minor FROM crm_quotation_items WHERE quotation_id=? ORDER BY id',[quotation.id]);
    const bases=quotationItems.map(item=>Number(item.total_minor));
    const subtotalFromItems=bases.reduce((sum,value)=>sum+value,0);
    if(!quotationItems.length||!Number.isSafeInteger(subtotalFromItems)||subtotalFromItems<=0||subtotalFromItems!==quotation.subtotal_minor||
       !Number.isSafeInteger(quotation.discount_minor)||quotation.discount_minor<0||
       !Number.isSafeInteger(quotation.tax_minor)||quotation.tax_minor<0||
       quotation.subtotal_minor-quotation.discount_minor+quotation.tax_minor!==quotation.total_minor){
      return res.status(409).json({error:'Approved quotation totals do not reconcile; resolve the quotation before invoicing'});
    }
    let remainingDiscount=quotation.discount_minor,remainingTax=quotation.tax_minor;
    items=quotationItems.map((item,index)=>{
      const base=bases[index];
      const lineDiscount=index===quotationItems.length-1?remainingDiscount:Number((BigInt(quotation.discount_minor)*BigInt(base))/BigInt(subtotalFromItems));
      const lineTax=index===quotationItems.length-1?remainingTax:Number((BigInt(quotation.tax_minor)*BigInt(base))/BigInt(subtotalFromItems));
      remainingDiscount-=lineDiscount;remainingTax-=lineTax;
      return {description:item.description,quantity:item.quantity,unitPriceMinor:item.unit_price_minor,discountMinor:lineDiscount,taxMinor:lineTax};
    });
  }
  if(!recipient||items.length===0||!['DRAFT','ISSUED'].includes(status)||!/^[A-Z]{3}$/.test(currency))return res.status(400).json({error:'Valid recipient, invoice status, currency and at least one invoice item are required'});
  if(orderId&&enrollmentId)return res.status(400).json({error:'An invoice can reference a CRM order or Academy enrollment, not both'});
  const order=orderId&&await centralOne("SELECT id FROM crm_orders WHERE id=? AND recipient_id=? AND status NOT IN ('CANCELLED','REJECTED','QUOTATION_REJECTED')",[orderId,recipientId]);
  const enrollment=enrollmentId&&await centralOne("SELECT id FROM academy_enrollments WHERE id=? AND recipient_id=? AND status IN ('ACTIVE','COMPLETED')",[enrollmentId,recipientId]);
  if((orderId&&!order)||(enrollmentId&&!enrollment))return res.status(404).json({error:'CRM order or Academy enrollment not found for this customer'});
  if(orderId&&await centralOne("SELECT id FROM finance_invoices WHERE order_id=? AND status NOT IN ('CANCELLED','VOID')",[orderId]))return res.status(409).json({error:'An active invoice already exists for this CRM order'});
  if(enrollmentId&&await centralOne("SELECT id FROM finance_invoices WHERE enrollment_id=? AND status NOT IN ('CANCELLED','VOID')",[enrollmentId]))return res.status(409).json({error:'An active invoice already exists for this Academy enrollment'});
  let subtotal=0,discount=0,tax=0;
  const normalized=[];
  for(const item of items){
    const description=String(item.description||'').trim();
    const quantity=Number(item.quantity??1),unitPrice=Number(item.unitPriceMinor),itemDiscount=Number(item.discountMinor||0),itemTax=Number(item.taxMinor||0);
    if(!description||!Number.isFinite(quantity)||quantity<=0||!Number.isSafeInteger(unitPrice)||unitPrice<0||
      !Number.isSafeInteger(itemDiscount)||itemDiscount<0||!Number.isSafeInteger(itemTax)||itemTax<0)return res.status(400).json({error:'Invalid invoice line item'});
    const lineSubtotal=Math.round(quantity*unitPrice);
    if(itemDiscount>lineSubtotal)return res.status(400).json({error:'Invoice discount exceeds line value'});
    const lineTotal=lineSubtotal-itemDiscount+itemTax;
    subtotal+=lineSubtotal;discount+=itemDiscount;tax+=itemTax;
    if(!Number.isSafeInteger(subtotal)||!Number.isSafeInteger(discount)||!Number.isSafeInteger(tax))return res.status(400).json({error:'Invoice totals exceed the supported minor-unit range'});
    normalized.push({description,quantity,unitPrice,itemDiscount,itemTax,lineTotal});
  }
  const total=subtotal-discount+tax;
  if(!Number.isSafeInteger(total)||total<=0)return res.status(400).json({error:'Invoice total must be positive'});
  if(status==='ISSUED'&&currency!=='PKR')return res.status(400).json({error:'Issued ledger invoices currently support PKR only'});
  const invoiceNumber=`IC-INV-${new Date().toISOString().slice(0,10).replace(/-/g,'')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const now=new Date().toISOString();
  const invoiceDate=validIsoDate(String(req.body.invoiceDate||now.slice(0,10)))?String(req.body.invoiceDate||now.slice(0,10)):null;
  if(!invoiceDate)return res.status(400).json({error:'Invoice date must be a valid YYYY-MM-DD date'});
  const dueDate=req.body.dueDate?String(req.body.dueDate):null;
  if(dueDate&&!validIsoDate(dueDate))return res.status(400).json({error:'Due date must be a valid YYYY-MM-DD date'});
  const receivable=await financeAccountIdAsync('1100'),revenue=await financeAccountIdAsync('4000'),taxes=await financeAccountIdAsync('2030');
  if(status==='ISSUED'&&(!receivable||!revenue||(tax>0&&!taxes)))return res.status(500).json({error:'Required invoice ledger accounts are not configured'});
  try{
    const outcome=await centralTransaction(async transaction=>{
      if(quotation)await transaction.one(`SELECT id FROM crm_quotations WHERE id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[quotation.id]);
      if(orderId)await transaction.one(`SELECT id FROM crm_orders WHERE id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[orderId]);
      if(enrollmentId)await transaction.one(`SELECT id FROM academy_enrollments WHERE id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[enrollmentId]);
      if(quotation&&await transaction.one('SELECT id FROM finance_invoices WHERE crm_quotation_id=?',[quotation.id]))return {conflict:'An invoice already exists for this approved quotation'};
      if(orderId&&await transaction.one("SELECT id FROM finance_invoices WHERE order_id=? AND status NOT IN ('CANCELLED','VOID')",[orderId]))return {conflict:'An active invoice already exists for this CRM order'};
      if(enrollmentId&&await transaction.one("SELECT id FROM finance_invoices WHERE enrollment_id=? AND status NOT IN ('CANCELLED','VOID')",[enrollmentId]))return {conflict:'An active invoice already exists for this Academy enrollment'};
      const invoiceId=await transaction.insert(`
      INSERT INTO finance_invoices (invoice_number,recipient_id,order_id,enrollment_id,crm_quotation_id,subtotal_minor,discount_minor,tax_minor,total_minor,amount_paid_minor,outstanding_minor,currency,status,invoice_date,due_date,issued_at,created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)
    `,[invoiceNumber,recipientId,orderId,enrollmentId,quotation?.id||null,subtotal,discount,tax,total,total,currency,status,invoiceDate,dueDate,status==='ISSUED'?now:null,req.session.userId]);
      for(const item of normalized)await transaction.run('INSERT INTO finance_invoice_items (invoice_id,description,quantity,unit_price_minor,discount_minor,tax_minor,total_minor) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [invoiceId,item.description,item.quantity,item.unitPrice,item.itemDiscount,item.itemTax,item.lineTotal]);
      if(status==='ISSUED'){
        const journalLines=[
          {accountId:receivable,debitMinor:total,creditMinor:0,description:`Receivable for ${invoiceNumber}`},
          {accountId:revenue,debitMinor:0,creditMinor:subtotal-discount,description:`Revenue for ${invoiceNumber}`}
        ];
        if(tax>0)journalLines.push({accountId:taxes,debitMinor:0,creditMinor:tax,description:`Tax payable for ${invoiceNumber}`});
        const journal=await createPostedJournalAsync({date:invoiceDate,description:`Invoice ${invoiceNumber} issued`,currency,sourceType:'INVOICE',sourceReference:`invoice-${invoiceId}`,administratorId:req.session.userId,lines:journalLines},transaction);
        await financeAuditAsync(transaction,req.session.userId,'finance.journal.post','JOURNAL_ENTRY',journal.entryId,req,{sourceType:'INVOICE',invoiceId});
      }
      return {invoiceId:Number(invoiceId)};
    });
    if(outcome.conflict)return res.status(409).json({error:outcome.conflict});
    await auditAsync(req.session.userId,'finance.invoice.create','INVOICE',outcome.invoiceId,req,{totalMinor:total});
    return res.status(201).json({ok:true,invoiceId:outcome.invoiceId,invoiceNumber,totalMinor:total,status});
  }catch(error){
    if(error.status)return res.status(error.status).json({error:error.message});
    if(error.code==='ERR_SQLITE_CONSTRAINT_UNIQUE'||error.code==='23505')return res.status(409).json({error:'Invoice or accounting journal already exists'});
    throw error;
  }
});
app.post('/api/admin/finance/invoices/:id/issue',requireSession('admin'),requirePermission('finance.manage'),requireCsrf,async (req,res)=>{
  const invoice=await centralOne('SELECT * FROM finance_invoices WHERE id=?',[req.params.id]);
  if(!invoice)return res.status(404).json({error:'Invoice not found'});
  if(invoice.status!=='DRAFT')return res.status(409).json({error:'Only draft invoices can be issued'});
  if(invoice.currency!=='PKR')return res.status(400).json({error:'Issued ledger invoices currently support PKR only'});
  const receivable=await financeAccountIdAsync('1100'),revenue=await financeAccountIdAsync('4000'),taxes=await financeAccountIdAsync('2030');
  if(!receivable||!revenue||(invoice.tax_minor>0&&!taxes))return res.status(500).json({error:'Required invoice ledger accounts are not configured'});
  const issuedAt=new Date().toISOString();
  try{
    const journal=await centralTransaction(async transaction=>{
      const changed=await transaction.run("UPDATE finance_invoices SET status='ISSUED',issued_at=?,updated_at=? WHERE id=? AND status='DRAFT'",[issuedAt,issuedAt,invoice.id]);
      if(changed.changes!==1){const error=new Error('Invoice was already issued');error.status=409;throw error;}
      const journalLines=[
        {accountId:receivable,debitMinor:invoice.total_minor,creditMinor:0,description:`Receivable for ${invoice.invoice_number}`},
        {accountId:revenue,debitMinor:0,creditMinor:invoice.subtotal_minor-invoice.discount_minor,description:`Revenue for ${invoice.invoice_number}`}
      ];
      if(invoice.tax_minor>0)journalLines.push({accountId:taxes,debitMinor:0,creditMinor:invoice.tax_minor,description:`Tax payable for ${invoice.invoice_number}`});
      return createPostedJournalAsync({date:invoice.invoice_date,description:`Invoice ${invoice.invoice_number} issued`,currency:invoice.currency,sourceType:'INVOICE',sourceReference:`invoice-${invoice.id}`,administratorId:req.session.userId,lines:journalLines},transaction);
    });
    await auditAsync(req.session.userId,'finance.invoice.issue','INVOICE',invoice.id,req,{journalEntryId:journal.entryId});
    res.json({ok:true,status:'ISSUED'});
  }catch(error){
    if(error.status)return res.status(error.status).json({error:error.message});
    if(error.code==='ERR_SQLITE_CONSTRAINT_UNIQUE'||error.code==='23505')return res.status(409).json({error:'Invoice has already been posted'});
    throw error;
  }
});
app.put('/api/admin/finance/invoices/:id',requireSession('admin'),requirePermission('finance.manage'),requireCsrf,async (req,res)=>{
  const invoice=await centralOne('SELECT * FROM finance_invoices WHERE id=?',[req.params.id]);
  if(!invoice)return res.status(404).json({error:'Invoice not found'});
  if(invoice.status!=='DRAFT')return res.status(409).json({error:'Issued invoices cannot be edited; use a credit note or reversal'});
  const items=Array.isArray(req.body.items)?req.body.items:[];
  if(items.length===0)return res.status(400).json({error:'At least one invoice item is required'});
  let subtotal=0,discount=0,tax=0;const normalized=[];
  for(const item of items){
    const description=String(item.description||'').trim(),quantity=Number(item.quantity??1);
    const unitPrice=Number(item.unitPriceMinor),itemDiscount=Number(item.discountMinor||0),itemTax=Number(item.taxMinor||0);
    if(!description||!Number.isFinite(quantity)||quantity<=0||!Number.isSafeInteger(unitPrice)||unitPrice<0||
      !Number.isSafeInteger(itemDiscount)||itemDiscount<0||!Number.isSafeInteger(itemTax)||itemTax<0)return res.status(400).json({error:'Invalid invoice line item'});
    const lineSubtotal=Math.round(quantity*unitPrice);
    if(itemDiscount>lineSubtotal)return res.status(400).json({error:'Invoice discount exceeds line value'});
    subtotal+=lineSubtotal;discount+=itemDiscount;tax+=itemTax;normalized.push({description,quantity,unitPrice,itemDiscount,itemTax,lineTotal:lineSubtotal-itemDiscount+itemTax});
  }
  const total=subtotal-discount+tax;
  if(!Number.isSafeInteger(total)||total<=0)return res.status(400).json({error:'Invoice total must be positive and within the supported range'});
  let changed;
  try{changed=await centralTransaction(async transaction=>{
      const current=await transaction.one(`SELECT status FROM finance_invoices WHERE id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[invoice.id]);
      if(!current||current.status!=='DRAFT')return false;
      await transaction.run('DELETE FROM finance_invoice_items WHERE invoice_id=?',[invoice.id]);
      for(const item of normalized)await transaction.run('INSERT INTO finance_invoice_items (invoice_id,description,quantity,unit_price_minor,discount_minor,tax_minor,total_minor) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [invoice.id,item.description,item.quantity,item.unitPrice,item.itemDiscount,item.itemTax,item.lineTotal]);
      const updated=await transaction.run("UPDATE finance_invoices SET subtotal_minor=?,discount_minor=?,tax_minor=?,total_minor=?,outstanding_minor=?,updated_at=? WHERE id=? AND status='DRAFT'",
        [subtotal,discount,tax,total,total,new Date().toISOString(),invoice.id]);
      if(updated.changes!==1)throw Object.assign(new Error('Invoice is no longer editable'),{status:409});
      return true;
  });}catch(error){
    if(error.status===409)return res.status(409).json({error:error.message});
    throw error;
  }
  if(!changed)return res.status(409).json({error:'Invoice is no longer editable'});
  await auditAsync(req.session.userId,'finance.invoice.edit','INVOICE',invoice.id,req,{totalMinor:total});
  res.json({ok:true,invoiceId:invoice.id,totalMinor:total});
});
app.post('/api/admin/finance/payments',requireSession('admin'),requirePermission('finance.manage'),requireCsrf,async (req,res)=>{
  if(req.body.testMode!==false&&!sandboxPaymentsEnabled()){
    return res.status(403).json({error:'Sandbox payment routes are disabled outside the controlled test environment'});
  }
  const recipientId=Number(req.body.recipientId),invoiceId=req.body.invoiceId?Number(req.body.invoiceId):null;
  const amount=Number(req.body.amountMinor),currency=String(req.body.currency||'PKR').toUpperCase();
  if(!await centralOne('SELECT id FROM recipients WHERE id=?',[recipientId])||!Number.isSafeInteger(amount)||amount<=0||currency!=='PKR')return res.status(400).json({error:'Valid customer, positive whole-minor-unit amount and PKR currency are required'});
  const invoice=invoiceId?await centralOne('SELECT * FROM finance_invoices WHERE id=? AND recipient_id=?',[invoiceId,recipientId]):null;
  if(invoiceId&&!invoice)return res.status(404).json({error:'Invoice not found for this customer'});
  if(invoice&&(!['ISSUED','PARTIALLY_PAID'].includes(invoice.status)||invoice.currency!==currency))return res.status(409).json({error:'Payments require an issued PKR invoice'});
  if(invoice&&amount>invoice.outstanding_minor)return res.status(400).json({error:'Payment exceeds the invoice outstanding balance'});
  const sourceReference=req.body.sourceReference?String(req.body.sourceReference).trim():null;
  if(sourceReference&&await centralOne('SELECT id FROM finance_payments WHERE source_reference=?',[sourceReference]))return res.status(409).json({error:'Payment source reference already exists'});
  const transactionId=`IC-PAY-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  let result;
  try{
    const paymentId=await centralTransaction(async transaction=>{
      if(sourceReference&&await transaction.one('SELECT id FROM finance_payments WHERE source_reference=?',[sourceReference]))return null;
      return transaction.insert(`
      INSERT INTO finance_payments (transaction_id,recipient_id,invoice_id,amount_minor,currency,payment_method,status,provider,test_mode,initiated_at,source_reference)
      VALUES (?, ?, ?, ?, ?, ?, 'INITIATED', 'MANUAL', ?, ?, ?)
    `,[transactionId,recipientId,invoiceId,amount,currency,String(req.body.paymentMethod||'MANUAL').toUpperCase(),req.body.testMode===false?0:1,new Date().toISOString(),sourceReference]);
    });
    if(!paymentId)return res.status(409).json({error:'Payment source reference already exists'});
    result={lastInsertRowid:paymentId};
  }catch(error){if(error.code==='ERR_SQLITE_CONSTRAINT_UNIQUE'||error.code==='23505')return res.status(409).json({error:'Payment source reference already exists'});throw error;}
  res.status(201).json({ok:true,paymentId:Number(result.lastInsertRowid),transactionId,status:'INITIATED',testMode:req.body.testMode!==false});
});
app.post('/api/admin/finance/payments/:id/confirm',requireSession('admin'),requirePermission('finance.manage'),requireCsrf,async (req,res)=>{
  const payment=await centralOne('SELECT * FROM finance_payments WHERE id=?',[req.params.id]);
  if(!payment)return res.status(404).json({error:'Payment not found'});
  if(payment.test_mode&&!sandboxPaymentsEnabled())return res.status(403).json({error:'Sandbox payment confirmation is disabled outside the controlled test environment'});
  if(payment.status==='SUCCESSFUL')return res.json({ok:true,duplicate:true,status:payment.status});
  if(!['INITIATED','PENDING','PROCESSING'].includes(payment.status))return res.status(409).json({error:'Payment cannot be confirmed from its current status'});
  if(payment.currency!=='PKR')return res.status(400).json({error:'Ledger posting currently supports PKR payments only'});
  try{
    const outcome=await centralTransaction(async transaction=>{
      const currentPayment=await transaction.one(`SELECT * FROM finance_payments WHERE id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[payment.id]);
      if(currentPayment.status==='SUCCESSFUL')return {duplicate:true,status:'SUCCESSFUL'};
      if(!['INITIATED','PENDING','PROCESSING'].includes(currentPayment.status)){
        const error=new Error('Payment cannot be confirmed from its current status');error.status=409;throw error;
      }
      const now=new Date().toISOString();
      if(!currentPayment.test_mode&&currentPayment.invoice_id){
        const invoiceChanged=await transaction.run(`
          UPDATE finance_invoices SET amount_paid_minor=amount_paid_minor+?,
            outstanding_minor=outstanding_minor-?,
            status=CASE WHEN outstanding_minor<=? THEN 'PAID' ELSE 'PARTIALLY_PAID' END,
            updated_at=? WHERE id=? AND outstanding_minor>=? AND status IN ('ISSUED','PARTIALLY_PAID')
        `,[currentPayment.amount_minor,currentPayment.amount_minor,currentPayment.amount_minor,now,currentPayment.invoice_id,currentPayment.amount_minor]);
        if(invoiceChanged.changes!==1){
          const error=new Error('Invoice balance changed; payment exceeds the remaining amount');error.status=409;throw error;
        }
      }
      const changed=await transaction.run("UPDATE finance_payments SET status='SUCCESSFUL',confirmed_at=?,updated_at=? WHERE id=? AND status IN ('INITIATED','PENDING','PROCESSING')",
        [now,now,currentPayment.id]);
      if(changed.changes!==1){
        const latest=await transaction.one('SELECT status FROM finance_payments WHERE id=?',[currentPayment.id]);
        if(latest?.status==='SUCCESSFUL')return {duplicate:true,status:'SUCCESSFUL'};
        const error=new Error('Payment cannot be confirmed from its current status');error.status=409;throw error;
      }
      if(currentPayment.test_mode)return {testMode:true};
      const cash=await financeAccountIdAsync('1000',transaction);
      const creditAccount=await financeAccountIdAsync(currentPayment.invoice_id?'1100':'2010',transaction);
      if(!cash||!creditAccount){const error=new Error('Required ledger accounts are not configured');error.status=500;throw error;}
      const journal=await createPostedJournalAsync({
        date:now.slice(0,10),
        description:`Payment ${currentPayment.transaction_id}`,
        currency:currentPayment.currency,
        sourceType:'PAYMENT',
        sourceReference:`finance-payment-${currentPayment.id}`,
        administratorId:req.session.userId,
        lines:[
          {accountId:cash,debitMinor:currentPayment.amount_minor,creditMinor:0,description:'Payment received'},
          {accountId:creditAccount,debitMinor:0,creditMinor:currentPayment.amount_minor,description:currentPayment.invoice_id?'Accounts receivable settled':'Customer advance received'}
        ]
      },transaction);
      return {journalEntryId:journal.entryId};
    });
    if(outcome.duplicate)return res.json({ok:true,duplicate:true,status:outcome.status});
    if(outcome.testMode){
      await auditAsync(req.session.userId,'finance.payment.sandbox.confirm','PAYMENT',payment.id,req,{amountMinor:payment.amount_minor,ledgerPosted:false});
      return res.json({ok:true,status:'SUCCESSFUL',testMode:true,ledgerPosted:false});
    }
    await auditAsync(req.session.userId,'finance.payment.confirm','PAYMENT',payment.id,req,{amountMinor:payment.amount_minor,journalEntryId:outcome.journalEntryId});
    return res.json({ok:true,status:'SUCCESSFUL',journalEntryId:outcome.journalEntryId});
  }catch(error){
    if(error.status)return res.status(error.status).json({error:error.message});
    if(error.code==='ERR_SQLITE_CONSTRAINT_UNIQUE'||error.code==='23505')return res.json({ok:true,duplicate:true,status:'SUCCESSFUL'});
    throw error;
  }
});
async function createFinanceRefundRequest({paymentId,amount,reason,evidenceReference,evidenceFile,identityId,recipientId,administratorId}) {
  const evidence=prepareFinanceRefundEvidence(evidenceFile);
  if(evidenceFile&&!evidence)return {status:400,error:'Refund evidence signature is invalid'};
  if(evidence&&!documentStorageProvider)return {status:503,error:'Private refund evidence storage is not configured'};
  let storedEvidenceKey=null;
  try{
    if(evidence){
      const stored=await documentStorageProvider.put({category:'finance-refund-evidence',buffer:evidence.buffer,extension:evidence.extension,key:evidence.storageKey});
      storedEvidenceKey=stored.storageKey;
    }
    const outcome=await centralTransaction(async transaction=>{
      const payment=await transaction.one(`SELECT * FROM finance_payments WHERE id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[paymentId]);
      if(!payment||payment.test_mode||!['SUCCESSFUL','PARTIALLY_REFUNDED'].includes(payment.status)||
        (recipientId&&Number(payment.recipient_id)!==Number(recipientId)))return {status:404,error:'Confirmed non-sandbox payment eligible for refund not found'};
      const reserved=(await transaction.one("SELECT COALESCE(SUM(amount_minor),0) total FROM finance_refunds WHERE payment_id=? AND status IN ('REQUESTED','APPROVED','COMPLETED')",[payment.id])).total;
      if(!Number.isSafeInteger(reserved)||!Number.isSafeInteger(payment.amount_minor)||!Number.isSafeInteger(reserved+amount)||reserved+amount>payment.amount_minor)return {status:400,error:'Refund exceeds the remaining eligible payment amount'};
      const refundNumber=`IC-REF-${new Date().toISOString().slice(0,10).replace(/-/g,'')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      const refundId=await transaction.insert("INSERT INTO finance_refunds (refund_number,payment_id,amount_minor,reason,evidence_reference,status,requested_by,requester_recipient_id) VALUES (?, ?, ?, ?, ?, 'REQUESTED', ?, ?)",
        [refundNumber,payment.id,amount,reason,evidenceReference||null,identityId||null,recipientId||null]);
      if(evidence){
        await transaction.run(`INSERT INTO finance_refund_evidence
        (refund_id,storage_key,original_filename,mime_type,byte_size,sha256_hash,uploaded_by_administrator_id,uploaded_by_recipient_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [refundId,storedEvidenceKey,evidence.originalFilename,evidence.mimeType,evidence.byteSize,evidence.sha256,administratorId||null,recipientId||null]);
      }
      await transaction.run(`INSERT INTO finance_refund_history
      (refund_id,previous_status,new_status,actor_administrator_id,actor_identity_id,actor_recipient_id,comment)
      VALUES (?, NULL, 'REQUESTED', ?, ?, ?, ?)`,
        [refundId,administratorId||null,identityId||null,recipientId||null,reason]);
      return {httpStatus:201,refundId:Number(refundId),refundNumber,status:'REQUESTED',hasEvidence:Boolean(evidence)};
    });
    if(outcome.httpStatus!==201&&storedEvidenceKey){
      const key=storedEvidenceKey;
      storedEvidenceKey=null;
      await documentStorageProvider.remove({category:'finance-refund-evidence',storageKey:key});
    }
    return outcome;
  }catch(error){
    if(storedEvidenceKey){
      try{await documentStorageProvider.remove({category:'finance-refund-evidence',storageKey:storedEvidenceKey});}
      catch(cleanupError){throw new AggregateError([error,cleanupError],'Refund request failed and uploaded evidence could not be removed');}
    }
    if(error.code==='ERR_SQLITE_CONSTRAINT_UNIQUE'||error.code==='23505')return {status:409,error:'Duplicate refund or evidence reference'};
    throw error;
  }
}

app.post('/api/admin/finance/refunds',requireSession('admin'),requirePermission('finance.manage'),requireCsrf,financeRefundUpload.single('evidence'),async (req,res)=>{
  if(await financeDepartmentScopeAsync(req)!==null)return res.status(403).json({error:'Refund management requires finance-wide permission'});
  const paymentId=Number(req.body.paymentId),amount=Number(req.body.amountMinor),reason=String(req.body.reason||'').trim();
  const evidenceReference=String(req.body.evidenceReference||'').trim();
  if(!Number.isSafeInteger(paymentId)||!Number.isSafeInteger(amount)||amount<=0||reason.length<5||reason.length>1000||evidenceReference.length>2000)return res.status(400).json({error:'A valid payment, positive amount and refund reason are required'});
  const created=await createFinanceRefundRequest({paymentId,amount,reason,evidenceReference,evidenceFile:req.file,administratorId:req.session.userId,identityId:null,recipientId:null});
  if(created.httpStatus!==201)return res.status(created.status).json({error:created.error});
  await auditAsync(req.session.userId,'finance.refund.request','REFUND',created.refundId,req,{paymentId,amountMinor:amount,hasEvidence:created.hasEvidence});
  if(created.hasEvidence)await auditAsync(req.session.userId,'finance.refund.evidence.upload','REFUND',created.refundId,req,{hasEvidence:true});
  res.status(201).json({ok:true,refundId:created.refundId,refundNumber:created.refundNumber,status:created.status});
});
app.get('/api/admin/finance/refunds',requireSession('admin'),requirePermission('finance.view'),async (req,res)=>{
  if(await financeDepartmentScopeAsync(req)!==null)return res.status(403).json({error:'Customer refund details require finance-wide permission'});
  const refunds=await centralAll(`
    SELECT r.*,p.transaction_id,p.recipient_id,customers.full_name AS customer_name,
      p.amount_minor AS payment_amount_minor,p.refunded_minor,p.currency
    FROM finance_refunds r
    JOIN finance_payments p ON p.id=r.payment_id
    LEFT JOIN recipients customers ON customers.id=p.recipient_id
    ORDER BY r.created_at DESC LIMIT 1000
  `);
  res.json({refunds:await Promise.all(refunds.map(async refund=>({...refund,evidence:await centralAll('SELECT id,original_filename,mime_type,byte_size,created_at FROM finance_refund_evidence WHERE refund_id=? ORDER BY created_at,id',[refund.id])})))});
});
app.get('/api/admin/finance/refunds/:id/history',requireSession('admin'),requirePermission('finance.view'),async (req,res)=>{
  if(await financeDepartmentScopeAsync(req)!==null)return res.status(403).json({error:'Customer refund details require finance-wide permission'});
  const refund=await centralOne('SELECT id FROM finance_refunds WHERE id=?',[req.params.id]);
  if(!refund)return res.status(404).json({error:'Refund not found'});
  res.json({history:await centralAll(`
    SELECT h.*,a.full_name AS administrator_name,i.full_name AS customer_name,r.full_name AS recipient_name
    FROM finance_refund_history h
    LEFT JOIN administrators a ON a.id=h.actor_administrator_id
    LEFT JOIN unified_user_identities i ON i.id=h.actor_identity_id
    LEFT JOIN recipients r ON r.id=h.actor_recipient_id
    WHERE h.refund_id=? ORDER BY h.created_at,h.id
  `,[refund.id])});
});
app.get('/api/admin/finance/refunds/:id/evidence/:evidenceId',requireSession('admin'),requirePermission('finance.view'),async (req,res)=>{
  if(await financeDepartmentScopeAsync(req)!==null)return res.status(403).json({error:'Refund evidence requires finance-wide permission'});
  const evidence=await centralOne('SELECT * FROM finance_refund_evidence WHERE refund_id=? AND id=?',[req.params.id,req.params.evidenceId]);
  if(!evidence)return res.status(404).json({error:'Refund evidence not found'});
  await auditAsync(req.session.userId,'finance.refund.evidence.download','REFUND',Number(req.params.id),req,{evidenceId:evidence.id});
  return downloadFinanceRefundEvidence(evidence,res);
});
app.post('/api/recipient/finance/refunds',requireSession('recipient'),requireCsrf,financeRefundUpload.single('evidence'),async (req,res)=>{
  const paymentId=Number(req.body.paymentId),amount=Number(req.body.amountMinor);
  const reason=String(req.body.reason||'').trim(),evidenceReference=String(req.body.evidenceReference||'').trim();
  if(!Number.isSafeInteger(paymentId)||!Number.isSafeInteger(amount)||amount<=0||reason.length<5||reason.length>1000||evidenceReference.length>2000)return res.status(400).json({error:'A valid payment, positive amount and refund reason are required'});
  const identity=await centralOne('SELECT id FROM unified_user_identities WHERE recipient_id=?',[req.session.userId]);
  const created=await createFinanceRefundRequest({paymentId,amount,reason,evidenceReference,evidenceFile:req.file,administratorId:null,identityId:identity?.id,recipientId:req.session.userId});
  if(created.httpStatus!==201)return res.status(created.status).json({error:created.error});
  await auditAsync(null,'finance.refund.request','REFUND',created.refundId,req,{paymentId,amountMinor:amount,hasEvidence:created.hasEvidence});
  if(created.hasEvidence)await auditAsync(null,'finance.refund.evidence.upload','REFUND',created.refundId,req,{hasEvidence:true});
  res.status(201).json({ok:true,refundId:created.refundId,refundNumber:created.refundNumber,status:created.status});
});
app.get('/api/recipient/finance/invoices',requireSession('recipient'),async (req,res)=>{
  res.json({invoices:await centralAll('SELECT * FROM finance_invoices WHERE recipient_id=? ORDER BY invoice_date DESC,created_at DESC',[req.session.userId])});
});
app.get('/api/recipient/finance/payments',requireSession('recipient'),async (req,res)=>{
  res.json({payments:await centralAll('SELECT id,transaction_id,provider_reference,invoice_id,amount_minor,currency,payment_method,status,test_mode,confirmed_at,refunded_minor,created_at FROM finance_payments WHERE recipient_id=? ORDER BY created_at DESC LIMIT 500',[req.session.userId])});
});
app.get('/api/recipient/finance/refunds',requireSession('recipient'),async (req,res)=>{
  const refunds=await centralAll(`
    SELECT r.*,p.recipient_id,p.transaction_id FROM finance_refunds r JOIN finance_payments p ON p.id=r.payment_id
    WHERE p.recipient_id=? ORDER BY r.created_at DESC
  `,[req.session.userId]);
  res.json({refunds:await Promise.all(refunds.map(async refund=>({...refund,
    history:await centralAll('SELECT previous_status,new_status,comment,created_at FROM finance_refund_history WHERE refund_id=? ORDER BY created_at,id',[refund.id]),
    evidence:await centralAll('SELECT id,original_filename,mime_type,byte_size,created_at FROM finance_refund_evidence WHERE refund_id=? ORDER BY created_at,id',[refund.id])
  })))});
});
app.get('/api/recipient/finance/refunds/:id/evidence/:evidenceId',requireSession('recipient'),async (req,res)=>{
  const evidence=await centralOne(`SELECT e.* FROM finance_refund_evidence e
    JOIN finance_refunds f ON f.id=e.refund_id
    JOIN finance_payments p ON p.id=f.payment_id
    WHERE f.id=? AND e.id=? AND p.recipient_id=?`,[req.params.id,req.params.evidenceId,req.session.userId]);
  if(!evidence)return res.status(404).json({error:'Refund evidence not found'});
  await auditAsync(null,'finance.refund.evidence.download','REFUND',Number(req.params.id),req,{evidenceId:evidence.id});
  return downloadFinanceRefundEvidence(evidence,res);
});
app.get('/api/recipient/finance/invoices/:id/pdf',requireSession('recipient'),async(req,res)=>{
  const invoice=await centralOne('SELECT i.*,r.full_name,r.email FROM finance_invoices i JOIN recipients r ON r.id=i.recipient_id WHERE i.id=? AND i.recipient_id=?',[req.params.id,req.session.userId]);
  if(!invoice)return res.status(404).json({error:'Invoice not found'});
  res.type('application/pdf');
  const pdf=new PDFDocument({margin:50});
  pdf.pipe(res);
  pdf.fontSize(20).text('INFINITY CREATORS', {align:'center'});
  pdf.moveDown().fontSize(14).text(`Invoice ${invoice.invoice_number}`);
  pdf.fontSize(10).text(`Customer: ${invoice.full_name}`);
  pdf.text(`Status: ${invoice.status}`);
  pdf.text(`Total: ${invoice.currency} ${(invoice.total_minor/100).toFixed(2)}  Outstanding: ${invoice.currency} ${(invoice.outstanding_minor/100).toFixed(2)}`);
  for(const item of await centralAll('SELECT * FROM finance_invoice_items WHERE invoice_id=?',[invoice.id]))pdf.moveDown().text(`${item.description} — Qty ${item.quantity} — ${invoice.currency} ${(item.total_minor/100).toFixed(2)}`);
  pdf.end();
});
app.post('/api/admin/finance/refunds/:id/decision',requireSession('admin'),requirePermission('finance.manage'),requireCsrf,async (req,res)=>{
  if(await financeDepartmentScopeAsync(req)!==null)return res.status(403).json({error:'Refund decisions require finance-wide permission'});
  const refund=await centralOne('SELECT * FROM finance_refunds WHERE id=?',[req.params.id]);
  if(!refund)return res.status(404).json({error:'Refund not found'});
  if(refund.status!=='REQUESTED')return res.status(409).json({error:'Refund has already been decided'});
  const decision=String(req.body.decision||'').toUpperCase();
  if(!['APPROVED','REJECTED'].includes(decision))return res.status(400).json({error:'Invalid refund decision'});
  if(decision==='REJECTED'&&!String(req.body.reason||'').trim())return res.status(400).json({error:'Rejection reason is required'});
  const changed=await centralTransaction(async transaction=>{
    const updated=await transaction.run("UPDATE finance_refunds SET status=?,approved_by=?,approved_at=? WHERE id=? AND status='REQUESTED'",
      [decision,req.session.userId,new Date().toISOString(),refund.id]);
    if(updated.changes!==1)return false;
    await transaction.run("INSERT INTO finance_refund_history (refund_id,previous_status,new_status,actor_administrator_id,comment) VALUES (?, ?, ?, ?, ?)",
      [refund.id,refund.status,decision,req.session.userId,String(req.body.reason||'')]);
    return true;
  });
  if(!changed)return res.status(409).json({error:'Refund has already been decided'});
  await auditAsync(req.session.userId,'finance.refund.decision','REFUND',refund.id,req,{status:decision});
  res.json({ok:true,status:decision});
});
app.post('/api/admin/finance/refunds/:id/process',requireSession('admin'),requirePermission('finance.manage'),requireCsrf,async (req,res)=>{
  if(await financeDepartmentScopeAsync(req)!==null)return res.status(403).json({error:'Refund processing requires finance-wide permission'});
  const refund=await centralOne('SELECT r.*,p.status AS payment_status,p.amount_minor AS payment_amount,p.currency,p.invoice_id,p.refunded_minor FROM finance_refunds r JOIN finance_payments p ON p.id=r.payment_id WHERE r.id=?',[req.params.id]);
  if(!refund)return res.status(404).json({error:'Refund not found'});
  if(refund.status==='COMPLETED')return res.json({ok:true,duplicate:true,status:'COMPLETED'});
  if(refund.status!=='APPROVED')return res.status(409).json({error:'Refund must be approved before processing'});
  const providerReference=String(req.body.providerReference||'').trim();
  if(!providerReference||providerReference.length>150)return res.status(400).json({error:'Record the completed refund transaction reference before processing'});
  if(refund.currency!=='PKR')return res.status(400).json({error:'Ledger refund processing currently supports PKR only'});
  const refundAccount=await financeAccountIdAsync(refund.invoice_id?'4050':'2010'),cashAccount=await financeAccountIdAsync('1000');
  if(!refundAccount||!cashAccount)return res.status(500).json({error:'Required refund ledger accounts are not configured'});
  try{
    const outcome=await centralTransaction(async transaction=>{
      const current=await transaction.one(`SELECT * FROM finance_refunds WHERE id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[refund.id]);
      if(!current||current.status!=='APPROVED')return {conflict:'Refund must remain approved before processing'};
      const payment=await transaction.one(`SELECT * FROM finance_payments WHERE id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[current.payment_id]);
      const duplicateReference=await transaction.one('SELECT id FROM finance_refunds WHERE provider_reference=? AND id<>?',[providerReference,current.id]);
      if(duplicateReference)return {conflict:'Refund transaction reference has already been used'};
      if(!['SUCCESSFUL','PARTIALLY_REFUNDED'].includes(payment.status)||!Number.isSafeInteger(payment.refunded_minor+current.amount_minor)||payment.refunded_minor+current.amount_minor>payment.amount_minor)return {conflict:'Refund exceeds the remaining confirmed payment amount'};
      let invoice=null;
      if(payment.invoice_id){
        invoice=await transaction.one(`SELECT * FROM finance_invoices WHERE id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[payment.invoice_id]);
        if(!invoice||current.amount_minor>invoice.total_minor)return {conflict:'Refund would exceed the remaining invoice amount'};
      }
      if(invoice){
        const creditNumber=`IC-CN-${new Date().toISOString().slice(0,10).replace(/-/g,'')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
        await transaction.run("INSERT INTO finance_credit_notes (credit_number,invoice_id,amount_minor,reason,status,created_by) VALUES (?, ?, ?, ?, 'ISSUED', ?)",
          [creditNumber,invoice.id,current.amount_minor,current.reason,req.session.userId]);
        const newTotal=invoice.total_minor-current.amount_minor;
        const netPaid=Math.max(0,invoice.amount_paid_minor-current.amount_minor);
        const outstanding=Math.max(0,newTotal-netPaid);
        await transaction.run('UPDATE finance_invoices SET total_minor=?,amount_paid_minor=?,outstanding_minor=?,status=?,updated_at=? WHERE id=?',
          [newTotal,netPaid,outstanding,newTotal===0?'REFUNDED':outstanding===0?'PAID':netPaid>0?'PARTIALLY_PAID':'ISSUED',new Date().toISOString(),invoice.id]);
      }
      const refundChanged=await transaction.run("UPDATE finance_refunds SET status='COMPLETED',provider_reference=? WHERE id=? AND status='APPROVED'",
        [providerReference,current.id]);
      if(refundChanged.changes!==1)throw Object.assign(new Error('Refund must remain approved before processing'),{status:409});
      const paymentChanged=await transaction.run('UPDATE finance_payments SET refunded_minor=refunded_minor+?,status=?,updated_at=? WHERE id=? AND refunded_minor=?',
        [current.amount_minor,payment.refunded_minor+current.amount_minor===payment.amount_minor?'REFUNDED':'PARTIALLY_REFUNDED',new Date().toISOString(),payment.id,payment.refunded_minor]);
      if(paymentChanged.changes!==1)throw Object.assign(new Error('Refund exceeds the remaining confirmed payment amount'),{status:409});
      const journal=await createPostedJournalAsync({
        date:new Date().toISOString().slice(0,10),
        description:`Refund ${current.refund_number}`,
        currency:payment.currency,
        sourceType:'REFUND',
        sourceReference:`finance-refund-${current.id}`,
        administratorId:req.session.userId,
        lines:[
          {accountId:refundAccount,debitMinor:current.amount_minor,creditMinor:0,description:'Sales return / customer refund'},
          {accountId:cashAccount,debitMinor:0,creditMinor:current.amount_minor,description:`Refund payment ${providerReference}`}
        ]
      },transaction);
      await transaction.run("INSERT INTO finance_refund_history (refund_id,previous_status,new_status,actor_administrator_id,comment) VALUES (?, 'APPROVED', 'COMPLETED', ?, ?)",
        [current.id,req.session.userId,`Manual refund recorded: ${providerReference}`]);
      return {journalEntryId:journal.entryId};
    });
    if(outcome.conflict)return res.status(409).json({error:outcome.conflict});
    await auditAsync(req.session.userId,'finance.refund.process','REFUND',refund.id,req,{amountMinor:refund.amount_minor,journalEntryId:outcome.journalEntryId});
    res.json({ok:true,status:'COMPLETED',journalEntryId:outcome.journalEntryId});
  }catch(error){
    if(error.status)return res.status(error.status).json({error:error.message});
    if(error.code==='ERR_SQLITE_CONSTRAINT_UNIQUE'||error.code==='23505')return res.status(409).json({error:'Refund transaction reference has already been used'});
    throw error;
  }
});
app.post('/api/admin/finance/expenses',requireSession('admin'),requirePermission('finance.manage'),requireCsrf,async (req,res)=>{
  const category=String(req.body.category||'').trim(),vendor=String(req.body.vendor||'').trim();
  const amount=Number(req.body.amountMinor),date=String(req.body.expenseDate||''),departmentId=req.body.departmentId?Number(req.body.departmentId):null;
  const currency=String(req.body.currency||'PKR').toUpperCase();
  if(!category||category.length>100||!Number.isSafeInteger(amount)||amount<=0||!validIsoDate(date)||currency!=='PKR')return res.status(400).json({error:'Valid expense category, positive PKR amount and expense date are required'});
  const scope=await financeDepartmentScopeAsync(req);
  if(scope===false||(!departmentId&&scope!==null))return res.status(403).json({error:'Expense department is not authorized'});
  if(departmentId&&(!await centralOne('SELECT id FROM unified_departments WHERE id=?',[departmentId])||!await financeCanAccessDepartmentAsync(req,departmentId)))return res.status(403).json({error:'Expense department is not authorized'});
  const expenseNumber=`IC-EXP-${date.replace(/-/g,'')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const identity=await centralOne('SELECT id FROM unified_user_identities WHERE administrator_id=?',[req.session.userId]);
  const expenseId=await centralTransaction(async transaction=>{
    const id=await transaction.insert(`
      INSERT INTO finance_expenses (expense_number,department_id,category,vendor,amount_minor,currency,payment_method,expense_date,notes,status,submitted_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?)
    `,[expenseNumber,departmentId,category,vendor||null,amount,currency,String(req.body.paymentMethod||'MANUAL').toUpperCase(),date,String(req.body.notes||''),identity?.id||null]);
    await transaction.run("INSERT INTO finance_expense_history (expense_id,previous_status,new_status,actor_administrator_id,comment) VALUES (?, NULL, 'PENDING', ?, 'Expense submitted for review')",[id,req.session.userId]);
    return Number(id);
  });
  await auditAsync(req.session.userId,'finance.expense.create','EXPENSE',expenseId,req,{amountMinor:amount,departmentId});
  res.status(201).json({ok:true,expenseId,expenseNumber,status:'PENDING'});
});
app.get('/api/admin/finance/departments',requireSession('admin'),requirePermission('finance.view'),async (req,res)=>{
  const scope=await financeDepartmentScopeAsync(req);
  if(scope===false)return res.status(403).json({error:'Finance department access is not configured'});
  const departments=scope===null
    ?await centralAll("SELECT id,name FROM unified_departments WHERE status='ACTIVE' ORDER BY name")
    :await centralAll("SELECT id,name FROM unified_departments WHERE id=? AND status='ACTIVE'",[scope]);
  res.json({departments,scope:scope===null?'ALL':'DEPARTMENT'});
});
app.post('/api/admin/finance/expenses/:id/decision',requireSession('admin'),requirePermission('finance.manage'),requireCsrf,async (req,res)=>{
  const expense=await centralOne('SELECT * FROM finance_expenses WHERE id=?',[req.params.id]);
  if(!expense)return res.status(404).json({error:'Expense not found'});
  if(expense.department_id&&!await financeCanAccessDepartmentAsync(req,expense.department_id))return res.status(403).json({error:'Expense is outside your department'});
  if(expense.status!=='PENDING')return res.status(409).json({error:'Only pending expenses can be decided'});
  const decision=String(req.body.decision||'').toUpperCase(),comment=String(req.body.comment||'').trim();
  if(!['APPROVED','REJECTED'].includes(decision))return res.status(400).json({error:'Decision must be APPROVED or REJECTED'});
  if(decision==='REJECTED'&&!comment)return res.status(400).json({error:'Rejection reason is required'});
  const outcome=await centralTransaction(async transaction=>{
    const current=await transaction.one(`SELECT * FROM finance_expenses WHERE id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[expense.id]);
    if(!current||current.status!=='PENDING')return {conflict:'Only pending expenses can be decided'};
    if(decision==='APPROVED'&&current.department_id){
      const budget=await transaction.one(`SELECT b.id,b.total_minor FROM finance_budgets b
        WHERE b.department_id=? AND b.currency=? AND b.status='APPROVED'
          AND date(?) BETWEEN date(b.starts_at) AND date(b.ends_at)
        ORDER BY b.starts_at DESC LIMIT 1${postgresDatabaseMode?' FOR UPDATE':''}`,
        [current.department_id,current.currency,current.expense_date]);
      if(!budget)return {conflict:'No approved department budget covers this expense date'};
      const totals=await transaction.one(`SELECT
        (SELECT COALESCE(SUM(e.amount_minor),0) FROM finance_expenses e
          WHERE e.department_id=? AND e.currency=? AND e.status IN ('APPROVED','PAID')
            AND e.expense_date BETWEEN date((SELECT starts_at FROM finance_budgets WHERE id=?)) AND date((SELECT ends_at FROM finance_budgets WHERE id=?))) AS actual_minor,
        (SELECT COUNT(*) FROM finance_budget_allocations WHERE budget_id=?) AS allocation_count,
        (SELECT amount_minor FROM finance_budget_allocations WHERE budget_id=? AND lower(category)=lower(?) LIMIT 1) AS category_limit,
        (SELECT COALESCE(SUM(e.amount_minor),0) FROM finance_expenses e
          WHERE e.department_id=? AND e.currency=? AND lower(e.category)=lower(?)
            AND e.status IN ('APPROVED','PAID')
            AND e.expense_date BETWEEN date((SELECT starts_at FROM finance_budgets WHERE id=?)) AND date((SELECT ends_at FROM finance_budgets WHERE id=?))) AS category_actual`,
        [current.department_id,current.currency,budget.id,budget.id,budget.id,budget.id,current.category,current.department_id,current.currency,current.category,budget.id,budget.id]);
      const categoryLimit=totals.allocation_count===0?budget.total_minor:totals.category_limit;
      if(categoryLimit===null||totals.actual_minor+current.amount_minor>budget.total_minor||totals.category_actual+current.amount_minor>categoryLimit){
        return {conflict:'Expense would exceed the approved budget; adjust the budget before approval',overspending:true};
      }
    }
    const changed=await transaction.run("UPDATE finance_expenses SET status=?,approved_by=?,approved_at=?,rejection_reason=? WHERE id=? AND status='PENDING'",
      [decision,decision==='APPROVED'?req.session.userId:null,decision==='APPROVED'?new Date().toISOString():null,decision==='REJECTED'?comment:null,current.id]);
    if(changed.changes!==1)return {conflict:'Expense was already decided'};
    await transaction.run('INSERT INTO finance_expense_history (expense_id,previous_status,new_status,actor_administrator_id,comment) VALUES (?, ?, ?, ?, ?)',
      [current.id,current.status,decision,req.session.userId,comment||'Approved']);
    return {ok:true};
  });
  if(outcome.conflict)return res.status(409).json({error:outcome.conflict,...(outcome.overspending?{overspending:true}:{})});
  await auditAsync(req.session.userId,'finance.expense.decision','EXPENSE',expense.id,req,{status:decision});
  res.json({ok:true,status:decision});
});
app.post('/api/admin/finance/expenses/:id/pay',requireSession('admin'),requirePermission('finance.manage'),requireCsrf,async (req,res)=>{
  const expense=await centralOne('SELECT * FROM finance_expenses WHERE id=?',[req.params.id]);
  if(!expense)return res.status(404).json({error:'Expense not found'});
  if(expense.department_id&&!await financeCanAccessDepartmentAsync(req,expense.department_id))return res.status(403).json({error:'Expense is outside your department'});
  if(expense.status==='PAID')return res.json({ok:true,duplicate:true,status:'PAID'});
  if(expense.status!=='APPROVED')return res.status(409).json({error:'Only approved expenses can be paid'});
  if(expense.currency!=='PKR')return res.status(400).json({error:'Ledger expense payments currently support PKR only'});
  const reference=String(req.body.paymentReference||'').trim();
  if(!reference||reference.length>150)return res.status(400).json({error:'Payment reference is required'});
  if(await centralOne('SELECT id FROM finance_payroll_payments WHERE payment_reference=?',[reference]))return res.status(409).json({error:'Payroll payment reference already recorded'});
  const expenseAccount=await financeAccountIdAsync('5000'),cashAccount=await financeAccountIdAsync('1000');
  if(!expenseAccount||!cashAccount)return res.status(500).json({error:'Required expense ledger accounts are not configured'});
  try{
    const outcome=await centralTransaction(async transaction=>{
      const current=await transaction.one(`SELECT * FROM finance_expenses WHERE id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[expense.id]);
      if(!current||current.status!=='APPROVED')return {conflict:'Expense was already paid or changed'};
      if(await transaction.one('SELECT id FROM finance_payroll_payments WHERE payment_reference=?',[reference]))return {conflict:'Payroll payment reference already recorded'};
      const changed=await transaction.run("UPDATE finance_expenses SET status='PAID' WHERE id=? AND status='APPROVED'",[current.id]);
      if(changed.changes!==1)return {conflict:'Expense was already paid or changed'};
      const journal=await createPostedJournalAsync({
        date:new Date().toISOString().slice(0,10),description:`Expense ${current.expense_number} paid`,currency:current.currency,
        sourceType:'EXPENSE',sourceReference:`expense-${current.id}`,administratorId:req.session.userId,
        lines:[
          {accountId:expenseAccount,debitMinor:current.amount_minor,creditMinor:0,description:current.category},
          {accountId:cashAccount,debitMinor:0,creditMinor:current.amount_minor,description:`Payment ${reference}`}
        ]
      },transaction);
      await transaction.run('UPDATE finance_expenses SET journal_entry_id=? WHERE id=?',[journal.entryId,current.id]);
      await transaction.run("INSERT INTO finance_expense_history (expense_id,previous_status,new_status,actor_administrator_id,comment) VALUES (?, 'APPROVED', 'PAID', ?, ?)",
        [current.id,req.session.userId,`Payment reference: ${reference}`]);
      return {journalEntryId:journal.entryId};
    });
    if(outcome.conflict)return res.status(409).json({error:outcome.conflict});
    await auditAsync(req.session.userId,'finance.expense.pay','EXPENSE',expense.id,req,{amountMinor:expense.amount_minor,journalEntryId:outcome.journalEntryId});
    res.json({ok:true,status:'PAID',journalEntryId:outcome.journalEntryId});
  }catch(error){
    if(error.status)return res.status(error.status).json({error:error.message});
    if(error.code==='ERR_SQLITE_CONSTRAINT_UNIQUE'||error.code==='23505')return res.status(409).json({error:'Expense has already been posted'});
    throw error;
  }
});
app.get('/api/admin/finance/reports/trial-balance',requireSession('admin'),requirePermission('finance.view'),async (req,res)=>{
  if(await financeDepartmentScopeAsync(req)!==null)return res.status(403).json({error:'Trial balance requires finance-wide permission'});
  const accounts=await centralAll(`
    SELECT a.id,a.code,a.name,a.category,a.currency,
      COALESCE(SUM(CASE WHEN e.status='POSTED' THEN l.debit_minor ELSE 0 END),0) AS debit_minor,
      COALESCE(SUM(CASE WHEN e.status='POSTED' THEN l.credit_minor ELSE 0 END),0) AS credit_minor,
      COALESCE(SUM(CASE WHEN e.status='POSTED' THEN l.debit_minor-l.credit_minor ELSE 0 END),0) AS balance_minor
    FROM finance_accounts a
    LEFT JOIN finance_journal_lines l ON l.account_id=a.id
    LEFT JOIN finance_journal_entries e ON e.id=l.entry_id AND e.status='POSTED'
    WHERE a.is_active=1
    GROUP BY a.id ORDER BY a.code
  `);
  res.json({accounts,totals:{debitMinor:accounts.reduce((sum,row)=>sum+row.debit_minor,0),creditMinor:accounts.reduce((sum,row)=>sum+row.credit_minor,0)}});
});

app.get('/api/admin/finance/reports/profit-loss',requireSession('admin'),requirePermission('finance.view'),async (req,res)=>{
  if(await financeDepartmentScopeAsync(req)!==null)return res.status(403).json({error:'Profit and loss report requires finance-wide permission'});
  const from=String(req.query.from||`${new Date().getUTCFullYear()}-01-01`),to=String(req.query.to||new Date().toISOString().slice(0,10));
  if(!validIsoDate(from)||!validIsoDate(to)||from>to)return res.status(400).json({error:'Valid date range is required'});
  const accounts=await centralAll(`
    SELECT a.id,a.code,a.name,a.category,a.currency,
      COALESCE(SUM(CASE WHEN a.category='INCOME' THEN l.credit_minor-l.debit_minor ELSE l.debit_minor-l.credit_minor END),0) AS balance_minor
    FROM finance_accounts a JOIN finance_journal_lines l ON l.account_id=a.id
    JOIN finance_journal_entries e ON e.id=l.entry_id AND e.status='POSTED'
    WHERE a.category IN ('INCOME','EXPENSE') AND e.entry_date BETWEEN ? AND ?
    GROUP BY a.id ORDER BY a.category,a.code
  `,[from,to]);
  const income=accounts.filter(account=>account.category==='INCOME').reduce((sum,account)=>sum+account.balance_minor,0);
  const expenses=accounts.filter(account=>account.category==='EXPENSE').reduce((sum,account)=>sum+account.balance_minor,0);
  res.json({from,to,accounts,incomeMinor:income,expensesMinor:expenses,netProfitMinor:income-expenses});
});
app.get('/api/admin/finance/reports/ledger/:accountId',requireSession('admin'),requirePermission('finance.view'),async (req,res)=>{
  if(await financeDepartmentScopeAsync(req)!==null)return res.status(403).json({error:'General ledger detail requires finance-wide permission'});
  const accountId=Number(req.params.accountId),from=String(req.query.from||`${new Date().getUTCFullYear()}-01-01`),to=String(req.query.to||new Date().toISOString().slice(0,10));
  if(!Number.isSafeInteger(accountId)||!validIsoDate(from)||!validIsoDate(to)||from>to)return res.status(400).json({error:'Valid account and date range are required'});
  const account=await centralOne('SELECT id,code,name,currency FROM finance_accounts WHERE id=?',[accountId]);
  if(!account)return res.status(404).json({error:'Account not found'});
  const entries=await centralAll(`
    SELECT e.entry_number,e.entry_date,e.description,e.source_type,e.source_reference,l.debit_minor,l.credit_minor,l.description AS line_description
    FROM finance_journal_lines l JOIN finance_journal_entries e ON e.id=l.entry_id
    WHERE l.account_id=? AND e.status='POSTED' AND e.entry_date BETWEEN ? AND ?
    ORDER BY e.entry_date,e.id,l.id
  `,[accountId,from,to]);
  res.json({account,entries});
});
app.get('/api/admin/finance/reports/department',requireSession('admin'),requirePermission('finance.view'),async (req,res)=>{
  const scope=await financeDepartmentScopeAsync(req);
  if(scope===false)return res.status(403).json({error:'Finance department access is not configured'});
  const departments=scope===null
    ?await centralAll("SELECT id,name FROM unified_departments WHERE status='ACTIVE' ORDER BY name")
    :await centralAll("SELECT id,name FROM unified_departments WHERE id=? AND status='ACTIVE'",[scope]);
  const report=await Promise.all(departments.map(async department=>{
    const budgets=(await centralOne("SELECT COALESCE(SUM(total_minor),0) amount FROM finance_budgets WHERE department_id=? AND status='APPROVED'",[department.id])).amount;
    const expenses=(await centralOne("SELECT COALESCE(SUM(amount_minor),0) amount FROM finance_expenses WHERE department_id=? AND status='PAID'",[department.id])).amount;
    const commitments=(await centralOne("SELECT COALESCE(SUM(amount_minor),0) amount FROM finance_expenses WHERE department_id=? AND status='APPROVED'",[department.id])).amount;
    const payroll=(await centralOne(`
      SELECT COALESCE(SUM(p.net_minor),0) amount FROM finance_payroll_records p
      JOIN organization_employees e ON e.id=p.employee_id
      WHERE e.department_id=? AND p.status IN ('APPROVED','FINALIZED','PAID')
    `,[department.id])).amount;
    return {...department,budgetMinor:budgets,actualExpenseMinor:expenses,committedExpenseMinor:commitments,remainingBudgetMinor:budgets-expenses-commitments,payrollNetMinor:payroll,overspending:expenses+commitments>budgets};
  }));
  res.json({departments:report});
});
app.get('/api/admin/finance/payroll/employees',requireSession('admin'),requirePermission('finance.manage'),async (req,res)=>{
  const scope=await financeDepartmentScopeAsync(req);
  if(scope===false)return res.status(403).json({error:'Finance department access is not configured'});
  const employees=await centralAll(`
    SELECT e.id,e.employee_id,e.department_id,e.position_id,u.full_name,d.name AS department_name,
      p.id AS payroll_profile_id,p.base_salary_minor,p.currency AS salary_currency,p.effective_from,p.effective_to,p.status AS profile_status
    FROM organization_employees e JOIN unified_user_identities u ON u.id=e.identity_id
    LEFT JOIN unified_departments d ON d.id=e.department_id
    LEFT JOIN finance_payroll_profiles p ON p.employee_id=e.id
    WHERE e.employment_status='ACTIVE' AND (?=1 OR e.department_id=?)
    ORDER BY u.full_name
  `,[scope===null?1:0,scope===null?0:scope]);
  res.json({employees});
});
app.post('/api/admin/finance/payroll/profiles',requireSession('admin'),requirePermission('finance.manage'),requireCsrf,async (req,res)=>{
  const employeeId=Number(req.body.employeeId),baseSalary=Number(req.body.baseSalaryMinor);
  const currency=String(req.body.currency||'PKR').toUpperCase(),effectiveFrom=String(req.body.effectiveFrom||'');
  const effectiveTo=req.body.effectiveTo?String(req.body.effectiveTo):null;
  const employee=await centralOne("SELECT id,department_id FROM organization_employees WHERE id=? AND employment_status='ACTIVE'",[employeeId]);
  if(!employee)return res.status(400).json({error:'Active employee is required'});
  if(employee.department_id&&!await financeCanAccessDepartmentAsync(req,employee.department_id))return res.status(403).json({error:'Employee is outside your department'});
  if(!Number.isSafeInteger(baseSalary)||baseSalary<0||currency!=='PKR'||!validIsoDate(effectiveFrom)||(effectiveTo&&(!validIsoDate(effectiveTo)||effectiveTo<effectiveFrom)))return res.status(400).json({error:'Valid PKR salary and effective dates are required'});
  const components=Array.isArray(req.body.components)?req.body.components:[];
  const normalized=[];
  for(const component of components){
    const type=String(component.componentType||'').toUpperCase(),name=String(component.name||'').trim(),amount=Number(component.amountMinor);
    if(!['EARNING','DEDUCTION'].includes(type)||!name||name.length>100||!Number.isSafeInteger(amount)||amount<0)return res.status(400).json({error:'Payroll components require an EARNING or DEDUCTION type, name and non-negative whole-minor-unit amount'});
    normalized.push({type,name,amount});
  }
  const result=await centralTransaction(async transaction=>{
    const old=await transaction.one(`SELECT id FROM finance_payroll_profiles WHERE employee_id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[employeeId]);
    let profileId;
    if(old){
      await transaction.run("UPDATE finance_payroll_profiles SET base_salary_minor=?,currency=?,effective_from=?,effective_to=?,status='ACTIVE',updated_at=? WHERE id=?",
        [baseSalary,currency,effectiveFrom,effectiveTo,new Date().toISOString(),old.id]);
      profileId=old.id;
      await transaction.run('DELETE FROM finance_payroll_profile_components WHERE profile_id=?',[profileId]);
    }else{
      profileId=await transaction.insert("INSERT INTO finance_payroll_profiles (employee_id,base_salary_minor,currency,effective_from,effective_to,status,created_by) VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?)",
        [employeeId,baseSalary,currency,effectiveFrom,effectiveTo,req.session.userId]);
    }
    for(const component of normalized)await transaction.run('INSERT INTO finance_payroll_profile_components (profile_id,component_type,name,amount_minor) VALUES (?, ?, ?, ?)',
      [profileId,component.type,component.name,component.amount]);
    return {profileId:Number(profileId),created:!old};
  });
  await auditAsync(req.session.userId,'finance.payroll.profile','PAYROLL_PROFILE',result.profileId,req,{employeeId,baseSalaryMinor:baseSalary,componentCount:normalized.length});
  res.status(result.created?201:200).json({ok:true,profileId:result.profileId,status:'ACTIVE'});
});
app.get('/api/admin/finance/payroll',requireSession('admin'),requirePermission('finance.manage'),async (req,res)=>{
  const scope=await financeDepartmentScopeAsync(req);
  if(scope===false)return res.status(403).json({error:'Finance department access is not configured'});
  const payroll=await centralAll(`
    SELECT p.*,e.employee_id,e.department_id,u.full_name,d.name AS department_name,
      reviewer.full_name AS reviewer_name,approver.full_name AS approver_name
    FROM finance_payroll_records p JOIN organization_employees e ON e.id=p.employee_id
    JOIN unified_user_identities u ON u.id=e.identity_id LEFT JOIN unified_departments d ON d.id=e.department_id
    LEFT JOIN administrators reviewer ON reviewer.id=p.reviewed_by
    LEFT JOIN administrators approver ON approver.id=p.approved_by
    WHERE (?=1 OR e.department_id=?)
    ORDER BY p.period_ends_at DESC,p.created_at DESC
  `,[scope===null?1:0,scope===null?0:scope]);
  res.json({payroll:await Promise.all(payroll.map(async record=>({...record,components:await centralAll('SELECT component_type,name,amount_minor FROM finance_payroll_record_components WHERE payroll_id=? ORDER BY id',[record.id])})))});
});
app.post('/api/admin/finance/payroll',requireSession('admin'),requirePermission('finance.manage'),requireCsrf,async (req,res)=>{
  const employeeId=Number(req.body.employeeId);
  const starts=String(req.body.periodStartsAt||''),ends=String(req.body.periodEndsAt||'');
  const employee=await centralOne("SELECT id,department_id FROM organization_employees WHERE id=? AND employment_status='ACTIVE'",[employeeId]);
  if(!employee)return res.status(400).json({error:'Valid active employee is required'});
  if(employee.department_id&&!await financeCanAccessDepartmentAsync(req,employee.department_id))return res.status(403).json({error:'Employee is outside your department'});
  if(!validIsoDate(starts)||!validIsoDate(ends)||ends<starts)return res.status(400).json({error:'Valid payroll period is required'});
  const profile=await centralOne("SELECT * FROM finance_payroll_profiles WHERE employee_id=? AND status='ACTIVE'",[employeeId]);
  if(!profile||profile.effective_from>starts||(profile.effective_to&&profile.effective_to<ends))return res.status(409).json({error:'An active salary profile must cover the payroll period'});
  const profileComponents=await centralAll('SELECT component_type,name,amount_minor FROM finance_payroll_profile_components WHERE profile_id=? ORDER BY id',[profile.id]);
  const additions=[];
  for(const component of [...profileComponents,...(Array.isArray(req.body.components)?req.body.components:[])]){
    const type=String(component.componentType||component.component_type||'').toUpperCase(),name=String(component.name||'').trim(),amount=Number(component.amountMinor??component.amount_minor);
    if(!['EARNING','DEDUCTION'].includes(type)||!name||name.length>100||!Number.isSafeInteger(amount)||amount<0)return res.status(400).json({error:'Invalid payroll earning or deduction component'});
    additions.push({type,name,amount});
  }
  const gross=profile.base_salary_minor+additions.filter(item=>item.type==='EARNING').reduce((sum,item)=>sum+item.amount,0);
  const deductions=additions.filter(item=>item.type==='DEDUCTION').reduce((sum,item)=>sum+item.amount,0);
  const net=gross-deductions;
  if(!Number.isSafeInteger(gross)||gross<=0||!Number.isSafeInteger(deductions)||!Number.isSafeInteger(net)||net<0)return res.status(400).json({error:'Payroll calculation exceeds supported minor-unit range, has no earnings, or produces negative net pay'});
  const currency=profile.currency;
  try{
    const result=await centralTransaction(async transaction=>{
      if(await transaction.one('SELECT id FROM finance_payroll_records WHERE employee_id=? AND period_starts_at=? AND period_ends_at=?',[employeeId,starts,ends]))return {conflict:true};
      const count=(await transaction.one('SELECT COUNT(*) AS count FROM finance_payroll_records')).count;
      const payrollNumber=`IC-PAYROLL-${new Date().getFullYear()}-${String(Number(count)+1).padStart(6,'0')}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
      const bonuses=additions.filter(item=>item.type==='EARNING').reduce((sum,item)=>sum+item.amount,0);
      const payrollId=await transaction.insert("INSERT INTO finance_payroll_records (payroll_number,employee_id,period_starts_at,period_ends_at,gross_minor,deductions_minor,bonuses_minor,net_minor,currency,status,created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?)",
        [payrollNumber,employeeId,starts,ends,gross,deductions,bonuses,net,currency,req.session.userId]);
      await transaction.run('INSERT INTO finance_payroll_record_components (payroll_id,component_type,name,amount_minor) VALUES (?, ?, ?, ?)',
        [payrollId,'EARNING','Base salary',profile.base_salary_minor]);
      for(const component of additions)await transaction.run('INSERT INTO finance_payroll_record_components (payroll_id,component_type,name,amount_minor) VALUES (?, ?, ?, ?)',
        [payrollId,component.type,component.name,component.amount]);
      await transaction.run("INSERT INTO finance_payroll_history (payroll_id,previous_status,new_status,actor_administrator_id,comment) VALUES (?, NULL, 'DRAFT', ?, 'Payroll prepared')",
        [payrollId,req.session.userId]);
      return {payrollId:Number(payrollId),payrollNumber,bonuses};
    });
    if(result.conflict)return res.status(409).json({error:'Payroll already exists for this employee and period'});
    await auditAsync(req.session.userId,'finance.payroll.create','PAYROLL',result.payrollId,req,{employeeId,grossMinor:gross,deductionsMinor:deductions});
    res.status(201).json({ok:true,payrollId:result.payrollId,payrollNumber:result.payrollNumber,status:'DRAFT',grossMinor:gross,deductionsMinor:deductions,netMinor:net,currency});
  }catch(error){if(error.code==='ERR_SQLITE_CONSTRAINT_UNIQUE'||error.code==='23505')return res.status(409).json({error:'Payroll already exists for this employee and period'});throw error;}
});
app.post('/api/admin/finance/payroll/:id/status',requireSession('admin'),requirePermission('finance.manage'),requireCsrf,async (req,res)=>{
  const payroll=await centralOne(`SELECT p.*,e.department_id FROM finance_payroll_records p
    JOIN organization_employees e ON e.id=p.employee_id WHERE p.id=?`,[req.params.id]);
  if(!payroll)return res.status(404).json({error:'Payroll record not found'});
  if(payroll.department_id&&!await financeCanAccessDepartmentAsync(req,payroll.department_id))return res.status(403).json({error:'Payroll is outside your department'});
  const status=String(req.body.status||'').toUpperCase();
  const allowed=(payroll.status==='DRAFT'&&['REVIEWED','REJECTED'].includes(status))||
    (payroll.status==='REVIEWED'&&['APPROVED','REJECTED'].includes(status))||
    (payroll.status==='APPROVED'&&status==='FINALIZED');
  if(!allowed)return res.status(409).json({error:'Payroll status transition is not permitted'});
  const comment=String(req.body.comment||'').trim();
  if(status==='REJECTED'&&!comment)return res.status(400).json({error:'Rejection reason is required'});
  const now=new Date().toISOString();
  const outcome=await centralTransaction(async transaction=>{
    const current=await transaction.one(`SELECT * FROM finance_payroll_records WHERE id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[payroll.id]);
    if(!current)return {conflict:'Payroll record was already changed'};
    const transitionAllowed=(current.status==='DRAFT'&&['REVIEWED','REJECTED'].includes(status))||
      (current.status==='REVIEWED'&&['APPROVED','REJECTED'].includes(status))||
      (current.status==='APPROVED'&&status==='FINALIZED');
    if(!transitionAllowed)return {conflict:'Payroll record was already changed'};
    const changed=await transaction.run(`UPDATE finance_payroll_records SET status=?,
      reviewed_by=CASE WHEN ?='REVIEWED' THEN ? ELSE reviewed_by END,
      reviewed_at=CASE WHEN ?='REVIEWED' THEN ? ELSE reviewed_at END,
      approved_by=CASE WHEN ?='APPROVED' THEN ? ELSE approved_by END,
      approved_at=CASE WHEN ?='APPROVED' THEN ? ELSE approved_at END,
      finalized_by=CASE WHEN ?='FINALIZED' THEN ? ELSE finalized_by END,
      finalized_at=CASE WHEN ?='FINALIZED' THEN ? ELSE finalized_at END
      WHERE id=? AND status=?`,
      [status,status,req.session.userId,status,now,status,req.session.userId,status,now,status,req.session.userId,status,now,payroll.id,current.status]);
    if(changed.changes!==1)return {conflict:'Payroll record was already changed'};
    await transaction.run('INSERT INTO finance_payroll_history (payroll_id,previous_status,new_status,actor_administrator_id,comment) VALUES (?, ?, ?, ?, ?)',
      [payroll.id,current.status,status,req.session.userId,comment]);
    return {ok:true};
  });
  if(outcome.conflict)return res.status(409).json({error:outcome.conflict});
  await auditAsync(req.session.userId,'finance.payroll.status','PAYROLL',payroll.id,req,{status});
  res.json({ok:true,status});
});
app.post('/api/admin/finance/payroll/:id/pay',requireSession('admin'),requirePermission('finance.manage'),requireCsrf,async (req,res)=>{
  const payroll=await centralOne(`SELECT p.*,e.department_id FROM finance_payroll_records p
    JOIN organization_employees e ON e.id=p.employee_id WHERE p.id=?`,[req.params.id]);
  if(!payroll)return res.status(404).json({error:'Payroll record not found'});
  if(payroll.department_id&&!await financeCanAccessDepartmentAsync(req,payroll.department_id))return res.status(403).json({error:'Payroll is outside your department'});
  if(payroll.status==='PAID')return res.json({ok:true,duplicate:true,status:'PAID'});
  if(payroll.status!=='FINALIZED')return res.status(409).json({error:'Payroll must be finalized before payment'});
  if(payroll.currency!=='PKR')return res.status(400).json({error:'Payroll ledger payments currently support PKR only'});
  const reference=String(req.body.paymentReference||'').trim();
  if(!reference||reference.length>150)return res.status(400).json({error:'Payment reference is required'});
  const salaryAccount=await financeAccountIdAsync('5100'),cashAccount=await financeAccountIdAsync('1000'),payable=await financeAccountIdAsync('2000');
  if(!salaryAccount||!cashAccount||(!payable&&payroll.deductions_minor>0))return res.status(500).json({error:'Required payroll ledger accounts are not configured'});
  try{
    const outcome=await centralTransaction(async transaction=>{
      const current=await transaction.one(`SELECT * FROM finance_payroll_records WHERE id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[payroll.id]);
      if(current.status==='PAID')return {duplicate:true};
      if(current.status!=='FINALIZED')return {conflict:'Payroll was already paid or changed'};
      if(await transaction.one('SELECT id FROM finance_payroll_payments WHERE payment_reference=?',[reference]))return {conflict:'Payroll payment reference already recorded'};
      const changed=await transaction.run("UPDATE finance_payroll_records SET status='PAID',paid_at=? WHERE id=? AND status='FINALIZED'",
        [new Date().toISOString(),payroll.id]);
      if(changed.changes!==1)return {conflict:'Payroll was already paid or changed'};
      const lines=[{accountId:salaryAccount,debitMinor:current.gross_minor,creditMinor:0,description:`Payroll ${current.payroll_number}`}];
      if(current.net_minor>0)lines.push({accountId:cashAccount,debitMinor:0,creditMinor:current.net_minor,description:`Payroll payment ${reference}`});
      if(current.deductions_minor>0)lines.push({accountId:payable,debitMinor:0,creditMinor:current.deductions_minor,description:'Configured payroll deductions payable'});
      const journal=await createPostedJournalAsync({date:new Date().toISOString().slice(0,10),description:`Payroll ${current.payroll_number}`,currency:current.currency,sourceType:'PAYROLL',sourceReference:`payroll-${current.id}`,administratorId:req.session.userId,lines},transaction);
      await transaction.run('INSERT INTO finance_payroll_payments (payroll_id,amount_minor,currency,payment_reference,paid_by) VALUES (?, ?, ?, ?, ?)',
        [current.id,current.net_minor,current.currency,reference,req.session.userId]);
      await transaction.run('UPDATE finance_payroll_records SET journal_entry_id=? WHERE id=?',[journal.entryId,current.id]);
      await transaction.run("INSERT INTO finance_payroll_history (payroll_id,previous_status,new_status,actor_administrator_id,comment) VALUES (?, 'FINALIZED', 'PAID', ?, ?)",
        [current.id,req.session.userId,`Payment reference: ${reference}`]);
      return {journalEntryId:journal.entryId};
    });
    if(outcome.duplicate)return res.json({ok:true,duplicate:true,status:'PAID'});
    if(outcome.conflict)return res.status(409).json({error:outcome.conflict});
    await auditAsync(req.session.userId,'finance.payroll.pay','PAYROLL',payroll.id,req,{amountMinor:payroll.net_minor,journalEntryId:outcome.journalEntryId});
    res.json({ok:true,status:'PAID',journalEntryId:outcome.journalEntryId});
  }catch(error){
    if(error.status)return res.status(error.status).json({error:error.message});
    if(error.code==='ERR_SQLITE_CONSTRAINT_UNIQUE'||error.code==='23505'||error.errcode===2067)return res.status(409).json({error:'Payroll payment reference already recorded'});
    throw error;
  }
});
app.get('/api/admin/finance/payroll/:id/payslip.pdf',requireSession('admin'),requirePermission('finance.manage'),async(req,res)=>{
  const payroll=await centralOne(`SELECT p.*,e.department_id,e.employee_id,u.full_name,d.name AS department_name
    FROM finance_payroll_records p JOIN organization_employees e ON e.id=p.employee_id
    JOIN unified_user_identities u ON u.id=e.identity_id LEFT JOIN unified_departments d ON d.id=e.department_id
    WHERE p.id=?`,[req.params.id]);
  if(!payroll)return res.status(404).json({error:'Payroll record not found'});
  if(payroll.status!=='PAID')return res.status(409).json({error:'Payslips are available after payroll payment'});
  if(payroll.department_id&&!await financeCanAccessDepartmentAsync(req,payroll.department_id))return res.status(403).json({error:'Payroll is outside your department'});
  const components=await centralAll('SELECT component_type,name,amount_minor FROM finance_payroll_record_components WHERE payroll_id=? ORDER BY id',[payroll.id]);
  res.type('application/pdf');
  res.setHeader('Content-Disposition',`attachment; filename="${payroll.payroll_number}.pdf"`);
  const pdf=new PDFDocument({margin:48});
  pdf.pipe(res);
  pdf.fontSize(20).text('INFINITY CREATORS · PAYSLIP',{align:'center'});
  pdf.moveDown().fontSize(11).text(`Employee: ${payroll.full_name} (${payroll.employee_id})`);
  pdf.text(`Department: ${payroll.department_name||'—'}`);
  pdf.text(`Payroll: ${payroll.payroll_number}`);
  pdf.text(`Period: ${payroll.period_starts_at} to ${payroll.period_ends_at}`);
  pdf.moveDown().text('Earnings and deductions');
  for(const component of components)pdf.text(`${component.component_type}: ${component.name} — ${payroll.currency} ${(component.amount_minor/100).toFixed(2)}`);
  pdf.moveDown().text(`Gross: ${payroll.currency} ${(payroll.gross_minor/100).toFixed(2)}`);
  pdf.text(`Deductions: ${payroll.currency} ${(payroll.deductions_minor/100).toFixed(2)}`);
  pdf.fontSize(14).text(`Net paid: ${payroll.currency} ${(payroll.net_minor/100).toFixed(2)}`);
  pdf.end();
});
app.get('/api/recipient/finance/payroll',requireSession('recipient'),async (req,res)=>{
  const identity=await centralOne('SELECT id FROM unified_user_identities WHERE recipient_id=?',[req.session.userId]);
  if(!identity)return res.json({payroll:[]});
  const payroll=await centralAll(`
    SELECT p.*,e.employee_id,d.name AS department_name
    FROM finance_payroll_records p JOIN organization_employees e ON e.id=p.employee_id
    LEFT JOIN unified_departments d ON d.id=e.department_id
    WHERE e.identity_id=? AND p.status IN ('APPROVED','FINALIZED','PAID')
    ORDER BY p.period_ends_at DESC
  `,[identity.id]);
  res.json({payroll:await Promise.all(payroll.map(async record=>({...record,components:await centralAll('SELECT component_type,name,amount_minor FROM finance_payroll_record_components WHERE payroll_id=? ORDER BY id',[record.id])})))});
});
app.get('/api/recipient/finance/payroll/:id/payslip.pdf',requireSession('recipient'),async(req,res)=>{
  const identity=await centralOne('SELECT id FROM unified_user_identities WHERE recipient_id=?',[req.session.userId]);
  const payroll=identity&&await centralOne(`SELECT p.*,e.employee_id,d.name AS department_name
    FROM finance_payroll_records p JOIN organization_employees e ON e.id=p.employee_id
    LEFT JOIN unified_departments d ON d.id=e.department_id
    WHERE p.id=? AND e.identity_id=? AND p.status='PAID'`,[req.params.id,identity.id]);
  if(!payroll)return res.status(404).json({error:'Paid payslip not found'});
  const components=await centralAll('SELECT component_type,name,amount_minor FROM finance_payroll_record_components WHERE payroll_id=? ORDER BY id',[payroll.id]);
  res.type('application/pdf');
  res.setHeader('Content-Disposition',`attachment; filename="${payroll.payroll_number}.pdf"`);
  const pdf=new PDFDocument({margin:48});
  pdf.pipe(res);
  pdf.fontSize(20).text('INFINITY CREATORS · PAYSLIP',{align:'center'});
  pdf.moveDown().fontSize(11).text(`Employee ID: ${payroll.employee_id}`);
  pdf.text(`Department: ${payroll.department_name||'—'}`);
  pdf.text(`Payroll: ${payroll.payroll_number}`);
  pdf.text(`Period: ${payroll.period_starts_at} to ${payroll.period_ends_at}`);
  for(const component of components)pdf.text(`${component.component_type}: ${component.name} — ${payroll.currency} ${(component.amount_minor/100).toFixed(2)}`);
  pdf.moveDown().text(`Gross: ${payroll.currency} ${(payroll.gross_minor/100).toFixed(2)}`);
  pdf.text(`Deductions: ${payroll.currency} ${(payroll.deductions_minor/100).toFixed(2)}`);
  pdf.fontSize(14).text(`Net paid: ${payroll.currency} ${(payroll.net_minor/100).toFixed(2)}`);
  pdf.end();
});

// CRM catalogue, dashboard and orders
app.get('/api/crm/catalogue',async (req,res)=>{
  const [categories,services]=await Promise.all([
    centralAll('SELECT * FROM crm_service_categories WHERE is_active=1 ORDER BY sort_order,name'),
    centralAll('SELECT s.*,c.name AS category_name FROM crm_services s JOIN crm_service_categories c ON c.id=s.category_id WHERE s.is_active=1')
  ]);
  res.json({categories,services});
});
app.get('/api/admin/crm/overview',requireSession('admin'),requirePermission('crm:manage'),async (req,res)=>{
  const queries=[
    'SELECT COUNT(*) AS count FROM crm_customer_profiles',
    "SELECT COUNT(*) AS count FROM crm_customer_profiles WHERE account_status='ACTIVE'",
    'SELECT COUNT(*) AS count FROM crm_orders',
    "SELECT COUNT(*) AS count FROM crm_orders WHERE status NOT IN ('COMPLETED','DELIVERED','CLOSED','CANCELLED','REJECTED')",
    "SELECT COUNT(*) AS count FROM crm_projects WHERE status NOT IN ('COMPLETED','CANCELLED','CLOSED')",
    "SELECT COUNT(*) AS count FROM crm_orders WHERE status IN ('COMPLETED','DELIVERED','CLOSED')",
    "SELECT COUNT(*) AS count FROM crm_quotations WHERE status='PUBLISHED'",
    "SELECT COUNT(*) AS count FROM crm_quotations WHERE status='APPROVED'",
    "SELECT COALESCE(SUM(total_minor),0) AS total FROM crm_quotations WHERE status='APPROVED'"
  ];
  const [customers,activeCustomers,totalOrders,pendingOrders,activeProjects,completedOrders,pendingQuotations,approvedQuotations,orderValue]=
    await Promise.all(queries.map(query=>centralOne(query)));
  const statistics={
    customers:Number(customers.count),activeCustomers:Number(activeCustomers.count),totalOrders:Number(totalOrders.count),
    pendingOrders:Number(pendingOrders.count),activeProjects:Number(activeProjects.count),completedOrders:Number(completedOrders.count),
    pendingQuotations:Number(pendingQuotations.count),approvedQuotations:Number(approvedQuotations.count),totalOrderValueMinor:Number(orderValue.total)
  };
  res.json({statistics});
});
app.get('/api/admin/crm/customers',requireSession('admin'),requirePermission('crm:manage'),async (req,res)=>{
  const all=await canManageAllCrm(req);
  res.json({customers:await centralAll(`
    SELECT r.id,r.recipient_id,r.full_name,r.email,r.phone,p.username,p.account_type,p.account_status,
      (SELECT COUNT(*) FROM crm_orders o WHERE o.recipient_id=r.id) AS order_count,
      (SELECT COUNT(*) FROM crm_orders o WHERE o.recipient_id=r.id) AS total_orders,
      p.last_interaction_at
    FROM crm_customer_profiles p JOIN recipients r ON r.id=p.recipient_id
    WHERE (?=1 OR EXISTS (
      SELECT 1 FROM crm_orders o WHERE o.recipient_id=r.id AND (
        o.assigned_staff_id=? OR
        EXISTS (SELECT 1 FROM crm_staff_assignments sa WHERE sa.order_id=o.id AND sa.administrator_id=? AND sa.work_status='ASSIGNED') OR
        EXISTS (SELECT 1 FROM crm_projects pr JOIN crm_project_tasks t ON t.project_id=pr.id WHERE pr.order_id=o.id AND t.assigned_to=?)
      )
    ))
    ORDER BY p.updated_at DESC LIMIT 1000
  `,[all?1:0,req.session.userId,req.session.userId,req.session.userId])});
});
app.get('/api/admin/crm/catalogue',requireSession('admin'),requirePermission('crm:manage'),async (req,res)=>{
  const [categories,services]=await Promise.all([
    centralAll('SELECT * FROM crm_service_categories ORDER BY sort_order,name'),
    centralAll('SELECT s.*,c.name AS category_name FROM crm_services s JOIN crm_service_categories c ON c.id=s.category_id ORDER BY c.sort_order,s.name')
  ]);
  res.json({
    categories,services
  });
});
app.post('/api/admin/crm/categories',requireSession('admin'),requirePermission('crm:manage'),requireCsrf,async (req,res)=>{
  const name=String(req.body.name||'').trim();if(!name)return res.status(400).json({error:'Category name is required'});
  const slug=String(req.body.slug||name).toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
  if(!slug)return res.status(400).json({error:'Valid category slug is required'});
  const outcome=await centralTransaction(async transaction=>{
    if(await transaction.one('SELECT id FROM crm_service_categories WHERE name=? OR slug=?',[name,slug]))return {duplicate:true};
    const categoryId=await transaction.insert('INSERT INTO crm_service_categories (name,slug,description,sort_order,is_active) VALUES (?, ?, ?, ?, 1)',
      [name,slug,String(req.body.description||''),Number(req.body.sortOrder||0)]);
    return {categoryId:Number(categoryId)};
  });
  if(outcome.duplicate)return res.status(409).json({error:'Category already exists'});
  res.status(201).json({ok:true,categoryId:outcome.categoryId});
});
app.post('/api/admin/crm/services',requireSession('admin'),requirePermission('crm:manage'),requireCsrf,async (req,res)=>{
  const categoryId=Number(req.body.categoryId),name=String(req.body.name||'').trim();
  if(!name)return res.status(400).json({error:'Valid category and service name are required'});
  const slug=String(req.body.slug||name).toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
  const outcome=await centralTransaction(async transaction=>{
    if(!await transaction.one('SELECT id FROM crm_service_categories WHERE id=?',[categoryId]))return {invalidCategory:true};
    if(await transaction.one('SELECT id FROM crm_services WHERE name=? OR slug=?',[name,slug]))return {duplicate:true};
    const serviceId=await transaction.insert("INSERT INTO crm_services (category_id,name,slug,description,indicative_price_minor,estimated_days,requirements_json,is_active) VALUES (?, ?, ?, ?, ?, ?, '[]', 1)",
      [categoryId,name,slug,String(req.body.description||''),Number(req.body.indicativePriceMinor||0),Number(req.body.estimatedDays||0)]);
    return {serviceId:Number(serviceId)};
  });
  if(outcome.invalidCategory)return res.status(400).json({error:'Valid category and service name are required'});
  if(outcome.duplicate)return res.status(409).json({error:'Service already exists'});
  res.status(201).json({ok:true,serviceId:outcome.serviceId});
});
app.get('/api/admin/crm/orders',requireSession('admin'),requirePermission('crm:manage'),async (req,res)=>{
  const all=await canManageAllCrm(req);
  res.json({orders:await centralAll(`
    SELECT o.*,r.full_name AS customer_name,r.email AS customer_email,c.name AS category_name,
      r.full_name,r.recipient_id,
      s.name AS service_name,a.full_name AS assigned_name,
      (SELECT p.status FROM crm_projects p WHERE p.order_id=o.id LIMIT 1) AS project_status
    FROM crm_orders o JOIN recipients r ON r.id=o.recipient_id
    LEFT JOIN crm_service_categories c ON c.id=o.category_id
    LEFT JOIN crm_services s ON s.id=o.service_id
    LEFT JOIN administrators a ON a.id=o.assigned_staff_id
    WHERE (?=1 OR o.assigned_staff_id=? OR EXISTS (SELECT 1 FROM crm_staff_assignments sa WHERE sa.order_id=o.id AND sa.administrator_id=? AND sa.work_status='ASSIGNED') OR EXISTS (SELECT 1 FROM crm_projects p JOIN crm_project_tasks t ON t.project_id=p.id WHERE p.order_id=o.id AND t.assigned_to=?))
    ORDER BY o.created_at DESC LIMIT 1000
  `,[all?1:0,req.session.userId,req.session.userId,req.session.userId])});
});
app.post('/api/admin/crm/orders/:id/status',requireSession('admin'),requirePermission('crm:manage'),requireCrmOrderScope(req=>req.params.id),requireCsrf,async (req,res)=>{
  const order=await centralOne('SELECT * FROM crm_orders WHERE id=?',[req.params.id]);
  if(!order)return res.status(404).json({error:'Order not found'});
  const status=String(req.body.status||'').toUpperCase();
  const allowed=['SUBMITTED','QUOTED','APPROVED','IN_PROGRESS','QUALITY_REVIEW','REVISION_REQUESTED','COMPLETED','DELIVERED','CLOSED','CANCELLED','REJECTED','QUOTATION_REJECTED'];
  if(!allowed.includes(status))return res.status(400).json({error:'Invalid order status'});
  const transitions={
    SUBMITTED:['QUOTED','CANCELLED','REJECTED'],
    QUOTED:['APPROVED','QUOTATION_REJECTED','CANCELLED'],
    APPROVED:['IN_PROGRESS','CANCELLED'],
    IN_PROGRESS:['QUALITY_REVIEW','REVISION_REQUESTED','CANCELLED'],
    QUALITY_REVIEW:['COMPLETED','REVISION_REQUESTED'],
    REVISION_REQUESTED:['IN_PROGRESS','CANCELLED'],
    COMPLETED:['DELIVERED','CLOSED'],
    DELIVERED:['CLOSED'],
    QUOTATION_REJECTED:['CANCELLED'],
    CANCELLED:[],REJECTED:[],CLOSED:[]
  };
  const outcome=await centralTransaction(async transaction=>{
    const current=await transaction.one(`SELECT * FROM crm_orders WHERE id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[order.id]);
    if(!current)return {conflict:'Order not found'};
    if(current.status!==status&&!(transitions[current.status]||[]).includes(status))
      return {conflict:`Invalid status transition from ${current.status} to ${status}`};
    if(current.status!==order.status)return {conflict:'Order status changed; reload and retry'};
    await transaction.run('UPDATE crm_orders SET status=?,updated_at=? WHERE id=?',[status,new Date().toISOString(),current.id]);
    await transaction.run('INSERT INTO crm_order_status_history (order_id,previous_status,new_status,changed_by,reason,customer_message) VALUES (?, ?, ?, ?, ?, ?)',
      [current.id,current.status,status,req.session.userId,String(req.body.reason||''),String(req.body.customerMessage||'')]);
    await auditAsync(req.session.userId,'crm.order.status','CRM_ORDER',current.id,req,{previousStatus:current.status,status},transaction);
    return {order:current};
  });
  if(outcome.conflict)return res.status(outcome.conflict==='Order not found'?404:409).json({error:outcome.conflict});
  await notifyUnifiedRecipient(order.recipient_id,'ORDERS','Order status updated',`${order.order_number} changed from ${order.status} to ${status}.`,`/orders/${order.id}`);
  res.json({ok:true,status});
});
app.post('/api/admin/crm/orders/:id/assign',requireSession('admin'),requirePermission('crm:manage'),requireCrmAssignmentAuthority,requireCsrf,async (req,res)=>{
  const order=await centralOne('SELECT * FROM crm_orders WHERE id=?',[req.params.id]);
  if(!order)return res.status(404).json({error:'Order not found'});
  let administratorId=Number(req.body.administratorId);
  if(administratorId){
    const identity=await centralOne('SELECT administrator_id FROM unified_user_identities WHERE id=?',[administratorId]);
    if(identity?.administrator_id)administratorId=identity.administrator_id;
  }
  if(!await centralOne('SELECT id FROM administrators WHERE id=? AND is_active=1',[administratorId]))return res.status(400).json({error:'Valid active staff administrator is required'});
  const assigned=await centralTransaction(async transaction=>{
    const current=await transaction.one(`SELECT assigned_staff_id FROM crm_orders WHERE id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[order.id]);
    if(!current||current.assigned_staff_id!==order.assigned_staff_id)return false;
    await transaction.run("UPDATE crm_staff_assignments SET work_status='REASSIGNED' WHERE order_id=? AND work_status='ASSIGNED'",[order.id]);
    await transaction.run("INSERT INTO crm_staff_assignments (order_id,administrator_id,role_name,task_deadline,work_status,internal_comment,assigned_by) VALUES (?, ?, ?, ?, 'ASSIGNED', ?, ?)",
      [order.id,administratorId,String(req.body.roleName||'STAFF'),req.body.taskDeadline||null,String(req.body.comment||''),req.session.userId]);
    await transaction.run('INSERT INTO crm_staff_assignment_history (order_id,previous_administrator_id,new_administrator_id,actor_administrator_id,comment) VALUES (?, ?, ?, ?, ?)',
      [order.id,order.assigned_staff_id||null,administratorId,req.session.userId,String(req.body.comment||'')]);
    await transaction.run('UPDATE crm_orders SET assigned_staff_id=?,updated_at=? WHERE id=?',[administratorId,new Date().toISOString(),order.id]);
    await auditAsync(req.session.userId,'crm.order.assign','CRM_ORDER',order.id,req,{administratorId},transaction);
    return true;
  });
  if(!assigned)return res.status(409).json({error:'Order assignment changed; reload and retry'});
  res.status(201).json({ok:true,administratorId});
});
app.get('/api/admin/crm/orders/:id/project',requireSession('admin'),requirePermission('crm:manage'),requireCrmOrderScope(req=>req.params.id),async (req,res)=>{
  const project=await centralOne('SELECT * FROM crm_projects WHERE order_id=?',[req.params.id]);
  if(!project)return res.status(404).json({project:null,milestones:[],tasks:[]});
  const [milestones,tasks,assignments,assignmentHistory,history,deliveries]=await Promise.all([
    centralAll('SELECT * FROM crm_project_milestones WHERE project_id=? ORDER BY sort_order,id',[project.id]),
    centralAll('SELECT * FROM crm_project_tasks WHERE project_id=? ORDER BY sort_order,id',[project.id]),
    centralAll('SELECT sa.*,a.full_name FROM crm_staff_assignments sa JOIN administrators a ON a.id=sa.administrator_id WHERE sa.order_id=? ORDER BY sa.created_at DESC',[req.params.id]),
    centralAll(`SELECT h.*,previous.full_name AS previous_name,current.full_name AS new_name,actor.full_name AS actor_name
      FROM crm_staff_assignment_history h
      LEFT JOIN administrators previous ON previous.id=h.previous_administrator_id
      JOIN administrators current ON current.id=h.new_administrator_id
      LEFT JOIN administrators actor ON actor.id=h.actor_administrator_id
      WHERE h.order_id=? ORDER BY h.created_at DESC,h.id DESC`,[req.params.id]),
    centralAll(`SELECT h.*,a.full_name AS actor_name FROM crm_project_status_history h
      LEFT JOIN administrators a ON a.id=h.actor_administrator_id
      WHERE h.project_id=? ORDER BY h.created_at DESC,h.id DESC`,[project.id]),
    centralAll('SELECT id,version_number,title,status,original_filename,byte_size,submitted_at,accepted_at,rejected_at,rejection_reason FROM crm_project_deliveries WHERE project_id=? ORDER BY version_number DESC',[project.id])
  ]);
  const deliveriesWithHistory=await Promise.all(deliveries.map(async delivery=>({...delivery,history:await crmDeliveryHistory(delivery.id)})));
  res.json({
    project,
    milestones,tasks,assignments,assignmentHistory,history,deliveries:deliveriesWithHistory
  });
});
app.get('/api/recipient/crm/orders/:id/messages',requireSession('recipient'),async (req,res)=>{
  const order=await centralOne('SELECT id FROM crm_orders WHERE id=? AND recipient_id=?',[req.params.id,req.session.userId]);if(!order)return res.status(404).json({error:'Order not found'});
  const conversation=await centralOne('SELECT id FROM crm_conversations WHERE order_id=? AND recipient_id=?',[order.id,req.session.userId]);
  res.json({messages:conversation?await centralAll('SELECT * FROM crm_messages WHERE conversation_id=? ORDER BY created_at',[conversation.id]):[]});
});
app.post('/api/recipient/crm/orders/:id/messages',requireSession('recipient'),requireCsrf,async (req,res)=>{
  const order=await centralOne('SELECT id,order_number,assigned_staff_id FROM crm_orders WHERE id=? AND recipient_id=?',[req.params.id,req.session.userId]);if(!order)return res.status(404).json({error:'Order not found'});
  const body=String(req.body.body||req.body.message||'').trim();if(!body)return res.status(400).json({error:'Message is required'});
  const messageId=await centralTransaction(async transaction=>{
    let conversation=await transaction.one('SELECT id FROM crm_conversations WHERE order_id=? AND recipient_id=?',[order.id,req.session.userId]);
    if(!conversation){
      const id=await transaction.insert('INSERT INTO crm_conversations (order_id,recipient_id,subject) VALUES (?, ?, ?)',
        [order.id,req.session.userId,'Order communication']);
      conversation={id};
    }
    return transaction.insert("INSERT INTO crm_messages (conversation_id,sender_type,sender_id,body,is_read) VALUES (?, 'CUSTOMER', ?, ?, 0)",
      [conversation.id,req.session.userId,body]);
  });
  if(order.assigned_staff_id)await notifyUnifiedAdministrator(order.assigned_staff_id,'MESSAGES','Customer message',`A new message was added to order ${order.order_number||order.id}.`,`/admin`);
  res.status(201).json({ok:true,messageId});
});
app.post('/api/admin/crm/orders/:id/messages',requireSession('admin'),requirePermission('crm:manage'),requireCrmOrderScope(req=>req.params.id),requireCsrf,async (req,res)=>{
  const order=await centralOne('SELECT id,recipient_id,order_number FROM crm_orders WHERE id=?',[req.params.id]);if(!order)return res.status(404).json({error:'Order not found'});
  const body=String(req.body.body||req.body.message||'').trim();if(!body)return res.status(400).json({error:'Message is required'});
  const messageId=await centralTransaction(async transaction=>{
    let conversation=await transaction.one('SELECT id FROM crm_conversations WHERE order_id=? AND recipient_id=?',[order.id,order.recipient_id]);
    if(!conversation){
      const id=await transaction.insert('INSERT INTO crm_conversations (order_id,recipient_id,subject) VALUES (?, ?, ?)',
        [order.id,order.recipient_id,'Order communication']);
      conversation={id};
    }
    return transaction.insert("INSERT INTO crm_messages (conversation_id,sender_type,sender_id,body,is_read) VALUES (?, 'STAFF', ?, ?, 0)",
      [conversation.id,req.session.userId,body]);
  });
  await notifyUnifiedRecipient(order.recipient_id,'MESSAGES','Staff replied',`A staff member replied to order ${order.order_number||order.id}.`,`/orders/${order.id}`);
  res.status(201).json({ok:true,messageId});
});
app.post('/api/admin/crm/orders/:id/project',requireSession('admin'),requirePermission('crm:manage'),requireCrmOrderScope(req=>req.params.id),requireCsrf,async (req,res)=>{
  const outcome=await centralTransaction(async transaction=>{
    const order=await transaction.one(`SELECT * FROM crm_orders WHERE id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[req.params.id]);
    if(!order)return {missing:true};
    const existing=await transaction.one('SELECT id FROM crm_projects WHERE order_id=?',[order.id]);
    if(existing)return {existingProjectId:Number(existing.id)};
    if(postgresDatabaseMode)await transaction.one('SELECT pg_advisory_xact_lock(1464087622)');
    const count=Number((await transaction.one('SELECT COUNT(*) AS count FROM crm_projects')).count);
    const projectNumber=`IC-PRO-${new Date().getFullYear()}-${String(count+1).padStart(6,'0')}`;
    const projectId=await transaction.insert("INSERT INTO crm_projects (project_number,order_id,title,description,status,start_date,expected_delivery_date,progress_percent) VALUES (?, ?, ?, ?, 'PLANNED', ?, ?, 0)",
      [projectNumber,order.id,String(req.body.title||order.project_title).trim(),String(req.body.description||''),req.body.startDate||null,req.body.expectedDeliveryDate||order.expected_delivery_date||null]);
    await transaction.run("INSERT INTO crm_project_status_history (project_id,previous_status,new_status,actor_administrator_id,progress_percent,comment) VALUES (?, NULL, 'PLANNED', ?, 0, 'Project created')",
      [projectId,req.session.userId]);
    return {projectId:Number(projectId),projectNumber,orderId:Number(order.id)};
  });
  if(outcome.missing)return res.status(404).json({error:'Order not found'});
  if(outcome.existingProjectId)return res.status(409).json({error:'Project already exists',projectId:outcome.existingProjectId});
  await auditAsync(req.session.userId,'crm.project.create','CRM_PROJECT',outcome.projectId,req,{orderId:outcome.orderId});
  res.status(201).json({ok:true,projectId:outcome.projectId,projectNumber:outcome.projectNumber});
});
app.post('/api/admin/crm/projects/:id/milestones',requireSession('admin'),requirePermission('crm:manage'),requireCrmOrderScope(async req=>(await centralOne('SELECT order_id FROM crm_projects WHERE id=?',[req.params.id]))?.order_id),requireCsrf,async (req,res)=>{
  if(!await centralOne('SELECT id FROM crm_projects WHERE id=?',[req.params.id]))return res.status(404).json({error:'Project not found'});
  const title=String(req.body.title||'').trim();if(!title)return res.status(400).json({error:'Milestone title is required'});
  const sort=Number(req.body.sortOrder||0);
  const milestoneId=await centralInsertReturning("INSERT INTO crm_project_milestones (project_id,title,due_date,status,sort_order) VALUES (?, ?, ?, 'PENDING', ?)",
    [req.params.id,title,req.body.dueDate||null,sort]);
  res.status(201).json({ok:true,milestoneId:Number(milestoneId)});
});
app.put('/api/admin/crm/milestones/:id',requireSession('admin'),requirePermission('crm:manage'),requireCrmOrderScope(async req=>(await centralOne('SELECT p.order_id FROM crm_project_milestones m JOIN crm_projects p ON p.id=m.project_id WHERE m.id=?',[req.params.id]))?.order_id),requireCsrf,async (req,res)=>{
  const milestone=await centralOne('SELECT * FROM crm_project_milestones WHERE id=?',[req.params.id]);
  if(!milestone)return res.status(404).json({error:'Milestone not found'});
  const title=String(req.body.title||'').trim();
  const status=String(req.body.status||milestone.status).toUpperCase();
  const sortOrder=Number(req.body.sortOrder??milestone.sort_order);
  if(!title||!['PENDING','IN_PROGRESS','COMPLETED','CANCELLED'].includes(status)||!Number.isInteger(sortOrder)||sortOrder<0)return res.status(400).json({error:'Invalid milestone details'});
  await centralRun('UPDATE crm_project_milestones SET title=?,due_date=?,status=?,sort_order=? WHERE id=?',
    [title,req.body.dueDate||null,status,sortOrder,milestone.id]);
  res.json({ok:true,milestoneId:milestone.id});
});
app.post('/api/admin/crm/projects/:id/tasks',requireSession('admin'),requirePermission('crm:manage'),requireCrmOrderScope(async req=>(await centralOne('SELECT order_id FROM crm_projects WHERE id=?',[req.params.id]))?.order_id),requireCsrf,async (req,res)=>{
  const project=await centralOne('SELECT id FROM crm_projects WHERE id=?',[req.params.id]);
  if(!project)return res.status(404).json({error:'Project not found'});
  const title=String(req.body.title||'').trim();if(!title)return res.status(400).json({error:'Task title is required'});
  const milestoneId=req.body.milestoneId?Number(req.body.milestoneId):null;
  const assignedTo=req.body.assignedTo?Number(req.body.assignedTo):null;
  const sortOrder=Number(req.body.sortOrder||0);
  if(!Number.isInteger(sortOrder)||sortOrder<0)return res.status(400).json({error:'Task sequence must be a non-negative integer'});
  const outcome=await centralTransaction(async transaction=>{
    if(!await transaction.one(`SELECT id FROM crm_projects WHERE id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[project.id]))return {missingProject:true};
    if(milestoneId&&!await transaction.one('SELECT id FROM crm_project_milestones WHERE id=? AND project_id=?',[milestoneId,project.id]))return {invalidMilestone:true};
    if(assignedTo&&!await transaction.one('SELECT id FROM administrators WHERE id=? AND is_active=1',[assignedTo]))return {inactiveAdministrator:true};
    const taskId=await transaction.insert("INSERT INTO crm_project_tasks (project_id,milestone_id,title,description,assigned_to,due_date,status,sort_order) VALUES (?, ?, ?, ?, ?, ?, 'TODO', ?)",
      [project.id,milestoneId,title,String(req.body.description||''),assignedTo,req.body.dueDate||null,sortOrder]);
    return {taskId:Number(taskId)};
  });
  if(outcome.missingProject)return res.status(404).json({error:'Project not found'});
  if(outcome.invalidMilestone)return res.status(400).json({error:'Milestone does not belong to this project'});
  if(outcome.inactiveAdministrator)return res.status(400).json({error:'Assigned staff administrator is not active'});
  res.status(201).json({ok:true,taskId:outcome.taskId});
});
app.put('/api/admin/crm/tasks/:id',requireSession('admin'),requirePermission('crm:manage'),requireCrmOrderScope(async req=>(await centralOne('SELECT p.order_id FROM crm_project_tasks t JOIN crm_projects p ON p.id=t.project_id WHERE t.id=?',[req.params.id]))?.order_id),requireCsrf,async (req,res)=>{
  const task=await centralOne('SELECT * FROM crm_project_tasks WHERE id=?',[req.params.id]);
  if(!task)return res.status(404).json({error:'Task not found'});
  const title=String(req.body.title||'').trim();
  const status=String(req.body.status||task.status).toUpperCase();
  const sortOrder=Number(req.body.sortOrder??task.sort_order);
  const assignedTo=req.body.assignedTo===undefined?task.assigned_to:(req.body.assignedTo?Number(req.body.assignedTo):null);
  const milestoneId=req.body.milestoneId===undefined?task.milestone_id:(req.body.milestoneId?Number(req.body.milestoneId):null);
  if(!title||!['TODO','IN_PROGRESS','BLOCKED','DONE','CANCELLED'].includes(status)||!Number.isInteger(sortOrder)||sortOrder<0)return res.status(400).json({error:'Invalid task details'});
  const outcome=await centralTransaction(async transaction=>{
    const current=await transaction.one(`SELECT * FROM crm_project_tasks WHERE id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[task.id]);
    if(!current)return {missing:true};
    if(assignedTo&&!await transaction.one('SELECT id FROM administrators WHERE id=? AND is_active=1',[assignedTo]))return {inactiveAdministrator:true};
    if(milestoneId&&!await transaction.one('SELECT id FROM crm_project_milestones WHERE id=? AND project_id=?',[milestoneId,current.project_id]))return {invalidMilestone:true};
    await transaction.run('UPDATE crm_project_tasks SET milestone_id=?,title=?,description=?,assigned_to=?,due_date=?,status=?,completed_at=?,sort_order=? WHERE id=?',
      [milestoneId,title,String(req.body.description??current.description??''),assignedTo,req.body.dueDate??current.due_date,status,status==='DONE'?(current.completed_at||new Date().toISOString()):null,sortOrder,current.id]);
    return {taskId:Number(current.id)};
  });
  if(outcome.missing)return res.status(404).json({error:'Task not found'});
  if(outcome.inactiveAdministrator)return res.status(400).json({error:'Assigned staff administrator is not active'});
  if(outcome.invalidMilestone)return res.status(400).json({error:'Milestone does not belong to this project'});
  res.json({ok:true,taskId:outcome.taskId,status});
});
app.put('/api/admin/crm/projects/:id',requireSession('admin'),requirePermission('crm:manage'),requireCrmOrderScope(async req=>(await centralOne('SELECT order_id FROM crm_projects WHERE id=?',[req.params.id]))?.order_id),requireCsrf,async (req,res)=>{
  const project=await centralOne('SELECT * FROM crm_projects WHERE id=?',[req.params.id]);
  if(!project)return res.status(404).json({error:'Project not found'});
  const title=String(req.body.title||'').trim();
  if(!title)return res.status(400).json({error:'Project title is required'});
  const changed=await centralTransaction(async transaction=>{
    const current=await transaction.one(`SELECT id FROM crm_projects WHERE id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[project.id]);
    if(!current)return false;
    await transaction.run('UPDATE crm_projects SET title=?,description=?,start_date=?,expected_delivery_date=?,updated_at=? WHERE id=?',
      [title,String(req.body.description??project.description??''),req.body.startDate??project.start_date,req.body.expectedDeliveryDate??project.expected_delivery_date,new Date().toISOString(),project.id]);
    return true;
  });
  if(!changed)return res.status(404).json({error:'Project not found'});
  await auditAsync(req.session.userId,'crm.project.update','CRM_PROJECT',project.id,req,{title});
  res.json({ok:true,projectId:project.id});
});
app.post('/api/admin/crm/projects/:id/status',requireSession('admin'),requirePermission('crm:manage'),requireCrmOrderScope(async req=>(await centralOne('SELECT order_id FROM crm_projects WHERE id=?',[req.params.id]))?.order_id),requireCsrf,async (req,res)=>{
  const project=await centralOne('SELECT * FROM crm_projects WHERE id=?',[req.params.id]);
  if(!project)return res.status(404).json({error:'Project not found'});
  const status=String(req.body.status||'').toUpperCase();
  if(!['PLANNED','IN_PROGRESS','QUALITY_REVIEW','REVISION_REQUESTED','COMPLETED','DELIVERED','CLOSED','CANCELLED'].includes(status))return res.status(400).json({error:'Invalid project status'});
  const progress=Number(req.body.progressPercent);
  if(req.body.progressPercent!==undefined&&(!Number.isFinite(progress)||progress<0||progress>100))return res.status(400).json({error:'Progress must be between 0 and 100'});
  const progressPercent=req.body.progressPercent===undefined?project.progress_percent:progress;
  const result=await centralTransaction(async transaction=>{
    const current=await transaction.one(`SELECT status,progress_percent FROM crm_projects WHERE id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[project.id]);
    if(!current||current.status!==project.status)return {conflict:true};
    await transaction.run('UPDATE crm_projects SET status=?,progress_percent=?,updated_at=? WHERE id=?',
      [status,progressPercent,new Date().toISOString(),project.id]);
    await transaction.run("INSERT INTO crm_project_status_history (project_id,previous_status,new_status,actor_administrator_id,progress_percent,comment) VALUES (?, ?, ?, ?, ?, ?)",
      [project.id,current.status,status,req.session.userId,progressPercent,String(req.body.comment||'')]);
    return {ok:true};
  });
  if(result.conflict)return res.status(409).json({error:'Project status changed; reload and retry'});
  const order=await centralOne('SELECT recipient_id,order_number FROM crm_orders WHERE id=?',[project.order_id]);
  if(order)await notifyUnifiedRecipient(order.recipient_id,'PROJECTS','Project status updated',`${project.project_number} changed to ${status}.`,`/projects/${project.id}`);
  res.json({ok:true,status,progressPercent});
});
app.post('/api/admin/crm/projects/:id/deliveries',requireSession('admin'),requirePermission('crm:manage'),requireCrmOrderScope(async req=>(await centralOne('SELECT order_id FROM crm_projects WHERE id=?',[req.params.id]))?.order_id),requireCsrf,memoryUpload.single('delivery'),async (req,res)=>{
  const project=await centralOne('SELECT * FROM crm_projects WHERE id=?',[req.params.id]);
  if(!project)return res.status(404).json({error:'Project not found'});
  if(!req.file)return res.status(400).json({error:'Delivery file is required'});
  const serviceId=(await centralOne('SELECT service_id FROM crm_orders WHERE id=?',[project.order_id]))?.service_id;
  const incompleteQuality=Number((await centralOne(`
    SELECT COUNT(*) AS count FROM service_quality_checklists c
    LEFT JOIN service_quality_reviews r ON r.checklist_id=c.id AND r.project_id=?
    WHERE c.is_required=1 AND (c.service_id IS NULL OR c.service_id=?)
      AND COALESCE(r.status,'PENDING')!='PASS'
  `,[project.id,serviceId])).count);
  if(incompleteQuality)return res.status(409).json({error:'Complete all required QA checklist items before submitting a delivery'});
  const extension=path.extname(req.file.originalname).toLowerCase();
  const allowed={'.pdf':'application/pdf','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.zip':'application/zip','.doc':'application/msword','.docx':'application/vnd.openxmlformats-officedocument.wordprocessingml.document'};
  if(!allowed[extension]||req.file.mimetype!==allowed[extension]||req.file.size>25*1024*1024||!validCrmFileSignature(extension,req.file.buffer))return res.status(400).json({error:'Invalid, mismatched, or oversized delivery file'});
  const latest=await centralOne('SELECT * FROM crm_project_deliveries WHERE project_id=? ORDER BY version_number DESC LIMIT 1',[project.id]);
  if(latest&&latest.status!=='REVISION_REQUESTED')return res.status(409).json({error:'A new delivery is allowed only after the customer requests revisions'});
  if(!documentStorageProvider)return res.status(503).json({error:'Durable private delivery storage is not configured'});
  const count=latest?.version_number||0;
  const stored=await documentStorageProvider.put({category:'crm-deliveries',buffer:req.file.buffer,extension});
  const storageKey=stored.storageKey;
  try{
    const outcome=await centralTransaction(async transaction=>{
      await transaction.one(`SELECT id FROM crm_projects WHERE id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[project.id]);
      const currentLatest=await transaction.one('SELECT version_number,status FROM crm_project_deliveries WHERE project_id=? ORDER BY version_number DESC LIMIT 1',[project.id]);
      if(currentLatest&&currentLatest.status!=='REVISION_REQUESTED')return {conflict:true};
      const versionNumber=(currentLatest?.version_number||0)+1;
      const deliveryId=await transaction.insert(`
        INSERT INTO crm_project_deliveries (project_id,version_number,title,description,storage_key,original_filename,mime_type,byte_size,sha256_hash,submitted_by_administrator_id,status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SUBMITTED')
      `,[project.id,versionNumber,String(req.body.title||`Delivery ${versionNumber}`).trim(),String(req.body.description||''),storageKey,
        safeDownloadFilename(req.file.originalname),req.file.mimetype,req.file.size,crypto.createHash('sha256').update(req.file.buffer).digest('hex'),req.session.userId]);
      await transaction.run("INSERT INTO crm_project_delivery_history (delivery_id,previous_status,new_status,actor_administrator_id,comment) VALUES (?, NULL, 'SUBMITTED', ?, 'Delivery submitted')",
        [deliveryId,req.session.userId]);
      const order=await transaction.one('SELECT o.recipient_id,o.project_title FROM crm_orders o JOIN crm_projects p ON p.order_id=o.id WHERE p.id=?',[project.id]);
      const identity=order&&await transaction.one('SELECT id FROM unified_user_identities WHERE recipient_id=?',[order.recipient_id]);
      if(identity){
        const duplicate=await transaction.one(`SELECT id FROM unified_notifications
          WHERE identity_id=? AND category=? AND title=? AND message=? AND created_at>=? ORDER BY created_at DESC LIMIT 1`,
          [identity.id,'CRM','Project delivery ready',`A new delivery is ready for ${order.project_title}.`,new Date(Date.now()-10*60*1000).toISOString()]);
        if(!duplicate)await transaction.run('INSERT INTO unified_notifications (identity_id,category,title,message,relevant_url) VALUES (?, ?, ?, ?, ?)',
          [identity.id,'CRM','Project delivery ready',`A new delivery is ready for ${order.project_title}.`,'/account']);
      }
      await auditAsync(req.session.userId,'crm.delivery.submit','CRM_PROJECT_DELIVERY',deliveryId,req,{projectId:project.id,versionNumber},transaction);
      return {deliveryId,versionNumber};
    });
    if(outcome.conflict){
      await documentStorageProvider.remove({category:'crm-deliveries',storageKey});
      return res.status(409).json({error:'A new delivery is allowed only after the customer requests revisions'});
    }
    res.status(201).json({ok:true,deliveryId:outcome.deliveryId,versionNumber:outcome.versionNumber});
  }catch(error){
    try{await documentStorageProvider.remove({category:'crm-deliveries',storageKey});}
    catch(cleanupError){throw new AggregateError([error,cleanupError],'CRM delivery persistence and storage cleanup both failed');}
    throw error;
  }
});
app.get('/api/admin/crm/projects/:id/deliveries',requireSession('admin'),requirePermission('crm:manage'),requireCrmOrderScope(async req=>(await centralOne('SELECT order_id FROM crm_projects WHERE id=?',[req.params.id]))?.order_id),async (req,res)=>{
  const deliveries=await centralAll('SELECT id,project_id,version_number,title,status,original_filename,byte_size,submitted_at FROM crm_project_deliveries WHERE project_id=? ORDER BY version_number',[req.params.id]);
  res.json({deliveries:await Promise.all(deliveries.map(async delivery=>({...delivery,history:await crmDeliveryHistory(delivery.id)})))});
});
app.get('/api/admin/crm/deliveries/:id/file',requireSession('admin'),requirePermission('crm:manage'),requireCrmOrderScope(async req=>(await centralOne('SELECT p.order_id FROM crm_project_deliveries d JOIN crm_projects p ON p.id=d.project_id WHERE d.id=?',[req.params.id]))?.order_id),async (req,res)=>{
  const delivery=await centralOne('SELECT * FROM crm_project_deliveries WHERE id=?',[req.params.id]);if(!delivery)return res.status(404).json({error:'Delivery not found'});
  if(!/^[a-f0-9]{48}\.(?:pdf|png|jpe?g|zip|docx?)$/i.test(String(delivery.storage_key||'')))return res.status(404).json({error:'Delivery file not found'});
  if(!documentStorageProvider)return res.status(503).json({error:'Durable private delivery storage is not configured'});
  const content=await documentStorageProvider.get({category:'crm-deliveries',storageKey:delivery.storage_key});
  if(!content)return res.status(404).json({error:'Delivery file not found'});
  res.setHeader('Cache-Control','private, no-store');
  res.setHeader('Content-Type','application/octet-stream');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Content-Disposition',`attachment; filename="${safeDownloadFilename(delivery.original_filename)}"`);
  res.send(content);
});
app.get('/api/recipient/crm/projects/:id/deliveries',requireSession('recipient'),async (req,res)=>{
  const project=await centralOne(`
    SELECT p.* FROM crm_projects p JOIN crm_orders o ON o.id=p.order_id
    WHERE p.id=? AND o.recipient_id=?
  `,[req.params.id,req.session.userId]);
  if(!project)return res.status(404).json({error:'Project not found'});
  const deliveries=await centralAll('SELECT id,project_id,version_number,title,description,status,original_filename,byte_size,submitted_at,accepted_at,rejected_at,rejection_reason FROM crm_project_deliveries WHERE project_id=? ORDER BY version_number DESC',[project.id]);
  res.json({deliveries:await Promise.all(deliveries.map(async delivery=>({...delivery,history:await crmDeliveryHistory(delivery.id)})))});
});
app.post('/api/recipient/crm/deliveries/:id/decision',requireSession('recipient'),requireCsrf,async (req,res)=>{
  const delivery=await centralOne(`
    SELECT d.*,p.id AS project_id,p.status AS project_status,p.progress_percent,o.recipient_id,o.assigned_staff_id,o.project_title FROM crm_project_deliveries d
    JOIN crm_projects p ON p.id=d.project_id JOIN crm_orders o ON o.id=p.order_id
    WHERE d.id=? AND o.recipient_id=?
  `,[req.params.id,req.session.userId]);
  if(!delivery)return res.status(404).json({error:'Delivery not found'});
  if(delivery.status!=='SUBMITTED')return res.status(409).json({error:'Delivery has already been decided'});
  const decision=String(req.body.decision||'').toUpperCase();
  if(!['ACCEPTED','REVISION_REQUESTED','REJECTED'].includes(decision))return res.status(400).json({error:'Invalid delivery decision'});
  if(['REVISION_REQUESTED','REJECTED'].includes(decision)&&!String(req.body.reason||'').trim())return res.status(400).json({error:'Reason is required'});
  const now=new Date().toISOString();
  const staffIdentity=delivery.assigned_staff_id
    ? await ensurePasswordResetIdentity('admin',delivery.assigned_staff_id)
    : null;
  const outcome=await centralTransaction(async transaction=>{
    const current=await transaction.one(`SELECT status FROM crm_project_deliveries WHERE id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[delivery.id]);
    if(!current||current.status!=='SUBMITTED')return false;
    const changed=await transaction.run("UPDATE crm_project_deliveries SET status=?,accepted_at=?,rejected_at=?,rejection_reason=? WHERE id=? AND status='SUBMITTED'",
      [decision,decision==='ACCEPTED'?now:null,['REJECTED','REVISION_REQUESTED'].includes(decision)?now:null,String(req.body.reason||''),delivery.id]);
    if(changed.changes!==1)return false;
    await transaction.run("INSERT INTO crm_project_delivery_history (delivery_id,previous_status,new_status,actor_recipient_id,comment) VALUES (?, 'SUBMITTED', ?, ?, ?)",
      [delivery.id,decision,req.session.userId,String(req.body.reason||'')]);
    if(staffIdentity){
      await transaction.run('INSERT INTO unified_notifications (identity_id,category,title,message,relevant_url) VALUES (?, ?, ?, ?, ?)',
        [staffIdentity.id,'CRM',`Customer ${decision.toLowerCase()}`,`${delivery.project_title}: ${String(req.body.reason||'Customer reviewed the delivery')}`,'/admin']);
    }
    if(decision==='ACCEPTED'){
      await transaction.run("UPDATE crm_projects SET status='COMPLETED',progress_percent=100,updated_at=? WHERE id=?",[now,delivery.project_id]);
      await transaction.run("INSERT INTO crm_project_status_history (project_id,previous_status,new_status,progress_percent,comment) VALUES (?, ?, 'COMPLETED', 100, 'Customer accepted final delivery')",
        [delivery.project_id,delivery.project_status||'IN_PROGRESS']);
      await transaction.run("UPDATE crm_orders SET status='COMPLETED',updated_at=? WHERE id=(SELECT order_id FROM crm_projects WHERE id=?)",[now,delivery.project_id]);
    }else if(decision==='REVISION_REQUESTED'){
      await transaction.run("UPDATE crm_projects SET status='REVISION_REQUESTED',updated_at=? WHERE id=?",[now,delivery.project_id]);
      await transaction.run("INSERT INTO crm_project_status_history (project_id,previous_status,new_status,progress_percent,comment) VALUES (?, ?, 'REVISION_REQUESTED', ?, ?)",
        [delivery.project_id,delivery.project_status||'IN_PROGRESS',delivery.progress_percent,String(req.body.reason||'Customer requested revisions')]);
    }
    await auditAsync(null,'crm.delivery.decision','CRM_PROJECT_DELIVERY',delivery.id,req,
      {decision,recipientId:req.session.userId,reason:String(req.body.reason||'')},transaction);
    return true;
  });
  if(!outcome)return res.status(409).json({error:'Delivery has already been decided'});
  res.json({ok:true,status:decision});
});
app.get('/api/recipient/crm/deliveries/:id/file',requireSession('recipient'),async (req,res)=>{
  const delivery=await centralOne(`
    SELECT d.* FROM crm_project_deliveries d JOIN crm_projects p ON p.id=d.project_id
    JOIN crm_orders o ON o.id=p.order_id WHERE d.id=? AND o.recipient_id=? AND d.status!='REJECTED'
  `,[req.params.id,req.session.userId]);
  if(!delivery)return res.status(404).json({error:'Delivery not found'});
  if(!/^[a-f0-9]{48}\.(?:pdf|png|jpe?g|zip|docx?)$/i.test(String(delivery.storage_key||'')))return res.status(404).json({error:'Delivery file not found'});
  if(!documentStorageProvider)return res.status(503).json({error:'Durable private delivery storage is not configured'});
  const content=await documentStorageProvider.get({category:'crm-deliveries',storageKey:delivery.storage_key});
  if(!content)return res.status(404).json({error:'Delivery file not found'});
  res.setHeader('Cache-Control','private, no-store');
  res.setHeader('Content-Type','application/octet-stream');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Content-Disposition',`attachment; filename="${safeDownloadFilename(delivery.original_filename)}"`);
  res.send(content);
});
app.post('/api/admin/crm/orders/:id/notes',requireSession('admin'),requirePermission('crm:manage'),requireCrmOrderScope(req=>req.params.id),requireCsrf,async (req,res)=>{
  const order=await centralOne('SELECT id,recipient_id FROM crm_orders WHERE id=?',[req.params.id]);
  if(!order)return res.status(404).json({error:'Order not found'});
  const note=String(req.body.note||'').trim();
  if(!note)return res.status(400).json({error:'Internal note is required'});
  const noteId=await centralInsertReturning('INSERT INTO crm_notes (recipient_id,note,created_by) VALUES (?, ?, ?)',
    [order.recipient_id,note,req.session.userId]);
  res.status(201).json({ok:true,noteId:Number(noteId)});
});
app.get('/api/admin/crm/orders/:id/notes',requireSession('admin'),requirePermission('crm:manage'),requireCrmOrderScope(req=>req.params.id),async (req,res)=>{
  const order=await centralOne('SELECT id,recipient_id FROM crm_orders WHERE id=?',[req.params.id]);
  if(!order)return res.status(404).json({error:'Order not found'});
  res.json({notes:await centralAll(`
    SELECT n.*,a.full_name AS author_name FROM crm_notes n JOIN administrators a ON a.id=n.created_by
    WHERE n.recipient_id=? ORDER BY n.created_at DESC
  `,[order.recipient_id])});
});
app.post('/api/admin/crm/tasks/:id/status',requireSession('admin'),requirePermission('crm:manage'),requireCrmOrderScope(async req=>(await centralOne('SELECT p.order_id FROM crm_project_tasks t JOIN crm_projects p ON p.id=t.project_id WHERE t.id=?',[req.params.id]))?.order_id),requireCsrf,async (req,res)=>{
  const status=String(req.body.status||'').toUpperCase();if(!['TODO','IN_PROGRESS','BLOCKED','DONE','CANCELLED'].includes(status))return res.status(400).json({error:'Invalid task status'});
  const outcome=await centralTransaction(async transaction=>{
    const task=await transaction.one(`SELECT id FROM crm_project_tasks WHERE id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[req.params.id]);
    if(!task)return {missing:true};
    await transaction.run("UPDATE crm_project_tasks SET status=?,completed_at=? WHERE id=?",
      [status,status==='DONE'?new Date().toISOString():null,task.id]);
    return {updated:true};
  });
  if(outcome.missing)return res.status(404).json({error:'Task not found'});
  res.json({ok:true,status});
});
app.get('/api/admin/crm/messages',requireSession('admin'),requirePermission('crm:manage'),async (req,res)=>{
  const all=await canManageAllCrm(req);
  res.json({conversations:await centralAll(`
    SELECT c.*,r.full_name,r.recipient_id,
      (SELECT COUNT(*) FROM crm_messages m WHERE m.conversation_id=c.id) AS message_count
    FROM crm_conversations c JOIN recipients r ON r.id=c.recipient_id
    WHERE (?=1 OR EXISTS (
      SELECT 1 FROM crm_orders o WHERE o.id=c.order_id AND (
        o.assigned_staff_id=? OR
        EXISTS (SELECT 1 FROM crm_staff_assignments sa WHERE sa.order_id=o.id AND sa.administrator_id=? AND sa.work_status='ASSIGNED') OR
        EXISTS (SELECT 1 FROM crm_projects p JOIN crm_project_tasks t ON t.project_id=p.id WHERE p.order_id=o.id AND t.assigned_to=?)
      )
    ))
    ORDER BY c.created_at DESC LIMIT 1000
  `,[all?1:0,req.session.userId,req.session.userId,req.session.userId])});
});
app.get('/api/admin/crm/reports',requireSession('admin'),requirePermission('crm:manage'),async (req,res)=>{
  const from=String(req.query.from||'');
  const to=String(req.query.to||'');
  const validDate=value=>{
    if(!value)return true;
    if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
    const parsed=new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(parsed.getTime())&&parsed.toISOString().slice(0,10)===value;
  };
  if(!validDate(from)||!validDate(to)||(from&&to&&from>to))return res.status(400).json({error:'Date range must use valid YYYY-MM-DD values with the start on or before the end'});
  const start=from||'0001-01-01';
  const end=to||'9999-12-31';
  const all=await canManageAllCrm(req);
  const recipientDate=postgresDatabaseMode?'CAST(created_at AS DATE)':'date(created_at)';
  const orderDate=postgresDatabaseMode?'CAST(o.created_at AS DATE)':'date(o.created_at)';
  const quotationDate=postgresDatabaseMode?'CAST(q.created_at AS DATE)':'date(q.created_at)';
  const assignmentDate=postgresDatabaseMode?'CAST(sa.created_at AS DATE)':'date(sa.created_at)';
  const [registrationRows,statusRows,serviceRows,quotationRows,workloadRows]=await Promise.all([
    centralAll(`SELECT ${recipientDate} AS date,COUNT(*) AS count FROM recipients
      WHERE ${recipientDate} BETWEEN ? AND ? GROUP BY ${recipientDate} ORDER BY date`,[start,end]),
    centralAll(`SELECT status,COUNT(*) AS count FROM crm_orders o WHERE ${orderDate} BETWEEN ? AND ?
      AND (?=1 OR o.assigned_staff_id=? OR EXISTS (SELECT 1 FROM crm_staff_assignments sa WHERE sa.order_id=o.id AND sa.administrator_id=? AND sa.work_status='ASSIGNED')
      OR EXISTS (SELECT 1 FROM crm_projects p JOIN crm_project_tasks t ON t.project_id=p.id WHERE p.order_id=o.id AND t.assigned_to=?))
      GROUP BY status ORDER BY count DESC,status`,[start,end,all?1:0,req.session.userId,req.session.userId,req.session.userId]),
    centralAll(`
    SELECT COALESCE(s.name,'Unspecified') AS name,COUNT(*) AS count
    FROM crm_orders o LEFT JOIN crm_services s ON s.id=o.service_id
    WHERE ${orderDate} BETWEEN ? AND ? AND (?=1 OR o.assigned_staff_id=? OR EXISTS (SELECT 1 FROM crm_staff_assignments sa WHERE sa.order_id=o.id AND sa.administrator_id=? AND sa.work_status='ASSIGNED')
      OR EXISTS (SELECT 1 FROM crm_projects p JOIN crm_project_tasks t ON t.project_id=p.id WHERE p.order_id=o.id AND t.assigned_to=?))
    GROUP BY s.name ORDER BY count DESC,name`,[start,end,all?1:0,req.session.userId,req.session.userId,req.session.userId]),
    centralAll(`
    SELECT q.status,COUNT(*) AS count,COALESCE(SUM(q.total_minor),0) AS total_minor
    FROM crm_quotations q JOIN crm_orders o ON o.id=q.order_id
    WHERE ${quotationDate} BETWEEN ? AND ? AND (?=1 OR o.assigned_staff_id=? OR EXISTS (SELECT 1 FROM crm_staff_assignments sa WHERE sa.order_id=o.id AND sa.administrator_id=? AND sa.work_status='ASSIGNED')
      OR EXISTS (SELECT 1 FROM crm_projects p JOIN crm_project_tasks t ON t.project_id=p.id WHERE p.order_id=o.id AND t.assigned_to=?))
    GROUP BY q.status ORDER BY q.status`,[start,end,all?1:0,req.session.userId,req.session.userId,req.session.userId]),
    centralAll(`
    SELECT a.id AS administrator_id,a.full_name,COUNT(DISTINCT sa.order_id) AS assigned_orders,
      SUM(CASE WHEN t.status NOT IN ('DONE','CANCELLED') THEN 1 ELSE 0 END) AS open_tasks
    FROM crm_staff_assignments sa JOIN administrators a ON a.id=sa.administrator_id
    LEFT JOIN crm_projects p ON p.order_id=sa.order_id
    LEFT JOIN crm_project_tasks t ON t.project_id=p.id
    WHERE ${assignmentDate} BETWEEN ? AND ? AND sa.work_status='ASSIGNED' AND (?=1 OR sa.administrator_id=?)
    GROUP BY a.id,a.full_name ORDER BY assigned_orders DESC,a.full_name`,[start,end,all?1:0,req.session.userId])
  ]);
  const registrations=registrationRows.map(row=>({date:String(row.date).slice(0,10),count:Number(row.count)}));
  const ordersByStatus=statusRows.map(row=>({...row,count:Number(row.count)}));
  const ordersByService=serviceRows.map(row=>({...row,count:Number(row.count)}));
  const quotations=quotationRows.map(row=>({...row,count:Number(row.count),total_minor:Number(row.total_minor)}));
  const staffWorkload=workloadRows.map(row=>({...row,assigned_orders:Number(row.assigned_orders),open_tasks:Number(row.open_tasks||0)}));
  res.json({dateRange:{from:from||null,to:to||null},registrations,ordersByStatus,ordersByService,quotations,staffWorkload});
});
app.get('/api/admin/crm/reports.csv',requireSession('admin'),requirePermission('crm:manage'),async (req,res)=>{
  const report=String(req.query.report||'orders');
  if(!['orders','projects','quotations','workload'].includes(report))return res.status(400).json({error:'Unknown CRM report'});
  const from=String(req.query.from||''),to=String(req.query.to||'');
  const validDate=value=>{
    if(!value)return true;
    if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
    const parsed=new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(parsed.getTime())&&parsed.toISOString().slice(0,10)===value;
  };
  if(!validDate(from)||!validDate(to)||(from&&to&&from>to))return res.status(400).json({error:'Date range must use valid YYYY-MM-DD values with the start on or before the end'});
  const start=from||'0001-01-01',end=to||'9999-12-31';
  const all=await canManageAllCrm(req);
  const orderDate=postgresDatabaseMode?'CAST(o.created_at AS DATE)':'date(o.created_at)';
  const projectDate=postgresDatabaseMode?'CAST(p.created_at AS DATE)':'date(p.created_at)';
  const quotationDate=postgresDatabaseMode?'CAST(q.created_at AS DATE)':'date(q.created_at)';
  const assignmentDate=postgresDatabaseMode?'CAST(sa.created_at AS DATE)':'date(sa.created_at)';
  const scope="(?=1 OR o.assigned_staff_id=? OR EXISTS (SELECT 1 FROM crm_staff_assignments sa WHERE sa.order_id=o.id AND sa.administrator_id=? AND sa.work_status='ASSIGNED') OR EXISTS (SELECT 1 FROM crm_projects p JOIN crm_project_tasks t ON t.project_id=p.id WHERE p.order_id=o.id AND t.assigned_to=?))";
  const queries={
    orders:{
      header:['order_number','customer','service','title','status','assigned_staff','created_at'],
      sql:`SELECT o.order_number,r.full_name AS customer,COALESCE(s.name,'') AS service,o.project_title AS title,o.status,COALESCE(a.full_name,'') AS assigned_staff,o.created_at
        FROM crm_orders o JOIN recipients r ON r.id=o.recipient_id LEFT JOIN crm_services s ON s.id=o.service_id
        LEFT JOIN administrators a ON a.id=o.assigned_staff_id WHERE ${orderDate} BETWEEN ? AND ? AND ${scope} ORDER BY o.created_at DESC`,
      params:[start,end,all?1:0,req.session.userId,req.session.userId,req.session.userId]
    },
    projects:{
      header:['project_number','order_number','customer','title','status','progress_percent','created_at'],
      sql:`SELECT p.project_number,o.order_number,r.full_name AS customer,p.title,p.status,p.progress_percent,p.created_at
        FROM crm_projects p JOIN crm_orders o ON o.id=p.order_id JOIN recipients r ON r.id=o.recipient_id
        WHERE ${projectDate} BETWEEN ? AND ? AND (?=1 OR o.assigned_staff_id=? OR
          EXISTS (SELECT 1 FROM crm_staff_assignments sa WHERE sa.order_id=o.id AND sa.administrator_id=? AND sa.work_status='ASSIGNED') OR
          EXISTS (SELECT 1 FROM crm_project_tasks t WHERE t.project_id=p.id AND t.assigned_to=?)) ORDER BY p.created_at DESC`,
      params:[start,end,all?1:0,req.session.userId,req.session.userId,req.session.userId]
    },
    quotations:{
      header:['quotation_number','order_number','customer','status','subtotal_minor','discount_minor','tax_minor','total_minor','created_at'],
      sql:`SELECT q.quotation_number,o.order_number,r.full_name AS customer,q.status,q.subtotal_minor,q.discount_minor,q.tax_minor,q.total_minor,q.created_at
        FROM crm_quotations q JOIN crm_orders o ON o.id=q.order_id JOIN recipients r ON r.id=o.recipient_id
        WHERE ${quotationDate} BETWEEN ? AND ? AND ${scope} ORDER BY q.created_at DESC`,
      params:[start,end,all?1:0,req.session.userId,req.session.userId,req.session.userId]
    },
    workload:{
      header:['administrator_id','staff','assigned_orders','open_tasks'],
      sql:`SELECT a.id AS administrator_id,a.full_name AS staff,COUNT(DISTINCT sa.order_id) AS assigned_orders,
        SUM(CASE WHEN t.status NOT IN ('DONE','CANCELLED') THEN 1 ELSE 0 END) AS open_tasks
        FROM crm_staff_assignments sa JOIN administrators a ON a.id=sa.administrator_id
        LEFT JOIN crm_projects p ON p.order_id=sa.order_id LEFT JOIN crm_project_tasks t ON t.project_id=p.id
        WHERE ${assignmentDate} BETWEEN ? AND ? AND sa.work_status='ASSIGNED' AND (?=1 OR sa.administrator_id=?)
        GROUP BY a.id,a.full_name ORDER BY assigned_orders DESC,a.full_name`,
      params:[start,end,all?1:0,req.session.userId]
    }
  };
  const escapeCell=value=>`"${String(value??'').replace(/"/g,'""')}"`;
  const reportData=queries[report];
  const rows=await centralAll(reportData.sql,reportData.params);
  const csv=[reportData.header,...rows.map(row=>reportData.header.map(column=>row[column]))]
    .map(row=>row.map(escapeCell).join(',')).join('\r\n');
  res.type('text/csv').set('Content-Disposition',`attachment; filename="crm-${report}.csv"`).send(csv);
});
app.get('/api/recipient/crm/dashboard',requireSession('recipient'),async (req,res)=>{
  const [customer,orders,activeProjectsRow,outstandingPaymentsRow,identity]=await Promise.all([
    centralOne('SELECT r.*,p.username,p.account_status FROM recipients r LEFT JOIN crm_customer_profiles p ON p.recipient_id=r.id WHERE r.id=?',[req.session.userId]),
    centralAll('SELECT * FROM crm_orders WHERE recipient_id=? ORDER BY created_at DESC',[req.session.userId]),
    centralOne(`
    SELECT COUNT(*) AS count FROM crm_projects p JOIN crm_orders o ON o.id=p.order_id
    WHERE o.recipient_id=? AND p.status NOT IN ('COMPLETED','CANCELLED','CLOSED')
  `,[req.session.userId]),
    centralOne(`
    SELECT COALESCE(SUM(outstanding_minor),0) AS total FROM finance_invoices
    WHERE recipient_id=? AND status NOT IN ('PAID','CANCELLED','VOID')
  `,[req.session.userId]),
    centralOne('SELECT * FROM unified_user_identities WHERE recipient_id=?',[req.session.userId])
  ]);
  const notifications=identity?await centralAll(`
    SELECT id,category,title,message,relevant_url,is_read,created_at FROM unified_notifications
    WHERE identity_id=? ORDER BY created_at DESC LIMIT 20
  `,[identity.id]):[];
  const activeProjects=Number(activeProjectsRow?.count||0);
  const outstandingPaymentsMinor=Number(outstandingPaymentsRow?.total||0);
  res.json({customer,statistics:{
    totalOrders:orders.length,
    pendingOrders:orders.filter(o=>!['COMPLETED','DELIVERED','CLOSED','CANCELLED','REJECTED'].includes(o.status)).length,
    activeProjects,completedOrders:orders.filter(o=>['COMPLETED','DELIVERED','CLOSED'].includes(o.status)).length,
    cancelledOrders:orders.filter(o=>['CANCELLED','REJECTED'].includes(o.status)).length,
    outstandingPaymentsMinor
  },recentOrders:orders.slice(0,10),notifications});
});
app.post('/api/recipient/crm/orders',requireSession('recipient'),requireCsrf,memoryUpload.array('files',5),async (req,res)=>{
  const title=String(req.body.projectTitle||'').trim();if(!title)return res.status(400).json({error:'Project title is required'});
  const duplicate=await centralOne("SELECT id FROM crm_orders WHERE recipient_id=? AND project_title=? AND status NOT IN ('CANCELLED','REJECTED','COMPLETED','CLOSED')",[req.session.userId,title]);
  if(duplicate)return res.status(409).json({error:'An active order with this project title already exists',orderId:duplicate.id});
  const files=req.files||[];
  for(const file of files){
    const extension=path.extname(file.originalname).toLowerCase();
    const allowed={'.pdf':'application/pdf','.doc':'application/msword','.docx':'application/vnd.openxmlformats-officedocument.wordprocessingml.document','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.zip':'application/zip'};
    if(!allowed[extension]||file.mimetype!==allowed[extension]||file.size>10*1024*1024)return res.status(400).json({error:'Invalid or oversized order attachment'});
    const signature=extension==='.pdf'?file.buffer.subarray(0,5).toString()==='%PDF-':
      extension==='.png'?file.buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):
      ['.jpg','.jpeg'].includes(extension)?file.buffer.subarray(0,3).equals(Buffer.from([255,216,255])):
      extension==='.doc'?file.buffer.subarray(0,8).equals(Buffer.from([0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1])):
      ['.docx','.zip'].includes(extension)?file.buffer.subarray(0,2).equals(Buffer.from([0x50,0x4b])):null;
    if(signature===false)return res.status(400).json({error:'Order attachment signature is invalid'});
  }
  if(files.length&&!documentStorageProvider)return res.status(503).json({error:'Durable private CRM storage is not configured'});
  const storedKeys=[];
  let created;
  try{
    created=await centralTransaction(async transaction=>{
      if(postgresDatabaseMode){
        await transaction.one('SELECT id FROM recipients WHERE id=? FOR UPDATE',[req.session.userId]);
        await transaction.one('SELECT pg_advisory_xact_lock(1464087621)');
      }
      const currentDuplicate=await transaction.one("SELECT id FROM crm_orders WHERE recipient_id=? AND project_title=? AND status NOT IN ('CANCELLED','REJECTED','COMPLETED','CLOSED')",
        [req.session.userId,title]);
      if(currentDuplicate)return {duplicate:currentDuplicate};
      const count=Number((await transaction.one('SELECT COUNT(*) AS count FROM crm_orders')).count);
      const orderNumber=`IC-ORD-${new Date().getFullYear()}-${String(count+1).padStart(6,'0')}`;
      const orderId=await transaction.insert(`
        INSERT INTO crm_orders (order_number,recipient_id,category_id,service_id,project_title,project_description,customer_requirements,reference_links,preferred_style,expected_delivery_date,budget_minor,priority,additional_notes,status)
        VALUES (?, ?, ?, ?, ?, ?, ?, '', '', NULL, ?, 'NORMAL', '', 'SUBMITTED')
      `,[orderNumber,req.session.userId,req.body.categoryId?Number(req.body.categoryId):null,req.body.serviceId?Number(req.body.serviceId):null,title,
        String(req.body.projectDescription||''),String(req.body.customerRequirements||''),Number(req.body.budgetMinor||0)]);
      await transaction.run("INSERT INTO crm_order_status_history (order_id,previous_status,new_status,reason,customer_message) VALUES (?, NULL, 'SUBMITTED', 'Order submitted', 'Customer submitted order')",
        [orderId]);
      for(const file of files){
        const extension=path.extname(file.originalname).toLowerCase();
        const stored=await documentStorageProvider.put({category:'crm-uploads',buffer:file.buffer,extension});
        storedKeys.push(stored.storageKey);
        await transaction.run(`
          INSERT INTO crm_customer_documents (recipient_id,order_id,original_filename,storage_key,mime_type,byte_size,sha256_hash,uploaded_by_type,uploaded_by_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'CUSTOMER', ?)
        `,[req.session.userId,orderId,path.basename(file.originalname),stored.storageKey,file.mimetype,file.size,
          crypto.createHash('sha256').update(file.buffer).digest('hex'),req.session.userId]);
      }
      return {orderId:Number(orderId),orderNumber};
    });
  }catch(error){
    const cleanupResults=await Promise.allSettled(storedKeys.map(storageKey=>documentStorageProvider.remove({category:'crm-uploads',storageKey})));
    const cleanupErrors=cleanupResults.filter(result=>result.status==='rejected').map(result=>result.reason);
    if(cleanupErrors.length)throw new AggregateError([error,...cleanupErrors],'CRM order creation and private-file cleanup failed');
    throw error;
  }
  if(created.duplicate)return res.status(409).json({error:'An active order with this project title already exists',orderId:created.duplicate.id});
  res.status(201).json({ok:true,orderId:created.orderId,orderNumber:created.orderNumber,status:'SUBMITTED'});
});
app.get('/api/recipient/crm/orders',requireSession('recipient'),async (req,res)=>{
  res.json({orders:await centralAll('SELECT * FROM crm_orders WHERE recipient_id=? ORDER BY created_at DESC',[req.session.userId])});
});
app.get('/api/recipient/crm/orders/:id',requireSession('recipient'),async (req,res)=>{
  const order=await centralOne('SELECT * FROM crm_orders WHERE id=? AND recipient_id=?',[req.params.id,req.session.userId]);if(!order)return res.status(404).json({error:'Order not found'});
  const [project,history,quotations,documents]=await Promise.all([
    centralOne('SELECT * FROM crm_projects WHERE order_id=?',[order.id]),
    centralAll('SELECT * FROM crm_order_status_history WHERE order_id=? ORDER BY created_at DESC',[order.id]),
    centralAll('SELECT * FROM crm_quotations WHERE order_id=? ORDER BY created_at DESC',[order.id]),
    centralAll('SELECT id,original_filename,mime_type,byte_size,created_at FROM crm_customer_documents WHERE order_id=? AND recipient_id=?',[order.id,req.session.userId])
  ]);
  const quotationsWithItems=await Promise.all(quotations.map(async quotation=>({
    ...quotation,items:await centralAll('SELECT * FROM crm_quotation_items WHERE quotation_id=? ORDER BY id',[quotation.id])
  })));
  let projectDetails=null;
  if(project){
    const [milestones,tasks]=await Promise.all([
      centralAll('SELECT * FROM crm_project_milestones WHERE project_id=? ORDER BY sort_order',[project.id]),
      centralAll('SELECT * FROM crm_project_tasks WHERE project_id=? ORDER BY sort_order',[project.id])
    ]);
    projectDetails={...project,milestones,tasks};
  }
  res.json({order,history,quotations:quotationsWithItems,documents,project:projectDetails});
});
app.get('/api/recipient/crm/orders/:orderId/documents/:documentId',requireSession('recipient'),async (req,res)=>{
  const document=await centralOne('SELECT d.* FROM crm_customer_documents d JOIN crm_orders o ON o.id=d.order_id WHERE d.id=? AND d.order_id=? AND d.recipient_id=? AND o.recipient_id=?',
    [req.params.documentId,req.params.orderId,req.session.userId,req.session.userId]);
  if(!document)return res.status(404).json({error:'Document not found'});
  const content=await readCrmPrivateFile(document.storage_key);
  if(!content)return res.status(404).json({error:'Document file not found'});
  res.setHeader('Cache-Control','private, no-store');
  res.setHeader('Content-Type','application/octet-stream');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Content-Disposition',`attachment; filename="${safeDownloadFilename(document.original_filename)}"`);
  res.send(content);
});
app.delete('/api/recipient/crm/orders/:orderId/documents/:documentId',requireSession('recipient'),requireCsrf,async (req,res)=>{
  const outcome=await centralTransaction(async transaction=>{
    const order=await transaction.one(`SELECT id,status FROM crm_orders WHERE id=? AND recipient_id=?${postgresDatabaseMode?' FOR UPDATE':''}`,
      [req.params.orderId,req.session.userId]);
    if(!order)return {status:404};
    const document=await transaction.one('SELECT * FROM crm_customer_documents WHERE id=? AND order_id=? AND recipient_id=?',
      [req.params.documentId,order.id,req.session.userId]);
    if(!document)return {status:404};
    if(!['SUBMITTED','DRAFT'].includes(order.status))return {status:409};
    await transaction.run('DELETE FROM crm_customer_documents WHERE id=?',[document.id]);
    return {storageKey:document.storage_key};
  });
  if(outcome.status===404)return res.status(404).json({error:'Document not found'});
  if(outcome.status===409)return res.status(409).json({error:'Attachments cannot be deleted after order processing'});
  await removeCrmPrivateFile(outcome.storageKey);
  res.json({ok:true,deleted:true});
});
app.post('/api/recipient/crm/orders/:orderId/cancel',requireSession('recipient'),requireCsrf,async (req,res)=>{
  const outcome=await centralTransaction(async transaction=>{
    const order=await transaction.one(`SELECT * FROM crm_orders WHERE id=? AND recipient_id=?${postgresDatabaseMode?' FOR UPDATE':''}`,
      [req.params.orderId,req.session.userId]);
    if(!order)return {status:404};
    if(!['DRAFT','SUBMITTED','QUOTED'].includes(order.status))return {status:409};
    const changed=await transaction.run("UPDATE crm_orders SET status='CANCELLED',updated_at=? WHERE id=? AND status=?",
      [new Date().toISOString(),order.id,order.status]);
    if(changed.changes!==1)return {status:409};
    await transaction.run("INSERT INTO crm_order_status_history (order_id,previous_status,new_status,reason,customer_message) VALUES (?, ?, 'CANCELLED', ?, 'Customer cancelled order')",
      [order.id,order.status,String(req.body.reason||'Cancelled by customer')]);
    return {status:'CANCELLED'};
  });
  if(outcome.status===404)return res.status(404).json({error:'Order not found'});
  if(outcome.status===409)return res.status(409).json({error:'Order cannot be cancelled from its current status'});
  res.json({ok:true,status:outcome.status});
});
app.get('/api/admin/crm/orders/:orderId/documents/:documentId',requireSession('admin'),requirePermission('crm:manage'),requireCrmOrderScope(req=>req.params.orderId),async (req,res)=>{
  const document=await centralOne('SELECT d.* FROM crm_customer_documents d JOIN crm_orders o ON o.id=d.order_id WHERE d.id=? AND d.order_id=?',
    [req.params.documentId,req.params.orderId]);
  if(!document)return res.status(404).json({error:'Document not found'});
  const content=await readCrmPrivateFile(document.storage_key);
  if(!content)return res.status(404).json({error:'Document file not found'});
  res.setHeader('Cache-Control','private, no-store');
  res.setHeader('Content-Type','application/octet-stream');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Content-Disposition',`attachment; filename="${safeDownloadFilename(document.original_filename)}"`);
  res.send(content);
});
app.get('/api/admin/crm/quotations',requireSession('admin'),requirePermission('crm:manage'),async (req,res)=>{
  const all=await canManageAllCrm(req);
  res.json({quotations:await centralAll(`
    SELECT q.*,o.order_number,o.project_title,r.full_name AS customer_name,r.full_name
    FROM crm_quotations q JOIN crm_orders o ON o.id=q.order_id JOIN recipients r ON r.id=o.recipient_id
    WHERE (?=1 OR o.assigned_staff_id=? OR EXISTS (SELECT 1 FROM crm_staff_assignments sa WHERE sa.order_id=o.id AND sa.administrator_id=? AND sa.work_status='ASSIGNED') OR EXISTS (SELECT 1 FROM crm_projects p JOIN crm_project_tasks t ON t.project_id=p.id WHERE p.order_id=o.id AND t.assigned_to=?))
    ORDER BY q.created_at DESC
  `,[all?1:0,req.session.userId,req.session.userId,req.session.userId])});
});
app.post('/api/admin/crm/quotations',requireSession('admin'),requirePermission('crm:manage'),requireCrmOrderScope(req=>req.body.orderId),requireCsrf,async (req,res)=>{
  const orderId=Number(req.body.orderId);
  const order=await centralOne('SELECT id FROM crm_orders WHERE id=?',[orderId]);
  const items=Array.isArray(req.body.items)?req.body.items:[];
  if(!order||items.length===0)return res.status(400).json({error:'Valid order and at least one quotation item are required'});
  if(await centralOne("SELECT id FROM crm_quotations WHERE order_id=? AND status IN ('DRAFT','PUBLISHED')",[orderId]))return res.status(409).json({error:'An active quotation already exists for this order'});
  const normalized=[];
  let subtotal=0;
  for(const item of items){
    const description=String(item.description||'').trim();
    const quantity=Number(item.quantity??1);
    const unitPrice=Number(item.unitPriceMinor);
    if(!description||!Number.isFinite(quantity)||quantity<=0||!Number.isSafeInteger(unitPrice)||unitPrice<0)return res.status(400).json({error:'Invalid quotation item'});
    const total=Math.round(quantity*unitPrice);
    subtotal+=total;
    normalized.push({description,quantity,unitPrice,total});
  }
  const discount=Number(req.body.discountMinor||0),tax=Number(req.body.taxMinor||0);
  if(!Number.isSafeInteger(discount)||!Number.isSafeInteger(tax)||discount<0||tax<0||discount>subtotal)return res.status(400).json({error:'Invalid quotation discount or tax'});
  const status=String(req.body.status||'DRAFT').toUpperCase();
  if(!['DRAFT','PUBLISHED'].includes(status))return res.status(400).json({error:'Invalid quotation status'});
  const quotationNumber=`IC-QUO-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const now=new Date().toISOString();
  const outcome=await centralTransaction(async transaction=>{
    const currentOrder=await transaction.one(`SELECT id FROM crm_orders WHERE id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[orderId]);
    if(!currentOrder)return {missingOrder:true};
    if(await transaction.one("SELECT id FROM crm_quotations WHERE order_id=? AND status IN ('DRAFT','PUBLISHED')",[orderId]))return {duplicate:true};
    const quotationId=await transaction.insert(`
      INSERT INTO crm_quotations (quotation_number,order_id,status,subtotal_minor,discount_minor,tax_minor,total_minor,estimated_delivery_days,expiry_date,terms,created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,[quotationNumber,orderId,status,subtotal,discount,tax,subtotal-discount+tax,
      req.body.estimatedDeliveryDays?Number(req.body.estimatedDeliveryDays):null,
      req.body.expiryDate?new Date(String(req.body.expiryDate)).toISOString():null,String(req.body.terms||''),req.session.userId]);
    for(const item of normalized)await transaction.run('INSERT INTO crm_quotation_items (quotation_id,description,quantity,unit_price_minor,total_minor) VALUES (?, ?, ?, ?, ?)',
      [quotationId,item.description,item.quantity,item.unitPrice,item.total]);
    await transaction.run('UPDATE crm_orders SET status=?,updated_at=? WHERE id=?',[status==='PUBLISHED'?'QUOTED':'SUBMITTED',now,orderId]);
    await transaction.run("INSERT INTO crm_quotation_history (quotation_id,previous_status,new_status,actor_administrator_id,customer_decision,comment) VALUES (?, NULL, ?, ?, 0, 'Quotation created')",
      [quotationId,status,req.session.userId]);
    return {quotationId:Number(quotationId)};
  });
  if(outcome.missingOrder)return res.status(400).json({error:'Valid order and at least one quotation item are required'});
  if(outcome.duplicate)return res.status(409).json({error:'An active quotation already exists for this order'});
  await auditAsync(req.session.userId,'crm.quotation.create','QUOTATION',outcome.quotationId,req,{orderId,totalMinor:subtotal-discount+tax});
  return res.status(201).json({ok:true,quotationId:outcome.quotationId,quotationNumber,status,totalMinor:subtotal-discount+tax});
});
app.put('/api/admin/crm/quotations/:id',requireSession('admin'),requirePermission('crm:manage'),requireCrmOrderScope(async req=>(await centralOne('SELECT order_id FROM crm_quotations WHERE id=?',[req.params.id]))?.order_id),requireCsrf,async (req,res)=>{
  const quotation=await centralOne('SELECT * FROM crm_quotations WHERE id=?',[req.params.id]);
  if(!quotation)return res.status(404).json({error:'Quotation not found'});
  if(!['DRAFT','PUBLISHED'].includes(quotation.status))return res.status(409).json({error:'Quotation cannot be edited in its current status'});
  const items=Array.isArray(req.body.items)?req.body.items:[];
  if(!items.length)return res.status(400).json({error:'At least one quotation item is required'});
  let subtotal=0;const normalized=[];
  for(const item of items){
    const description=String(item.description||'').trim(),quantity=Number(item.quantity??1),unit=Number(item.unitPriceMinor);
    if(!description||!Number.isFinite(quantity)||quantity<=0||!Number.isSafeInteger(unit)||unit<0)return res.status(400).json({error:'Invalid quotation item'});
    const total=Math.round(quantity*unit);subtotal+=total;normalized.push({description,quantity,unit,total});
  }
  const discount=Number(req.body.discountMinor||0),tax=Number(req.body.taxMinor||0);
  if(!Number.isSafeInteger(discount)||!Number.isSafeInteger(tax)||discount<0||tax<0||discount>subtotal)return res.status(400).json({error:'Invalid discount or tax'});
  const outcome=await centralTransaction(async transaction=>{
    const current=await transaction.one(`SELECT * FROM crm_quotations WHERE id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[quotation.id]);
    if(!current)return {missing:true};
    if(!['DRAFT','PUBLISHED'].includes(current.status))return {conflict:true};
    await transaction.run('UPDATE crm_quotations SET subtotal_minor=?,discount_minor=?,tax_minor=?,total_minor=?,estimated_delivery_days=?,expiry_date=?,terms=?,updated_at=? WHERE id=?',
      [subtotal,discount,tax,subtotal-discount+tax,req.body.estimatedDeliveryDays?Number(req.body.estimatedDeliveryDays):null,req.body.expiryDate||current.expiry_date,String(req.body.terms||''),new Date().toISOString(),current.id]);
    await transaction.run('DELETE FROM crm_quotation_items WHERE quotation_id=?',[current.id]);
    for(const item of normalized)await transaction.run('INSERT INTO crm_quotation_items (quotation_id,description,quantity,unit_price_minor,total_minor) VALUES (?, ?, ?, ?, ?)',
      [current.id,item.description,item.quantity,item.unit,item.total]);
    await transaction.run("INSERT INTO crm_quotation_history (quotation_id,previous_status,new_status,actor_administrator_id,customer_decision,comment) VALUES (?, ?, ?, ?, 0, 'Quotation edited')",
      [current.id,current.status,current.status,req.session.userId]);
    return {quotationId:Number(current.id)};
  });
  if(outcome.missing)return res.status(404).json({error:'Quotation not found'});
  if(outcome.conflict)return res.status(409).json({error:'Quotation cannot be edited in its current status'});
  res.json({ok:true,quotationId:outcome.quotationId,totalMinor:subtotal-discount+tax});
});
app.post('/api/admin/crm/quotations/:id/publish',requireSession('admin'),requirePermission('crm:manage'),requireCrmOrderScope(async req=>(await centralOne('SELECT order_id FROM crm_quotations WHERE id=?',[req.params.id]))?.order_id),requireCsrf,async (req,res)=>{
  const quotation=await centralOne('SELECT * FROM crm_quotations WHERE id=?',[req.params.id]);
  if(!quotation)return res.status(404).json({error:'Quotation not found'});
  if(quotation.status==='PUBLISHED')return res.json({ok:true,duplicate:true,status:'PUBLISHED'});
  if(quotation.status!=='DRAFT')return res.status(409).json({error:'Only draft quotations can be published'});
  const outcome=await centralTransaction(async transaction=>{
    const current=await transaction.one(`SELECT status FROM crm_quotations WHERE id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[quotation.id]);
    if(!current||current.status==='PUBLISHED')return {duplicate:true};
    if(current.status!=='DRAFT')return {conflict:true};
    const now=new Date().toISOString();
    await transaction.run("UPDATE crm_quotations SET status='PUBLISHED',updated_at=? WHERE id=? AND status='DRAFT'",[now,quotation.id]);
    await transaction.run("INSERT INTO crm_quotation_history (quotation_id,previous_status,new_status,actor_administrator_id,customer_decision,comment) VALUES (?, 'DRAFT', 'PUBLISHED', ?, 0, 'Quotation published')",
      [quotation.id,req.session.userId]);
    await transaction.run("UPDATE crm_orders SET status='QUOTED',updated_at=? WHERE id=?",[now,quotation.order_id]);
    const order=await transaction.one('SELECT recipient_id,project_title FROM crm_orders WHERE id=?',[quotation.order_id]);
    const identity=order&&await transaction.one('SELECT id FROM unified_user_identities WHERE recipient_id=?',[order.recipient_id]);
    if(identity){
      const message=`A quotation is available for ${order.project_title}.`;
      const duplicate=await transaction.one(`SELECT id FROM unified_notifications WHERE identity_id=? AND category=? AND title=? AND message=? AND created_at>=? LIMIT 1`,
        [identity.id,'CRM','Quotation published',message,new Date(Date.now()-10*60*1000).toISOString()]);
      if(!duplicate)await transaction.run('INSERT INTO unified_notifications (identity_id,category,title,message,relevant_url) VALUES (?, ?, ?, ?, ?)',
        [identity.id,'CRM','Quotation published',message,'/account']);
    }
    return {published:true};
  });
  if(outcome.duplicate)return res.json({ok:true,duplicate:true,status:'PUBLISHED'});
  if(outcome.conflict)return res.status(409).json({error:'Only draft quotations can be published'});
  res.json({ok:true,status:'PUBLISHED'});
});
app.post('/api/admin/crm/quotations/:id/convert',requireSession('admin'),requirePermission('crm:manage'),requireCrmOrderScope(async req=>(await centralOne('SELECT order_id FROM crm_quotations WHERE id=?',[req.params.id]))?.order_id),requireCsrf,async (req,res)=>{
  const outcome=await centralTransaction(async transaction=>{
    const quotation=await transaction.one(`SELECT q.*,o.project_title,o.project_description,o.expected_delivery_date
      FROM crm_quotations q JOIN crm_orders o ON o.id=q.order_id WHERE q.id=?${postgresDatabaseMode?' FOR UPDATE OF q,o':''}`,[req.params.id]);
    if(!quotation)return {missing:true};
    if(quotation.status!=='APPROVED')return {approvalRequired:true};
    const existing=await transaction.one('SELECT id FROM crm_projects WHERE order_id=?',[quotation.order_id]);
    if(existing)return {existingProjectId:Number(existing.id)};
    if(postgresDatabaseMode)await transaction.one('SELECT pg_advisory_xact_lock(1464087622)');
    const count=Number((await transaction.one('SELECT COUNT(*) AS count FROM crm_projects')).count);
    const projectNumber=`IC-PRO-${new Date().getFullYear()}-${String(count+1).padStart(6,'0')}`;
    const projectId=await transaction.insert("INSERT INTO crm_projects (project_number,order_id,title,description,status,expected_delivery_date,progress_percent) VALUES (?, ?, ?, ?, 'PLANNED', ?, 0)",
      [projectNumber,quotation.order_id,quotation.project_title,quotation.project_description,quotation.expected_delivery_date]);
    await transaction.run("INSERT INTO crm_project_status_history (project_id,previous_status,new_status,actor_administrator_id,progress_percent,comment) VALUES (?, NULL, 'PLANNED', ?, 0, 'Project created from approved quotation')",
      [projectId,req.session.userId]);
    await transaction.run("UPDATE crm_orders SET status='APPROVED',updated_at=? WHERE id=?",[new Date().toISOString(),quotation.order_id]);
    return {projectId:Number(projectId),projectNumber};
  });
  if(outcome.missing)return res.status(404).json({error:'Quotation not found'});
  if(outcome.approvalRequired)return res.status(409).json({error:'Customer approval is required before conversion'});
  if(outcome.existingProjectId)return res.status(409).json({error:'Project already exists',projectId:outcome.existingProjectId});
  res.status(201).json({ok:true,projectId:outcome.projectId,projectNumber:outcome.projectNumber,status:'PLANNED'});
});
app.post('/api/recipient/crm/quotations/:id/decision',requireSession('recipient'),requireCsrf,async (req,res)=>{
  const quotation=await centralOne(`
    SELECT q.*,o.recipient_id FROM crm_quotations q JOIN crm_orders o ON o.id=q.order_id WHERE q.id=?
  `,[req.params.id]);
  if(!quotation||quotation.recipient_id!==req.session.userId)return res.status(404).json({error:'Quotation not found'});
  if(quotation.status==='APPROVED'||quotation.status==='REJECTED')return res.status(409).json({error:'Quotation has already been decided'});
  if(quotation.status!=='PUBLISHED')return res.status(409).json({error:'Quotation is not awaiting a customer decision'});
  if(quotation.expiry_date&&quotation.expiry_date<new Date().toISOString())return res.status(409).json({error:'Quotation has expired'});
  const decision=String(req.body.decision||'').toUpperCase();
  if(!['APPROVED','REJECTED'].includes(decision))return res.status(400).json({error:'Decision must be APPROVED or REJECTED'});
  if(decision==='REJECTED'&&!String(req.body.reason||'').trim())return res.status(400).json({error:'Rejection reason is required'});
  const now=new Date().toISOString();
  const outcome=await centralTransaction(async transaction=>{
    const current=await transaction.one(`SELECT status,expiry_date FROM crm_quotations WHERE id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[quotation.id]);
    if(!current||current.status!=='PUBLISHED')return {conflict:'Quotation is not awaiting a customer decision'};
    if(current.expiry_date&&current.expiry_date<now)return {conflict:'Quotation has expired'};
    const changed=await transaction.run("UPDATE crm_quotations SET status=?,rejection_reason=?,approved_at=?,updated_at=? WHERE id=? AND status='PUBLISHED'",
      [decision,decision==='REJECTED'?String(req.body.reason||''):null,decision==='APPROVED'?now:null,now,quotation.id]);
    if(changed.changes!==1)return {conflict:'Quotation has already been decided'};
    await transaction.run("INSERT INTO crm_quotation_history (quotation_id,previous_status,new_status,actor_administrator_id,customer_decision,comment) VALUES (?, 'PUBLISHED', ?, NULL, 1, ?)",
      [quotation.id,decision,String(req.body.reason||'Customer decision')]);
    await transaction.run('UPDATE crm_orders SET status=?,updated_at=? WHERE id=?',
      [decision==='APPROVED'?'APPROVED':'QUOTATION_REJECTED',now,quotation.order_id]);
    const identity=await transaction.one('SELECT id FROM unified_user_identities WHERE recipient_id=?',[quotation.recipient_id]);
    if(identity){
      const title=`Quotation ${decision.toLowerCase()}`,message='Your quotation decision was recorded.';
      const duplicate=await transaction.one(`SELECT id FROM unified_notifications WHERE identity_id=? AND category=? AND title=? AND message=? AND created_at>=? LIMIT 1`,
        [identity.id,'CRM',title,message,new Date(Date.now()-10*60*1000).toISOString()]);
      if(!duplicate)await transaction.run('INSERT INTO unified_notifications (identity_id,category,title,message,relevant_url) VALUES (?, ?, ?, ?, ?)',
        [identity.id,'CRM',title,message,null]);
    }
    return {ok:true};
  });
  if(outcome.conflict)return res.status(409).json({error:outcome.conflict});
  res.json({ok:true,status:decision});
});

app.get('/api/admin/crm/quotations/:id',requireSession('admin'),requirePermission('crm:manage'),requireCrmOrderScope(async req=>(await centralOne('SELECT order_id FROM crm_quotations WHERE id=?',[req.params.id]))?.order_id),async (req,res)=>{
  const quotation=await centralOne('SELECT * FROM crm_quotations WHERE id=?',[req.params.id]);
  if(!quotation)return res.status(404).json({error:'Quotation not found'});
  res.json({quotation,items:await centralAll('SELECT * FROM crm_quotation_items WHERE quotation_id=? ORDER BY id',[quotation.id])});
});
app.get('/api/recipient/crm/quotations/:id',requireSession('recipient'),async (req,res)=>{
  const quotation=await centralOne(`
    SELECT q.* FROM crm_quotations q JOIN crm_orders o ON o.id=q.order_id
    WHERE q.id=? AND o.recipient_id=?
  `,[req.params.id,req.session.userId]);
  if(!quotation)return res.status(404).json({error:'Quotation not found'});
  res.json({quotation,items:await centralAll('SELECT * FROM crm_quotation_items WHERE quotation_id=? ORDER BY id',[quotation.id])});
});
app.get('/api/admin/crm/quotations/:id/history',requireSession('admin'),requirePermission('crm:manage'),requireCrmOrderScope(async req=>(await centralOne('SELECT order_id FROM crm_quotations WHERE id=?',[req.params.id]))?.order_id),async (req,res)=>{
  const quotation=await centralOne('SELECT id FROM crm_quotations WHERE id=?',[req.params.id]);
  if(!quotation)return res.status(404).json({error:'Quotation not found'});
  res.json({history:await centralAll(`
    SELECT h.*,a.full_name AS actor_name FROM crm_quotation_history h
    LEFT JOIN administrators a ON a.id=h.actor_administrator_id
    WHERE h.quotation_id=? ORDER BY h.created_at,h.id
  `,[quotation.id])});
});
app.get('/api/admin/crm/quotations/:id/pdf',requireSession('admin'),requirePermission('crm:manage'),requireCrmOrderScope(async req=>(await centralOne('SELECT order_id FROM crm_quotations WHERE id=?',[req.params.id]))?.order_id),async (req,res)=>{
  const quotation=await centralOne(`
    SELECT q.*,o.order_number,o.project_title,r.full_name AS customer_name,r.email AS customer_email
    FROM crm_quotations q JOIN crm_orders o ON o.id=q.order_id JOIN recipients r ON r.id=o.recipient_id
    WHERE q.id=?
  `,[req.params.id]);
  if(!quotation)return res.status(404).json({error:'Quotation not found'});
  const items=await centralAll('SELECT * FROM crm_quotation_items WHERE quotation_id=?',[quotation.id]);
  res.type('application/pdf');
  const pdf=new PDFDocument({margin:50});
  pdf.pipe(res);
  pdf.fontSize(20).text('INFINITY CREATORS');
  pdf.moveDown().fontSize(16).text(`Quotation ${quotation.quotation_number}`);
  pdf.fontSize(10).text(`Customer: ${quotation.customer_name}`);
  pdf.text(`Project: ${quotation.project_title}`);
  pdf.text(`Status: ${quotation.status}`);
  pdf.moveDown();
  for(const item of items){
    pdf.text(`${item.description} — Qty ${item.quantity} — PKR ${(item.total_minor/100).toFixed(2)}`);
  }
  pdf.moveDown().fontSize(12).text(`Total: PKR ${(quotation.total_minor/100).toFixed(2)}`);
  if(quotation.terms)pdf.moveDown().fontSize(10).text(`Terms: ${quotation.terms}`);
  pdf.end();
});
app.get('/api/recipient/crm/quotations/:id/pdf',requireSession('recipient'),async (req,res)=>{
  const quotation=await centralOne(`
    SELECT q.*,o.recipient_id,o.order_number,o.project_title,r.full_name AS customer_name
    FROM crm_quotations q JOIN crm_orders o ON o.id=q.order_id JOIN recipients r ON r.id=o.recipient_id
    WHERE q.id=? AND o.recipient_id=?
  `,[req.params.id,req.session.userId]);
  if(!quotation)return res.status(404).json({error:'Quotation not found'});
  const items=await centralAll('SELECT * FROM crm_quotation_items WHERE quotation_id=?',[quotation.id]);
  res.type('application/pdf');
  const pdf=new PDFDocument({margin:50});
  pdf.pipe(res);
  pdf.fontSize(20).text('INFINITY CREATORS');
  pdf.moveDown().fontSize(16).text(`Quotation ${quotation.quotation_number}`);
  pdf.fontSize(10).text(`Customer: ${quotation.customer_name}`);
  pdf.text(`Project: ${quotation.project_title}`);
  pdf.text(`Status: ${quotation.status}`);
  for(const item of items){
    pdf.moveDown().text(`${item.description} — Qty ${item.quantity} — PKR ${(item.total_minor/100).toFixed(2)}`);
  }
  pdf.moveDown().fontSize(12).text(`Total: PKR ${(quotation.total_minor/100).toFixed(2)}`);
  pdf.end();
});

app.get('/api/services/packages',async (req,res)=>{
  const serviceId=req.query.serviceId?Number(req.query.serviceId):null;
  res.json({packages:await centralAll(`
    SELECT p.*,s.name AS service_name FROM service_packages p JOIN crm_services s ON s.id=p.service_id
    WHERE p.is_active=1 AND (? IS NULL OR p.service_id=?)
    ORDER BY p.sort_order,p.name
  `,[serviceId,serviceId])});
});
app.post('/api/admin/services/packages',requireSession('admin'),requirePermission('crm:manage'),requireCsrf,async (req,res)=>{
  const serviceId=Number(req.body.serviceId);
  if(!await centralOne('SELECT id FROM crm_services WHERE id=?',[serviceId]))return res.status(400).json({error:'Valid service is required'});
  const name=String(req.body.name||'').trim();if(!name)return res.status(400).json({error:'Package name is required'});
  const price=Number(req.body.priceMinor||0),days=Number(req.body.deliveryDays||0),revisions=Number(req.body.revisionCount||0);
  if(!Number.isSafeInteger(price)||price<0||!Number.isSafeInteger(days)||days<0||!Number.isSafeInteger(revisions)||revisions<0)return res.status(400).json({error:'Invalid package configuration'});
  const outcome=await centralTransaction(async transaction=>{
    if(!await transaction.one('SELECT id FROM crm_services WHERE id=?',[serviceId]))return {missingService:true};
    if(await transaction.one('SELECT id FROM service_packages WHERE service_id=? AND name=?',[serviceId,name]))return {duplicate:true};
    const packageId=await transaction.insert("INSERT INTO service_packages (service_id,name,description,price_minor,currency,delivery_days,revision_count,included_features,support_level,is_active,sort_order) VALUES (?, ?, ?, ?, 'PKR', ?, ?, '[]', ?, 1, ?)",
      [serviceId,name,String(req.body.description||''),price,days,revisions,String(req.body.supportLevel||''),Number(req.body.sortOrder||0)]);
    return {packageId:Number(packageId)};
  });
  if(outcome.missingService)return res.status(400).json({error:'Valid service is required'});
  if(outcome.duplicate)return res.status(409).json({error:'Package already exists'});
  res.status(201).json({ok:true,packageId:outcome.packageId});
});
app.post('/api/admin/services/projects/:orderId/versions',requireSession('admin'),requirePermission('crm:manage'),requireCsrf,async (req,res)=>{
  const outcome=await centralTransaction(async transaction=>{
    const project=await transaction.one(`SELECT id FROM crm_projects WHERE order_id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[req.params.orderId]);
    if(!project)return {missingProject:true};
    const count=Number((await transaction.one('SELECT COUNT(*) AS count FROM service_project_versions WHERE project_id=?',[project.id])).count);
    const versionNumber=count+1;
    const versionId=await transaction.insert("INSERT INTO service_project_versions (project_id,version_number,title,internal_note,staff_status,customer_status) VALUES (?, ?, ?, ?, 'DRAFT', 'PENDING')",
      [project.id,versionNumber,String(req.body.title||`Version ${versionNumber}`),String(req.body.internalNote||'')]);
    return {versionId:Number(versionId),versionNumber};
  });
  if(outcome.missingProject)return res.status(404).json({error:'Project not found'});
  res.status(201).json({ok:true,versionId:outcome.versionId,versionNumber:outcome.versionNumber});
});
app.post('/api/admin/services/versions/:id/submit',requireSession('admin'),requirePermission('crm:manage'),requireCsrf,async (req,res)=>{
  const version=await centralOne('SELECT * FROM service_project_versions WHERE id=?',[req.params.id]);
  if(!version)return res.status(404).json({error:'Version not found'});
  if(version.staff_status==='SUBMITTED')return res.status(409).json({error:'Version already submitted'});
  const identity=await unifiedIdentity(req);
  const submitted=await centralTransaction(async transaction=>{
    const current=await transaction.one(`SELECT staff_status FROM service_project_versions WHERE id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[version.id]);
    if(!current||current.staff_status==='SUBMITTED')return false;
    await transaction.run("UPDATE service_project_versions SET staff_status='SUBMITTED',submitted_at=?,submitted_by=? WHERE id=?",
      [new Date().toISOString(),identity?.id||null,version.id]);
    return true;
  });
  if(!submitted)return res.status(409).json({error:'Version already submitted'});
  res.json({ok:true,status:'SUBMITTED'});
});
app.post('/api/recipient/services/versions/:id/decision',requireSession('recipient'),requireCsrf,async (req,res)=>{
  const version=await centralOne(`
    SELECT v.*,p.order_id,o.recipient_id FROM service_project_versions v
    JOIN crm_projects p ON p.id=v.project_id JOIN crm_orders o ON o.id=p.order_id WHERE v.id=?
  `,[req.params.id]);
  if(!version||version.recipient_id!==req.session.userId)return res.status(404).json({error:'Version not found'});
  if(version.staff_status!=='SUBMITTED')return res.status(409).json({error:'Version is not awaiting review'});
  const decision=String(req.body.decision||'').toUpperCase();
  if(!['APPROVED','REVISION_REQUESTED'].includes(decision))return res.status(400).json({error:'Invalid decision'});
  const recorded=await centralTransaction(async transaction=>{
    const current=await transaction.one(`SELECT staff_status,customer_status FROM service_project_versions WHERE id=?${postgresDatabaseMode?' FOR UPDATE':''}`,[version.id]);
    if(!current||current.staff_status!=='SUBMITTED'||current.customer_status!==version.customer_status)return false;
    const changed=await transaction.run("UPDATE service_project_versions SET customer_status=?,customer_feedback=?,approved_at=? WHERE id=? AND staff_status='SUBMITTED'",
      [decision,String(req.body.feedback||''),decision==='APPROVED'?new Date().toISOString():null,version.id]);
    return changed.changes===1;
  });
  if(!recorded)return res.status(409).json({error:'Version review state changed; reload and retry'});
  res.json({ok:true,status:decision});
});

app.get('/api/admin/audit',requireSession('admin'),requirePermission('audit:read'),async (req,res)=>{
  res.json({logs:await centralAll(`
    SELECT l.id,l.action,l.entity_type,l.entity_id,l.created_at,a.full_name AS administrator_name
    FROM audit_logs l LEFT JOIN administrators a ON a.id=l.administrator_id
    ORDER BY l.created_at DESC LIMIT 1000
  `)});
});

app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'API route not found' });
  res.status(404).sendFile(path.join(projectRoot, 'public', '404.html'));
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  console.error('Request failed:', error);
  const multerLimit = error instanceof multer.MulterError;
  const status = multerLimit && error.code === 'LIMIT_FILE_SIZE' ? 413
    : multerLimit ? 400
    : Number.isInteger(error.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
  if (req.path.startsWith('/api/')) {
    return res.status(status).json({ error: status === 500 ? 'Internal server error' : multerLimit ? 'Upload rejected: invalid or oversized file' : error.message });
  }
  res.status(status).send('The request could not be completed.');
});

app.databaseMode = databaseMode;
app.database = db;
app.backgroundJobs = {
  runSlaSweep: () => runSlaSweep(db),
  processAnalyticsSchedules: analyticsJobs?.processDueSchedules
};
module.exports = app;

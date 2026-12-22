const fs = require('node:fs');
const path = require('node:path');
if (process.env.NODE_ENV === 'production') {
  throw new Error('SQLite is disabled in production; use PostgreSQL');
}
const { DatabaseSync } = require('node:sqlite');
const { projectRoot } = require('../config/env');

const databaseSetting = process.env.DATABASE_PATH || './data/infinity-creators.db';
const inMemoryDatabase = databaseSetting === ':memory:';
const databasePath = inMemoryDatabase
  ? ':memory:'
  : path.isAbsolute(databaseSetting)
    ? databaseSetting
    : path.resolve(projectRoot, databaseSetting);
if (!inMemoryDatabase) fs.mkdirSync(path.dirname(databasePath), { recursive: true });

const db = new DatabaseSync(databasePath);
db.exec('PRAGMA foreign_keys = ON');
db.exec('PRAGMA journal_mode = WAL');

function initializeDatabase() {
  const schemaPath = path.resolve(process.cwd(), 'DATABASE_SCHEMA.sql');
  db.exec(fs.readFileSync(schemaPath, 'utf8'));
  migrateOwnerSetup();
  migrateAcademyLearning();
  migrateMasterAcademy();
  migrateAcademyProgrammes();
  migrateCRM();
  migrateUnifiedIdentity();
  migrateOrganization();
  migrateFinance();
  migrateSupport();
  migrateCreativeServices();
  migrateReferralMembershipLoyalty();
  migrateAiAssistant();
  migrateAnalyticsReporting();
  migrateProfessionalWorkspace();
  seedData();
  return db;
}

function migrateAcademyProgrammes() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS academy_programmes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      slug TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ARCHIVED')),
      created_by INTEGER REFERENCES administrators(id),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE TABLE IF NOT EXISTS academy_programme_courses (
      programme_id INTEGER NOT NULL REFERENCES academy_programmes(id),
      course_id INTEGER NOT NULL REFERENCES academy_courses(id),
      is_required INTEGER NOT NULL DEFAULT 1 CHECK (is_required IN (0,1)),
      sort_order INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (programme_id,course_id)
    );
    CREATE TABLE IF NOT EXISTS academy_student_programmes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      recipient_id INTEGER NOT NULL REFERENCES recipients(id),
      programme_id INTEGER NOT NULL REFERENCES academy_programmes(id),
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','COMPLETED','CANCELLED')),
      assigned_by INTEGER REFERENCES administrators(id),
      assigned_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
      completed_at TEXT,
      UNIQUE (recipient_id,programme_id)
    );
  `);
  const certificateColumns=new Set(db.prepare('PRAGMA table_info(academy_certificate_issuances)').all().map(column=>column.name));
  for(const [name,definition] of [
    ['certificate_type',"TEXT NOT NULL DEFAULT 'COURSE'"],
    ['programme_id','INTEGER REFERENCES academy_programmes(id)']
  ]) {
    if(!certificateColumns.has(name))db.exec(`ALTER TABLE academy_certificate_issuances ADD COLUMN ${name} ${definition}`);
  }
  const certificateIndex=db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_academy_current_certificate'").get();
  if(certificateIndex&&!/certificate_type/i.test(certificateIndex.sql||'')){
    db.exec('DROP INDEX idx_academy_current_certificate');
  }
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_academy_current_certificate
      ON academy_certificate_issuances(enrollment_id,certificate_type,COALESCE(programme_id,0))
      WHERE is_current=1;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_academy_certificate_code
      ON academy_certificate_issuances(certificate_code) WHERE certificate_code IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_academy_programme_course_required
      ON academy_programme_courses(programme_id,is_required,sort_order);
    CREATE INDEX IF NOT EXISTS idx_academy_student_programme_recipient
      ON academy_student_programmes(recipient_id,status);
  `);
}

function migrateReferralMembershipLoyalty() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS referral_codes (
      identity_id INTEGER PRIMARY KEY REFERENCES unified_user_identities(id),
      code TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE TABLE IF NOT EXISTS referral_associations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      referrer_identity_id INTEGER NOT NULL REFERENCES unified_user_identities(id),
      referred_identity_id INTEGER NOT NULL UNIQUE REFERENCES unified_user_identities(id),
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','REWARDED')),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
      rewarded_at TEXT,
      CHECK(referrer_identity_id<>referred_identity_id)
    );
    CREATE INDEX IF NOT EXISTS idx_referral_associations_referrer ON referral_associations(referrer_identity_id,created_at);
    CREATE TABLE IF NOT EXISTS loyalty_accounts (
      identity_id INTEGER PRIMARY KEY REFERENCES unified_user_identities(id),
      balance INTEGER NOT NULL DEFAULT 0 CHECK(balance>=0),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE TABLE IF NOT EXISTS loyalty_transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      identity_id INTEGER NOT NULL REFERENCES unified_user_identities(id),
      actor_identity_id INTEGER REFERENCES unified_user_identities(id),
      point_delta INTEGER NOT NULL CHECK(point_delta<>0),
      reason TEXT NOT NULL,
      source_type TEXT,
      source_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
      UNIQUE(source_type,source_id)
    );
    CREATE INDEX IF NOT EXISTS idx_loyalty_transactions_identity ON loyalty_transactions(identity_id,created_at DESC);
    CREATE TABLE IF NOT EXISTS referral_rewards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      association_id INTEGER NOT NULL UNIQUE REFERENCES referral_associations(id),
      loyalty_transaction_id INTEGER NOT NULL UNIQUE REFERENCES loyalty_transactions(id),
      points INTEGER NOT NULL CHECK(points>0),
      awarded_by_identity_id INTEGER REFERENCES unified_user_identities(id),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE TABLE IF NOT EXISTS membership_levels (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      minimum_points INTEGER NOT NULL DEFAULT 0 CHECK(minimum_points>=0),
      benefits_json TEXT NOT NULL DEFAULT '[]',
      is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE TABLE IF NOT EXISTS membership_enrollments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      identity_id INTEGER NOT NULL UNIQUE REFERENCES unified_user_identities(id),
      level_id INTEGER NOT NULL REFERENCES membership_levels(id),
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','CANCELLED')),
      enrolled_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE INDEX IF NOT EXISTS idx_membership_enrollments_level ON membership_enrollments(level_id,status);
    CREATE TABLE IF NOT EXISTS loyalty_rewards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      points_cost INTEGER NOT NULL CHECK(points_cost>0),
      is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE TABLE IF NOT EXISTS loyalty_redemptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      identity_id INTEGER NOT NULL REFERENCES unified_user_identities(id),
      reward_id INTEGER NOT NULL REFERENCES loyalty_rewards(id),
      points_spent INTEGER NOT NULL CHECK(points_spent>0),
      loyalty_transaction_id INTEGER NOT NULL UNIQUE REFERENCES loyalty_transactions(id),
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','FULFILLED','CANCELLED')),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE INDEX IF NOT EXISTS idx_loyalty_redemptions_identity ON loyalty_redemptions(identity_id,created_at DESC);
  `);
  db.prepare(`
    INSERT OR IGNORE INTO membership_levels (name,description,minimum_points,benefits_json,sort_order)
    VALUES ('Bronze','A welcome membership level.',0,'["Member offers"]',10),
      ('Silver','Earned membership with additional benefits.',500,'["Member offers","Priority support"]',20),
      ('Gold','Premium membership benefits.',1500,'["Member offers","Priority support","Exclusive rewards"]',30)
  `).run();
  db.prepare(`
    INSERT OR IGNORE INTO loyalty_rewards (name,description,points_cost)
    VALUES ('Welcome reward','Redeem points for a member reward.',500),
      ('Premium reward','Redeem points for a premium reward.',1000)
  `).run();
}

function migrateAcademyLearning() {
  const moduleColumns = new Set(db.prepare('PRAGMA table_info(academy_modules)').all().map(column => column.name));
  if (!moduleColumns.has('is_archived')) {
    db.exec('ALTER TABLE academy_modules ADD COLUMN is_archived INTEGER NOT NULL DEFAULT 0');
  }
  if (!moduleColumns.has('prerequisite_module_ids')) {
    db.exec("ALTER TABLE academy_modules ADD COLUMN prerequisite_module_ids TEXT NOT NULL DEFAULT '[]'");
  }

  const lessonColumns = new Set(db.prepare('PRAGMA table_info(academy_lessons)').all().map(column => column.name));
  if (!lessonColumns.has('course_id')) {
    db.exec('ALTER TABLE academy_lessons ADD COLUMN course_id INTEGER REFERENCES academy_courses(id)');
  }
  if (!lessonColumns.has('lesson_type')) {
    db.exec("ALTER TABLE academy_lessons ADD COLUMN lesson_type TEXT NOT NULL DEFAULT 'TEXT'");
  }
  if (!lessonColumns.has('learning_objectives')) {
    db.exec("ALTER TABLE academy_lessons ADD COLUMN learning_objectives TEXT NOT NULL DEFAULT '[]'");
  }
  if (!lessonColumns.has('prerequisite_lesson_ids')) {
    db.exec("ALTER TABLE academy_lessons ADD COLUMN prerequisite_lesson_ids TEXT NOT NULL DEFAULT '[]'");
  }
  if (!lessonColumns.has('is_archived')) {
    db.exec('ALTER TABLE academy_lessons ADD COLUMN is_archived INTEGER NOT NULL DEFAULT 0');
  }

  db.exec(`
    UPDATE academy_lessons
    SET course_id=(
      SELECT course_id FROM academy_modules WHERE academy_modules.id=academy_lessons.module_id
    )
    WHERE course_id IS NULL
  `);

  const enrollmentColumns = new Set(db.prepare('PRAGMA table_info(academy_enrollments)').all().map(column => column.name));
  if (!enrollmentColumns.has('last_lesson_id')) {
    db.exec('ALTER TABLE academy_enrollments ADD COLUMN last_lesson_id INTEGER REFERENCES academy_lessons(id)');
  }
  if (!enrollmentColumns.has('last_activity_at')) {
    db.exec('ALTER TABLE academy_enrollments ADD COLUMN last_activity_at TEXT');
  }
  migrateAcademyAssignments();
}

function migrateAcademyAssignments() {
  const assignmentColumns = new Set(db.prepare('PRAGMA table_info(academy_assignments)').all().map(column => column.name));
  const additions = [
    ['assignment_id', 'TEXT'],
    ['description', 'TEXT NOT NULL DEFAULT ""'],
    ['lesson_id', 'INTEGER REFERENCES academy_lessons(id)'],
    ['assigned_instructor_id', 'INTEGER REFERENCES academy_instructors(id)'],
    ['passing_marks', 'REAL NOT NULL DEFAULT 0'],
    ['issue_date', 'TEXT'],
    ['submission_deadline', 'TEXT'],
    ['allowed_file_formats', 'TEXT NOT NULL DEFAULT \'["PDF","DOC","DOCX","PNG","JPG","JPEG","ZIP"]\''],
    ['max_upload_size_bytes', 'INTEGER NOT NULL DEFAULT 26214400'],
    ['late_policy', 'TEXT NOT NULL DEFAULT \'ALLOW_WITHOUT_PENALTY\''],
    ['late_penalty_percent', 'REAL NOT NULL DEFAULT 0'],
    ['assignment_type', 'TEXT NOT NULL DEFAULT \'WRITTEN\''],
    ['status', 'TEXT NOT NULL DEFAULT \'DRAFT\'']
  ];
  for (const [name, definition] of additions) {
    if (!assignmentColumns.has(name)) db.exec(`ALTER TABLE academy_assignments ADD COLUMN ${name} ${definition}`);
  }

  db.exec(`
    UPDATE academy_assignments
    SET assignment_id='ASM-' || printf('%06d',id),
        description=COALESCE(description,instructions),
        issue_date=COALESCE(issue_date,created_at),
        submission_deadline=COALESCE(submission_deadline,due_at)
    WHERE assignment_id IS NULL OR TRIM(assignment_id)=''
  `);

  const submissionColumns = new Set(db.prepare('PRAGMA table_info(academy_submissions)').all().map(column => column.name));
  const submissionAdditions = [
    ['draft_response', 'TEXT'],
    ['late_status', 'TEXT NOT NULL DEFAULT \'ON_TIME\''],
    ['current_version', 'INTEGER NOT NULL DEFAULT 1'],
    ['closed_at', 'TEXT']
  ];
  for (const [name, definition] of submissionAdditions) {
    if (!submissionColumns.has(name)) db.exec(`ALTER TABLE academy_submissions ADD COLUMN ${name} ${definition}`);
  }

  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_academy_assignments_assignment_id ON academy_assignments(assignment_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_academy_assignments_course_status ON academy_assignments(course_id,status)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_academy_submissions_assignment_status ON academy_submissions(assignment_id,status)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_academy_submissions_enrollment ON academy_submissions(enrollment_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_academy_assignment_grades_status ON academy_assignment_grades(grading_status)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_academy_notifications_recipient_read ON academy_notifications(recipient_id,is_read)');
}

function migrateMasterAcademy() {
  const certificateColumns = new Set(db.prepare('PRAGMA table_info(academy_certificate_issuances)').all().map(column => column.name));
  for (const [name, definition] of [
    ['certificate_code','TEXT'],
    ['status','TEXT NOT NULL DEFAULT \'APPROVED\''],
    ['template_name','TEXT NOT NULL DEFAULT \'DEFAULT\''],
    ['rejection_reason','TEXT'],
    ['pdf_path','TEXT'],
    ['public_display','INTEGER NOT NULL DEFAULT 1']
  ]) {
    if (!certificateColumns.has(name)) db.exec(`ALTER TABLE academy_certificate_issuances ADD COLUMN ${name} ${definition}`);
  }
  const instructorColumns = new Set(db.prepare('PRAGMA table_info(academy_instructors)').all().map(column => column.name));
  for (const [name, definition] of [
    ['instructor_code','TEXT'],
    ['full_name','TEXT'],
    ['email','TEXT'],
    ['profile_photo_path','TEXT'],
    ['qualifications','TEXT NOT NULL DEFAULT \'[]\''],
    ['specialization','TEXT'],
    ['experience','TEXT'],
    ['public_visible','INTEGER NOT NULL DEFAULT 1'],
    ['joining_date','TEXT']
  ]) {
    if (!instructorColumns.has(name)) db.exec(`ALTER TABLE academy_instructors ADD COLUMN ${name} ${definition}`);
  }
  db.exec("UPDATE academy_instructors SET instructor_code='INS-' || printf('%06d',id) WHERE instructor_code IS NULL OR instructor_code=''");
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_academy_instructors_code ON academy_instructors(instructor_code)');

  const examColumns = new Set(db.prepare('PRAGMA table_info(academy_exams)').all().map(column => column.name));
  for (const [name, definition] of [
    ['exam_code','TEXT'],
    ['scheduled_start','TEXT'],
    ['scheduled_end','TEXT'],
    ['status','TEXT NOT NULL DEFAULT \'DRAFT\''],
    ['assigned_student_ids','TEXT NOT NULL DEFAULT \'[]\''],
    ['auto_submit','INTEGER NOT NULL DEFAULT 1'],
    ['exam_type','TEXT NOT NULL DEFAULT \'MIXED\'']
  ]) {
    if (!examColumns.has(name)) db.exec(`ALTER TABLE academy_exams ADD COLUMN ${name} ${definition}`);
  }
  db.exec("UPDATE academy_exams SET exam_code='EXAM-' || printf('%06d',id) WHERE exam_code IS NULL OR exam_code=''");
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_academy_exams_code ON academy_exams(exam_code)');

  db.exec('CREATE INDEX IF NOT EXISTS idx_academy_attendance_session ON academy_attendance(session_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_academy_attendance_enrollment ON academy_attendance(enrollment_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_academy_payment_orders_recipient ON academy_payment_orders(recipient_id,status)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_academy_subscriptions_recipient ON academy_subscriptions(recipient_id,status)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_academy_class_sessions_course ON academy_class_sessions(course_id,starts_at)');
  const requirementColumns=new Set(db.prepare('PRAGMA table_info(academy_course_requirements)').all().map(column=>column.name));
  for(const [name,definition] of [
    ['minimum_progress','REAL NOT NULL DEFAULT 100'],
    ['minimum_attendance','REAL NOT NULL DEFAULT 0'],
    ['minimum_final_score','REAL NOT NULL DEFAULT 60']
  ]) {
    if(!requirementColumns.has(name)) db.exec(`ALTER TABLE academy_course_requirements ADD COLUMN ${name} ${definition}`);
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_academy_modules_course_sort ON academy_modules(course_id, sort_order)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_academy_lessons_module_sort ON academy_lessons(module_id, sort_order)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_academy_lesson_progress_enrollment ON academy_lesson_progress(enrollment_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_academy_lesson_progress_lesson ON academy_lesson_progress(lesson_id)');
}

function migrateCRM() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS crm_project_deliveries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES crm_projects(id),
      version_number INTEGER NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      storage_key TEXT,
      original_filename TEXT,
      mime_type TEXT,
      byte_size INTEGER,
      sha256_hash TEXT,
      submitted_by_administrator_id INTEGER REFERENCES administrators(id),
      submitted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
      status TEXT NOT NULL DEFAULT 'SUBMITTED'
        CHECK(status IN ('SUBMITTED','REVISION_REQUESTED','ACCEPTED','REJECTED')),
      accepted_at TEXT,
      rejected_at TEXT,
      rejection_reason TEXT,
      UNIQUE(project_id,version_number)
    );
    CREATE TABLE IF NOT EXISTS crm_project_delivery_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      delivery_id INTEGER NOT NULL REFERENCES crm_project_deliveries(id),
      previous_status TEXT,
      new_status TEXT NOT NULL,
      actor_administrator_id INTEGER REFERENCES administrators(id),
      actor_recipient_id INTEGER REFERENCES recipients(id),
      comment TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE INDEX IF NOT EXISTS idx_crm_project_deliveries_project
      ON crm_project_deliveries(project_id,status);
    CREATE INDEX IF NOT EXISTS idx_crm_project_delivery_history_delivery
      ON crm_project_delivery_history(delivery_id,created_at);
  `);

  const customerDocumentColumns = new Set(db.prepare('PRAGMA table_info(crm_customer_documents)').all().map(column => column.name));
  if (!customerDocumentColumns.has('category_id')) {
    db.exec('ALTER TABLE crm_customer_documents ADD COLUMN category_id INTEGER REFERENCES document_categories(id)');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_crm_customer_documents_recipient_category ON crm_customer_documents(recipient_id,category_id,created_at)');

  const recipientColumns = new Set(db.prepare('PRAGMA table_info(recipients)').all().map(column => column.name));
  for (const [name, definition] of [
    ['whatsapp', 'TEXT'],
    ['country', 'TEXT'],
    ['city', 'TEXT'],
    ['address', 'TEXT'],
    ['account_type', "TEXT NOT NULL DEFAULT 'INDIVIDUAL'"],
    ['account_status', "TEXT NOT NULL DEFAULT 'ACTIVE'"]
  ]) {
    if (!recipientColumns.has(name)) db.exec(`ALTER TABLE recipients ADD COLUMN ${name} ${definition}`);
  }

  db.exec(`
    INSERT INTO crm_customer_profiles (recipient_id,username,whatsapp,country,city,address,account_type)
    SELECT id,recipient_id,whatsapp,country,city,address,account_type
    FROM recipients
    WHERE id NOT IN (SELECT recipient_id FROM crm_customer_profiles)
  `);

  if (db.prepare('SELECT COUNT(*) AS count FROM crm_service_categories').get().count === 0) {
    const categories = [
      ['Website Development', 'website-development', 'Websites and custom web applications.'],
      ['Graphic Design', 'graphic-design', 'Logos, posters and visual design.'],
      ['Documents and Education', 'documents-education', 'Documents, CVs and educational services.'],
      ['Marketing', 'marketing', 'Social media and digital marketing.'],
      ['Other Services', 'other-services', 'Additional customer services.']
    ];
    const insert = db.prepare('INSERT INTO crm_service_categories (name,slug,description,sort_order,is_active) VALUES (?, ?, ?, ?, 1)');
    categories.forEach((item,index)=>insert.run(item[0],item[1],item[2],(index+1)*10));
  }
  if (db.prepare('SELECT COUNT(*) AS count FROM crm_services').get().count === 0) {
    const categories = Object.fromEntries(db.prepare('SELECT slug,id FROM crm_service_categories').all().map(row=>[row.slug,row.id]));
    const insert=db.prepare(`
      INSERT INTO crm_services (category_id,name,slug,description,indicative_price_minor,estimated_days,is_active)
      VALUES (?, ?, ?, ?, ?, ?, 1)
    `);
    [
      ['website-development','Business Website','business-website','Professional business website.',500000,14],
      ['website-development','Portfolio Website','portfolio-website','Personal portfolio website.',300000,10],
      ['graphic-design','Logo Design','logo-design','Custom brand logo.',150000,5],
      ['graphic-design','Poster and Banner','poster-banner','Print and digital poster design.',50000,3],
      ['documents-education','CV and Resume','cv-resume','Professional CV or resume.',25000,3],
      ['marketing','Social Media Management','social-media-management','Ongoing social media management.',100000,30]
    ].forEach(item=>insert.run(categories[item[0]],item[1],item[2],item[3],item[4],item[5]));
  }
}

function migrateUnifiedIdentity() {
 const roleNames=['SUPER_ADMIN','ADMIN','DEPARTMENT_MANAGER','STAFF','INSTRUCTOR','STUDENT','CUSTOMER','VERIFIED_MEMBER','PARTNER'];
 const preferenceColumns=new Set(db.prepare('PRAGMA table_info(unified_user_preferences)').all().map(column=>column.name));
 if(!preferenceColumns.has('theme'))db.exec("ALTER TABLE unified_user_preferences ADD COLUMN theme TEXT NOT NULL DEFAULT 'light'");
 if(!preferenceColumns.has('dashboard_layout'))db.exec("ALTER TABLE unified_user_preferences ADD COLUMN dashboard_layout TEXT NOT NULL DEFAULT '{}'");
 if(!preferenceColumns.has('accessibility_preferences'))db.exec("ALTER TABLE unified_user_preferences ADD COLUMN accessibility_preferences TEXT NOT NULL DEFAULT '{}'");
 const roleDescriptions={
   SUPER_ADMIN:'Full protected platform administration',
   ADMIN:'Administrative platform access',
   DEPARTMENT_MANAGER:'Department resource management',
   STAFF:'Operational staff access',
   INSTRUCTOR:'Assigned-course teaching access',
   STUDENT:'Student learning access',
   CUSTOMER:'Customer service and CRM access',
   VERIFIED_MEMBER:'Verified public membership',
   PARTNER:'Partner organization access'
 };
 const roleInsert=db.prepare(`
   INSERT INTO unified_role_definitions (name,description,is_system_role)
   VALUES (?, ?, 1)
   ON CONFLICT(name) DO UPDATE SET description=excluded.description
 `);
 for(const name of roleNames) roleInsert.run(name,roleDescriptions[name]);

 const permissions=[
   'account.view','account.update.self','account.update.any','account.suspend','account.restore',
   'role.view','role.assign','permission.manage','profile.view.private','profile.manage',
   'academy.manage','academy.teach','academy.learn','crm.manage','crm.customer.view',
   'verification.manage','verification.view','finance.view','finance.manage','support.manage','reports.view'
 ];
 const permissionInsert=db.prepare(`
   INSERT INTO unified_permission_definitions (name,description)
   VALUES (?,?)
   ON CONFLICT(name) DO NOTHING
 `);
 for(const permission of permissions) permissionInsert.run(permission,permission);

 const rolePermissionMap={
   SUPER_ADMIN:['*'],
   ADMIN:['account.view','account.update.any','profile.view.private','profile.manage','academy.manage','crm.manage','crm.customer.view','verification.manage','verification.view','finance.manage','support.manage','reports.view'],
   DEPARTMENT_MANAGER:['account.view','profile.view.private','academy.manage','crm.manage','support.manage','reports.view'],
   STAFF:['account.view','crm.customer.view','support.manage','profile.view.private'],
   INSTRUCTOR:['academy.teach','academy.learn','profile.manage','account.update.self'],
   STUDENT:['academy.learn','profile.manage','account.update.self'],
   CUSTOMER:['crm.customer.view','profile.manage','account.update.self'],
   VERIFIED_MEMBER:['verification.view','profile.manage','account.update.self'],
   PARTNER:['profile.manage','account.update.self']
 };
 for(const [roleName,permissionNames] of Object.entries(rolePermissionMap)){
   const role=db.prepare('SELECT id FROM unified_role_definitions WHERE name=?').get(roleName);
   if(!role) continue;
   for(const permissionName of permissionNames){
     if(permissionName==='*') continue;
     const permission=db.prepare('SELECT id FROM unified_permission_definitions WHERE name=?').get(permissionName);
     if(permission) db.prepare(`
       INSERT OR IGNORE INTO unified_role_permissions (role_id,permission_id)
       VALUES (?,?)
     `).run(role.id,permission.id);
   }
 }

 for(const recipient of db.prepare('SELECT * FROM recipients').all()){
   let identity=db.prepare('SELECT id FROM unified_user_identities WHERE recipient_id=?').get(recipient.id);
   if(!identity){
     const username=recipient.recipient_id;
     const insert=db.prepare(`
       INSERT INTO unified_user_identities (
         username,normalized_email,recipient_id,full_name,phone,country,city,profile_photo_path,
         public_profile_url,profile_visibility,profile_completion_percent,account_status,
         email_verified,phone_verified,verified_member,last_login_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PRIVATE', 0, 'ACTIVE', ?, ?, 0, NULL)
     `).run(
       username,(recipient.email||null)?.toLowerCase()||null,recipient.id,recipient.full_name,
       recipient.phone||null,recipient.country||null,recipient.city||null,recipient.profile_photo_path||null,
       `/members/${username}`,0,0
     );
     identity={id:Number(insert.lastInsertRowid)};
   }
   const accountType=String(recipient.account_type||'').toUpperCase();
   const roles=[];
   if(accountType==='STUDENT'||db.prepare('SELECT id FROM academy_enrollments WHERE recipient_id=? LIMIT 1').get(recipient.id)) roles.push('STUDENT');
   if(accountType==='PARTNER') roles.push('PARTNER');
   if(['','INDIVIDUAL','BUSINESS','ORGANIZATION','OTHER','CUSTOMER'].includes(accountType)||
      db.prepare('SELECT id FROM crm_orders WHERE recipient_id=? LIMIT 1').get(recipient.id)) roles.push('CUSTOMER');
   const existingRole=db.prepare('SELECT 1 FROM unified_user_roles WHERE identity_id=? LIMIT 1').get(identity.id);
   if(!roles.length&&!existingRole) roles.push('CUSTOMER');
   for(const roleName of roles){
     const role=db.prepare('SELECT id FROM unified_role_definitions WHERE name=?').get(roleName);
     if(role) db.prepare('INSERT OR IGNORE INTO unified_user_roles (identity_id,role_id) VALUES (?,?)').run(identity.id,role.id);
   }
 }

 for(const administrator of db.prepare(`
   SELECT a.*,r.name AS role_name
   FROM administrators a JOIN roles r ON r.id=a.role_id
 `).all()){
   let identity=db.prepare('SELECT id FROM unified_user_identities WHERE administrator_id=?').get(administrator.id);
   if(!identity){
     const insert=db.prepare(`
       INSERT INTO unified_user_identities (
         username,normalized_email,administrator_id,full_name,profile_visibility,
         profile_completion_percent,account_status,email_verified,phone_verified,verified_member
       ) VALUES (?, ?, ?, ?, 'PRIVATE', 100, ?, 0, 0, 1)
     `).run(
       administrator.email.split('@')[0],administrator.email.toLowerCase(),administrator.id,
       administrator.full_name,administrator.is_active===1?'ACTIVE':'SUSPENDED'
     );
     identity={id:Number(insert.lastInsertRowid)};
   }
   const roleName=roleNames.includes(administrator.role_name)?administrator.role_name:
     administrator.role_name==='ACADEMY_ADMIN'?'ADMIN':'STAFF';
   const role=db.prepare('SELECT id FROM unified_role_definitions WHERE name=?').get(roleName);
   if(role) db.prepare('INSERT OR IGNORE INTO unified_user_roles (identity_id,role_id) VALUES (?,?)').run(identity.id,role.id);
 }
}

function migrateOrganization() {
  const columns=new Set(db.prepare('PRAGMA table_info(unified_departments)').all().map(column=>column.name));
  for(const [name,definition] of [
    ['department_code','TEXT'],
    ['division_id','INTEGER REFERENCES organization_divisions(id)'],
    ['parent_department_id','INTEGER REFERENCES unified_departments(id)'],
    ['head_identity_id','INTEGER REFERENCES unified_user_identities(id)'],
    ['manager_identity_id','INTEGER REFERENCES unified_user_identities(id)'],
    ['status','TEXT NOT NULL DEFAULT \'ACTIVE\''],
    ['objectives','TEXT'],
    ['budget_reference','TEXT']
  ]) {
    if(!columns.has(name)) db.exec(`ALTER TABLE unified_departments ADD COLUMN ${definition.includes('REFERENCES') ? name+' '+definition : name+' '+definition}`);
  }

  const divisions=[
    ['Executive & Administration','executive-administration'],
    ['Technology & Information Technology','technology-it'],
    ['Education & Training','education-training'],
    ['Verification & Credentials','verification-credentials'],
    ['Creative & Design','creative-design'],
    ['Marketing & Media','marketing-media'],
    ['Finance & Accounts','finance-accounts'],
    ['Human Resources','human-resources'],
    ['Customer Support','customer-support'],
    ['Partnerships & Business Development','partnerships-business-development'],
    ['Project Management & Operations','project-management-operations'],
    ['AI & Automation','ai-automation'],
    ['Research & Innovation','research-innovation'],
    ['Community & Membership','community-membership'],
    ['Legal, Compliance & Quality Assurance','legal-compliance-quality'],
    ['Analytics & Reporting','analytics-reporting']
  ];
  const divisionInsert=db.prepare(`
    INSERT INTO organization_divisions (name,slug,description,status)
    VALUES (?, ?, ?, 'ACTIVE')
    ON CONFLICT(slug) DO NOTHING
  `);
  for(const division of divisions) divisionInsert.run(division[0],division[1],'Official Infinity Creators division.');

  const departmentSeeds=[
    ['Executive Office','executive-administration','Executive Office'],
    ['General Administration','executive-administration','General Administration'],
    ['Strategic Planning','executive-administration','Strategic Planning'],
    ['Organizational Governance','executive-administration','Organizational Governance'],
    ['Administrative Operations','executive-administration','Administrative Operations'],
    ['Web Development','technology-it','Web Development'],
    ['Software Development','technology-it','Software Development'],
    ['IT Support','technology-it','IT Support'],
    ['Database Management','technology-it','Database Management'],
    ['Infrastructure','technology-it','Infrastructure'],
    ['Cybersecurity','technology-it','Cybersecurity'],
    ['Technical Research','technology-it','Technical Research'],
    ['Skills Academy','education-training','Skills Academy'],
    ['Course Development','education-training','Course Development'],
    ['Instructor Management','education-training','Instructor Management'],
    ['Student Affairs','education-training','Student Affairs'],
    ['Examination Department','education-training','Examination Department'],
    ['Academic Records','education-training','Academic Records'],
    ['Certificate Verification','verification-credentials','Certificate Verification'],
    ['Diploma Verification','verification-credentials','Diploma Verification'],
    ['Identity and QR Verification','verification-credentials','Identity and QR Verification'],
    ['Credential Issuance','verification-credentials','Credential Issuance'],
    ['Records Validation','verification-credentials','Records Validation'],
    ['Graphic Design','creative-design','Graphic Design'],
    ['Logo Design','creative-design','Logo Design'],
    ['Website Design','creative-design','Website Design'],
    ['UI/UX Design','creative-design','UI/UX Design'],
    ['Video and Image Editing','creative-design','Video and Image Editing'],
    ['Branding','creative-design','Branding'],
    ['Digital Marketing','marketing-media','Digital Marketing'],
    ['Social Media','marketing-media','Social Media'],
    ['Advertising','marketing-media','Advertising'],
    ['Content Creation','marketing-media','Content Creation'],
    ['Public Relations','marketing-media','Public Relations'],
    ['Media Publications','marketing-media','Media Publications'],
    ['Accounting','finance-accounts','Accounting'],
    ['Billing','finance-accounts','Billing'],
    ['Payments','finance-accounts','Payments'],
    ['Budgeting','finance-accounts','Budgeting'],
    ['Financial Reporting','finance-accounts','Financial Reporting'],
    ['Expense Management','finance-accounts','Expense Management'],
    ['Recruitment','human-resources','Recruitment'],
    ['Employee Records','human-resources','Employee Records'],
    ['Staff Management','human-resources','Staff Management'],
    ['Performance Management','human-resources','Performance Management'],
    ['Training','human-resources','Training'],
    ['Leave Administration','human-resources','Leave Administration'],
    ['Customer Care','customer-support','Customer Care'],
    ['Helpdesk','customer-support','Helpdesk'],
    ['Complaint Management','customer-support','Complaint Management'],
    ['Technical Support','customer-support','Technical Support'],
    ['Customer Feedback','customer-support','Customer Feedback'],
    ['Business Partnerships','partnerships-business-development','Business Partnerships'],
    ['Vendor Relations','partnerships-business-development','Vendor Relations'],
    ['Sponsorships','partnerships-business-development','Sponsorships'],
    ['Business Development','partnerships-business-development','Business Development'],
    ['Client Relations','partnerships-business-development','Client Relations'],
    ['Project Planning','project-management-operations','Project Planning'],
    ['Task Management','project-management-operations','Task Management'],
    ['Quality Assurance','project-management-operations','Quality Assurance'],
    ['Operational Management','project-management-operations','Operational Management'],
    ['Delivery Management','project-management-operations','Delivery Management'],
    ['AI Development','ai-automation','AI Development'],
    ['Automation','ai-automation','Automation'],
    ['AI Research','ai-automation','AI Research'],
    ['Intelligent Assistance','ai-automation','Intelligent Assistance'],
    ['Workflow Automation','ai-automation','Workflow Automation'],
    ['Product Research','research-innovation','Product Research'],
    ['Technology Research','research-innovation','Technology Research'],
    ['New Initiatives','research-innovation','New Initiatives'],
    ['Innovation Projects','research-innovation','Innovation Projects'],
    ['Member Relations','community-membership','Member Relations'],
    ['Community Management','community-membership','Community Management'],
    ['Membership Services','community-membership','Membership Services'],
    ['Events','community-membership','Events'],
    ['Legal Documentation','legal-compliance-quality','Legal Documentation'],
    ['Compliance','legal-compliance-quality','Compliance'],
    ['Policies','legal-compliance-quality','Policies'],
    ['Internal Audits','legal-compliance-quality','Internal Audits'],
    ['Quality Control','legal-compliance-quality','Quality Control'],
    ['Business Intelligence','analytics-reporting','Business Intelligence'],
    ['Operational Reports','analytics-reporting','Operational Reports'],
    ['Performance Analytics','analytics-reporting','Performance Analytics'],
    ['Data Management','analytics-reporting','Data Management']
  ];
  const departmentInsert=db.prepare(`
    INSERT INTO unified_departments (
      name,slug,description,is_active,department_code,division_id,status
    ) VALUES (?, ?, ?, 1, ?, ?, 'ACTIVE')
    ON CONFLICT(name) DO NOTHING
  `);
  for(const department of departmentSeeds){
    const division=db.prepare('SELECT id FROM organization_divisions WHERE slug=?').get(department[1]);
    const code=department[0].toUpperCase().replace(/[^A-Z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,30);
    departmentInsert.run(department[0],department[0].toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,''),department[2],code,division?.id||null);
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_org_departments_status ON unified_departments(status)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_org_tasks_department_status ON organization_tasks(department_id,status)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_org_leave_employee_status ON organization_leave_requests(employee_id,status)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_org_documents_department ON organization_internal_documents(department_id,approval_status)');
}

function migrateFinance() {
  const accounts=[
    ['1000','Cash','ASSET','DEBIT','PKR'],
    ['1010','Bank Accounts','ASSET','DEBIT','PKR'],
    ['1020','Payment Gateway Balances','ASSET','DEBIT','PKR'],
    ['1100','Accounts Receivable','ASSET','DEBIT','PKR'],
    ['2000','Accounts Payable','LIABILITY','CREDIT','PKR'],
    ['2010','Customer Advances','LIABILITY','CREDIT','PKR'],
    ['2020','Refund Liabilities','LIABILITY','CREDIT','PKR'],
    ['2030','Taxes Payable','LIABILITY','CREDIT','PKR'],
    ['3000','Owner Capital','EQUITY','CREDIT','PKR'],
    ['3100','Retained Earnings','EQUITY','CREDIT','PKR'],
    ['4000','Service Revenue','INCOME','CREDIT','PKR'],
    ['4100','Academy Course Revenue','INCOME','CREDIT','PKR'],
    ['4200','Subscription Revenue','INCOME','CREDIT','PKR'],
    ['4300','Certificate Revenue','INCOME','CREDIT','PKR'],
    ['4050','Sales Returns and Refunds','INCOME','DEBIT','PKR'],
    ['5000','Operating Expenses','EXPENSE','DEBIT','PKR'],
    ['5100','Salaries and Contractor Payments','EXPENSE','DEBIT','PKR'],
    ['5200','Payment Gateway Charges','EXPENSE','DEBIT','PKR'],
    ['5300','Marketing','EXPENSE','DEBIT','PKR']
  ];
  const insert=db.prepare(`
    INSERT INTO finance_accounts (code,name,category,normal_balance,currency,is_active)
    VALUES (?, ?, ?, ?, ?, 1)
    ON CONFLICT(code) DO NOTHING
  `);
  for(const account of accounts)insert.run(...account);

  const refundColumns = new Set(db.prepare('PRAGMA table_info(finance_refunds)').all().map(column => column.name));
  if (!refundColumns.has('evidence_reference')) {
    db.exec('ALTER TABLE finance_refunds ADD COLUMN evidence_reference TEXT');
  }
  if (!refundColumns.has('requester_recipient_id')) {
    db.exec('ALTER TABLE finance_refunds ADD COLUMN requester_recipient_id INTEGER REFERENCES recipients(id)');
  }
  const refundHistoryColumns = new Set(db.prepare('PRAGMA table_info(finance_refund_history)').all().map(column => column.name));
  if (!refundHistoryColumns.has('actor_identity_id')) {
    db.exec('ALTER TABLE finance_refund_history ADD COLUMN actor_identity_id INTEGER REFERENCES unified_user_identities(id)');
  }
  if (!refundHistoryColumns.has('actor_recipient_id')) {
    db.exec('ALTER TABLE finance_refund_history ADD COLUMN actor_recipient_id INTEGER REFERENCES recipients(id)');
  }
  const expenseColumns = new Set(db.prepare('PRAGMA table_info(finance_expenses)').all().map(column => column.name));
  if (!expenseColumns.has('journal_entry_id')) {
    db.exec('ALTER TABLE finance_expenses ADD COLUMN journal_entry_id INTEGER REFERENCES finance_journal_entries(id)');
  }
  const payrollColumns = new Set(db.prepare('PRAGMA table_info(finance_payroll_records)').all().map(column => column.name));
  for (const [name, definition] of [
    ['created_by','INTEGER REFERENCES administrators(id)'],
    ['reviewed_by','INTEGER REFERENCES administrators(id)'],
    ['reviewed_at','TEXT'],
    ['finalized_by','INTEGER REFERENCES administrators(id)'],
    ['finalized_at','TEXT'],
    ['journal_entry_id','INTEGER REFERENCES finance_journal_entries(id)']
  ]) {
    if (!payrollColumns.has(name)) db.exec(`ALTER TABLE finance_payroll_records ADD COLUMN ${name} ${definition}`);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS finance_refund_evidence (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      refund_id INTEGER NOT NULL REFERENCES finance_refunds(id),
      storage_key TEXT NOT NULL UNIQUE,
      original_filename TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      byte_size INTEGER NOT NULL CHECK(byte_size>0 AND byte_size<=10485760),
      sha256_hash TEXT NOT NULL,
      uploaded_by_administrator_id INTEGER REFERENCES administrators(id),
      uploaded_by_recipient_id INTEGER REFERENCES recipients(id),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
      CHECK (
        (uploaded_by_administrator_id IS NOT NULL AND uploaded_by_recipient_id IS NULL) OR
        (uploaded_by_administrator_id IS NULL AND uploaded_by_recipient_id IS NOT NULL)
      )
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_finance_refunds_provider_reference
      ON finance_refunds(provider_reference) WHERE provider_reference IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_finance_refund_evidence_refund ON finance_refund_evidence(refund_id,created_at);
    CREATE TABLE IF NOT EXISTS finance_expense_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      expense_id INTEGER NOT NULL REFERENCES finance_expenses(id),
      previous_status TEXT,
      new_status TEXT NOT NULL,
      actor_administrator_id INTEGER REFERENCES administrators(id),
      comment TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE TABLE IF NOT EXISTS finance_payroll_profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL UNIQUE REFERENCES organization_employees(id),
      base_salary_minor INTEGER NOT NULL CHECK(base_salary_minor>=0),
      currency TEXT NOT NULL DEFAULT 'PKR',
      effective_from TEXT NOT NULL,
      effective_to TEXT,
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','INACTIVE')),
      created_by INTEGER REFERENCES administrators(id),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE TABLE IF NOT EXISTS finance_payroll_profile_components (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      profile_id INTEGER NOT NULL REFERENCES finance_payroll_profiles(id),
      component_type TEXT NOT NULL CHECK(component_type IN ('EARNING','DEDUCTION')),
      name TEXT NOT NULL,
      amount_minor INTEGER NOT NULL CHECK(amount_minor>=0),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE TABLE IF NOT EXISTS finance_payroll_record_components (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payroll_id INTEGER NOT NULL REFERENCES finance_payroll_records(id),
      component_type TEXT NOT NULL CHECK(component_type IN ('EARNING','DEDUCTION')),
      name TEXT NOT NULL,
      amount_minor INTEGER NOT NULL CHECK(amount_minor>=0),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE TABLE IF NOT EXISTS finance_payroll_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payroll_id INTEGER NOT NULL REFERENCES finance_payroll_records(id),
      previous_status TEXT,
      new_status TEXT NOT NULL,
      actor_administrator_id INTEGER REFERENCES administrators(id),
      comment TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE TABLE IF NOT EXISTS finance_payroll_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payroll_id INTEGER NOT NULL UNIQUE REFERENCES finance_payroll_records(id),
      amount_minor INTEGER NOT NULL CHECK(amount_minor>=0),
      currency TEXT NOT NULL DEFAULT 'PKR',
      payment_reference TEXT NOT NULL,
      paid_by INTEGER REFERENCES administrators(id),
      paid_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
      UNIQUE(payment_reference)
    );
    CREATE INDEX IF NOT EXISTS idx_finance_expense_history_expense ON finance_expense_history(expense_id,created_at);
    CREATE INDEX IF NOT EXISTS idx_finance_payroll_employee_period ON finance_payroll_records(employee_id,period_starts_at,period_ends_at);
    CREATE INDEX IF NOT EXISTS idx_finance_payroll_history_record ON finance_payroll_history(payroll_id,created_at);
  `);

  const periodCount=db.prepare('SELECT COUNT(*) AS count FROM finance_financial_periods').get().count;
  if(periodCount===0){
    const now=new Date();
    const start=new Date(now.getFullYear(),now.getMonth(),1).toISOString();
    const end=new Date(now.getFullYear(),now.getMonth()+1,0,23,59,59).toISOString();
    db.prepare('INSERT INTO finance_financial_periods (name,starts_at,ends_at,status) VALUES (?, ?, ?, \'OPEN\')')
      .run(`${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}`,start,end);
  }
}

function migrateSupport() {
  const additions = [
    ['support_tickets', 'sla_paused_at', 'TEXT'],
    ['support_tickets', 'sla_paused_minutes', 'INTEGER NOT NULL DEFAULT 0'],
    ['support_tickets', 'related_document_id', 'INTEGER REFERENCES documents(id)'],
    ['support_ticket_assignment_history', 'previous_department_id', 'INTEGER REFERENCES unified_departments(id)'],
    ['support_ticket_assignment_history', 'new_department_id', 'INTEGER REFERENCES unified_departments(id)'],
    ['support_sla_events', 'cycle_number', 'INTEGER NOT NULL DEFAULT 1'],
    ['support_sla_events', 'completed_at', 'TEXT'],
    ['support_sla_events', 'remaining_minutes', 'INTEGER'],
    ['support_escalations', 'sla_event_id', 'INTEGER REFERENCES support_sla_events(id)'],
    ['help_articles', 'reviewed_by_identity_id', 'INTEGER REFERENCES unified_user_identities(id)'],
    ['help_articles', 'reviewed_at', 'TEXT'],
    ['help_articles', 'view_count', 'INTEGER NOT NULL DEFAULT 0'],
    ['support_complaints', 'department_id', 'INTEGER REFERENCES unified_departments(id)'],
    ['support_complaints', 'severity', "TEXT NOT NULL DEFAULT 'NORMAL'"]
  ];
  for (const [table, name, definition] of additions) {
    const columns = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(column => column.name));
    if (!columns.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS support_ticket_categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE TABLE IF NOT EXISTS support_ticket_priorities (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE TABLE IF NOT EXISTS support_complaint_categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE TABLE IF NOT EXISTS support_notification_preferences (
      identity_id INTEGER PRIMARY KEY REFERENCES unified_user_identities(id),
      tickets_enabled INTEGER NOT NULL DEFAULT 1 CHECK(tickets_enabled IN (0,1)),
      complaints_enabled INTEGER NOT NULL DEFAULT 1 CHECK(complaints_enabled IN (0,1)),
      assignments_enabled INTEGER NOT NULL DEFAULT 1 CHECK(assignments_enabled IN (0,1)),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE TABLE IF NOT EXISTS support_sla_calendars (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      department_id INTEGER REFERENCES unified_departments(id),
      timezone TEXT NOT NULL,
      weekly_hours_json TEXT NOT NULL,
      holiday_dates_json TEXT NOT NULL DEFAULT '[]',
      updated_by_identity_id INTEGER REFERENCES unified_user_identities(id),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE TABLE IF NOT EXISTS support_sla_escalation_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      department_id INTEGER REFERENCES unified_departments(id),
      priority TEXT NOT NULL,
      event_type TEXT NOT NULL CHECK(event_type IN ('FIRST_RESPONSE','RESOLUTION')),
      escalated_to_identity_id INTEGER REFERENCES unified_user_identities(id),
      is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE TABLE IF NOT EXISTS support_article_views (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      article_id INTEGER NOT NULL REFERENCES help_articles(id),
      identity_id INTEGER REFERENCES unified_user_identities(id),
      viewed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE TABLE IF NOT EXISTS support_faq_feedback (
      faq_id INTEGER NOT NULL REFERENCES support_faqs(id),
      identity_id INTEGER NOT NULL REFERENCES unified_user_identities(id),
      helpful INTEGER NOT NULL CHECK(helpful IN (0,1)),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
      PRIMARY KEY(faq_id,identity_id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_support_sla_calendar_department
      ON support_sla_calendars(COALESCE(department_id,0));
    CREATE UNIQUE INDEX IF NOT EXISTS idx_support_sla_escalation_rule
      ON support_sla_escalation_rules(COALESCE(department_id,0),priority,event_type);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_support_sla_escalation_event
      ON support_escalations(sla_event_id) WHERE sla_event_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_support_article_views_article
      ON support_article_views(article_id,viewed_at);
  `);

  const duplicateCycle = db.prepare(`
    SELECT 1 FROM support_sla_events
    GROUP BY ticket_id,event_type,cycle_number HAVING COUNT(*)>1 LIMIT 1
  `).get();
  if (!duplicateCycle) {
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_support_sla_event_cycle
      ON support_sla_events(ticket_id,event_type,cycle_number)`);
  }

  const seedOptions = (table, values) => {
    const insert = db.prepare(`INSERT OR IGNORE INTO ${table} (name,is_active,sort_order) VALUES (?,1,?)`);
    values.forEach(([name, order]) => insert.run(name, order));
  };
  seedOptions('support_ticket_categories', [
    ['GENERAL INQUIRY',10],['ACCOUNT PROBLEM',20],['PAYMENT PROBLEM',30],
    ['VERIFICATION PROBLEM',40],['CERTIFICATE PROBLEM',50],['ACADEMY SUPPORT',60],
    ['COURSE ACCESS',70],['ASSIGNMENT PROBLEM',80],['EXAMINATION PROBLEM',90],
    ['TECHNICAL PROBLEM',100],['REFUND REQUEST',110],['COMPLAINT',120]
  ]);
  seedOptions('support_ticket_priorities', [['LOW',10],['NORMAL',20],['HIGH',30],['URGENT',40]]);
  seedOptions('support_complaint_categories', [
    ['SERVICE',10],['ACCOUNT',20],['PAYMENT',30],['STAFF CONDUCT',40],['PRIVACY',50],['OTHER',60]
  ]);

  if(db.prepare('SELECT COUNT(*) AS count FROM help_articles').get().count===0){
    const insert=db.prepare(`
      INSERT INTO help_articles (title,slug,category,summary,content,status,sort_order)
      VALUES (?, ?, ?, ?, ?, 'PUBLISHED', ?)
    `);
    insert.run('Getting Started','getting-started','Getting Started','How to start using Infinity Creators.','Create an account, verify your profile, and use the unified dashboard.',10);
    insert.run('Academy Course Access','academy-course-access','Courses','How to access enrolled courses.','Open Student Dashboard, select your course, and continue from your last lesson.',20);
    insert.run('Payment and Refund Help','payment-and-refund-help','Payments','Understand invoices and refund requests.','Review the invoice and payment history in your account. Refund requests require authorized approval.',30);
  }
  if(db.prepare('SELECT COUNT(*) AS count FROM support_faqs').get().count===0){
    const insert=db.prepare('INSERT INTO support_faqs (category,question,answer,sort_order,is_published) VALUES (?, ?, ?, ?, 1)');
    insert.run('Accounts','How do I reset my password?','Use Forgot Password or visit the account security settings.',10);
    insert.run('Orders','How do I track an order?','Open your customer account and view My Orders.',20);
    insert.run('Academy','How do I continue a course?','Open Student Dashboard and use Continue Learning.',30);
  }
}

function migrateCreativeServices() {
  const additions = [
    ['crm_services', 'currency', "TEXT NOT NULL DEFAULT 'PKR'"],
    ['crm_services', 'pricing_type', "TEXT NOT NULL DEFAULT 'STARTING_AT'"],
    ['crm_services', 'revision_count', 'INTEGER NOT NULL DEFAULT 0'],
    ['crm_services', 'portfolio_json', "TEXT NOT NULL DEFAULT '[]'"],
    ['crm_services', 'image_url', 'TEXT'],
    ['crm_services', 'is_public', 'INTEGER NOT NULL DEFAULT 1'],
    ['crm_services', 'is_featured', 'INTEGER NOT NULL DEFAULT 0'],
    ['crm_orders', 'service_package_id', 'INTEGER REFERENCES service_packages(id)'],
    ['crm_orders', 'promotion_id', 'INTEGER REFERENCES service_promotions(id)'],
    ['crm_orders', 'discount_minor', 'INTEGER NOT NULL DEFAULT 0'],
    ['crm_orders', 'currency', "TEXT NOT NULL DEFAULT 'PKR'"],
    ['crm_orders', 'quote_requested', 'INTEGER NOT NULL DEFAULT 0'],
    ['crm_orders', 'selected_addons_json', "TEXT NOT NULL DEFAULT '[]'"],
    ['crm_orders', 'idempotency_key', 'TEXT'],
    ['service_packages', 'is_public', 'INTEGER NOT NULL DEFAULT 1'],
    ['service_addons', 'is_public', 'INTEGER NOT NULL DEFAULT 1'],
    ['service_promotions', 'per_customer_limit', 'INTEGER NOT NULL DEFAULT 1'],
    ['service_customer_reviews', 'publish_consent', 'INTEGER NOT NULL DEFAULT 0'],
    ['service_delivery_records', 'crm_delivery_id', 'INTEGER REFERENCES crm_project_deliveries(id)'],
    ['finance_invoices', 'crm_quotation_id', 'INTEGER REFERENCES crm_quotations(id)']
  ];
  for (const [table, name, definition] of additions) {
    const columns = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(column => column.name));
    if (!columns.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
  }
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_crm_order_recipient_idempotency
      ON crm_orders(recipient_id,idempotency_key) WHERE idempotency_key IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_finance_invoice_crm_quotation
      ON finance_invoices(crm_quotation_id) WHERE crm_quotation_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_service_delivery_crm_delivery
      ON service_delivery_records(crm_delivery_id) WHERE crm_delivery_id IS NOT NULL;
  `);

  for(const service of db.prepare('SELECT id,name,indicative_price_minor,currency FROM crm_services WHERE is_active=1').all()){
    if(db.prepare('SELECT id FROM service_packages WHERE service_id=? LIMIT 1').get(service.id))continue;
    db.prepare(`
      INSERT INTO service_packages (service_id,name,description,price_minor,currency,delivery_days,revision_count,included_features,support_level,is_active,sort_order)
      VALUES (?, 'Standard', 'Standard configured package.', ?, ?, 7, 2, '[]', 'Standard', 1, 20)
    `).run(service.id,service.indicative_price_minor,service.currency||'PKR');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_crm_services_active_featured ON crm_services(is_active,slug)');
}

function migrateAiAssistant() {
  const defaults = [
    ['enabled', 'true'],
    ['modelName', process.env.AI_MODEL_NAME || 'infinity-creators-qwen2.5-coder:1.5b'],
    ['maxOutputTokens', '256'],
    ['temperature', '0.3'],
    ['contextChars', '7000'],
    ['requestTimeoutMs', '90000'],
    ['maxConcurrent', '1'],
    ['maxQueue', '3'],
    ['guestRatePerMinute', '4'],
    ['userRatePerMinute', '12'],
    ['retentionDays', '90'],
    ['welcomeMessage', "Hello! I'm Infinity Creators AI Assistant. I can help you navigate our platform, understand our services, explore courses, track your orders, and solve technical problems."],
    ['codeAssistanceEnabled', 'true'],
    ['supportEscalationEnabled', 'true'],
    ['knowledgeEnabled', 'true']
  ];
  const insertSetting = db.prepare('INSERT OR IGNORE INTO ai_settings (key,value) VALUES (?,?)');
  for (const setting of defaults) insertSetting.run(...setting);

  try {
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS ai_knowledge_fts USING fts5(title,content);
      CREATE TRIGGER IF NOT EXISTS ai_knowledge_fts_insert AFTER INSERT ON ai_knowledge_documents BEGIN
        INSERT INTO ai_knowledge_fts(rowid,title,content) VALUES (new.id,new.title,new.content);
      END;
      CREATE TRIGGER IF NOT EXISTS ai_knowledge_fts_update AFTER UPDATE OF title,content ON ai_knowledge_documents BEGIN
        DELETE FROM ai_knowledge_fts WHERE rowid=old.id;
        INSERT INTO ai_knowledge_fts(rowid,title,content) VALUES (new.id,new.title,new.content);
      END;
      CREATE TRIGGER IF NOT EXISTS ai_knowledge_fts_delete AFTER DELETE ON ai_knowledge_documents BEGIN
        DELETE FROM ai_knowledge_fts WHERE rowid=old.id;
      END;
      INSERT INTO ai_knowledge_fts(ai_knowledge_fts) VALUES ('rebuild');
    `);
  } catch (error) {
    if (!/fts5|ai_knowledge_fts/i.test(String(error.message))) throw error;
    console.warn('AI full-text index unavailable; the assistant will use bounded SQLite text search.');
  }
}

function migrateOwnerSetup() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS owner_setup_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_key TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      required_action TEXT NOT NULL,
      verification_instructions TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'NOT STARTED'
        CHECK(status IN ('NOT STARTED','IN PROGRESS','CONFIGURED','VERIFIED','BLOCKED')),
      blocker_details TEXT NOT NULL DEFAULT '',
      verification_evidence TEXT NOT NULL DEFAULT '',
      last_verification_date TEXT,
      updated_at TEXT NOT NULL,
      updated_by_administrator_id INTEGER REFERENCES administrators(id)
    );
  `);
  const columns = new Set(db.prepare('PRAGMA table_info(owner_setup_items)').all().map(column => column.name));
  const additions = [
    ['verified_by_administrator_id','INTEGER REFERENCES administrators(id)'],
    ['verified_at','TEXT'],
    ['checked_what','TEXT NOT NULL DEFAULT ""'],
    ['verification_method','TEXT NOT NULL DEFAULT ""'],
    ['evidence_reference','TEXT NOT NULL DEFAULT ""'],
    ['evidence_source','TEXT NOT NULL DEFAULT "OWNER_REPORTED"']
  ];
  for (const [name, definition] of additions) {
    if (!columns.has(name)) db.exec(`ALTER TABLE owner_setup_items ADD COLUMN ${name} ${definition}`);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS owner_setup_verification_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_setup_item_id INTEGER NOT NULL REFERENCES owner_setup_items(id),
      previous_status TEXT,
      status TEXT NOT NULL,
      verified_by_administrator_id INTEGER REFERENCES administrators(id),
      verified_at TEXT NOT NULL,
      checked_what TEXT NOT NULL DEFAULT '',
      verification_method TEXT NOT NULL DEFAULT '',
      evidence_reference TEXT NOT NULL DEFAULT '',
      evidence_source TEXT NOT NULL DEFAULT 'OWNER_REPORTED',
      details TEXT NOT NULL DEFAULT '{}'
    );
  `);
  const items = [
    ['domain-dns','Domain and DNS','Production domain ownership and authoritative DNS configuration','Register or select the production domain and obtain owner control','Verify DNS records resolve to the approved hosting target and record evidence','Configure the domain and expected A/AAAA/CNAME records.'],
    ['hosting','Hosting','Production compute and runtime hosting','Provision a supported hosting environment','Verify HTTPS health, process uptime, logs and persistent mounts','Choose hosting, region, resource limits and operating system.'],
    ['https-tls','HTTPS and TLS','Public TLS certificate and secure request handling','Configure certificate issuance and renewal','Verify a browser connection to the production origin with no certificate or mixed-content errors','Configure TLS at the reverse proxy or hosting platform.'],
    ['environment-secrets','Production environment variables','Production-only secrets and application configuration','Create a secure production environment from the template','Confirm required variables exist and placeholders are rejected','Supply unique secrets locally; never commit or publish them.'],
    ['database-persistence','Database persistence','Persistent, backed-up relational database storage','Configure the database volume or managed database service','Verify restart persistence and integrity checks','Set DATABASE_PATH and a persistent mount or approved managed database target.'],
    ['private-file-storage','Private file storage','Authorized storage for uploads and customer files','Configure private persistent object or volume storage','Download a test file only through authorized routes','Provision private storage outside public web directories.'],
    ['payment-providers','Payment providers','JazzCash, Easypaisa and optional card integration','Obtain merchant accounts and sandbox credentials','Complete authorized sandbox payment, callback, idempotency and reconciliation tests','Do not configure live credentials or conduct real transactions.'],
    ['email','Email','Transactional email delivery','Create and verify an email service account and sender','Send a sandbox/test email and verify SPF, DKIM and delivery status','Use verified templates and a private provider credential.'],
    ['sms','SMS','Transactional SMS delivery','Obtain a provider account and sender approval','Send only approved sandbox test messages','Keep provider credentials private and verify opt-in/privacy requirements.'],
    ['whatsapp','WhatsApp','WhatsApp Business messaging','Register the WhatsApp Business account and approved templates','Complete sandbox/template verification and delivery status testing','Do not send real customer messages without approval.'],
    ['malware-scanning','Malware scanning','Automated scanning of uploaded files','Choose and configure a compatible scanning service','Upload representative benign and test-infected fixtures in an isolated environment','Do not expose scanner administration publicly.'],
    ['ollama-qwen','Ollama and Qwen','Private local AI runtime','Install Ollama and load the provided GGUF model','Verify loopback connectivity, model response, limits and public isolation','Keep the model outside public directories and do not expose Ollama publicly.'],
    ['monitoring','Monitoring','Application, database and infrastructure monitoring','Configure health checks, logs and alert recipients','Trigger a safe test alert and verify escalation','No monitoring integration is currently verified.'],
    ['automatic-backups','Automatic backups','Scheduled database and upload backups','Configure a monitored schedule and retention policy','Review a successful backup log and checksum','Store copies outside the application host.'],
    ['restore-drills','Restore drills','Isolated backup restoration validation','Create a restore runbook and isolated test target','Perform restore and foreign-key/integrity checks','Never overwrite production records.'],
    ['security-testing','Security testing','Access-control and penetration testing','Obtain authorization and complete a security test plan','Review findings and retained remediation evidence','External penetration testing is still required.'],
    ['legal-compliance','Legal and compliance review','Privacy, terms, refunds and local regulatory review','Obtain qualified legal and business review','Record dated written approval for applicable policies','External professional review is required.']
  ];
  const now = new Date().toISOString();
  const insert = db.prepare(`
    INSERT OR IGNORE INTO owner_setup_items
      (item_key,title,description,required_action,verification_instructions,status,blocker_details,updated_at)
    VALUES (?, ?, ?, ?, ?, 'NOT STARTED', ?, ?)
  `);
  for (const item of items) insert.run(item[0],item[1],item[2],item[3],item[4],item[5],now);
}

function seedData() {
  const roleCount = db.prepare('SELECT COUNT(*) AS count FROM roles').get().count;
  if (roleCount === 0) {
    const insert = db.prepare('INSERT INTO roles (name, permissions) VALUES (?, ?)');
    insert.run('SUPER_ADMIN', JSON.stringify(['*']));
    insert.run('ACADEMY_ADMIN', JSON.stringify(['academy:*','recipients:read','documents:read','audit:read']));
    insert.run('DOCUMENT_ISSUER', JSON.stringify(['documents:create','documents:update','recipients:read','categories:read']));
    insert.run('DOCUMENT_APPROVER', JSON.stringify(['documents:approve','documents:read','documents:update']));
    insert.run('VERIFICATION_OFFICER', JSON.stringify(['documents:read','verification:read','recipients:read']));
    insert.run('RECIPIENT_MANAGER', JSON.stringify(['recipients:*','documents:read']));
    insert.run('READ_ONLY_AUDITOR', JSON.stringify(['documents:read','recipients:read','audit:read','analytics:read']));
  }
  if (!db.prepare("SELECT id FROM roles WHERE name='ACADEMY_ADMIN'").get()) {
    db.prepare('INSERT INTO roles (name,permissions) VALUES (?,?)')
      .run('ACADEMY_ADMIN', JSON.stringify(['academy:*','recipients:read','documents:read','audit:read']));
  }
  if (!db.prepare("SELECT id FROM roles WHERE name='INSTRUCTOR'").get()) {
    db.prepare('INSERT INTO roles (name,permissions) VALUES (?,?)')
      .run('INSTRUCTOR', JSON.stringify(['academy:read','academy:manage','recipients:read','attendance:*']));
  }
  if (!db.prepare("SELECT id FROM roles WHERE name='ADMIN'").get()) {
    db.prepare('INSERT INTO roles (name,permissions) VALUES (?,?)')
      .run('ADMIN', JSON.stringify(['*']));
  }
  if (!db.prepare("SELECT id FROM roles WHERE name='DEPARTMENT_MANAGER'").get()) {
    db.prepare('INSERT INTO roles (name,permissions) VALUES (?,?)')
      .run('DEPARTMENT_MANAGER', JSON.stringify(['account.view','profile.view.private','support.manage','crm:manage','reports:view']));
  }
  if (!db.prepare("SELECT id FROM roles WHERE name='STAFF'").get()) {
    db.prepare('INSERT INTO roles (name,permissions) VALUES (?,?)')
      .run('STAFF', JSON.stringify(['account.view','profile.view.private','support.manage','crm:manage']));
  }

  const categoryCount = db.prepare('SELECT COUNT(*) AS count FROM document_categories').get().count;
  if (categoryCount === 0) {
    const insert = db.prepare('INSERT INTO document_categories (name, document_prefix, sort_order) VALUES (?, ?, ?)');
    const categories = [
      ['Certificate', 'IC-CERT', 10],
      ['Diploma', 'IC-DIP', 20],
      ['Award', 'IC-AWARD', 30],
      ['Letter', 'IC-LETTER', 40],
      ['Training Record', 'IC-TRAIN', 50],
      ['Digital Badge', 'IC-BADGE', 60],
      ['Professional Record', 'IC-REC', 70],
      ['Custom Document', 'IC-DOC', 80]
    ];
    for (const category of categories) insert.run(...category);
  }

  const settings = [
    ['organization_name', 'Infinity Creators'],
    ['tagline', 'YOUR TASK, OUR DUTY'],
    ['website_url', process.env.APP_URL || 'http://localhost:3000'],
    ['default_language', 'en'],
    ['timezone', 'UTC'],
    ['date_format', 'YYYY-MM-DD']
  ];
  const insertSetting = db.prepare(`
    INSERT INTO settings (key, value)
    VALUES (?, ?)
    ON CONFLICT(key) DO NOTHING
  `);
  for (const setting of settings) insertSetting.run(...setting);

  seedAcademy();
}

function seedAcademy() {
  const categoryCount = db.prepare('SELECT COUNT(*) AS count FROM academy_categories').get().count;
  if (categoryCount === 0) {
    const insertCategory = db.prepare(`
      INSERT INTO academy_categories (name,slug,description,sort_order,is_active)
      VALUES (?, ?, ?, ?, 1)
    `);
    [
      ['Computer Skills', 'computer-skills', 'Digital literacy and essential computer workflows.', 10],
      ['Web Development', 'web-development', 'HTML, CSS, JavaScript and modern web foundations.', 20],
      ['Office Productivity', 'office-productivity', 'Microsoft Word, Excel and PowerPoint skills.', 30],
      ['Graphic Design', 'graphic-design', 'Visual design, branding and practical creative work.', 40],
      ['Programming', 'programming', 'Programming fundamentals and problem-solving with Python.', 50]
    ].forEach(category => insertCategory.run(...category));
  }

  const courseCount = db.prepare('SELECT COUNT(*) AS count FROM academy_courses').get().count;
  if (courseCount === 0) {
    const categories = Object.fromEntries(db.prepare(
      'SELECT slug,id FROM academy_categories'
    ).all().map(row => [row.slug, row.id]));
    const insertCourse = db.prepare(`
      INSERT INTO academy_courses (
        category_id,slug,title,description,learning_objectives,difficulty,duration_minutes,
        access_type,price_minor,currency,status,is_featured
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'FREE', 0, 'USD', 'PUBLISHED', ?)
    `);
    [
      ['computer-skills', 'computer-fundamentals', 'Computer Fundamentals',
        'Build a reliable foundation in computer use, file management, internet safety and digital productivity.',
        '["Identify core computer hardware and software","Organize digital files","Use safe internet practices","Complete basic productivity tasks"]',
        'BEGINNER', 480, 1],
      ['web-development', 'web-development', 'Web Development',
        'Learn to build responsive web pages with HTML, CSS and JavaScript through practical projects.',
        '["Build semantic HTML pages","Create responsive layouts","Use JavaScript for interactions","Complete a working website project"]',
        'BEGINNER', 1200, 1],
      ['office-productivity', 'microsoft-office-professional', 'Microsoft Office Professional',
        'Develop practical Word, Excel and PowerPoint skills for professional documents and presentations.',
        '["Create formatted Word documents","Analyze data in Excel","Build professional presentations","Complete office productivity tasks"]',
        'BEGINNER', 900, 1],
      ['graphic-design', 'graphic-design', 'Graphic Design',
        'Learn visual hierarchy, typography, layout and practical design workflows.',
        '["Apply design principles","Create visual layouts","Use typography effectively","Produce a polished poster"]',
        'BEGINNER', 800, 1],
      ['programming', 'python-programming', 'Python Programming',
        'Learn Python fundamentals, data handling and practical problem-solving through projects.',
        '["Write basic Python programs","Use variables and control flow","Work with collections","Build a working calculator project"]',
        'BEGINNER', 1000, 1]
    ].forEach(course => {
      const [categorySlug, slug, title, description, objectives, difficulty, duration, featured] =
        course;
      insertCourse.run(categories[categorySlug], slug, title, description, objectives, difficulty, duration, featured);
    });
  }

  seedAcademyLearning();
}

function seedAcademyLearning() {
  const courses = db.prepare(`
    SELECT id,slug,title,description
    FROM academy_courses
    WHERE status='PUBLISHED'
  `).all();
  const insertModule = db.prepare(`
    INSERT INTO academy_modules (
      course_id,title,description,sort_order,is_published,is_archived,prerequisite_module_ids
    ) VALUES (?, ?, ?, 10, 1, 0, '[]')
  `);
  const insertLesson = db.prepare(`
    INSERT INTO academy_lessons (
      module_id,course_id,title,summary,content,lesson_type,learning_objectives,
      prerequisite_lesson_ids,duration_minutes,sort_order,is_preview,is_published,is_archived
    ) VALUES (?, ?, ?, ?, ?, 'TEXT', ?, '[]', ?, ?, 0, 1, 0)
  `);

  for (const course of courses) {
    const existingModule = db.prepare(
      'SELECT id FROM academy_modules WHERE course_id=? ORDER BY sort_order LIMIT 1'
    ).get(course.id);
    if (existingModule) continue;
    const moduleResult = insertModule.run(
      course.id,
      'Getting Started',
      `Core concepts and practical foundations for ${course.title}.`
    );
    const moduleId = Number(moduleResult.lastInsertRowid);
    insertLesson.run(
      moduleId, course.id, 'Course Orientation',
      'Understand the course goals and how to complete the lessons.',
      `<h2>Welcome to ${course.title}</h2><p>${course.description}</p><h3>How to learn</h3><p>Read each lesson, complete the practical steps, and mark the lesson complete only when you can explain the key concept.</p>`,
      JSON.stringify(['Understand the course goals', 'Prepare to follow the practical activities']),
      10, 10
    );
    insertLesson.run(
      moduleId, course.id, 'Essential Concepts',
      'Review the foundational concepts used throughout the course.',
      '<h2>Essential Concepts</h2><p>Take notes as you read. Focus on the vocabulary, principles, and workflow used in this course.</p><h3>Practice</h3><ul><li>Write one example in your own words.</li><li>Identify a real situation where the concept applies.</li><li>Explain the result you want to achieve.</li></ul>',
      JSON.stringify(['Recognize the essential terminology', 'Apply one foundational concept']),
      15, 20
    );
    insertLesson.run(
      moduleId, course.id, 'Knowledge Check',
      'Complete a short self-check and prepare for the next module.',
      '<h2>Knowledge Check</h2><p>Without referring back, answer these questions:</p><ol><li>What is the main goal of this course?</li><li>Which foundational concept did you find most useful?</li><li>What practical task will you try next?</li></ol><p>When you can answer each question, mark this lesson complete.</p>',
      JSON.stringify(['Demonstrate understanding of the introductory material']),
      10, 30
    );
  }
}

function migrateAnalyticsReporting() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS analytics_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT OR IGNORE INTO analytics_settings (key,value,updated_at)
    VALUES ('reporting_timezone','UTC',datetime('now'));

    CREATE TABLE IF NOT EXISTS analytics_report_schedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      report_type TEXT NOT NULL,
      frequency TEXT NOT NULL CHECK(frequency IN ('DAILY','WEEKLY','MONTHLY')),
      department TEXT,
      timezone TEXT NOT NULL DEFAULT 'UTC',
      next_run_at TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
      created_by INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_analytics_schedules_due ON analytics_report_schedules(is_active,next_run_at);

    CREATE TABLE IF NOT EXISTS analytics_report_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      schedule_id INTEGER,
      report_type TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('RUNNING','SUCCESS','FAILED')),
      started_at TEXT NOT NULL,
      completed_at TEXT,
      error TEXT,
      result_json TEXT,
      UNIQUE(schedule_id,started_at)
    );
  `);
}

function migrateProfessionalWorkspace() {
  const identityColumns = new Set(db.prepare('PRAGMA table_info(unified_user_identities)').all().map(column => column.name));
  for (const [name, definition] of [
    ['profile_approval_status', "TEXT NOT NULL DEFAULT 'APPROVED' CHECK(profile_approval_status IN ('PENDING','APPROVED','REJECTED'))"],
    ['profile_approved_at', 'TEXT'],
    ['profile_approved_by_administrator_id', 'INTEGER REFERENCES administrators(id)'],
    ['profile_published_at', 'TEXT']
  ]) {
    if (!identityColumns.has(name)) db.exec(`ALTER TABLE unified_user_identities ADD COLUMN ${name} ${definition}`);
  }
  db.exec(`
    UPDATE unified_user_identities
    SET profile_published_at=updated_at
    WHERE profile_visibility='PUBLIC' AND profile_published_at IS NULL
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS crm_project_subtasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL REFERENCES crm_project_tasks(id),
      title TEXT NOT NULL,
      description TEXT,
      assigned_to INTEGER REFERENCES administrators(id),
      status TEXT NOT NULL DEFAULT 'TODO'
        CHECK(status IN ('TODO','IN_PROGRESS','DONE','CANCELLED')),
      due_date TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      completed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE INDEX IF NOT EXISTS idx_crm_project_subtasks_task ON crm_project_subtasks(task_id,status,sort_order);

    CREATE TABLE IF NOT EXISTS crm_project_updates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES crm_projects(id),
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      visibility TEXT NOT NULL DEFAULT 'CUSTOMER'
        CHECK(visibility IN ('CUSTOMER','INTERNAL')),
      created_by_administrator_id INTEGER REFERENCES administrators(id),
      created_by_recipient_id INTEGER REFERENCES recipients(id),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
    CREATE INDEX IF NOT EXISTS idx_crm_project_updates_project ON crm_project_updates(project_id,visibility,created_at);
  `);
}

module.exports = { db, initializeDatabase, databasePath };

PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_by INTEGER REFERENCES administrators(id)
);

CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id_hash TEXT NOT NULL UNIQUE,
  user_type TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  csrf_token TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS admin_login_attempts (
  email TEXT PRIMARY KEY,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  lock_until TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS roles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  permissions TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS administrators (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role_id INTEGER NOT NULL REFERENCES roles(id),
  is_active INTEGER NOT NULL DEFAULT 1,
  mfa_secret TEXT,
  mfa_enabled INTEGER NOT NULL DEFAULT 0,
  last_login_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS recipients (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recipient_id TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  fathers_name TEXT,
  email TEXT UNIQUE,
  phone TEXT,
  password_hash TEXT,
  recipient_reference TEXT UNIQUE,
  profile_photo_path TEXT,
  public_profile_enabled INTEGER NOT NULL DEFAULT 0,
  show_profile_photo INTEGER NOT NULL DEFAULT 1,
  public_display_name TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS document_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  parent_id INTEGER REFERENCES document_categories(id),
  document_prefix TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS document_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  category_id INTEGER REFERENCES document_categories(id),
  layout TEXT NOT NULL DEFAULT 'landscape',
  design_json TEXT NOT NULL DEFAULT '{}',
  background_path TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER NOT NULL REFERENCES administrators(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id TEXT NOT NULL UNIQUE,
  document_number TEXT NOT NULL UNIQUE,
  registration_number TEXT UNIQUE,
  verification_code TEXT NOT NULL UNIQUE,
  recipient_id INTEGER NOT NULL REFERENCES recipients(id),
  category_id INTEGER NOT NULL REFERENCES document_categories(id),
  template_id INTEGER REFERENCES document_templates(id),
  title TEXT NOT NULL,
  course_name TEXT,
  department TEXT,
  issuing_authority TEXT NOT NULL DEFAULT 'Infinity Creators',
  approving_authority TEXT,
  issue_date TEXT,
  expiry_date TEXT,
  grade TEXT,
  achievement_description TEXT,
  authorized_signatory TEXT,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK(status IN (
    'DRAFT','SUBMITTED','APPROVED','ISSUED','PENDING_APPROVAL','UNDER_REVIEW',
    'VERIFIED','EXPIRED','REVOKED','SUSPENDED','SUPERSEDED','REJECTED'
  )),
  public_display INTEGER NOT NULL DEFAULT 1,
  public_reason TEXT,
  pdf_path TEXT,
  sha256_hash TEXT,
  qr_payload TEXT NOT NULL,
  supersedes_document_id TEXT REFERENCES documents(document_id),
  created_by INTEGER NOT NULL REFERENCES administrators(id),
  approved_by INTEGER REFERENCES administrators(id),
  approved_at TEXT,
  revoked_by INTEGER REFERENCES administrators(id),
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS document_visibility (
  document_id INTEGER PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
  show_recipient_name INTEGER NOT NULL DEFAULT 1,
  show_issue_date INTEGER NOT NULL DEFAULT 1,
  show_document_title INTEGER NOT NULL DEFAULT 1,
  show_category INTEGER NOT NULL DEFAULT 1,
  show_grade INTEGER NOT NULL DEFAULT 1,
  show_pdf INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS document_lifecycle (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  event_name TEXT NOT NULL,
  previous_status TEXT,
  new_status TEXT,
  actor_type TEXT NOT NULL,
  actor_id INTEGER,
  notes TEXT,
  public_visible INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  administrator_id INTEGER REFERENCES administrators(id),
  action TEXT NOT NULL,
  entity_type TEXT,
  entity_id TEXT,
  details TEXT,
  ip_address TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS verification_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  query_value TEXT NOT NULL,
  lookup_type TEXT,
  result_status TEXT NOT NULL,
  document_id INTEGER REFERENCES documents(id),
  ip_address TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS credential_correction_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recipient_id INTEGER NOT NULL REFERENCES recipients(id),
  document_id INTEGER REFERENCES documents(id),
  requested_changes TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'SUBMITTED'
    CHECK(status IN ('SUBMITTED','UNDER_REVIEW','APPROVED','REJECTED')),
  reviewer_id INTEGER REFERENCES administrators(id),
  reviewer_notes TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_correction_requests_recipient
  ON credential_correction_requests(recipient_id, status);

CREATE TABLE IF NOT EXISTS organizations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organization_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  contact_email TEXT NOT NULL UNIQUE,
  authorized_representative TEXT,
  password_hash TEXT,
  account_status TEXT NOT NULL DEFAULT 'PENDING' CHECK(account_status IN ('PENDING','APPROVED','SUSPENDED','REVOKED')),
  permissions TEXT NOT NULL DEFAULT '["VERIFY"]',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS notification_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recipient_id INTEGER REFERENCES recipients(id),
  organization_id INTEGER REFERENCES organizations(id),
  administrator_id INTEGER REFERENCES administrators(id),
  channel TEXT NOT NULL,
  template_name TEXT NOT NULL,
  recipient_address TEXT,
  subject TEXT,
  delivery_status TEXT NOT NULL DEFAULT 'PENDING',
  provider_message_id TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS bulk_operations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  operation_type TEXT NOT NULL,
  source_file TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING',
  total_rows INTEGER NOT NULL DEFAULT 0,
  successful_rows INTEGER NOT NULL DEFAULT 0,
  failed_rows INTEGER NOT NULL DEFAULT 0,
  initiated_by INTEGER NOT NULL REFERENCES administrators(id),
  details TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_documents_document_number ON documents(document_number);
CREATE INDEX IF NOT EXISTS idx_documents_verification_code ON documents(verification_code);
CREATE INDEX IF NOT EXISTS idx_documents_recipient ON documents(recipient_id);
CREATE INDEX IF NOT EXISTS idx_documents_status ON documents(status);
CREATE INDEX IF NOT EXISTS idx_documents_category ON documents(category_id);
CREATE INDEX IF NOT EXISTS idx_verification_attempts_created ON verification_attempts(created_at);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at);

-- Skills Academy tables are additive. Existing credential records and schemas are preserved.
CREATE TABLE IF NOT EXISTS academy_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  parent_id INTEGER REFERENCES academy_categories(id),
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  description TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS academy_courses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category_id INTEGER NOT NULL REFERENCES academy_categories(id),
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  learning_objectives TEXT NOT NULL DEFAULT '[]',
  difficulty TEXT NOT NULL CHECK (difficulty IN ('BEGINNER', 'INTERMEDIATE', 'ADVANCED')),
  duration_minutes INTEGER NOT NULL DEFAULT 0 CHECK (duration_minutes >= 0),
  access_type TEXT NOT NULL DEFAULT 'FREE'
    CHECK (access_type IN ('FREE', 'PAID', 'INVITATION_ONLY', 'MANUAL_APPROVAL')),
  price_minor INTEGER NOT NULL DEFAULT 0 CHECK (price_minor >= 0),
  currency TEXT NOT NULL DEFAULT 'USD',
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PUBLISHED', 'ARCHIVED')),
  is_featured INTEGER NOT NULL DEFAULT 0 CHECK (is_featured IN (0, 1)),
  thumbnail_path TEXT,
  created_by INTEGER REFERENCES administrators(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS academy_instructors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  administrator_id INTEGER NOT NULL UNIQUE REFERENCES administrators(id),
  biography TEXT,
  expertise_json TEXT NOT NULL DEFAULT '[]',
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS academy_course_instructors (
  course_id INTEGER NOT NULL REFERENCES academy_courses(id),
  instructor_id INTEGER NOT NULL REFERENCES academy_instructors(id),
  assigned_by INTEGER REFERENCES administrators(id),
  assigned_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  PRIMARY KEY (course_id, instructor_id)
);

CREATE TABLE IF NOT EXISTS academy_profiles (
  recipient_id INTEGER PRIMARY KEY REFERENCES recipients(id),
  country TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS academy_modules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  course_id INTEGER NOT NULL REFERENCES academy_courses(id),
  title TEXT NOT NULL,
  description TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_published INTEGER NOT NULL DEFAULT 0 CHECK (is_published IN (0, 1)),
  is_archived INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0, 1)),
  prerequisite_module_ids TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  UNIQUE (course_id, sort_order)
);

CREATE TABLE IF NOT EXISTS academy_lessons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  module_id INTEGER NOT NULL REFERENCES academy_modules(id),
  course_id INTEGER REFERENCES academy_courses(id),
  title TEXT NOT NULL,
  summary TEXT,
  content TEXT NOT NULL DEFAULT '',
  lesson_type TEXT NOT NULL DEFAULT 'TEXT'
    CHECK (lesson_type IN ('TEXT','VIDEO','PDF','IMAGE','RESOURCE','PRACTICAL','EXTERNAL')),
  learning_objectives TEXT NOT NULL DEFAULT '[]',
  prerequisite_lesson_ids TEXT NOT NULL DEFAULT '[]',
  duration_minutes INTEGER NOT NULL DEFAULT 0 CHECK (duration_minutes >= 0),
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_preview INTEGER NOT NULL DEFAULT 0 CHECK (is_preview IN (0, 1)),
  is_published INTEGER NOT NULL DEFAULT 0 CHECK (is_published IN (0, 1)),
  is_archived INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  UNIQUE (module_id, sort_order)
);

CREATE TABLE IF NOT EXISTS academy_learning_resources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lesson_id INTEGER NOT NULL REFERENCES academy_lessons(id),
  title TEXT NOT NULL,
  resource_type TEXT NOT NULL
    CHECK (resource_type IN ('PDF', 'IMAGE', 'DOCUMENT', 'PRESENTATION', 'WORKSHEET', 'CODE', 'VIDEO', 'LINK', 'OTHER')),
  storage_key TEXT,
  resource_url TEXT,
  original_filename TEXT,
  mime_type TEXT,
  byte_size INTEGER CHECK (byte_size IS NULL OR byte_size >= 0),
  sha256_hash TEXT,
  uploaded_by INTEGER REFERENCES administrators(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  CHECK (storage_key IS NOT NULL OR resource_url IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS academy_enrollments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recipient_id INTEGER NOT NULL REFERENCES recipients(id),
  course_id INTEGER NOT NULL REFERENCES academy_courses(id),
  status TEXT NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('PENDING_APPROVAL', 'PENDING_PAYMENT', 'ACTIVE', 'COMPLETED', 'CANCELLED', 'SUSPENDED')),
  enrollment_source TEXT NOT NULL DEFAULT 'SELF'
    CHECK (enrollment_source IN ('SELF', 'INVITATION', 'ADMIN')),
  enrolled_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  started_at TEXT,
  completed_at TEXT,
  approved_by INTEGER REFERENCES administrators(id),
  approved_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  UNIQUE (recipient_id, course_id)
);

CREATE TABLE IF NOT EXISTS academy_lesson_progress (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  enrollment_id INTEGER NOT NULL REFERENCES academy_enrollments(id),
  lesson_id INTEGER NOT NULL REFERENCES academy_lessons(id),
  status TEXT NOT NULL DEFAULT 'NOT_STARTED'
    CHECK (status IN ('NOT_STARTED', 'IN_PROGRESS', 'COMPLETED')),
  progress_percent REAL NOT NULL DEFAULT 0 CHECK (progress_percent BETWEEN 0 AND 100),
  last_position_seconds INTEGER NOT NULL DEFAULT 0 CHECK (last_position_seconds >= 0),
  started_at TEXT,
  completed_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  UNIQUE (enrollment_id, lesson_id)
);

CREATE TABLE IF NOT EXISTS academy_assignments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  course_id INTEGER NOT NULL REFERENCES academy_courses(id),
  module_id INTEGER REFERENCES academy_modules(id),
  title TEXT NOT NULL,
  instructions TEXT NOT NULL,
  learning_objective TEXT,
  submission_formats_json TEXT NOT NULL DEFAULT '[]',
  due_at TEXT,
  max_score REAL NOT NULL DEFAULT 100 CHECK (max_score > 0),
  is_final_project INTEGER NOT NULL DEFAULT 0 CHECK (is_final_project IN (0, 1)),
  submission_limit INTEGER NOT NULL DEFAULT 3 CHECK (submission_limit > 0),
  is_published INTEGER NOT NULL DEFAULT 0 CHECK (is_published IN (0, 1)),
  created_by INTEGER NOT NULL REFERENCES administrators(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS academy_rubric_criteria (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  assignment_id INTEGER NOT NULL REFERENCES academy_assignments(id),
  title TEXT NOT NULL,
  description TEXT,
  max_marks REAL NOT NULL CHECK (max_marks > 0),
  sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE (assignment_id, sort_order)
);

CREATE TABLE IF NOT EXISTS academy_submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  assignment_id INTEGER NOT NULL REFERENCES academy_assignments(id),
  enrollment_id INTEGER NOT NULL REFERENCES academy_enrollments(id),
  attempt_number INTEGER NOT NULL CHECK (attempt_number > 0),
  response_text TEXT,
  submission_url TEXT,
  status TEXT NOT NULL DEFAULT 'SUBMITTED'
    CHECK (status IN ('SUBMITTED', 'UNDER_REVIEW', 'REVISION_REQUIRED', 'APPROVED', 'REJECTED')),
  score REAL CHECK (score IS NULL OR score >= 0),
  student_comment TEXT,
  reviewer_feedback TEXT,
  submitted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  reviewed_by INTEGER REFERENCES administrators(id),
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  UNIQUE (assignment_id, enrollment_id, attempt_number)
);

CREATE TABLE IF NOT EXISTS academy_submission_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  submission_id INTEGER NOT NULL REFERENCES academy_submissions(id),
  storage_key TEXT NOT NULL,
  original_filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK (byte_size >= 0),
  sha256_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS academy_submission_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  submission_id INTEGER NOT NULL REFERENCES academy_submissions(id),
  version_number INTEGER NOT NULL CHECK (version_number > 0),
  response_text TEXT,
  student_comment TEXT,
  submitted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  UNIQUE (submission_id, version_number)
);

CREATE TABLE IF NOT EXISTS academy_assignment_grades (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  submission_id INTEGER NOT NULL UNIQUE REFERENCES academy_submissions(id),
  obtained_marks REAL NOT NULL CHECK (obtained_marks >= 0),
  maximum_marks REAL NOT NULL CHECK (maximum_marks > 0),
  percentage REAL NOT NULL CHECK (percentage BETWEEN 0 AND 100),
  letter_grade TEXT,
  pass_status TEXT NOT NULL CHECK (pass_status IN ('PASSED','FAILED','PENDING')),
  feedback TEXT,
  private_notes TEXT,
  grading_status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (grading_status IN ('DRAFT','PUBLISHED')),
  graded_by INTEGER NOT NULL REFERENCES administrators(id),
  graded_at TEXT,
  published_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS academy_grading_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  submission_id INTEGER NOT NULL REFERENCES academy_submissions(id),
  obtained_marks REAL NOT NULL,
  maximum_marks REAL NOT NULL,
  percentage REAL NOT NULL,
  letter_grade TEXT,
  pass_status TEXT NOT NULL,
  feedback TEXT,
  private_notes TEXT,
  grading_status TEXT NOT NULL,
  graded_by INTEGER NOT NULL REFERENCES administrators(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS academy_resubmission_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  submission_id INTEGER NOT NULL REFERENCES academy_submissions(id),
  requested_by INTEGER NOT NULL REFERENCES administrators(id),
  reason TEXT NOT NULL,
  feedback TEXT,
  new_deadline TEXT,
  status TEXT NOT NULL DEFAULT 'OPEN'
    CHECK (status IN ('OPEN','COMPLETED','CANCELLED')),
  requested_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  completed_at TEXT
);

CREATE TABLE IF NOT EXISTS academy_notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recipient_id INTEGER NOT NULL REFERENCES recipients(id),
  notification_type TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  entity_type TEXT,
  entity_id INTEGER,
  is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS academy_rubric_scores (
  submission_id INTEGER NOT NULL REFERENCES academy_submissions(id),
  criterion_id INTEGER NOT NULL REFERENCES academy_rubric_criteria(id),
  awarded_marks REAL NOT NULL CHECK (awarded_marks >= 0),
  feedback TEXT,
  reviewer_id INTEGER NOT NULL REFERENCES administrators(id),
  reviewed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  PRIMARY KEY (submission_id, criterion_id)
);

CREATE TABLE IF NOT EXISTS academy_question_bank_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  course_id INTEGER NOT NULL REFERENCES academy_courses(id),
  question_type TEXT NOT NULL CHECK (question_type IN (
    'MULTIPLE_CHOICE', 'TRUE_FALSE', 'FILL_BLANK', 'SHORT_ANSWER', 'LONG_ANSWER',
    'MATCHING', 'IMAGE_BASED', 'CODE', 'PRACTICAL'
  )),
  prompt TEXT NOT NULL,
  answer_key_json TEXT,
  explanation TEXT,
  difficulty TEXT NOT NULL DEFAULT 'BEGINNER'
    CHECK (difficulty IN ('BEGINNER', 'INTERMEDIATE', 'ADVANCED')),
  default_marks REAL NOT NULL DEFAULT 1 CHECK (default_marks > 0),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_by INTEGER NOT NULL REFERENCES administrators(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS academy_question_options (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  question_id INTEGER NOT NULL REFERENCES academy_question_bank_items(id),
  option_text TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_correct INTEGER NOT NULL DEFAULT 0 CHECK (is_correct IN (0, 1)),
  UNIQUE (question_id, sort_order)
);

CREATE TABLE IF NOT EXISTS academy_exams (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  course_id INTEGER NOT NULL REFERENCES academy_courses(id),
  title TEXT NOT NULL,
  instructions TEXT,
  duration_minutes INTEGER NOT NULL CHECK (duration_minutes > 0),
  total_marks REAL NOT NULL CHECK (total_marks > 0),
  passing_score REAL NOT NULL CHECK (passing_score BETWEEN 0 AND 100),
  question_count INTEGER NOT NULL CHECK (question_count > 0),
  attempts_allowed INTEGER NOT NULL DEFAULT 1 CHECK (attempts_allowed > 0),
  retake_wait_minutes INTEGER NOT NULL DEFAULT 0 CHECK (retake_wait_minutes >= 0),
  negative_marking REAL NOT NULL DEFAULT 0 CHECK (negative_marking >= 0),
  randomize_questions INTEGER NOT NULL DEFAULT 1 CHECK (randomize_questions IN (0, 1)),
  randomize_options INTEGER NOT NULL DEFAULT 1 CHECK (randomize_options IN (0, 1)),
  result_visibility TEXT NOT NULL DEFAULT 'AFTER_GRADING'
    CHECK (result_visibility IN ('IMMEDIATE', 'AFTER_GRADING', 'MANUAL_RELEASE')),
  is_published INTEGER NOT NULL DEFAULT 0 CHECK (is_published IN (0, 1)),
  created_by INTEGER NOT NULL REFERENCES administrators(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS academy_exam_questions (
  exam_id INTEGER NOT NULL REFERENCES academy_exams(id),
  question_id INTEGER NOT NULL REFERENCES academy_question_bank_items(id),
  marks_override REAL CHECK (marks_override IS NULL OR marks_override > 0),
  sort_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (exam_id, question_id),
  UNIQUE (exam_id, sort_order)
);

CREATE TABLE IF NOT EXISTS academy_exam_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  exam_id INTEGER NOT NULL REFERENCES academy_exams(id),
  enrollment_id INTEGER NOT NULL REFERENCES academy_enrollments(id),
  attempt_number INTEGER NOT NULL CHECK (attempt_number > 0),
  status TEXT NOT NULL DEFAULT 'IN_PROGRESS'
    CHECK (status IN ('IN_PROGRESS', 'SUBMITTED', 'EXPIRED', 'GRADED')),
  started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  expires_at TEXT NOT NULL,
  submitted_at TEXT,
  auto_submitted INTEGER NOT NULL DEFAULT 0 CHECK (auto_submitted IN (0, 1)),
  score REAL CHECK (score IS NULL OR score >= 0),
  max_score REAL NOT NULL CHECK (max_score > 0),
  passed INTEGER CHECK (passed IS NULL OR passed IN (0, 1)),
  graded_by INTEGER REFERENCES administrators(id),
  graded_at TEXT,
  UNIQUE (exam_id, enrollment_id, attempt_number)
);

CREATE TABLE IF NOT EXISTS academy_exam_answers (
  attempt_id INTEGER NOT NULL REFERENCES academy_exam_attempts(id),
  question_id INTEGER NOT NULL REFERENCES academy_question_bank_items(id),
  answer_json TEXT,
  awarded_marks REAL CHECK (awarded_marks IS NULL OR awarded_marks >= 0),
  is_auto_graded INTEGER NOT NULL DEFAULT 0 CHECK (is_auto_graded IN (0, 1)),
  feedback TEXT,
  graded_by INTEGER REFERENCES administrators(id),
  graded_at TEXT,
  PRIMARY KEY (attempt_id, question_id)
);

CREATE TABLE IF NOT EXISTS academy_course_requirements (
  course_id INTEGER PRIMARY KEY REFERENCES academy_courses(id),
  require_all_lessons INTEGER NOT NULL DEFAULT 1 CHECK (require_all_lessons IN (0, 1)),
  require_exam_pass INTEGER NOT NULL DEFAULT 1 CHECK (require_exam_pass IN (0, 1)),
  require_final_project INTEGER NOT NULL DEFAULT 1 CHECK (require_final_project IN (0, 1)),
  minimum_approved_assignments INTEGER NOT NULL DEFAULT 0 CHECK (minimum_approved_assignments >= 0),
  minimum_overall_score REAL NOT NULL DEFAULT 60 CHECK (minimum_overall_score BETWEEN 0 AND 100),
  updated_by INTEGER REFERENCES administrators(id),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS academy_enrollment_results (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  enrollment_id INTEGER NOT NULL UNIQUE REFERENCES academy_enrollments(id),
  score REAL NOT NULL CHECK (score BETWEEN 0 AND 100),
  grade TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('PASS', 'NOT_PASSED', 'INCOMPLETE')),
  assessment_summary_json TEXT NOT NULL,
  finalized_by INTEGER REFERENCES administrators(id),
  finalized_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS academy_eligibility_checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  enrollment_id INTEGER NOT NULL REFERENCES academy_enrollments(id),
  is_eligible INTEGER NOT NULL CHECK (is_eligible IN (0, 1)),
  reasons_json TEXT NOT NULL,
  evidence_json TEXT NOT NULL,
  checked_by INTEGER REFERENCES administrators(id),
  checked_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS academy_certificate_issuances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  enrollment_id INTEGER NOT NULL REFERENCES academy_enrollments(id),
  document_id INTEGER NOT NULL UNIQUE REFERENCES documents(id),
  is_current INTEGER NOT NULL DEFAULT 1 CHECK (is_current IN (0, 1)),
  issued_by INTEGER REFERENCES administrators(id),
  issued_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS academy_class_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  course_id INTEGER NOT NULL REFERENCES academy_courses(id),
  module_id INTEGER REFERENCES academy_modules(id),
  instructor_id INTEGER REFERENCES academy_instructors(id),
  title TEXT NOT NULL,
  starts_at TEXT NOT NULL,
  ends_at TEXT,
  location TEXT,
  attendance_method TEXT NOT NULL DEFAULT 'MANUAL'
    CHECK (attendance_method IN ('MANUAL','QR')),
  status TEXT NOT NULL DEFAULT 'SCHEDULED'
    CHECK (status IN ('SCHEDULED','COMPLETED','CANCELLED')),
  created_by INTEGER NOT NULL REFERENCES administrators(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS academy_attendance (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL REFERENCES academy_class_sessions(id),
  enrollment_id INTEGER NOT NULL REFERENCES academy_enrollments(id),
  status TEXT NOT NULL DEFAULT 'ABSENT'
    CHECK (status IN ('PRESENT','ABSENT','LATE','EXCUSED')),
  correction_reason TEXT,
  recorded_by INTEGER REFERENCES administrators(id),
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  UNIQUE (session_id, enrollment_id)
);

CREATE TABLE IF NOT EXISTS academy_payment_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_number TEXT NOT NULL UNIQUE,
  recipient_id INTEGER NOT NULL REFERENCES recipients(id),
  course_id INTEGER REFERENCES academy_courses(id),
  amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0),
  currency TEXT NOT NULL DEFAULT 'PKR',
  status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING','PROCESSING','SUCCESSFUL','FAILED','CANCELLED','REFUNDED','PARTIALLY_REFUNDED')),
  provider TEXT NOT NULL DEFAULT 'SANDBOX',
  provider_transaction_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  test_mode INTEGER NOT NULL DEFAULT 1 CHECK (test_mode IN (0,1)),
  coupon_id INTEGER,
  invoice_number TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS academy_payment_refunds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES academy_payment_orders(id),
  amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0),
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'RECORDED'
    CHECK (status IN ('RECORDED','PENDING','COMPLETED','REJECTED')),
  processed_by INTEGER REFERENCES administrators(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS academy_coupons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  discount_type TEXT NOT NULL CHECK (discount_type IN ('PERCENT','FIXED')),
  discount_value REAL NOT NULL CHECK (discount_value > 0),
  currency TEXT NOT NULL DEFAULT 'PKR',
  expires_at TEXT,
  usage_limit INTEGER CHECK (usage_limit IS NULL OR usage_limit > 0),
  used_count INTEGER NOT NULL DEFAULT 0,
  course_id INTEGER REFERENCES academy_courses(id),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_by INTEGER REFERENCES administrators(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS academy_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recipient_id INTEGER NOT NULL REFERENCES recipients(id),
  plan_name TEXT NOT NULL,
  plan_interval TEXT NOT NULL CHECK (plan_interval IN ('MONTHLY','ANNUAL')),
  course_id INTEGER REFERENCES academy_courses(id),
  amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0),
  currency TEXT NOT NULL DEFAULT 'PKR',
  status TEXT NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE','CANCELLED','EXPIRED','FAILED','GRACE_PERIOD')),
  starts_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  cancelled_at TEXT,
  provider TEXT NOT NULL DEFAULT 'SANDBOX',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS academy_badges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  criteria_json TEXT NOT NULL,
  icon TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_by INTEGER REFERENCES administrators(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS academy_student_badges (
  recipient_id INTEGER NOT NULL REFERENCES recipients(id),
  badge_id INTEGER NOT NULL REFERENCES academy_badges(id),
  enrollment_id INTEGER REFERENCES academy_enrollments(id),
  awarded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  awarded_by INTEGER REFERENCES administrators(id),
  PRIMARY KEY (recipient_id, badge_id)
);

CREATE INDEX IF NOT EXISTS idx_academy_courses_category_status
  ON academy_courses(category_id, status);
CREATE INDEX IF NOT EXISTS idx_academy_courses_featured_status
  ON academy_courses(is_featured, status);
CREATE INDEX IF NOT EXISTS idx_academy_modules_course
  ON academy_modules(course_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_academy_lessons_module
  ON academy_lessons(module_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_academy_enrollments_recipient
  ON academy_enrollments(recipient_id, status);
CREATE INDEX IF NOT EXISTS idx_academy_enrollments_course
  ON academy_enrollments(course_id, status);
CREATE INDEX IF NOT EXISTS idx_academy_submissions_review
  ON academy_submissions(status, submitted_at);
CREATE INDEX IF NOT EXISTS idx_academy_exam_attempts_enrollment
  ON academy_exam_attempts(enrollment_id, exam_id, attempt_number);
CREATE INDEX IF NOT EXISTS idx_academy_eligibility_enrollment
  ON academy_eligibility_checks(enrollment_id, checked_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_academy_current_certificate
  ON academy_certificate_issuances(enrollment_id)
  WHERE is_current = 1;

CREATE TABLE IF NOT EXISTS crm_customer_profiles (
  recipient_id INTEGER PRIMARY KEY REFERENCES recipients(id),
  username TEXT UNIQUE,
  whatsapp TEXT,
  country TEXT,
  city TEXT,
  address TEXT,
  account_type TEXT NOT NULL DEFAULT 'INDIVIDUAL',
  account_status TEXT NOT NULL DEFAULT 'ACTIVE'
    CHECK (account_status IN ('ACTIVE','SUSPENDED','PENDING_VERIFICATION')),
  assigned_staff_id INTEGER REFERENCES administrators(id),
  tags_json TEXT NOT NULL DEFAULT '[]',
  email_verified INTEGER NOT NULL DEFAULT 0,
  last_interaction_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS crm_service_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  slug TEXT NOT NULL UNIQUE,
  description TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS crm_services (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category_id INTEGER NOT NULL REFERENCES crm_service_categories(id),
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  description TEXT,
  indicative_price_minor INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'PKR',
  pricing_type TEXT NOT NULL DEFAULT 'STARTING_AT',
  estimated_days INTEGER NOT NULL DEFAULT 0,
  revision_count INTEGER NOT NULL DEFAULT 0,
  requirements_json TEXT NOT NULL DEFAULT '[]',
  portfolio_json TEXT NOT NULL DEFAULT '[]',
  image_url TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  is_public INTEGER NOT NULL DEFAULT 1,
  is_featured INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS crm_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_number TEXT NOT NULL UNIQUE,
  recipient_id INTEGER NOT NULL REFERENCES recipients(id),
  category_id INTEGER REFERENCES crm_service_categories(id),
  service_id INTEGER REFERENCES crm_services(id),
  service_package_id INTEGER REFERENCES service_packages(id),
  promotion_id INTEGER REFERENCES service_promotions(id),
  project_title TEXT NOT NULL,
  project_description TEXT,
  customer_requirements TEXT,
  reference_links TEXT,
  preferred_style TEXT,
  expected_delivery_date TEXT,
  budget_minor INTEGER NOT NULL DEFAULT 0,
  discount_minor INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'PKR',
  quote_requested INTEGER NOT NULL DEFAULT 0 CHECK(quote_requested IN (0,1)),
  selected_addons_json TEXT NOT NULL DEFAULT '[]',
  idempotency_key TEXT,
  priority TEXT NOT NULL DEFAULT 'NORMAL',
  additional_notes TEXT,
  status TEXT NOT NULL DEFAULT 'DRAFT',
  assigned_staff_id INTEGER REFERENCES administrators(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS crm_order_status_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES crm_orders(id),
  previous_status TEXT,
  new_status TEXT NOT NULL,
  changed_by INTEGER REFERENCES administrators(id),
  reason TEXT,
  customer_message TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS crm_order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES crm_orders(id),
  description TEXT NOT NULL,
  quantity REAL NOT NULL DEFAULT 1,
  unit_price_minor INTEGER NOT NULL DEFAULT 0,
  total_minor INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS crm_quotations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  quotation_number TEXT NOT NULL UNIQUE,
  order_id INTEGER NOT NULL REFERENCES crm_orders(id),
  status TEXT NOT NULL DEFAULT 'DRAFT',
  subtotal_minor INTEGER NOT NULL DEFAULT 0,
  discount_minor INTEGER NOT NULL DEFAULT 0,
  tax_minor INTEGER NOT NULL DEFAULT 0,
  total_minor INTEGER NOT NULL DEFAULT 0,
  estimated_delivery_days INTEGER,
  expiry_date TEXT,
  terms TEXT,
  rejection_reason TEXT,
  created_by INTEGER REFERENCES administrators(id),
  approved_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS crm_quotation_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  quotation_id INTEGER NOT NULL REFERENCES crm_quotations(id),
  description TEXT NOT NULL,
  quantity REAL NOT NULL DEFAULT 1,
  unit_price_minor INTEGER NOT NULL DEFAULT 0,
  total_minor INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS crm_quotation_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  quotation_id INTEGER NOT NULL REFERENCES crm_quotations(id),
  previous_status TEXT,
  new_status TEXT NOT NULL,
  actor_administrator_id INTEGER REFERENCES administrators(id),
  customer_decision INTEGER NOT NULL DEFAULT 0 CHECK(customer_decision IN (0,1)),
  comment TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_crm_quotation_history_quotation ON crm_quotation_history(quotation_id,created_at);

CREATE TABLE IF NOT EXISTS crm_customer_documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recipient_id INTEGER NOT NULL REFERENCES recipients(id),
  order_id INTEGER REFERENCES crm_orders(id),
  category_id INTEGER REFERENCES document_categories(id),
  original_filename TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  sha256_hash TEXT NOT NULL,
  uploaded_by_type TEXT NOT NULL,
  uploaded_by_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_crm_customer_documents_recipient_order ON crm_customer_documents(recipient_id,order_id);
CREATE TABLE IF NOT EXISTS crm_staff_assignments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES crm_orders(id),
  administrator_id INTEGER NOT NULL REFERENCES administrators(id),
  role_name TEXT,
  task_deadline TEXT,
  work_status TEXT NOT NULL DEFAULT 'ASSIGNED',
  internal_comment TEXT,
  assigned_by INTEGER REFERENCES administrators(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS crm_staff_assignment_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES crm_orders(id),
  previous_administrator_id INTEGER REFERENCES administrators(id),
  new_administrator_id INTEGER NOT NULL REFERENCES administrators(id),
  actor_administrator_id INTEGER REFERENCES administrators(id),
  comment TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_crm_staff_assignment_history_order ON crm_staff_assignment_history(order_id,created_at);

CREATE TABLE IF NOT EXISTS crm_projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_number TEXT NOT NULL UNIQUE,
  order_id INTEGER NOT NULL UNIQUE REFERENCES crm_orders(id),
  title TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'PLANNED',
  start_date TEXT,
  expected_delivery_date TEXT,
  progress_percent REAL NOT NULL DEFAULT 0,
  internal_notes TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS crm_project_status_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES crm_projects(id),
  previous_status TEXT,
  new_status TEXT NOT NULL,
  actor_administrator_id INTEGER REFERENCES administrators(id),
  progress_percent REAL,
  comment TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_crm_project_status_history_project ON crm_project_status_history(project_id,created_at);

CREATE TABLE IF NOT EXISTS crm_project_milestones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES crm_projects(id),
  title TEXT NOT NULL,
  due_date TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING',
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_crm_projects_order ON crm_projects(order_id);
CREATE INDEX IF NOT EXISTS idx_crm_project_milestones_project ON crm_project_milestones(project_id,sort_order);

CREATE TABLE IF NOT EXISTS crm_project_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES crm_projects(id),
  milestone_id INTEGER REFERENCES crm_project_milestones(id),
  title TEXT NOT NULL,
  description TEXT,
  assigned_to INTEGER REFERENCES administrators(id),
  due_date TEXT,
  status TEXT NOT NULL DEFAULT 'TODO',
  completed_at TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_crm_project_tasks_project ON crm_project_tasks(project_id,status);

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

CREATE INDEX IF NOT EXISTS idx_crm_project_deliveries_project ON crm_project_deliveries(project_id,status);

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

CREATE INDEX IF NOT EXISTS idx_crm_project_delivery_history_delivery ON crm_project_delivery_history(delivery_id,created_at);

CREATE TABLE IF NOT EXISTS appointment_staff (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  identity_id INTEGER NOT NULL UNIQUE REFERENCES unified_user_identities(id),
  organization_employee_id INTEGER NOT NULL UNIQUE REFERENCES organization_employees(id),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  CHECK (identity_id > 0)
);

CREATE TABLE IF NOT EXISTS appointment_schedules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  staff_id INTEGER NOT NULL REFERENCES appointment_staff(id),
  weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  local_start_time TEXT NOT NULL CHECK (local_start_time GLOB '[0-2][0-9]:[0-5][0-9]'),
  local_end_time TEXT NOT NULL CHECK (local_end_time GLOB '[0-2][0-9]:[0-5][0-9]'),
  timezone TEXT NOT NULL,
  effective_from TEXT NOT NULL,
  effective_to TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  CHECK (local_start_time < local_end_time),
  CHECK (effective_to IS NULL OR effective_from <= effective_to)
);

CREATE TABLE IF NOT EXISTS appointment_slots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  staff_id INTEGER NOT NULL REFERENCES appointment_staff(id),
  service_id INTEGER REFERENCES crm_services(id),
  starts_at_utc TEXT NOT NULL,
  ends_at_utc TEXT NOT NULL,
  timezone TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','BOOKED','BLOCKED')),
  created_by_administrator_id INTEGER REFERENCES administrators(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  CHECK (starts_at_utc < ends_at_utc)
);

CREATE TABLE IF NOT EXISTS appointment_bookings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slot_id INTEGER NOT NULL REFERENCES appointment_slots(id),
  recipient_id INTEGER NOT NULL REFERENCES recipients(id),
  service_id INTEGER REFERENCES crm_services(id),
  customer_timezone TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'REQUESTED'
    CHECK (status IN ('REQUESTED','CONFIRMED','COMPLETED','CANCELLED','DECLINED','NO_SHOW')),
  customer_note TEXT,
  staff_note TEXT,
  created_by_identity_id INTEGER NOT NULL REFERENCES unified_user_identities(id),
  updated_by_identity_id INTEGER REFERENCES unified_user_identities(id),
  updated_by_administrator_id INTEGER REFERENCES administrators(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS appointment_booking_status_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_id INTEGER NOT NULL REFERENCES appointment_bookings(id),
  previous_status TEXT,
  new_status TEXT NOT NULL,
  changed_by_identity_id INTEGER REFERENCES unified_user_identities(id),
  changed_by_administrator_id INTEGER REFERENCES administrators(id),
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_appointment_slots_available
  ON appointment_slots(status,starts_at_utc,ends_at_utc,staff_id);
CREATE INDEX IF NOT EXISTS idx_appointment_bookings_customer
  ON appointment_bookings(recipient_id,created_at);
CREATE INDEX IF NOT EXISTS idx_appointment_bookings_status
  ON appointment_bookings(status,slot_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_appointment_booking_active_slot
  ON appointment_bookings(slot_id) WHERE status IN ('REQUESTED','CONFIRMED');

CREATE TRIGGER IF NOT EXISTS appointment_schedules_prevent_overlap_insert
BEFORE INSERT ON appointment_schedules
WHEN NEW.is_active=1
BEGIN
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM appointment_schedules current
    WHERE current.staff_id=NEW.staff_id AND current.weekday=NEW.weekday AND current.is_active=1
      AND NEW.effective_from <= COALESCE(current.effective_to,'9999-12-31')
      AND COALESCE(NEW.effective_to,'9999-12-31') >= current.effective_from
      AND NEW.local_start_time < current.local_end_time
      AND NEW.local_end_time > current.local_start_time
  ) THEN RAISE(ABORT,'appointment schedule overlaps an existing schedule') END;
END;

CREATE TRIGGER IF NOT EXISTS appointment_schedules_prevent_overlap_update
BEFORE UPDATE OF staff_id,weekday,local_start_time,local_end_time,effective_from,effective_to,is_active
ON appointment_schedules
WHEN NEW.is_active=1
BEGIN
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM appointment_schedules current
    WHERE current.id<>NEW.id AND current.staff_id=NEW.staff_id AND current.weekday=NEW.weekday
      AND current.is_active=1
      AND NEW.effective_from <= COALESCE(current.effective_to,'9999-12-31')
      AND COALESCE(NEW.effective_to,'9999-12-31') >= current.effective_from
      AND NEW.local_start_time < current.local_end_time
      AND NEW.local_end_time > current.local_start_time
  ) THEN RAISE(ABORT,'appointment schedule overlaps an existing schedule') END;
END;

CREATE TRIGGER IF NOT EXISTS appointment_slots_prevent_overlap_insert
BEFORE INSERT ON appointment_slots
BEGIN
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM appointment_slots current
    WHERE current.staff_id=NEW.staff_id
      AND current.starts_at_utc < NEW.ends_at_utc
      AND current.ends_at_utc > NEW.starts_at_utc
  ) THEN RAISE(ABORT,'appointment slot overlaps an existing slot') END;
END;

CREATE TRIGGER IF NOT EXISTS appointment_slots_prevent_overlap_update
BEFORE UPDATE OF staff_id,starts_at_utc,ends_at_utc ON appointment_slots
BEGIN
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM appointment_slots current
    WHERE current.id<>NEW.id AND current.staff_id=NEW.staff_id
      AND current.starts_at_utc < NEW.ends_at_utc
      AND current.ends_at_utc > NEW.starts_at_utc
  ) THEN RAISE(ABORT,'appointment slot overlaps an existing slot') END;
END;

CREATE TRIGGER IF NOT EXISTS appointment_booking_history_insert
AFTER INSERT ON appointment_bookings
BEGIN
  INSERT INTO appointment_booking_status_history
    (booking_id,previous_status,new_status,changed_by_identity_id,changed_by_administrator_id,note)
  VALUES (NEW.id,NULL,NEW.status,NEW.updated_by_identity_id,NEW.updated_by_administrator_id,'Booking created');
END;

CREATE TRIGGER IF NOT EXISTS appointment_booking_history_update
AFTER UPDATE OF status ON appointment_bookings
WHEN OLD.status<>NEW.status
BEGIN
  INSERT INTO appointment_booking_status_history
    (booking_id,previous_status,new_status,changed_by_identity_id,changed_by_administrator_id,note)
  VALUES (NEW.id,OLD.status,NEW.status,NEW.updated_by_identity_id,NEW.updated_by_administrator_id,NEW.staff_note);
END;

CREATE TABLE IF NOT EXISTS crm_conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER REFERENCES crm_orders(id),
  recipient_id INTEGER NOT NULL REFERENCES recipients(id),
  subject TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS crm_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL REFERENCES crm_conversations(id),
  sender_type TEXT NOT NULL CHECK (sender_type IN ('CUSTOMER','STAFF','SYSTEM')),
  sender_id INTEGER,
  body TEXT NOT NULL,
  attachment_id INTEGER REFERENCES crm_customer_documents(id),
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS crm_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recipient_id INTEGER NOT NULL REFERENCES recipients(id),
  note TEXT NOT NULL,
  created_by INTEGER NOT NULL REFERENCES administrators(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS crm_followups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recipient_id INTEGER NOT NULL REFERENCES recipients(id),
  reminder_at TEXT NOT NULL,
  note TEXT NOT NULL,
  assigned_to INTEGER REFERENCES administrators(id),
  status TEXT NOT NULL DEFAULT 'OPEN',
  created_by INTEGER REFERENCES administrators(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS crm_customer_tags (
  recipient_id INTEGER NOT NULL REFERENCES recipients(id),
  tag TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  PRIMARY KEY (recipient_id, tag)
);

CREATE INDEX IF NOT EXISTS idx_crm_orders_recipient_status ON crm_orders(recipient_id,status);
CREATE INDEX IF NOT EXISTS idx_crm_orders_status_created ON crm_orders(status,created_at);
CREATE INDEX IF NOT EXISTS idx_crm_quotations_order_status ON crm_quotations(order_id,status);
CREATE INDEX IF NOT EXISTS idx_crm_documents_recipient ON crm_customer_documents(recipient_id,order_id);
CREATE INDEX IF NOT EXISTS idx_crm_messages_conversation ON crm_messages(conversation_id,created_at);

CREATE TABLE IF NOT EXISTS unified_user_identities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE,
  normalized_email TEXT UNIQUE,
  recipient_id INTEGER UNIQUE REFERENCES recipients(id),
  administrator_id INTEGER UNIQUE REFERENCES administrators(id),
  full_name TEXT NOT NULL,
  phone TEXT,
  country TEXT,
  city TEXT,
  biography TEXT,
  profile_photo_path TEXT,
  public_profile_url TEXT,
  profile_visibility TEXT NOT NULL DEFAULT 'PRIVATE'
    CHECK (profile_visibility IN ('PRIVATE','MEMBERS','PUBLIC')),
  profile_completion_percent INTEGER NOT NULL DEFAULT 0,
  account_status TEXT NOT NULL DEFAULT 'ACTIVE'
    CHECK (account_status IN ('ACTIVE','PENDING','SUSPENDED','DEACTIVATION_REQUESTED','DEACTIVATED')),
  email_verified INTEGER NOT NULL DEFAULT 0,
  phone_verified INTEGER NOT NULL DEFAULT 0,
  verified_member INTEGER NOT NULL DEFAULT 0,
  deactivation_requested_at TEXT,
  last_login_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  CHECK (recipient_id IS NOT NULL OR administrator_id IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS unified_role_definitions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  description TEXT,
  is_system_role INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS unified_permission_definitions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  description TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS unified_role_permissions (
  role_id INTEGER NOT NULL REFERENCES unified_role_definitions(id),
  permission_id INTEGER NOT NULL REFERENCES unified_permission_definitions(id),
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE IF NOT EXISTS unified_user_roles (
  identity_id INTEGER NOT NULL REFERENCES unified_user_identities(id),
  role_id INTEGER NOT NULL REFERENCES unified_role_definitions(id),
  assigned_by INTEGER,
  assigned_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  PRIMARY KEY (identity_id, role_id)
);

CREATE TABLE IF NOT EXISTS unified_departments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  slug TEXT NOT NULL UNIQUE,
  description TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS unified_department_memberships (
  identity_id INTEGER NOT NULL REFERENCES unified_user_identities(id),
  department_id INTEGER NOT NULL REFERENCES unified_departments(id),
  membership_role TEXT,
  assigned_by INTEGER,
  assigned_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  PRIMARY KEY (identity_id, department_id)
);

CREATE TABLE IF NOT EXISTS unified_user_preferences (
  identity_id INTEGER PRIMARY KEY REFERENCES unified_user_identities(id),
  language TEXT NOT NULL DEFAULT 'en',
  timezone TEXT NOT NULL DEFAULT 'UTC',
  theme TEXT NOT NULL DEFAULT 'light',
  dashboard_layout TEXT NOT NULL DEFAULT '{}',
  accessibility_preferences TEXT NOT NULL DEFAULT '{}',
  email_notifications INTEGER NOT NULL DEFAULT 1,
  in_app_notifications INTEGER NOT NULL DEFAULT 1,
  sms_notifications INTEGER NOT NULL DEFAULT 0,
  whatsapp_notifications INTEGER NOT NULL DEFAULT 0,
  public_profile INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS unified_login_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  identity_id INTEGER REFERENCES unified_user_identities(id),
  recipient_id INTEGER REFERENCES recipients(id),
  administrator_id INTEGER REFERENCES administrators(id),
  success INTEGER NOT NULL CHECK (success IN (0,1)),
  ip_address TEXT,
  user_agent TEXT,
  failure_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS unified_verification_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  identity_id INTEGER NOT NULL REFERENCES unified_user_identities(id),
  token_hash TEXT NOT NULL UNIQUE,
  token_type TEXT NOT NULL CHECK (token_type IN ('EMAIL','PHONE','PASSWORD_RESET','DEACTIVATION')),
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS unified_notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  identity_id INTEGER NOT NULL REFERENCES unified_user_identities(id),
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  relevant_url TEXT,
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE TABLE IF NOT EXISTS unified_activity_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  identity_id INTEGER REFERENCES unified_user_identities(id),
  action TEXT NOT NULL,
  entity_type TEXT,
  entity_id TEXT,
  ip_address TEXT,
  details TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_unified_identity_email ON unified_user_identities(normalized_email);
CREATE INDEX IF NOT EXISTS idx_unified_identity_username ON unified_user_identities(username);
CREATE INDEX IF NOT EXISTS idx_unified_notifications_identity_read ON unified_notifications(identity_id,is_read);

CREATE TABLE IF NOT EXISTS organization_divisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  slug TEXT NOT NULL UNIQUE,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS organization_positions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  department_id INTEGER REFERENCES unified_departments(id),
  reporting_position_id INTEGER REFERENCES organization_positions(id),
  description TEXT,
  responsibilities TEXT,
  required_skills TEXT,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  created_by INTEGER REFERENCES administrators(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  UNIQUE(department_id,title)
);

CREATE TABLE IF NOT EXISTS organization_employees (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id TEXT NOT NULL UNIQUE,
  identity_id INTEGER NOT NULL UNIQUE REFERENCES unified_user_identities(id),
  department_id INTEGER REFERENCES unified_departments(id),
  position_id INTEGER REFERENCES organization_positions(id),
  manager_identity_id INTEGER REFERENCES unified_user_identities(id),
  employment_type TEXT NOT NULL DEFAULT 'FULL_TIME',
  employment_status TEXT NOT NULL DEFAULT 'ACTIVE',
  work_email TEXT,
  phone TEXT,
  skills TEXT,
  qualifications TEXT,
  responsibilities TEXT,
  emergency_contact TEXT,
  joining_date TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS organization_employee_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL REFERENCES organization_employees(id),
  change_type TEXT NOT NULL,
  department_id INTEGER REFERENCES unified_departments(id),
  position_id INTEGER REFERENCES organization_positions(id),
  manager_identity_id INTEGER REFERENCES unified_user_identities(id),
  employment_status TEXT,
  notes TEXT,
  changed_by INTEGER REFERENCES administrators(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS organization_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT,
  department_id INTEGER REFERENCES unified_departments(id),
  assigned_identity_id INTEGER REFERENCES unified_user_identities(id),
  created_by_identity_id INTEGER REFERENCES unified_user_identities(id),
  priority TEXT NOT NULL DEFAULT 'NORMAL',
  status TEXT NOT NULL DEFAULT 'BACKLOG',
  deadline TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS organization_task_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL REFERENCES organization_tasks(id),
  previous_status TEXT,
  new_status TEXT NOT NULL,
  changed_by_identity_id INTEGER REFERENCES unified_user_identities(id),
  comment TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS organization_leave_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL REFERENCES organization_employees(id),
  leave_category TEXT NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING',
  reviewer_identity_id INTEGER REFERENCES unified_user_identities(id),
  reviewer_comment TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS organization_internal_documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  department_id INTEGER REFERENCES unified_departments(id),
  owner_identity_id INTEGER REFERENCES unified_user_identities(id),
  storage_key TEXT NOT NULL,
  original_filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  sha256_hash TEXT NOT NULL,
  approval_status TEXT NOT NULL DEFAULT 'PENDING',
  is_archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS organization_document_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL REFERENCES organization_internal_documents(id),
  version_number INTEGER NOT NULL,
  storage_key TEXT NOT NULL,
  original_filename TEXT NOT NULL,
  sha256_hash TEXT NOT NULL,
  uploaded_by_identity_id INTEGER REFERENCES unified_user_identities(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  UNIQUE(document_id,version_number)
);

CREATE TABLE IF NOT EXISTS organization_announcements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  audience TEXT NOT NULL DEFAULT 'ORGANIZATION',
  department_id INTEGER REFERENCES unified_departments(id),
  publish_at TEXT,
  expires_at TEXT,
  is_pinned INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'DRAFT',
  created_by_identity_id INTEGER REFERENCES unified_user_identities(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS organization_announcement_reads (
  announcement_id INTEGER NOT NULL REFERENCES organization_announcements(id),
  identity_id INTEGER NOT NULL REFERENCES unified_user_identities(id),
  read_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  PRIMARY KEY(announcement_id,identity_id)
);

CREATE TABLE IF NOT EXISTS organization_approval_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_type TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  requester_identity_id INTEGER NOT NULL REFERENCES unified_user_identities(id),
  reviewer_identity_id INTEGER REFERENCES unified_user_identities(id),
  department_id INTEGER REFERENCES unified_departments(id),
  status TEXT NOT NULL DEFAULT 'PENDING',
  completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_organization_approval_reviewer_status ON organization_approval_requests(reviewer_identity_id,status);
CREATE INDEX IF NOT EXISTS idx_organization_approval_requester ON organization_approval_requests(requester_identity_id,status);

CREATE TABLE IF NOT EXISTS organization_approval_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id INTEGER NOT NULL REFERENCES organization_approval_requests(id),
  previous_status TEXT,
  new_status TEXT NOT NULL,
  actor_identity_id INTEGER REFERENCES unified_user_identities(id),
  comment TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS organization_approval_documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id INTEGER NOT NULL REFERENCES organization_approval_requests(id),
  original_filename TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  sha256_hash TEXT NOT NULL,
  uploaded_by_identity_id INTEGER NOT NULL REFERENCES unified_user_identities(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_organization_approval_documents_request ON organization_approval_documents(request_id);

CREATE TABLE IF NOT EXISTS organization_meetings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT,
  department_id INTEGER REFERENCES unified_departments(id),
  organizer_identity_id INTEGER REFERENCES unified_user_identities(id),
  starts_at TEXT NOT NULL,
  ends_at TEXT,
  timezone TEXT NOT NULL DEFAULT 'UTC',
  location TEXT,
  agenda TEXT,
  meeting_notes TEXT,
  status TEXT NOT NULL DEFAULT 'SCHEDULED',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS organization_meeting_participants (
  meeting_id INTEGER NOT NULL REFERENCES organization_meetings(id),
  identity_id INTEGER NOT NULL REFERENCES unified_user_identities(id),
  attendance_status TEXT NOT NULL DEFAULT 'INVITED',
  PRIMARY KEY(meeting_id,identity_id)
);

CREATE TABLE IF NOT EXISTS finance_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category TEXT NOT NULL CHECK(category IN ('ASSET','LIABILITY','EQUITY','INCOME','EXPENSE')),
  normal_balance TEXT NOT NULL CHECK(normal_balance IN ('DEBIT','CREDIT')),
  currency TEXT NOT NULL DEFAULT 'PKR',
  is_active INTEGER NOT NULL DEFAULT 1,
  parent_account_id INTEGER REFERENCES finance_accounts(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS finance_financial_periods (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','CLOSED','LOCKED')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS finance_journal_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_number TEXT NOT NULL UNIQUE,
  period_id INTEGER REFERENCES finance_financial_periods(id),
  entry_date TEXT NOT NULL,
  description TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'PKR',
  source_type TEXT,
  source_reference TEXT,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','POSTED','REVERSED')),
  reversing_entry_id INTEGER REFERENCES finance_journal_entries(id),
  created_by INTEGER REFERENCES administrators(id),
  posted_by INTEGER REFERENCES administrators(id),
  posted_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  UNIQUE(source_type,source_reference)
);

CREATE TABLE IF NOT EXISTS finance_journal_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_id INTEGER NOT NULL REFERENCES finance_journal_entries(id),
  account_id INTEGER NOT NULL REFERENCES finance_accounts(id),
  debit_minor INTEGER NOT NULL DEFAULT 0 CHECK(debit_minor>=0),
  credit_minor INTEGER NOT NULL DEFAULT 0 CHECK(credit_minor>=0),
  description TEXT,
  CHECK((debit_minor>0 AND credit_minor=0) OR (credit_minor>0 AND debit_minor=0))
);

CREATE TABLE IF NOT EXISTS finance_invoices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_number TEXT NOT NULL UNIQUE,
  recipient_id INTEGER REFERENCES recipients(id),
  order_id INTEGER REFERENCES crm_orders(id),
  enrollment_id INTEGER REFERENCES academy_enrollments(id),
  crm_quotation_id INTEGER UNIQUE REFERENCES crm_quotations(id),
  subtotal_minor INTEGER NOT NULL DEFAULT 0,
  discount_minor INTEGER NOT NULL DEFAULT 0,
  tax_minor INTEGER NOT NULL DEFAULT 0,
  total_minor INTEGER NOT NULL DEFAULT 0,
  amount_paid_minor INTEGER NOT NULL DEFAULT 0,
  outstanding_minor INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'PKR',
  status TEXT NOT NULL DEFAULT 'DRAFT',
  invoice_date TEXT,
  due_date TEXT,
  billing_address TEXT,
  terms TEXT,
  issued_at TEXT,
  cancelled_at TEXT,
  created_by INTEGER REFERENCES administrators(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS finance_invoice_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_id INTEGER NOT NULL REFERENCES finance_invoices(id),
  description TEXT NOT NULL,
  quantity REAL NOT NULL DEFAULT 1,
  unit_price_minor INTEGER NOT NULL DEFAULT 0,
  discount_minor INTEGER NOT NULL DEFAULT 0,
  tax_minor INTEGER NOT NULL DEFAULT 0,
  total_minor INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS finance_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  transaction_id TEXT NOT NULL UNIQUE,
  provider_reference TEXT,
  recipient_id INTEGER REFERENCES recipients(id),
  invoice_id INTEGER REFERENCES finance_invoices(id),
  order_id INTEGER REFERENCES crm_orders(id),
  enrollment_id INTEGER REFERENCES academy_enrollments(id),
  amount_minor INTEGER NOT NULL CHECK(amount_minor>=0),
  currency TEXT NOT NULL DEFAULT 'PKR',
  payment_method TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'INITIATED',
  provider TEXT NOT NULL DEFAULT 'MANUAL',
  test_mode INTEGER NOT NULL DEFAULT 1,
  initiated_at TEXT,
  confirmed_at TEXT,
  failed_at TEXT,
  refunded_minor INTEGER NOT NULL DEFAULT 0,
  source_reference TEXT UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS finance_refunds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  refund_number TEXT NOT NULL UNIQUE,
  payment_id INTEGER NOT NULL REFERENCES finance_payments(id),
  amount_minor INTEGER NOT NULL CHECK(amount_minor>=0),
  reason TEXT,
  evidence_reference TEXT,
  status TEXT NOT NULL DEFAULT 'REQUESTED',
  provider_reference TEXT,
  requested_by INTEGER REFERENCES unified_user_identities(id),
  requester_recipient_id INTEGER REFERENCES recipients(id),
  approved_by INTEGER REFERENCES administrators(id),
  approved_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS finance_refund_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  refund_id INTEGER NOT NULL REFERENCES finance_refunds(id),
  previous_status TEXT,
  new_status TEXT NOT NULL,
  actor_administrator_id INTEGER REFERENCES administrators(id),
  actor_identity_id INTEGER REFERENCES unified_user_identities(id),
  actor_recipient_id INTEGER REFERENCES recipients(id),
  comment TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_finance_refunds_payment_status ON finance_refunds(payment_id,status);
CREATE INDEX IF NOT EXISTS idx_finance_refund_history_refund ON finance_refund_history(refund_id,created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_finance_refunds_provider_reference
  ON finance_refunds(provider_reference) WHERE provider_reference IS NOT NULL;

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
CREATE INDEX IF NOT EXISTS idx_finance_refund_evidence_refund ON finance_refund_evidence(refund_id,created_at);

CREATE TABLE IF NOT EXISTS finance_credit_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  credit_number TEXT NOT NULL UNIQUE,
  invoice_id INTEGER NOT NULL REFERENCES finance_invoices(id),
  amount_minor INTEGER NOT NULL CHECK(amount_minor>=0),
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'ISSUED',
  created_by INTEGER REFERENCES administrators(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS finance_income_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_reference TEXT NOT NULL UNIQUE,
  recipient_id INTEGER REFERENCES recipients(id),
  invoice_id INTEGER REFERENCES finance_invoices(id),
  order_id INTEGER REFERENCES crm_orders(id),
  enrollment_id INTEGER REFERENCES academy_enrollments(id),
  department_id INTEGER REFERENCES unified_departments(id),
  category TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK(amount_minor>=0),
  currency TEXT NOT NULL DEFAULT 'PKR',
  payment_method TEXT,
  transaction_date TEXT NOT NULL,
  description TEXT,
  created_by INTEGER REFERENCES administrators(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS finance_expenses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  expense_number TEXT NOT NULL UNIQUE,
  department_id INTEGER REFERENCES unified_departments(id),
  category TEXT NOT NULL,
  vendor TEXT,
  amount_minor INTEGER NOT NULL CHECK(amount_minor>=0),
  currency TEXT NOT NULL DEFAULT 'PKR',
  payment_method TEXT,
  expense_date TEXT NOT NULL,
  reference_number TEXT,
  receipt_path TEXT,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING',
  submitted_by INTEGER REFERENCES unified_user_identities(id),
  approved_by INTEGER REFERENCES administrators(id),
  approved_at TEXT,
  rejection_reason TEXT,
  journal_entry_id INTEGER REFERENCES finance_journal_entries(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS finance_expense_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  expense_id INTEGER NOT NULL REFERENCES finance_expenses(id),
  previous_status TEXT,
  new_status TEXT NOT NULL,
  actor_administrator_id INTEGER REFERENCES administrators(id),
  comment TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS finance_budgets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  department_id INTEGER NOT NULL REFERENCES unified_departments(id),
  name TEXT NOT NULL,
  period_type TEXT NOT NULL CHECK(period_type IN ('MONTHLY','ANNUAL','CUSTOM')),
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  total_minor INTEGER NOT NULL CHECK(total_minor>=0),
  currency TEXT NOT NULL DEFAULT 'PKR',
  status TEXT NOT NULL DEFAULT 'DRAFT',
  approved_by INTEGER REFERENCES administrators(id),
  approved_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS finance_budget_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  budget_id INTEGER NOT NULL REFERENCES finance_budgets(id),
  previous_status TEXT,
  new_status TEXT NOT NULL,
  actor_administrator_id INTEGER REFERENCES administrators(id),
  comment TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_finance_budgets_department_period ON finance_budgets(department_id,starts_at,ends_at);
CREATE INDEX IF NOT EXISTS idx_finance_budget_history_budget ON finance_budget_history(budget_id,created_at);

CREATE TABLE IF NOT EXISTS finance_budget_allocations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  budget_id INTEGER NOT NULL REFERENCES finance_budgets(id),
  category TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK(amount_minor>=0),
  UNIQUE(budget_id,category)
);

CREATE TABLE IF NOT EXISTS finance_cash_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  account_type TEXT NOT NULL CHECK(account_type IN ('CASH','BANK','PAYMENT_GATEWAY','OTHER')),
  currency TEXT NOT NULL DEFAULT 'PKR',
  opening_balance_minor INTEGER NOT NULL DEFAULT 0,
  current_balance_minor INTEGER NOT NULL DEFAULT 0,
  provider_reference TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS finance_cash_transfers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  transfer_number TEXT NOT NULL UNIQUE,
  from_account_id INTEGER NOT NULL REFERENCES finance_cash_accounts(id),
  to_account_id INTEGER NOT NULL REFERENCES finance_cash_accounts(id),
  amount_minor INTEGER NOT NULL CHECK(amount_minor>=0),
  currency TEXT NOT NULL,
  transfer_date TEXT NOT NULL,
  reference_number TEXT,
  status TEXT NOT NULL DEFAULT 'COMPLETED',
  created_by INTEGER REFERENCES administrators(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS finance_payroll_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  payroll_number TEXT NOT NULL UNIQUE,
  employee_id INTEGER NOT NULL REFERENCES organization_employees(id),
  period_starts_at TEXT NOT NULL,
  period_ends_at TEXT NOT NULL,
  gross_minor INTEGER NOT NULL DEFAULT 0,
  deductions_minor INTEGER NOT NULL DEFAULT 0,
  bonuses_minor INTEGER NOT NULL DEFAULT 0,
  net_minor INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'PKR',
  status TEXT NOT NULL DEFAULT 'DRAFT',
  created_by INTEGER REFERENCES administrators(id),
  reviewed_by INTEGER REFERENCES administrators(id),
  reviewed_at TEXT,
  approved_by INTEGER REFERENCES administrators(id),
  approved_at TEXT,
  finalized_by INTEGER REFERENCES administrators(id),
  finalized_at TEXT,
  paid_at TEXT,
  journal_entry_id INTEGER REFERENCES finance_journal_entries(id),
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

CREATE TABLE IF NOT EXISTS finance_exchange_rates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  base_currency TEXT NOT NULL,
  target_currency TEXT NOT NULL,
  rate REAL NOT NULL CHECK(rate>0),
  rate_date TEXT NOT NULL,
  source TEXT,
  entered_by INTEGER REFERENCES administrators(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  UNIQUE(base_currency,target_currency,rate_date)
);

CREATE TABLE IF NOT EXISTS finance_payment_provider_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL,
  event_reference TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  signature_valid INTEGER NOT NULL DEFAULT 0,
  processed INTEGER NOT NULL DEFAULT 0,
  status TEXT,
  received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  UNIQUE(provider,event_reference)
);

CREATE INDEX IF NOT EXISTS idx_finance_journal_source ON finance_journal_entries(source_type,source_reference);
CREATE INDEX IF NOT EXISTS idx_finance_journal_status_date ON finance_journal_entries(status,entry_date);
CREATE INDEX IF NOT EXISTS idx_finance_invoices_recipient_status ON finance_invoices(recipient_id,status);
CREATE INDEX IF NOT EXISTS idx_finance_payments_recipient_status ON finance_payments(recipient_id,status);
CREATE INDEX IF NOT EXISTS idx_finance_expenses_status_date ON finance_expenses(status,expense_date);
CREATE INDEX IF NOT EXISTS idx_finance_expense_history_expense ON finance_expense_history(expense_id,created_at);
CREATE INDEX IF NOT EXISTS idx_finance_payroll_employee_period ON finance_payroll_records(employee_id,period_starts_at,period_ends_at);
CREATE INDEX IF NOT EXISTS idx_finance_payroll_history_record ON finance_payroll_history(payroll_id,created_at);

CREATE TABLE IF NOT EXISTS support_tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_number TEXT NOT NULL UNIQUE,
  identity_id INTEGER NOT NULL REFERENCES unified_user_identities(id),
  subject TEXT NOT NULL,
  description TEXT NOT NULL,
  category TEXT NOT NULL,
  department_id INTEGER REFERENCES unified_departments(id),
  priority TEXT NOT NULL DEFAULT 'NORMAL',
  status TEXT NOT NULL DEFAULT 'NEW',
  related_order_id INTEGER REFERENCES crm_orders(id),
  related_course_id INTEGER REFERENCES academy_courses(id),
  related_invoice_id INTEGER REFERENCES finance_invoices(id),
  related_payment_id INTEGER REFERENCES finance_payments(id),
  related_document_id INTEGER REFERENCES documents(id),
  assigned_identity_id INTEGER REFERENCES unified_user_identities(id),
  due_at TEXT,
  first_response_at TEXT,
  resolved_at TEXT,
  closed_at TEXT,
  reopened_at TEXT,
  sla_paused_at TEXT,
  sla_paused_minutes INTEGER NOT NULL DEFAULT 0,
  duplicate_key TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS support_ticket_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL REFERENCES support_tickets(id),
  author_identity_id INTEGER NOT NULL REFERENCES unified_user_identities(id),
  message TEXT NOT NULL,
  is_internal INTEGER NOT NULL DEFAULT 0,
  is_read INTEGER NOT NULL DEFAULT 0,
  edited_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS support_ticket_attachments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL REFERENCES support_tickets(id),
  message_id INTEGER REFERENCES support_ticket_messages(id),
  original_filename TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  sha256_hash TEXT NOT NULL,
  uploaded_by_identity_id INTEGER NOT NULL REFERENCES unified_user_identities(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS support_ticket_status_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL REFERENCES support_tickets(id),
  previous_status TEXT,
  new_status TEXT NOT NULL,
  changed_by_identity_id INTEGER REFERENCES unified_user_identities(id),
  comment TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS support_ticket_assignment_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL REFERENCES support_tickets(id),
  previous_assignee_id INTEGER REFERENCES unified_user_identities(id),
  new_assignee_id INTEGER REFERENCES unified_user_identities(id),
  changed_by_identity_id INTEGER REFERENCES unified_user_identities(id),
  previous_department_id INTEGER REFERENCES unified_departments(id),
  new_department_id INTEGER REFERENCES unified_departments(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS support_tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS support_ticket_tags (
  ticket_id INTEGER NOT NULL REFERENCES support_tickets(id),
  tag_id INTEGER NOT NULL REFERENCES support_tags(id),
  PRIMARY KEY(ticket_id,tag_id)
);

CREATE TABLE IF NOT EXISTS support_sla_policies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  department_id INTEGER REFERENCES unified_departments(id),
  priority TEXT NOT NULL,
  first_response_minutes INTEGER NOT NULL CHECK(first_response_minutes>0),
  resolution_minutes INTEGER NOT NULL CHECK(resolution_minutes>0),
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  UNIQUE(department_id,priority)
);

CREATE TABLE IF NOT EXISTS support_sla_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL REFERENCES support_tickets(id),
  event_type TEXT NOT NULL,
  deadline_at TEXT,
  breached INTEGER NOT NULL DEFAULT 0,
  escalated INTEGER NOT NULL DEFAULT 0,
  cycle_number INTEGER NOT NULL DEFAULT 1,
  completed_at TEXT,
  remaining_minutes INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS support_escalations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL REFERENCES support_tickets(id),
  escalated_by_identity_id INTEGER REFERENCES unified_user_identities(id),
  escalated_to_identity_id INTEGER REFERENCES unified_user_identities(id),
  sla_event_id INTEGER REFERENCES support_sla_events(id),
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS help_articles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL,
  summary TEXT,
  content TEXT NOT NULL,
  video_url TEXT,
  status TEXT NOT NULL DEFAULT 'DRAFT',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_by_identity_id INTEGER REFERENCES unified_user_identities(id),
  reviewed_by_identity_id INTEGER REFERENCES unified_user_identities(id),
  reviewed_at TEXT,
  view_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS support_faqs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category TEXT NOT NULL,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_published INTEGER NOT NULL DEFAULT 0,
  helpful_count INTEGER NOT NULL DEFAULT 0,
  not_helpful_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS support_chat_conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  identity_id INTEGER REFERENCES unified_user_identities(id),
  ticket_id INTEGER REFERENCES support_tickets(id),
  assigned_identity_id INTEGER REFERENCES unified_user_identities(id),
  status TEXT NOT NULL DEFAULT 'WAITING',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS support_chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL REFERENCES support_chat_conversations(id),
  author_identity_id INTEGER REFERENCES unified_user_identities(id),
  sender_type TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS support_ratings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL UNIQUE REFERENCES support_tickets(id),
  identity_id INTEGER NOT NULL REFERENCES unified_user_identities(id),
  rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5),
  comment TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS support_complaints (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  complaint_number TEXT NOT NULL UNIQUE,
  identity_id INTEGER NOT NULL REFERENCES unified_user_identities(id),
  ticket_id INTEGER REFERENCES support_tickets(id),
  department_id INTEGER REFERENCES unified_departments(id),
  category TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'NORMAL',
  description TEXT NOT NULL,
  assigned_reviewer_id INTEGER REFERENCES unified_user_identities(id),
  status TEXT NOT NULL DEFAULT 'SUBMITTED',
  resolution TEXT,
  confidential INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS support_complaint_evidence (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  complaint_id INTEGER NOT NULL REFERENCES support_complaints(id),
  original_filename TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  sha256_hash TEXT NOT NULL,
  uploaded_by_identity_id INTEGER NOT NULL REFERENCES unified_user_identities(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS support_complaint_updates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  complaint_id INTEGER NOT NULL REFERENCES support_complaints(id),
  previous_status TEXT,
  new_status TEXT,
  message TEXT,
  is_internal INTEGER NOT NULL DEFAULT 0 CHECK(is_internal IN (0,1)),
  actor_identity_id INTEGER REFERENCES unified_user_identities(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_support_complaint_evidence_complaint ON support_complaint_evidence(complaint_id);
CREATE INDEX IF NOT EXISTS idx_support_complaint_updates_complaint ON support_complaint_updates(complaint_id,created_at);

CREATE INDEX IF NOT EXISTS idx_support_tickets_identity_status ON support_tickets(identity_id,status);
CREATE INDEX IF NOT EXISTS idx_support_tickets_department_status ON support_tickets(department_id,status);
CREATE INDEX IF NOT EXISTS idx_support_tickets_assigned_status ON support_tickets(assigned_identity_id,status);
CREATE INDEX IF NOT EXISTS idx_support_messages_ticket ON support_ticket_messages(ticket_id,created_at);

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

CREATE UNIQUE INDEX IF NOT EXISTS idx_support_sla_calendar_department
  ON support_sla_calendars(COALESCE(department_id,0));

CREATE TABLE IF NOT EXISTS support_sla_escalation_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  department_id INTEGER REFERENCES unified_departments(id),
  priority TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK(event_type IN ('FIRST_RESPONSE','RESOLUTION')),
  escalated_to_identity_id INTEGER REFERENCES unified_user_identities(id),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_support_sla_escalation_rule
  ON support_sla_escalation_rules(COALESCE(department_id,0),priority,event_type);

CREATE TABLE IF NOT EXISTS support_article_views (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  article_id INTEGER NOT NULL REFERENCES help_articles(id),
  identity_id INTEGER REFERENCES unified_user_identities(id),
  viewed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_support_article_views_article ON support_article_views(article_id,viewed_at);

CREATE TABLE IF NOT EXISTS support_faq_feedback (
  faq_id INTEGER NOT NULL REFERENCES support_faqs(id),
  identity_id INTEGER NOT NULL REFERENCES unified_user_identities(id),
  helpful INTEGER NOT NULL CHECK(helpful IN (0,1)),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  PRIMARY KEY(faq_id,identity_id)
);

CREATE TABLE IF NOT EXISTS service_packages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  service_id INTEGER NOT NULL REFERENCES crm_services(id),
  name TEXT NOT NULL,
  description TEXT,
  price_minor INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'PKR',
  delivery_days INTEGER NOT NULL DEFAULT 0,
  revision_count INTEGER NOT NULL DEFAULT 0,
  included_features TEXT NOT NULL DEFAULT '[]',
  support_level TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  is_public INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE(service_id,name)
);

CREATE TABLE IF NOT EXISTS service_addons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  service_id INTEGER NOT NULL REFERENCES crm_services(id),
  name TEXT NOT NULL,
  description TEXT,
  price_minor INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'PKR',
  is_active INTEGER NOT NULL DEFAULT 1,
  is_public INTEGER NOT NULL DEFAULT 1,
  UNIQUE(service_id,name)
);

CREATE TABLE IF NOT EXISTS service_requirements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  service_id INTEGER NOT NULL REFERENCES crm_services(id),
  name TEXT NOT NULL,
  requirement_type TEXT NOT NULL DEFAULT 'TEXT',
  is_required INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE(service_id,name)
);

CREATE TABLE IF NOT EXISTS service_promotions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  service_id INTEGER REFERENCES crm_services(id),
  discount_type TEXT NOT NULL CHECK(discount_type IN ('PERCENT','FIXED')),
  discount_value REAL NOT NULL CHECK(discount_value>0),
  minimum_amount_minor INTEGER NOT NULL DEFAULT 0,
  usage_limit INTEGER,
  per_customer_limit INTEGER NOT NULL DEFAULT 1,
  used_count INTEGER NOT NULL DEFAULT 0,
  starts_at TEXT,
  ends_at TEXT,
  status TEXT NOT NULL DEFAULT 'DRAFT',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS service_project_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES crm_projects(id),
  version_number INTEGER NOT NULL,
  title TEXT,
  internal_note TEXT,
  customer_feedback TEXT,
  submitted_by INTEGER REFERENCES unified_user_identities(id),
  staff_status TEXT NOT NULL DEFAULT 'DRAFT',
  customer_status TEXT NOT NULL DEFAULT 'PENDING',
  submitted_at TEXT,
  approved_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  UNIQUE(project_id,version_number)
);

CREATE TABLE IF NOT EXISTS service_project_version_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  version_id INTEGER NOT NULL REFERENCES service_project_versions(id),
  previous_staff_status TEXT,
  new_staff_status TEXT NOT NULL,
  previous_customer_status TEXT,
  new_customer_status TEXT,
  actor_identity_id INTEGER REFERENCES unified_user_identities(id),
  comment TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS service_project_assets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES crm_projects(id),
  version_id INTEGER REFERENCES service_project_versions(id),
  asset_type TEXT NOT NULL,
  title TEXT,
  original_filename TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  sha256_hash TEXT NOT NULL,
  uploaded_by INTEGER REFERENCES unified_user_identities(id),
  is_final INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS service_revision_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES crm_projects(id),
  version_id INTEGER REFERENCES service_project_versions(id),
  requester_identity_id INTEGER NOT NULL REFERENCES unified_user_identities(id),
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'REQUESTED',
  reviewed_by INTEGER REFERENCES unified_user_identities(id),
  requested_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  resolved_at TEXT
);

CREATE TABLE IF NOT EXISTS service_quality_checklists (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  service_id INTEGER REFERENCES crm_services(id),
  name TEXT NOT NULL,
  is_required INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE(service_id,name)
);

CREATE TABLE IF NOT EXISTS service_quality_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES crm_projects(id),
  checklist_id INTEGER NOT NULL REFERENCES service_quality_checklists(id),
  reviewer_identity_id INTEGER REFERENCES unified_user_identities(id),
  status TEXT NOT NULL DEFAULT 'PENDING',
  notes TEXT,
  reviewed_at TEXT,
  UNIQUE(project_id,checklist_id)
);

CREATE TABLE IF NOT EXISTS service_quality_review_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  review_id INTEGER NOT NULL REFERENCES service_quality_reviews(id),
  previous_status TEXT,
  new_status TEXT NOT NULL,
  reviewer_identity_id INTEGER REFERENCES unified_user_identities(id),
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS service_delivery_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL UNIQUE REFERENCES crm_projects(id),
  version_id INTEGER REFERENCES service_project_versions(id),
  crm_delivery_id INTEGER UNIQUE REFERENCES crm_project_deliveries(id),
  delivered_by INTEGER REFERENCES unified_user_identities(id),
  delivered_at TEXT,
  customer_approved_at TEXT,
  status TEXT NOT NULL DEFAULT 'NOT_READY'
);

CREATE TABLE IF NOT EXISTS service_customer_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  service_id INTEGER NOT NULL REFERENCES crm_services(id),
  order_id INTEGER NOT NULL REFERENCES crm_orders(id),
  identity_id INTEGER NOT NULL REFERENCES unified_user_identities(id),
  rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5),
  comment TEXT,
  publish_consent INTEGER NOT NULL DEFAULT 0 CHECK(publish_consent IN (0,1)),
  moderation_status TEXT NOT NULL DEFAULT 'PENDING',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  UNIQUE(order_id,identity_id)
);

CREATE TABLE IF NOT EXISTS service_audit_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type TEXT NOT NULL,
  entity_id INTEGER,
  action TEXT NOT NULL,
  actor_identity_id INTEGER REFERENCES unified_user_identities(id),
  details TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS service_promotion_uses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  promotion_id INTEGER NOT NULL REFERENCES service_promotions(id),
  recipient_id INTEGER NOT NULL REFERENCES recipients(id),
  order_id INTEGER NOT NULL UNIQUE REFERENCES crm_orders(id),
  discount_minor INTEGER NOT NULL CHECK(discount_minor>=0),
  used_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  UNIQUE(promotion_id,recipient_id)
);

CREATE TABLE IF NOT EXISTS service_project_task_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL REFERENCES crm_project_tasks(id),
  previous_status TEXT,
  new_status TEXT NOT NULL,
  actor_administrator_id INTEGER REFERENCES administrators(id),
  comment TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS service_project_updates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES crm_projects(id),
  visibility TEXT NOT NULL CHECK(visibility IN ('CUSTOMER','INTERNAL')),
  message TEXT NOT NULL,
  actor_identity_id INTEGER REFERENCES unified_user_identities(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_service_packages_service ON service_packages(service_id,is_active);
CREATE INDEX IF NOT EXISTS idx_service_versions_project ON service_project_versions(project_id,version_number);
CREATE INDEX IF NOT EXISTS idx_service_assets_project ON service_project_assets(project_id,asset_type);
CREATE INDEX IF NOT EXISTS idx_service_version_history_version ON service_project_version_history(version_id,created_at);
CREATE INDEX IF NOT EXISTS idx_service_qa_history_review ON service_quality_review_history(review_id,created_at);
CREATE INDEX IF NOT EXISTS idx_service_project_updates_project ON service_project_updates(project_id,visibility,created_at);

CREATE TABLE IF NOT EXISTS ai_guest_sessions (
  token_hash TEXT PRIMARY KEY,
  csrf_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS ai_conversations (
  id TEXT PRIMARY KEY,
  owner_type TEXT NOT NULL CHECK(owner_type IN ('GUEST','RECIPIENT','ADMIN')),
  owner_id INTEGER,
  guest_token_hash TEXT,
  title TEXT NOT NULL DEFAULT 'New conversation',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  expires_at TEXT NOT NULL,
  CHECK (
    (owner_type='GUEST' AND owner_id IS NULL AND guest_token_hash IS NOT NULL)
    OR (owner_type IN ('RECIPIENT','ADMIN') AND owner_id IS NOT NULL AND guest_token_hash IS NULL)
  )
);

CREATE TABLE IF NOT EXISTS ai_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(role IN ('USER','ASSISTANT')),
  content TEXT NOT NULL,
  sources_json TEXT NOT NULL DEFAULT '[]',
  client_message_id TEXT,
  reply_to_message_id INTEGER REFERENCES ai_messages(id),
  model_name TEXT,
  response_ms INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS ai_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT REFERENCES ai_conversations(id) ON DELETE SET NULL,
  owner_type TEXT NOT NULL CHECK(owner_type IN ('GUEST','RECIPIENT','ADMIN')),
  owner_id INTEGER,
  outcome TEXT NOT NULL CHECK(outcome IN ('SUCCESS','ERROR','RATE_LIMITED','CANCELLED')),
  model_name TEXT,
  response_ms INTEGER,
  prompt_tokens INTEGER,
  completion_tokens INTEGER,
  error_code TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS ai_audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_type TEXT NOT NULL,
  actor_id INTEGER,
  action TEXT NOT NULL,
  entity_id TEXT,
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS ai_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_by INTEGER REFERENCES administrators(id),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS ai_knowledge_documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK(source_type IN ('PLATFORM','HELP_ARTICLE','FAQ','SERVICE','COURSE','ADMIN')),
  source_key TEXT,
  source_url TEXT,
  visibility TEXT NOT NULL DEFAULT 'PUBLIC' CHECK(visibility IN ('PUBLIC','AUTHENTICATED','STAFF')),
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','PUBLISHED','ARCHIVED')),
  created_by INTEGER REFERENCES administrators(id),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  UNIQUE(source_type,source_key)
);

CREATE TABLE IF NOT EXISTS ai_support_drafts (
  id TEXT PRIMARY KEY,
  identity_id INTEGER NOT NULL REFERENCES unified_user_identities(id),
  conversation_id TEXT UNIQUE REFERENCES ai_conversations(id) ON DELETE SET NULL,
  subject TEXT NOT NULL,
  description TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'TECHNICAL PROBLEM',
  priority TEXT NOT NULL DEFAULT 'NORMAL',
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','SUBMITTED','EXPIRED')),
  support_ticket_id INTEGER UNIQUE REFERENCES support_tickets(id),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_ai_conversations_owner ON ai_conversations(owner_type,owner_id,updated_at);
CREATE INDEX IF NOT EXISTS idx_ai_messages_conversation ON ai_messages(conversation_id,created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_message_client_id
  ON ai_messages(conversation_id,client_message_id) WHERE client_message_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_message_reply
  ON ai_messages(reply_to_message_id) WHERE reply_to_message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ai_usage_created ON ai_usage(created_at,outcome);
CREATE INDEX IF NOT EXISTS idx_ai_audit_created ON ai_audit_events(created_at,action);
CREATE INDEX IF NOT EXISTS idx_ai_knowledge_status_visibility ON ai_knowledge_documents(status,visibility);
CREATE INDEX IF NOT EXISTS idx_ai_knowledge_source ON ai_knowledge_documents(source_type,source_key);

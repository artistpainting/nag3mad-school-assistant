import { pool } from './pool.js';

const migrationSQL = `
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- الجلسات
CREATE TABLE IF NOT EXISTS "session" (
  "sid" varchar NOT NULL COLLATE "default",
  "sess" json NOT NULL,
  "expire" timestamp(6) NOT NULL,
  PRIMARY KEY ("sid")
);
CREATE INDEX IF NOT EXISTS "IDX_session_expire" ON "session" ("expire");

-- الأدوار والمستخدمين
CREATE TABLE IF NOT EXISTS roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(50) UNIQUE NOT NULL,
  description TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email VARCHAR(255) UNIQUE NOT NULL,
  password_hash TEXT,
  full_name VARCHAR(150) NOT NULL,
  role_id UUID REFERENCES roles(id) ON DELETE RESTRICT,
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);
ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS google_sub VARCHAR(255) UNIQUE;

-- مفاتيح الذكاء الاصطناعي الشخصية: مشفرة في الخادم ومرتبطة بحساب الطالب
CREATE TABLE IF NOT EXISTS user_ai_keys (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  provider VARCHAR(40) NOT NULL DEFAULT 'gemini',
  model VARCHAR(120) NOT NULL DEFAULT 'gemini-2.5-flash',
  encrypted_key TEXT NOT NULL,
  iv VARCHAR(64) NOT NULL,
  auth_tag VARCHAR(64) NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- الصفوف والمواد
CREATE TABLE IF NOT EXISTS grades (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(100) UNIQUE NOT NULL,
  sort_order INT DEFAULT 0,
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS subjects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  grade_id UUID NOT NULL REFERENCES grades(id) ON DELETE RESTRICT,
  name VARCHAR(150) NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(grade_id, name)
);
ALTER TABLE subjects ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0;

-- مصادر المناهج
CREATE TABLE IF NOT EXISTS book_sources (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(200) NOT NULL,
  url TEXT UNIQUE NOT NULL,
  source_type VARCHAR(50) NOT NULL DEFAULT 'web',
  last_checked_at TIMESTAMPTZ,
  status VARCHAR(50) DEFAULT 'pending',
  imported_count INT DEFAULT 0,
  last_error TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- الكتب المدرسية
CREATE TABLE IF NOT EXISTS books (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  grade_id UUID NOT NULL REFERENCES grades(id) ON DELETE RESTRICT,
  subject_id UUID NOT NULL REFERENCES subjects(id) ON DELETE RESTRICT,
  source_id UUID REFERENCES book_sources(id) ON DELETE SET NULL,
  title VARCHAR(255) NOT NULL,
  semester VARCHAR(50) DEFAULT 'الأول والثاني',
  edition_year VARCHAR(20) DEFAULT '2025',
  curriculum_origin VARCHAR(150) DEFAULT 'وزارة التربية والتعليم - عدن (2025)',
  page_count INT DEFAULT 0,
  file_name VARCHAR(255) NOT NULL,
  file_path TEXT NOT NULL,
  file_type VARCHAR(20) NOT NULL,
  file_hash VARCHAR(64) UNIQUE NOT NULL,
  indexing_status VARCHAR(30) DEFAULT 'pending', -- pending, processing, indexed, failed
  error_message TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- مقاطع البحث والفهرسة
CREATE TABLE IF NOT EXISTS book_chunks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  book_id UUID NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  grade_id UUID NOT NULL REFERENCES grades(id) ON DELETE CASCADE,
  subject_id UUID NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  page_number INT NOT NULL DEFAULT 1,
  chunk_index INT NOT NULL,
  content TEXT NOT NULL,
  normalized_content TEXT NOT NULL,
  search_vector tsvector,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chunks_grade_subject ON book_chunks(grade_id, subject_id);
CREATE INDEX IF NOT EXISTS idx_chunks_search_vector ON book_chunks USING GIN(search_vector);

-- التضمينات الدلالية
CREATE TABLE IF NOT EXISTS embeddings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  chunk_id UUID UNIQUE NOT NULL REFERENCES book_chunks(id) ON DELETE CASCADE,
  model VARCHAR(100) NOT NULL,
  vector JSONB NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- سجل الأسئلة والإجابات
CREATE TABLE IF NOT EXISTS questions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  grade_id UUID REFERENCES grades(id) ON DELETE SET NULL,
  subject_id UUID REFERENCES subjects(id) ON DELETE SET NULL,
  question_text TEXT NOT NULL,
  normalized_text TEXT NOT NULL,
  input_method VARCHAR(20) DEFAULT 'text', -- text, ocr
  client_ip_hash VARCHAR(64),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS answer_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  question_id UUID NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  answer_text TEXT NOT NULL,
  citations JSONB DEFAULT '[]'::jsonb,
  confidence_status VARCHAR(30) NOT NULL, -- supported, partial, insufficient, unconfigured
  model_used VARCHAR(100),
  response_time_ms INT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- الإعدادات العامة وإعدادات AI
CREATE TABLE IF NOT EXISTS settings (
  key VARCHAR(100) PRIMARY KEY,
  value JSONB NOT NULL,
  is_secret BOOLEAN DEFAULT FALSE,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- سجل عمليات الاستيراد
CREATE TABLE IF NOT EXISTS import_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  book_id UUID REFERENCES books(id) ON DELETE SET NULL,
  source_id UUID REFERENCES book_sources(id) ON DELETE SET NULL,
  status VARCHAR(30) NOT NULL, -- running, completed, failed
  details TEXT,
  error_log TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  finished_at TIMESTAMPTZ
);

-- سجلات التدقيق الإداري
CREATE TABLE IF NOT EXISTS audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  action VARCHAR(100) NOT NULL,
  entity_type VARCHAR(50),
  entity_id VARCHAR(100),
  metadata JSONB DEFAULT '{}'::jsonb,
  ip_address VARCHAR(45),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- سجلات النسخ الاحتياطي
CREATE TABLE IF NOT EXISTS backup_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  triggered_by UUID REFERENCES users(id) ON DELETE SET NULL,
  status VARCHAR(30) NOT NULL, -- success, failed
  file_path TEXT,
  file_size_bytes BIGINT,
  error_message TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
`;

export async function runMigrations() {
  const client = await pool.connect();
  try {
    console.log('Running database migrations...');
    await client.query(migrationSQL);
    console.log('Migrations completed successfully.');
  } finally {
    client.release();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runMigrations()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('Migration failed:', err);
      process.exit(1);
    });
}

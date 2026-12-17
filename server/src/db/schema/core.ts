import type { Database } from '../migrationUtils.js';

const SQL = `


CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  display_name TEXT,
  role TEXT NOT NULL DEFAULT 'member',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  code TEXT,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS project_endpoints (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  endpoint_key TEXT NOT NULL,
  name TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE(project_id, endpoint_key)
);
CREATE INDEX IF NOT EXISTS idx_project_endpoints_project ON project_endpoints(project_id, sort, id);

CREATE TABLE IF NOT EXISTS business_domains (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  code TEXT,
  endpoint_id INTEGER REFERENCES project_endpoints(id) ON DELETE SET NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE(project_id, name)
);
CREATE INDEX IF NOT EXISTS idx_business_domains_project ON business_domains(project_id, sort, id);

CREATE TABLE IF NOT EXISTS modules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  code TEXT,
  sort INTEGER NOT NULL DEFAULT 0,
  parent_id INTEGER REFERENCES modules(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS cases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  external_id TEXT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  module_id INTEGER REFERENCES modules(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'P2',
  type TEXT,
  tags TEXT NOT NULL DEFAULT '[]',
  precondition TEXT,
  steps TEXT NOT NULL DEFAULT '[]',
  expected TEXT,
  author TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  custom TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_cases_project ON cases(project_id);
CREATE INDEX IF NOT EXISTS idx_cases_module ON cases(module_id);
CREATE INDEX IF NOT EXISTS idx_cases_title ON cases(title);

CREATE TABLE IF NOT EXISTS case_insights (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  content_hash TEXT NOT NULL,
  result_json TEXT NOT NULL,
  model TEXT,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE(case_id, content_hash)
);
CREATE INDEX IF NOT EXISTS idx_case_insights_case ON case_insights(case_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_case_insights_project ON case_insights(project_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS case_ai_optimizations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_key TEXT NOT NULL UNIQUE,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  case_id INTEGER REFERENCES cases(id) ON DELETE CASCADE,
  input_hash TEXT NOT NULL,
  source_hash TEXT NOT NULL,
  result_json TEXT NOT NULL,
  model TEXT,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_case_ai_optimizations_lookup ON case_ai_optimizations(project_id, case_id, input_hash, source_hash);

CREATE TABLE IF NOT EXISTS case_insight_users (
  insight_id INTEGER NOT NULL REFERENCES case_insights(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  first_seen_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  last_seen_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  PRIMARY KEY (insight_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_case_insight_users_user ON case_insight_users(user_id, last_seen_at DESC);

CREATE TABLE IF NOT EXISTS filter_views (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  filters TEXT NOT NULL DEFAULT '{}',
  scope TEXT NOT NULL DEFAULT 'private',
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
`;

export function coreSchema(db: Database): void {
  db.exec(SQL);
}

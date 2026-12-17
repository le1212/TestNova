import type { Database } from '../migrationUtils.js';

const SQL = `
CREATE TABLE IF NOT EXISTS requirements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  version TEXT,
  description TEXT,
  source_file TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_req_project ON requirements(project_id);

CREATE TABLE IF NOT EXISTS requirement_points (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  requirement_id INTEGER NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  priority TEXT NOT NULL DEFAULT 'P2',
  category TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  sort INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_req_points ON requirement_points(requirement_id);

CREATE TABLE IF NOT EXISTS requirement_point_ai_analysis (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  requirement_id INTEGER NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
  requirement_point_id INTEGER NOT NULL UNIQUE REFERENCES requirement_points(id) ON DELETE CASCADE,
  code TEXT NOT NULL UNIQUE,
  analysis_type TEXT NOT NULL DEFAULT 'requirement_point_analysis',
  category TEXT NOT NULL DEFAULT 'ai_requirement_point',
  schema_version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'completed',
  source_hash TEXT NOT NULL,
  content_json TEXT NOT NULL,
  last_error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  locked_at TEXT,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_req_point_ai_project ON requirement_point_ai_analysis(project_id, requirement_id, requirement_point_id);
CREATE INDEX IF NOT EXISTS idx_req_point_ai_hash ON requirement_point_ai_analysis(requirement_point_id, source_hash);

CREATE TABLE IF NOT EXISTS req_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  point_id INTEGER NOT NULL REFERENCES requirement_points(id) ON DELETE CASCADE,
  author TEXT,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_req_comments ON req_comments(point_id);

CREATE TABLE IF NOT EXISTS test_points (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL,
  requirement_id INTEGER REFERENCES requirements(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  category TEXT,
  detail TEXT,
  source TEXT NOT NULL DEFAULT 'ai',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_test_points ON test_points(project_id, requirement_id);
`;

export function requirementsSchema(db: Database): void {
  db.exec(SQL);
}

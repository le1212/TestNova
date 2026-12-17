import type { Database } from '../migrationUtils.js';

const SQL = `
CREATE TABLE IF NOT EXISTS versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  code TEXT,
  owner TEXT,
  description TEXT,
  plan_start TEXT,
  plan_end TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_versions_project ON versions(project_id);

CREATE TABLE IF NOT EXISTS version_members (
  version_id INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  PRIMARY KEY (version_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_version_members_user ON version_members(user_id, version_id);

CREATE TABLE IF NOT EXISTS version_cases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  version_id INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  added_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE(version_id, case_id)
);
CREATE INDEX IF NOT EXISTS idx_vc_version ON version_cases(version_id);

CREATE TABLE IF NOT EXISTS version_case_assignments (
  version_id INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  assignee_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  assigned_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  assigned_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  PRIMARY KEY (version_id, case_id)
);
CREATE INDEX IF NOT EXISTS idx_version_case_assignments_assignee ON version_case_assignments(version_id, assignee_user_id);

CREATE TABLE IF NOT EXISTS rounds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  version_id INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_rounds_version ON rounds(version_id);

CREATE TABLE IF NOT EXISTS round_cases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  round_id INTEGER NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  sort INTEGER NOT NULL DEFAULT 0,
  snapshot TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE(round_id, case_id)
);
CREATE INDEX IF NOT EXISTS idx_round_cases_round ON round_cases(round_id, sort, id);

CREATE TABLE IF NOT EXISTS exec_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  version_id INTEGER REFERENCES versions(id) ON DELETE SET NULL,
  round_id INTEGER REFERENCES rounds(id) ON DELETE SET NULL,
  executor TEXT,
  executed_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  result TEXT NOT NULL,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  defect_url TEXT,
  snapshot TEXT NOT NULL DEFAULT '{}',
  attachments TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_records_case ON exec_records(case_id);
CREATE INDEX IF NOT EXISTS idx_records_round ON exec_records(round_id);
CREATE INDEX IF NOT EXISTS idx_records_version ON exec_records(version_id);
CREATE INDEX IF NOT EXISTS idx_records_round_case_latest ON exec_records(round_id, case_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_records_version_case_latest ON exec_records(version_id, case_id, id DESC);

CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version_id INTEGER REFERENCES versions(id) ON DELETE SET NULL,
  round_id INTEGER REFERENCES rounds(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  summary TEXT,
  content TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_reports_project ON reports(project_id, updated_at);
`;

export function executionSchema(db: Database): void {
  db.exec(SQL);
}

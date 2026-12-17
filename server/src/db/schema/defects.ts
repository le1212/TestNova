import type { Database } from '../migrationUtils.js';

const SQL = `
/* 内部缺陷管理：缺陷本体与各类业务对象使用明确的关联表连接。 */
CREATE TABLE IF NOT EXISTS defects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  defect_no TEXT NOT NULL UNIQUE,
  external_no TEXT,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  severity TEXT NOT NULL DEFAULT 'medium',
  priority TEXT NOT NULL DEFAULT 'P2',
  status TEXT NOT NULL DEFAULT 'new',
  defect_type TEXT NOT NULL DEFAULT 'functional',
  environment TEXT,
  reporter_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  assignee_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  resolver_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  resolution TEXT,
  source TEXT NOT NULL DEFAULT 'manual',
  snapshot TEXT NOT NULL DEFAULT '{}',
  -- external_no / import_batch_id / 两表 kind 列由迁移 086 创建（FK 依赖 import_batches，基线先建 defects 会因引用表不存在而炸 INSERT）
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_defects_project ON defects(project_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_defects_status ON defects(project_id, status, id DESC);
CREATE INDEX IF NOT EXISTS idx_defects_assignee ON defects(assignee_user_id, status);
-- external_no 列在基线但索引不在这里：存量库要等迁移 086 先补列，基线索引会在迁移前炸启动（同 083 教训）

CREATE TABLE IF NOT EXISTS defect_cases (
  defect_id INTEGER NOT NULL REFERENCES defects(id) ON DELETE CASCADE,
  case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  relation_type TEXT NOT NULL DEFAULT 'found_by',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  PRIMARY KEY (defect_id, case_id)
);
CREATE INDEX IF NOT EXISTS idx_defect_cases_case ON defect_cases(case_id, defect_id);

CREATE TABLE IF NOT EXISTS defect_exec_records (
  defect_id INTEGER NOT NULL REFERENCES defects(id) ON DELETE CASCADE,
  exec_record_id INTEGER NOT NULL REFERENCES exec_records(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  PRIMARY KEY (defect_id, exec_record_id)
);
CREATE INDEX IF NOT EXISTS idx_defect_exec_records_record ON defect_exec_records(exec_record_id, defect_id);

CREATE TABLE IF NOT EXISTS defect_requirements (
  defect_id INTEGER NOT NULL REFERENCES defects(id) ON DELETE CASCADE,
  requirement_id INTEGER REFERENCES requirements(id) ON DELETE CASCADE,
  requirement_point_id INTEGER REFERENCES requirement_points(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  CHECK (requirement_id IS NOT NULL OR requirement_point_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_defect_requirements_req ON defect_requirements(requirement_id, requirement_point_id);

CREATE TABLE IF NOT EXISTS defect_versions (
  defect_id INTEGER NOT NULL REFERENCES defects(id) ON DELETE CASCADE,
  version_id INTEGER NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  PRIMARY KEY (defect_id, version_id)
);
CREATE INDEX IF NOT EXISTS idx_defect_versions_version ON defect_versions(version_id, defect_id);

CREATE TABLE IF NOT EXISTS defect_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  defect_id INTEGER NOT NULL REFERENCES defects(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_defect_comments ON defect_comments(defect_id, id);

CREATE TABLE IF NOT EXISTS defect_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  defect_id INTEGER NOT NULL REFERENCES defects(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_defect_events ON defect_events(defect_id, id DESC);

CREATE TABLE IF NOT EXISTS defect_ai_suggestions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  defect_id INTEGER REFERENCES defects(id) ON DELETE CASCADE,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  suggestion_type TEXT NOT NULL,
  input_snapshot TEXT NOT NULL DEFAULT '{}',
  output_json TEXT NOT NULL DEFAULT '{}',
  model TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  applied_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  applied_at TEXT,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_defect_ai_suggestions ON defect_ai_suggestions(defect_id, id DESC);

CREATE TABLE IF NOT EXISTS defect_shares (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  defect_id INTEGER NOT NULL REFERENCES defects(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT,
  password_hash TEXT,
  permission TEXT NOT NULL DEFAULT 'read',
  revoked_at TEXT,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_defect_shares_defect ON defect_shares(defect_id, id DESC);

CREATE TABLE IF NOT EXISTS defect_watchers (
  defect_id INTEGER NOT NULL REFERENCES defects(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  PRIMARY KEY (defect_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_defect_watchers_user ON defect_watchers(user_id, defect_id);

CREATE TABLE IF NOT EXISTS defect_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  defect_type TEXT,
  fields TEXT NOT NULL DEFAULT '{}',
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_defect_templates_project ON defect_templates(project_id, id DESC);
`;

export function defectsSchema(db: Database): void {
  db.exec(SQL);
}

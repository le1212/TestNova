import type { Migration } from './types.js';

/**
 * 企业级用例导入：会话暂存 + 批次可追溯可撤销。
 *
 * - import_sessions：上传解析后的原始行落库存档（24 小时过期），
 *   校验 / 提交 / 报告都基于同一份服务端数据，前端不再回传行数据。
 * - import_batches：每次正式提交记录一个批次，undo_data 保存新增用例 ID、
 *   覆盖前的行快照与自动创建的模块 ID，供整体撤销。
 * - cases.import_batch_id：标记用例来源批次；列由本迁移创建，
 *   因此 schema.ts 的建表语句不包含它，也不在这里之外的文件建索引。
 */
export const caseImportSessions: Migration = {
  version: 49,
  name: 'case-import-sessions',
  up(db) {
    db.exec(`
CREATE TABLE IF NOT EXISTS import_sessions (
  id TEXT PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  filename TEXT NOT NULL,
  format TEXT NOT NULL,
  total_rows INTEGER NOT NULL DEFAULT 0,
  raw_rows TEXT NOT NULL DEFAULT '[]',
  suggested_mapping TEXT NOT NULL DEFAULT '{}',
  sheet_info TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_import_sessions_expiry ON import_sessions(expires_at);

CREATE TABLE IF NOT EXISTS import_batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  session_id TEXT,
  filename TEXT NOT NULL,
  total INTEGER NOT NULL DEFAULT 0,
  inserted INTEGER NOT NULL DEFAULT 0,
  updated INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  mapping TEXT,
  undo_data TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_by_name TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_import_batches_project ON import_batches(project_id, created_at DESC);

ALTER TABLE cases ADD COLUMN import_batch_id INTEGER REFERENCES import_batches(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_cases_import_batch ON cases(import_batch_id);
`);
  },
};

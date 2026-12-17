import type { Migration } from './types.js';

/** 测试点提取后台任务：大范围提取异步执行（可取消），结果落库供工作台载入，成败写站内通知。 */
export const requirementExtractionTasks: Migration = {
  version: 56,
  name: 'requirement-extraction-tasks',
  up(db) {
    db.exec(`CREATE TABLE IF NOT EXISTS requirement_extraction_tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      requirement_id INTEGER NOT NULL,
      created_by_user_id INTEGER,
      status TEXT NOT NULL DEFAULT 'running',
      scope_json TEXT,
      result_json TEXT,
      failures_json TEXT,
      error TEXT,
      consumed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      finished_at TEXT
    )`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_req_extract_tasks_req ON requirement_extraction_tasks(requirement_id, id DESC)`);
    const notifCols = (db.prepare(`PRAGMA table_info(notifications)`).all() as Array<{ name: string }>).map((row) => row.name);
    if (!notifCols.includes('requirement_id')) {
      db.exec(`ALTER TABLE notifications ADD COLUMN requirement_id INTEGER`);
    }
  },
};

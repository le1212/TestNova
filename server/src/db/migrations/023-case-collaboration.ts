import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

/** 用例协作：留言反馈与动作历史（字段变更对比、负责人变更等）。 */
export const caseCollaboration: Migration = {
  version: 23,
  name: 'case-collaboration',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS case_comments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        user_name TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
      CREATE INDEX IF NOT EXISTS idx_case_comments_case ON case_comments(case_id, id DESC);

      CREATE TABLE IF NOT EXISTS case_action_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        user_name TEXT NOT NULL DEFAULT '',
        action TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        changes TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
      CREATE INDEX IF NOT EXISTS idx_case_action_logs_case ON case_action_logs(case_id, id DESC);
    `);
    ensureColumns(db, 'notifications', [
      { name: 'case_id', definition: 'INTEGER REFERENCES cases(id) ON DELETE CASCADE' },
    ]);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_notifications_case ON notifications(case_id, id DESC);`);
  },
};

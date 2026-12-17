import type { Migration } from './types.js';

/**
 * 执行中维护用例的撤销记录。
 *
 * case_action_logs 的 changes 只保留截断后的展示文本，无法用于精确回滚；这里单独保存
 * 维护前后的完整用例内容与轮次快照，支持“撤销上次维护”。已执行实例的历史 exec_records
 * 快照不受影响。
 */
export const executionCaseMaintenanceLogs: Migration = {
  version: 99,
  name: 'execution-case-maintenance-logs',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS execution_case_maintenance_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        round_id INTEGER NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
        case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        user_name TEXT NOT NULL DEFAULT '',
        before_json TEXT NOT NULL,
        after_json TEXT NOT NULL,
        snapshot_synced INTEGER NOT NULL DEFAULT 0,
        snapshot_written INTEGER NOT NULL DEFAULT 0,
        suggestion_id INTEGER REFERENCES case_ai_suggestions(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        undone_at TEXT,
        undone_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS idx_exec_maintenance_case
        ON execution_case_maintenance_logs(round_id, case_id, id DESC);
    `);
  },
};

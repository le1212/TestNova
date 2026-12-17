import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

/** P2 企业化：项目级登录态资产（storageState，加密存储）与执行并行度设置。 */
export const automationSessions: Migration = {
  version: 35,
  name: 'automation-sessions-and-parallelism',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS automation_sessions (
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        storage_state TEXT NOT NULL DEFAULT '',
        origins_count INTEGER NOT NULL DEFAULT 0,
        created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        UNIQUE(project_id, name)
      );
    `);
    ensureColumns(db, 'project_automation_settings', [
      { name: 'parallel_workers', definition: 'INTEGER NOT NULL DEFAULT 1' },
      { name: 'session_name', definition: 'TEXT' },
    ]);
  },
};

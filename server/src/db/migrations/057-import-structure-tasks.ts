import type { Migration } from './types.js';

/** 需求导入的 AI 结构化后台任务化：同表复用（requirement_extraction_tasks），加 kind 区分任务类型并保存导入预览。 */
export const importStructureTasks: Migration = {
  version: 57,
  name: 'import-structure-tasks',
  up(db) {
    const cols = (db.prepare(`PRAGMA table_info(requirement_extraction_tasks)`).all() as Array<{ name: string }>).map((row) => row.name);
    if (!cols.includes('kind')) {
      db.exec(`ALTER TABLE requirement_extraction_tasks ADD COLUMN kind TEXT NOT NULL DEFAULT 'points'`);
    }
    if (!cols.includes('preview_json')) {
      db.exec(`ALTER TABLE requirement_extraction_tasks ADD COLUMN preview_json TEXT`);
    }
    db.exec(`CREATE INDEX IF NOT EXISTS idx_req_extract_tasks_user_kind ON requirement_extraction_tasks(created_by_user_id, kind, id DESC)`);
  },
};

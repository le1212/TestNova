import { ensureColumns } from '../migrationUtils.js';
import type { Migration } from './types.js';

/**
 * 需求追溯链打通：测试点挂到具体需求点（此前只挂文档，AI 生成用例后链路丢失）；
 * 并为文档级 AI 评审结论增加持久化表（此前评审结果仅在前端内存，刷新即失）。
 */
export const testPointTraceability: Migration = {
  version: 32,
  name: 'test-point-traceability',
  up(db) {
    ensureColumns(db, 'test_points', [
      { name: 'requirement_point_id', definition: 'INTEGER REFERENCES requirement_points(id) ON DELETE SET NULL' },
    ]);
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_test_points_requirement_point ON test_points(requirement_point_id);

      CREATE TABLE IF NOT EXISTS test_point_reviews (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        requirement_id INTEGER NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
        content_json TEXT NOT NULL DEFAULT '{}',
        source_hash TEXT NOT NULL DEFAULT '',
        created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        UNIQUE(requirement_id)
      );
    `);
  },
};

import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

/**
 * 接口测试一期（对标 MeterSphere「接口定义 / 接口用例」分离模型）：
 * - api_definitions：接口定义库（契约层：method+path 唯一，含响应契约）。
 * - api_cases.definition_id：用例挂到定义下的参数化实例，可空（存量用例不受影响，
 *   删除定义时用例保留并回置 NULL）。
 */
export const apiDefinitions: Migration = {
  version: 117,
  name: 'api-definitions',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS api_definitions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        method TEXT NOT NULL DEFAULT 'GET',
        path TEXT NOT NULL DEFAULT '/',
        folder TEXT NOT NULL DEFAULT '',
        headers TEXT NOT NULL DEFAULT '[]',
        body TEXT NOT NULL DEFAULT '',
        body_type TEXT NOT NULL DEFAULT 'none',
        response_definition TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        UNIQUE(project_id, method, path)
      );
      CREATE INDEX IF NOT EXISTS idx_api_definitions_project
        ON api_definitions(project_id, folder);
    `);
    ensureColumns(db, 'api_cases', [
      { name: 'definition_id', definition: 'INTEGER REFERENCES api_definitions(id) ON DELETE SET NULL' },
    ]);
  },
};

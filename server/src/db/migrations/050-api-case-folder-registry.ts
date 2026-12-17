import type { Migration } from './types.js';

/** 集合文件夹注册表:按路径持久化文件夹(含空文件夹),与 api_cases.folder 的路径模型一致。 */
export const apiCaseFolderRegistry: Migration = {
  version: 50,
  name: 'api-case-folder-registry',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS api_case_folders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        folder TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        UNIQUE(project_id, folder)
      );
    `);
  },
};

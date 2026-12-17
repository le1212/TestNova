import type { Migration } from './types.js';

/** 接口用例集合树：folder 存「文件夹/子文件夹」路径（空串 = 集合根），树形由路径前缀推导。 */
export const apiCaseFolders: Migration = {
  version: 29,
  name: 'api-case-folders',
  up(db) {
    const columns = db.prepare(`PRAGMA table_info(api_cases)`).all() as Array<{ name: string }>;
    if (!columns.some((c) => c.name === 'folder')) {
      db.exec(`ALTER TABLE api_cases ADD COLUMN folder TEXT NOT NULL DEFAULT ''`);
    }
    db.exec(`CREATE INDEX IF NOT EXISTS idx_api_cases_folder ON api_cases(project_id, folder)`);
  },
};

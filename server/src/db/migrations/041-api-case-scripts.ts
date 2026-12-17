import type { Migration } from './types.js';

/** 接口用例保留 Postman 原始脚本（JSON：{ test, prerequest }），用于「脚本」页签展示与追溯。 */
export const apiCaseScripts: Migration = {
  version: 41,
  name: 'api-case-scripts',
  up(db) {
    const columns = db.prepare(`PRAGMA table_info(api_cases)`).all() as Array<{ name: string }>;
    if (!columns.some((c) => c.name === 'scripts')) {
      db.exec(`ALTER TABLE api_cases ADD COLUMN scripts TEXT NOT NULL DEFAULT ''`);
    }
  },
};

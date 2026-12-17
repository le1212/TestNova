import type { Migration } from './types.js';

/** 缺陷软删除：deleted_at 非空即视为已删除；编号不回收、关联数据保留，可恢复。 */
export const defectSoftDelete: Migration = {
  version: 52,
  name: 'defect-soft-delete',
  up(db) {
    const columns = (db.prepare(`PRAGMA table_info(defects)`).all() as Array<{ name: string }>).map((row) => row.name);
    if (!columns.includes('deleted_at')) {
      db.exec(`ALTER TABLE defects ADD COLUMN deleted_at TEXT`);
    }
  },
};

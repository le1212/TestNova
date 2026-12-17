import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

/**
 * 修复迁移：defects.import_batch_id 补列。
 *
 * 背景（迁移 append-only 教训的实例）：086 在开发会话中被真实库提前应用过一次
 * （测试进程加载 db.js 触发真库迁移），随后 086 又补充了 import_batch_id 列定义，
 * 但已应用版本不会重跑，导致该列在真实库缺失。本迁移幂等补列 + 补索引，
 * 新装库（086 一次到位）跑到这里是 no-op。
 */
export const defectImportBatchColumnRepair: Migration = {
  version: 87,
  name: 'defect-import-batch-column-repair',
  up(db) {
    ensureColumns(db, 'defects', [
      { name: 'import_batch_id', definition: 'INTEGER REFERENCES import_batches(id) ON DELETE SET NULL' },
    ]);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_defects_import_batch ON defects(import_batch_id);`);
  },
};

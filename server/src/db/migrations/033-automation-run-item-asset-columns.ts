import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

/**
 * 自愈：与 026/031 同因——asset_id/revision_id/asset_type/source_snapshot 是在部分库已应用 v22
 * 之后才补进迁移 022 的 ensureColumns 块，这些库的 automation_run_items 缺这四列，
 * 资产列表/运行记录查询与轮次自动化写入运行事实都会报「no such column: asset_id」。
 */
export const automationRunItemAssetColumnsRepair: Migration = {
  version: 33,
  name: 'automation-run-item-asset-columns-repair',
  up(db) {
    ensureColumns(db, 'automation_run_items', [
      { name: 'asset_id', definition: 'INTEGER REFERENCES automation_assets(id) ON DELETE SET NULL' },
      { name: 'revision_id', definition: 'INTEGER REFERENCES automation_asset_revisions(id) ON DELETE SET NULL' },
      { name: 'asset_type', definition: 'TEXT' },
      { name: 'source_snapshot', definition: "TEXT NOT NULL DEFAULT ''" },
    ]);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_automation_items_asset ON automation_run_items(asset_id, id DESC);`);
  },
};

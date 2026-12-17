import type { Migration } from './types.js';

/**
 * 092 重建表后索引的幂等补建：092 在本机真库曾被提前应用（测试触发迁移），
 * 当时版本尚未补回 033 定义的 asset 索引；该库不会重复执行 092。
 * 这里统一补齐，保证「升级库」与「全新库」结构一致（索引当前无运行时读取，仅结构对齐）。
 */
export const automationRunItemsIndexRepair: Migration = {
  version: 93,
  name: 'automation-run-items-index-repair',
  up(db) {
    const exists = db.prepare(`SELECT 1 AS hit FROM sqlite_master WHERE type='table' AND name='automation_run_items'`).get();
    if (!exists) return;
    db.exec(`CREATE INDEX IF NOT EXISTS idx_automation_items_asset ON automation_run_items(asset_id, id DESC)`);
  },
};

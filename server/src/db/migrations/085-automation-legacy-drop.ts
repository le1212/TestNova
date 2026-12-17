import type { Migration } from './types.js';

/**
 * 旧自动化表族终态兜底：083 已删除这些表，但存量库在「表已删、基线仍含旧定义」的过渡窗口内
 * 重启过，启动时的 IF NOT EXISTS 会复活空表。本迁移把它们统一 DROP（幂等）；
 * 配套地，旧表定义已从 schema.ts 基线移除、021/022/083 的转换段带「表存在」守卫，
 * 此后三条路径（存量库/新装库/复活过的库）终态一致：旧表不存在。
 */
export const automationLegacyTablesDrop: Migration = {
  version: 85,
  name: 'automation-legacy-tables-drop',
  up(db) {
    db.exec(`
      DROP TABLE IF EXISTS automation_writeback_decisions;
      DROP TABLE IF EXISTS automation_outcomes;
      DROP TABLE IF EXISTS automation_ci_tokens;
      DROP TABLE IF EXISTS round_automation_policy;
      DROP TABLE IF EXISTS automation_run_item_attempts;
      DROP TABLE IF EXISTS automation_artifacts;
      DROP TABLE IF EXISTS case_automation_bindings;
      DROP TABLE IF EXISTS case_automation_configs;
      DROP TABLE IF EXISTS automation_asset_revisions;
      DROP TABLE IF EXISTS automation_assets;
    `);
  },
};

import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

/**
 * 自愈：与 026/031/033 同因——trigger_source 是在部分库已应用 v20 之后才补进迁移 020 的
 * ensureColumns 块，这些库的 automation_runs 缺该列，任何自动化运行创建都会报
 * 「no such table column: trigger_source」。
 */
export const automationRunsTriggerSourceRepair: Migration = {
  version: 34,
  name: 'automation-runs-trigger-source-repair',
  up(db) {
    ensureColumns(db, 'automation_runs', [
      { name: 'trigger_source', definition: "TEXT NOT NULL DEFAULT 'manual'" },
    ]);
  },
};

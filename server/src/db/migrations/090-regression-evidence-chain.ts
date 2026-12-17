import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

/**
 * 变更回归 v2：
 * - gitlab_pushes.change_intent：AI 提炼的变更意图（业务行为变化），用于解释候选来源；
 * - gitlab_push_files.diff_excerpt/diff_complete：精简 diff 摘要，让影响分析看到真实改动而非只有文件路径；
 * - regression_candidates.tier：must（必测）/ optional（建议），驱动默认勾选与噪音隔离。
 */
export const regressionEvidenceChain: Migration = {
  version: 90,
  name: 'regression-evidence-chain',
  up(db) {
    ensureColumns(db, 'gitlab_pushes', [
      { name: 'change_intent', definition: 'TEXT' },
    ]);
    ensureColumns(db, 'gitlab_push_files', [
      { name: 'diff_excerpt', definition: 'TEXT' },
      { name: 'diff_complete', definition: 'INTEGER NOT NULL DEFAULT 1' },
    ]);
    ensureColumns(db, 'regression_candidates', [
      { name: 'tier', definition: "TEXT NOT NULL DEFAULT 'optional'" },
    ]);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_regression_candidates_tier ON regression_candidates(project_id, tier, status);`);
  },
};

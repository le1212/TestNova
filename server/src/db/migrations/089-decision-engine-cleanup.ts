import type { Migration } from './types.js';

/**
 * 决策引擎统一化清理：
 * Jev 独立决策服务退役，质量评审改由系统统一 AI 配置驱动。
 * 仅清理遗留的 jev.* 配置键；decision_runs 审计表保留历史结论，不删数据。
 */
export const decisionEngineCleanup: Migration = {
  version: 89,
  name: 'decision-engine-cleanup',
  up(db) {
    db.exec(`DELETE FROM settings WHERE key LIKE 'jev.%'`);
  },
};

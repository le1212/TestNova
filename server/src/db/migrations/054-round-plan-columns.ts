import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

/**
 * 测试计划化 P0：轮次获得阶段语义（冒烟/功能/回归/验收）、测试目标与计划时间盒。
 * exit_criteria 结构化 JSON 预留给 P1 准出门禁，先落列避免二次迁移。
 */
export const roundPlanColumns: Migration = {
  version: 54,
  name: 'round-plan-columns',
  up(db) {
    ensureColumns(db, 'rounds', [
      { name: 'phase_type', definition: 'TEXT' },
      { name: 'goal', definition: 'TEXT' },
      { name: 'start_at', definition: 'TEXT' },
      { name: 'end_at', definition: 'TEXT' },
      { name: 'exit_criteria', definition: 'TEXT' },
    ]);
  },
};

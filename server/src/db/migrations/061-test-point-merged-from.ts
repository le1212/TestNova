import type { Migration } from './types.js';

/**
 * 测试点来源溯源：纠偏合并会把被并入点的测试点整体改挂到主点（reassignMergedPointLinks），
 * 用户会在一个「从未提取过」的需求点名下看到成批 AI 测试点，无从解释来路。
 * merge 应用时把被并入点标题打到随迁行的 merged_from 上，工作台据此展示「来自已合并点 X」标记。
 * 可空列，历史行留空视为无溯源。
 */
export const testPointMergedFrom: Migration = {
  version: 61,
  name: 'test-point-merged-from',
  up(db) {
    db.prepare(`ALTER TABLE test_points ADD COLUMN merged_from TEXT`).run();
  },
};

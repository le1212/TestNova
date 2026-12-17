import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

/**
 * 原型同步能力：
 * - prototypes 记录同步来源与状态：sync_source_path 是「目录/链接同步」的凭据（zip 上传的原型为空，
 *   只能走一次性版本更新）；sync_status/synced_at/sync_error 记录最近一次同步结果，失败必须可见。
 * - test_points.prototype_board_id 为 AI 整合层预留：原型+章节联合提取的测试点溯源到画板，
 *   画板删除（版本更替未迁移成功）时置空保留行，与绑定表的漂移语义一致。
 */
export const prototypeSyncColumns: Migration = {
  version: 77,
  name: 'prototype-sync-columns',
  up(db) {
    ensureColumns(db, 'prototypes', [
      { name: 'sync_source_path', definition: "TEXT NOT NULL DEFAULT ''" },
      { name: 'sync_status', definition: "TEXT NOT NULL DEFAULT ''" },
      { name: 'synced_at', definition: "TEXT NOT NULL DEFAULT ''" },
      { name: 'sync_error', definition: "TEXT NOT NULL DEFAULT ''" },
    ]);
    ensureColumns(db, 'test_points', [
      { name: 'prototype_board_id', definition: 'INTEGER REFERENCES prototype_boards(id) ON DELETE SET NULL' },
    ]);
  },
};

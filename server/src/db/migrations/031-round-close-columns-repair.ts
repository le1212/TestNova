import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

/**
 * 自愈：与 026 同因——close_reason/closed_at 是在部分库已应用 v10 之后才补进迁移 010 的，
 * 这些库的 rounds 缺这两列，关闭轮次（UPDATE close_reason/closed_at）与版本列表读取轮次会报错。
 */
export const roundCloseColumnsRepair: Migration = {
  version: 31,
  name: 'round-close-columns-repair',
  up(db) {
    ensureColumns(db, 'rounds', [
      { name: 'close_reason', definition: 'TEXT' },
      { name: 'closed_at', definition: 'TEXT' },
    ]);
  },
};

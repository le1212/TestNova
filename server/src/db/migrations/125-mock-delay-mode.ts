import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

/**
 * Mock 延迟模拟升级（对标 MeterSphere Mock 的高级延迟设置）：
 * - delay_mode：fixed 固定 delay_ms；random 在 [delay_min_ms, delay_max_ms] 均匀取值。
 * - 兼容约束：存量数据 delay_mode 缺省视为 fixed（列默认值），delay_ms 语义不变。
 */
export const mockDelayMode: Migration = {
  version: 125,
  name: 'mock-delay-mode',
  up(db) {
    ensureColumns(db, 'mock_rules', [
      { name: 'delay_mode', definition: "TEXT NOT NULL DEFAULT 'fixed' CHECK (delay_mode IN ('fixed', 'random'))" },
      { name: 'delay_min_ms', definition: 'INTEGER NOT NULL DEFAULT 0' },
      { name: 'delay_max_ms', definition: 'INTEGER NOT NULL DEFAULT 0' },
    ]);
  },
};

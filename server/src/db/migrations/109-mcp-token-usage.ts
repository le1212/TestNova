import { ensureColumns } from '../migrationUtils.js';
import type { Migration } from './types.js';

/**
 * MCP 令牌使用情况登记：记录每个 access token 的最后调用时间与调用次数，
 * 支撑「已授权客户端」列表展示「最后使用/调用次数」，用户可据此判断哪些客户端仍在活跃。
 * 108 已在存量库应用，列补齐走幂等 ensureColumns（迁移只增不改）。
 */
export const mcpTokenUsage: Migration = {
  version: 109,
  name: 'mcp-token-usage',
  up(db) {
    ensureColumns(db, 'mcp_oauth_tokens', [
      { name: 'last_used_at', definition: 'TEXT' },
      { name: 'call_count', definition: 'INTEGER NOT NULL DEFAULT 0' },
    ]);
  },
};

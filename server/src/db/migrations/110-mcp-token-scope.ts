import { ensureColumns } from '../migrationUtils.js';
import type { Migration } from './types.js';

/**
 * MCP 令牌授权范围：'read' = 只读授权（工具层拒绝一切写操作），NULL = 完整授权（继承登录人权限）。
 * 范围在授权页由用户选定，随授权码落到令牌，MCP 入口解出 claim 传入工具上下文强制执行。
 */
export const mcpTokenScope: Migration = {
  version: 110,
  name: 'mcp-token-scope',
  up(db) {
    ensureColumns(db, 'mcp_oauth_tokens', [
      { name: 'scope', definition: 'TEXT' },
    ]);
  },
};

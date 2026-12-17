import type { Migration } from './types.js';

/**
 * MCP OAuth 令牌登记：为每个签发的 access token 记录 jti、客户端与用户，
 * 支撑「已授权客户端」列表与撤销能力（无状态 JWT 本身无法单独吊销）。
 * 撤销只把 revoked_at 置位；MCP 入口每次请求校验令牌未被撤销。
 */
export const mcpOauthTokens: Migration = {
  version: 108,
  name: 'mcp-oauth-tokens',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS mcp_oauth_tokens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        token_id TEXT NOT NULL UNIQUE,
        client_id TEXT NOT NULL,
        user_id INTEGER NOT NULL,
        expires_at TEXT NOT NULL,
        revoked_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
      CREATE INDEX IF NOT EXISTS idx_mcp_oauth_tokens_user ON mcp_oauth_tokens(user_id, client_id);
    `);
  },
};

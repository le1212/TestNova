import type { Migration } from './types.js';

/**
 * MCP OAuth 授权：让 AI 客户端（Claude / Cursor 等）通过标准 OAuth 2.1 授权码流程
 * 接入本系统 MCP 服务，用户全程只需在浏览器里点「允许」，不再手动复制令牌。
 *
 * - mcp_oauth_clients：客户端动态注册（RFC 7591）落库，记录名称与回调地址白名单；
 * - mcp_oauth_codes：一次性授权码（10 分钟有效），携带 PKCE challenge 与用户身份。
 *
 * 下发的 access token 复用登录 JWT（不落表）：账户禁用 / 重置密码（session_version 变更）
 * 会立即让凭据失效，不需要维护第二套令牌生命周期。
 */
export const mcpOauth: Migration = {
  version: 107,
  name: 'mcp-oauth',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS mcp_oauth_clients (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        client_id TEXT NOT NULL UNIQUE,
        client_name TEXT NOT NULL DEFAULT '',
        redirect_uris TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
      CREATE TABLE IF NOT EXISTS mcp_oauth_codes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code TEXT NOT NULL UNIQUE,
        client_id TEXT NOT NULL,
        user_id INTEGER NOT NULL,
        redirect_uri TEXT NOT NULL,
        code_challenge TEXT NOT NULL DEFAULT '',
        code_challenge_method TEXT NOT NULL DEFAULT 'S256',
        scope TEXT NOT NULL DEFAULT '',
        expires_at TEXT NOT NULL,
        consumed_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
      CREATE INDEX IF NOT EXISTS idx_mcp_oauth_codes_code ON mcp_oauth_codes(code);
    `);
  },
};

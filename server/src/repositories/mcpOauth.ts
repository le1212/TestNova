/** MCP OAuth 数据访问：只包含 SQL 与行映射。 */
import { asyncDb } from '../db.js';
import type { AsyncQueryable } from '../db/async.js';

export interface OAuthTokenStateRow {
  revoked_at: string | null;
}

export interface OAuthClientRow {
  client_id: string;
  client_name: string;
  redirect_uris: string;
}

export interface OAuthCodeRow {
  id: number;
  client_id: string;
  user_id: number;
  redirect_uri: string;
  code_challenge: string;
  code_challenge_method: string;
  scope: string;
  expires_at: string;
  consumed_at: string | null;
}

export interface OAuthUserRow {
  id: number;
  username: string;
  display_name: string;
  role: string;
  status: string;
  session_version: number;
}

export interface OAuthTokenInput {
  tokenId: string;
  clientId: string;
  userId: number;
  expiresAt: string;
  scope: string | null;
}

export interface AuthorizedClientRow {
  client_id: string;
  client_name: string;
  authorized_at: string;
  expires_at: string;
  token_count: number;
  last_used_at: string | null;
  call_count: number;
  scope: 'read' | null;
}

/**
 * 过渡：MCP 入口守卫是同步中间件，必须同步读取撤销状态。
 * 新代码优先使用异步仓储；该函数仅在守卫链中使用。
 */
export async function findOAuthToken(tokenId: string, database: AsyncQueryable = asyncDb): Promise<OAuthTokenStateRow | undefined> {
  return (await database.get(`SELECT revoked_at FROM mcp_oauth_tokens WHERE token_id = ?`, [tokenId])) as OAuthTokenStateRow | undefined;
}

/** 过渡：记录令牌最近使用时间与调用次数，供授权列表展示活跃度。 */
export async function touchOAuthToken(tokenId: string, usedAt: string, database: AsyncQueryable = asyncDb): Promise<void> {
  (await database.run(`UPDATE mcp_oauth_tokens SET last_used_at = ?, call_count = call_count + 1 WHERE token_id = ?`, [usedAt, tokenId]));
}

export async function insertOAuthClient(
  clientId: string,
  clientName: string,
  redirectUrisJson: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  (await database.run(`INSERT INTO mcp_oauth_clients (client_id, client_name, redirect_uris) VALUES (?, ?, ?)`, [clientId, clientName, redirectUrisJson]));
}

export async function findOAuthClient(clientId: string, database: AsyncQueryable = asyncDb): Promise<OAuthClientRow | undefined> {
  return (await database.get(`SELECT client_id, client_name, redirect_uris FROM mcp_oauth_clients WHERE client_id = ?`, [clientId])) as OAuthClientRow | undefined;
}

export async function deleteExpiredOAuthCodes(nowIso: string, database: AsyncQueryable = asyncDb): Promise<void> {
  (await database.run(`DELETE FROM mcp_oauth_codes WHERE expires_at < ?`, [nowIso]));
}

export async function insertOAuthCode(
  input: {
    code: string;
    clientId: string;
    userId: number;
    redirectUri: string;
    codeChallenge: string;
    codeChallengeMethod: string;
    scope: string;
    expiresAt: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  (await database.run(`INSERT INTO mcp_oauth_codes (code, client_id, user_id, redirect_uri, code_challenge, code_challenge_method, scope, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [input.code,
      input.clientId,
      input.userId,
      input.redirectUri,
      input.codeChallenge,
      input.codeChallengeMethod,
      input.scope,
      input.expiresAt,]));
}

export async function findOAuthCode(code: string, database: AsyncQueryable = asyncDb): Promise<OAuthCodeRow | undefined> {
  return (await database.get(`SELECT * FROM mcp_oauth_codes WHERE code = ?`, [code])) as OAuthCodeRow | undefined;
}

/** 单条 UPDATE 带 consumed_at IS NULL 守卫：并发重放只会有一条成功。 */
export async function consumeOAuthCode(codeId: number, consumedAt: string, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = (await database.run(`UPDATE mcp_oauth_codes SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL`, [consumedAt, codeId])) as { changes: number | bigint };
  return Number(result.changes);
}

export async function findOAuthUser(userId: number, database: AsyncQueryable = asyncDb): Promise<OAuthUserRow | undefined> {
  return (await database.get(`SELECT id, username, display_name, role, status, session_version FROM users WHERE id = ?`, [userId])) as OAuthUserRow | undefined;
}

export async function insertOAuthToken(input: OAuthTokenInput, database: AsyncQueryable = asyncDb): Promise<void> {
  (await database.run(`INSERT INTO mcp_oauth_tokens (token_id, client_id, user_id, expires_at, scope) VALUES (?, ?, ?, ?, ?)`, [input.tokenId, input.clientId, input.userId, input.expiresAt, input.scope]));
}

export async function listAuthorizedClients(
  userId: number,
  nowIso: string,
  database: AsyncQueryable = asyncDb,
): Promise<AuthorizedClientRow[]> {
  const rows = (await database.all(`SELECT t.client_id, COALESCE(c.client_name, t.client_id) AS client_name,
         MIN(t.created_at) AS authorized_at, MAX(t.expires_at) AS expires_at, COUNT(*) AS token_count,
         MAX(t.last_used_at) AS last_used_at, SUM(t.call_count) AS call_count,
         CASE WHEN MIN(COALESCE(t.scope, '')) = 'read' AND MAX(COALESCE(t.scope, '')) = 'read' THEN 'read' ELSE NULL END AS scope
       FROM mcp_oauth_tokens t
       LEFT JOIN mcp_oauth_clients c ON c.client_id = t.client_id
       WHERE t.user_id = ? AND t.revoked_at IS NULL AND t.expires_at > ?
       GROUP BY t.client_id
       ORDER BY authorized_at DESC`, [userId, nowIso])) as AuthorizedClientRow[];
  return rows.map((row) => ({ ...row, token_count: Number(row.token_count), call_count: Number(row.call_count) }));
}

export async function revokeOAuthTokens(
  userId: number,
  clientId: string,
  revokedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = (await database.run(`UPDATE mcp_oauth_tokens SET revoked_at = ? WHERE user_id = ? AND client_id = ? AND revoked_at IS NULL`, [revokedAt, userId, clientId])) as { changes: number | bigint };
  return Number(result.changes);
}

export async function deleteOAuthCodesForClient(userId: number, clientId: string, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = (await database.run(`DELETE FROM mcp_oauth_codes WHERE user_id = ? AND client_id = ?`, [userId, clientId])) as { changes: number | bigint };
  return Number(result.changes);
}

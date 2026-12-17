/**
 * MCP OAuth 2.1 授权服务：让 AI 客户端通过「浏览器点允许」获取访问凭据。
 *
 * 流程（MCP 规范 + RFC 8414/7591/7636/9728）：
 * 1. 客户端访问 MCP 端点收到 401 + WWW-Authenticate(resource_metadata)，发现本服务的授权元数据；
 * 2. 客户端动态注册（POST /register），获得 client_id 与回调地址白名单；
 * 3. 客户端拉起浏览器到 /authorize → 重定向到前端授权页；用户未登录先登录，
 *    已登录则在页面上点「允许授权」；
 * 4. 前端带登录 JWT 调 /authorize/approve，服务端校验客户端与回调地址后签发一次性授权码；
 * 5. 客户端用授权码 + PKCE verifier 换 access token（复用登录 JWT，账户禁用/改密立即失效）。
 */
import Router from '@koa/router';
import type { AppContext } from '../http/context.js';
import { createHash, randomBytes } from 'node:crypto';
import { authRequired, signToken, type AuthedUser } from '../auth.js';
import { isSystemAdminAsync } from '../rbac.js';
import { logAudit } from '../modules/platform/public.js';
import { asyncDb } from '../db.js';
import type { AsyncQueryable } from '../db/async.js';
import {
  consumeOAuthCode,
  deleteExpiredOAuthCodes,
  deleteOAuthCodesForClient,
  findOAuthClient,
  findOAuthCode,
  findOAuthUser,
  insertOAuthClient,
  insertOAuthCode,
  insertOAuthToken,
  listAuthorizedClients as listAuthorizedClientsRepo,
  revokeOAuthTokens,
} from '../repositories/mcpOauth.js';
import { McpToolError } from './errors.js';
import { reply } from '../http/reply.js';
import { formBody } from '../http/body.js';

/** 授权码有效期：10 分钟（OAuth 最佳实践，一次性消费）。 */
const CODE_TTL_MS = 10 * 60 * 1000;
/** access token 有效期（秒）：与登录会话一致。 */
const TOKEN_TTL_SECONDS = 7 * 24 * 3600;

export function originOf(ctx: AppContext): string {
  return `${ctx.protocol}://${ctx.get('host')}`;
}

export interface RegisteredClient {
  client_id: string;
  client_name: string;
  redirect_uris: string[];
}

/** 授权页成功后会跳转回调地址，这些 scheme 一律封禁（防止 javascript:/data: 注入）。 */
const FORBIDDEN_SCHEMES = new Set(['javascript', 'data', 'vbscript', 'file']);

/** 回调地址白名单校验：接受 http(s) 或桌面客户端的自定义 scheme（如 app://callback）。 */
function normalizeRedirectUris(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : [];
  const uris = [...new Set(list.map((item) => String(item || '').trim()).filter(Boolean))];
  if (!uris.length) {
    throw new McpToolError('缺少回调地址（redirect_uris）');
  }
  for (const uri of uris) {
    const match = /^([a-z][a-z0-9+.-]*):\/\/[^\s]+$/i.exec(uri);
    if (!match) {
      throw new McpToolError(`回调地址无效：${uri}`);
    }
    if (FORBIDDEN_SCHEMES.has(match[1].toLowerCase())) {
      throw new McpToolError(`回调地址不允许使用该协议：${match[1]}`);
    }
  }
  return uris.slice(0, 10);
}

/** 动态客户端注册（RFC 7591）：生成 client_id 并记录回调地址白名单。 */
export async function registerClient(input: { client_name?: unknown; redirect_uris?: unknown }, database: AsyncQueryable = asyncDb): Promise<RegisteredClient> {
  const clientId = `mcp_${randomBytes(16).toString('hex')}`;
  const clientName = String(input.client_name || 'AI 客户端').trim().slice(0, 80) || 'AI 客户端';
  const redirectUris = normalizeRedirectUris(input.redirect_uris);
  await insertOAuthClient(clientId, clientName, JSON.stringify(redirectUris), database);
  return { client_id: clientId, client_name: clientName, redirect_uris: redirectUris };
}

export async function findClient(clientId: string, database: AsyncQueryable = asyncDb): Promise<RegisteredClient | null> {
  const row = await findOAuthClient(clientId, database);
  if (!row) return null;
  let uris: string[] = [];
  try {
    const parsed = JSON.parse(row.redirect_uris || '[]');
    if (Array.isArray(parsed)) uris = parsed.map(String);
  } catch {
    // 坏数据按空白名单处理：后续授权会被拒绝，不会放行任意回调
  }
  return { client_id: row.client_id, client_name: row.client_name, redirect_uris: uris };
}

/** 授权码签名：随机串 + RFC 7636 S256 校验数据。 */
export async function createAuthorizationCode(
  input: { clientId: string; userId: number; redirectUri: string; codeChallenge: string; codeChallengeMethod?: string; scope?: string; state?: string },
  database: AsyncQueryable = asyncDb,
): Promise<{ code: string; redirect_url: string }> {
  const client = await findClient(input.clientId, database);
  if (!client) {
    throw new McpToolError('客户端未注册或已失效，请重新发起授权');
  }
  if (!client.redirect_uris.includes(input.redirectUri)) {
    throw new McpToolError('回调地址不在客户端注册的白名单内');
  }
  if (!input.codeChallenge) {
    throw new McpToolError('缺少 PKCE code_challenge');
  }
  const method = input.codeChallengeMethod === 'plain' ? 'plain' : 'S256';
  const code = randomBytes(24).toString('hex');
  const nowIso = new Date().toISOString();
  const expiresAt = new Date(Date.now() + CODE_TTL_MS).toISOString();
  // 顺手清理已过期的历史授权码（一次性凭据，过期即无用），避免表随授权次数无限增长；
  // 阈值必须是「当前时间」，不能拿新码的过期时间当阈值——那会删掉仍在进行中的并发授权。
  await deleteExpiredOAuthCodes(nowIso, database);
  await insertOAuthCode({
    code,
    clientId: input.clientId,
    userId: input.userId,
    redirectUri: input.redirectUri,
    codeChallenge: input.codeChallenge,
    codeChallengeMethod: method,
    scope: input.scope || '',
    expiresAt,
  }, database);
  const target = new URL(input.redirectUri);
  target.searchParams.set('code', code);
  if (input.state) target.searchParams.set('state', input.state);
  return { code, redirect_url: target.toString() };
}

/** PKCE 校验：S256 = base64url(sha256(verifier))，plain = 直接比较；verifier 长度按 RFC 7636 约束 43-128。 */
function verifyPkce(challenge: string, method: string, verifier: string): boolean {
  if (verifier.length < 43 || verifier.length > 128) return false;
  if (method === 'plain') return challenge === verifier;
  return createHash('sha256').update(verifier).digest('base64url') === challenge;
}

/** 授权码换 access token：一次性消费 + PKCE 校验 + 账户可用性复核。 */
export async function exchangeAuthorizationCode(
  input: { code: string; clientId: string; redirectUri: string; codeVerifier: string },
  database: AsyncQueryable = asyncDb,
): Promise<{ access_token: string; token_type: 'Bearer'; expires_in: number }> {
  const row = await findOAuthCode(input.code, database);
  if (!row || row.consumed_at) {
    throw new McpToolError('授权码无效或已被使用');
  }
  if (String(row.expires_at) <= new Date().toISOString()) {
    throw new McpToolError('授权码已过期，请重新授权');
  }
  if (row.client_id !== input.clientId) {
    throw new McpToolError('授权码与客户端不匹配');
  }
  if (row.redirect_uri !== input.redirectUri) {
    throw new McpToolError('回调地址与授权时不一致');
  }
  if (!verifyPkce(row.code_challenge, row.code_challenge_method, input.codeVerifier)) {
    throw new McpToolError('PKCE 校验失败');
  }
  // 单条 UPDATE 带 consumed_at IS NULL 守卫：并发重放只会有一条成功
  if (!(await consumeOAuthCode(row.id, new Date().toISOString(), database))) {
    throw new McpToolError('授权码无效或已被使用');
  }
  const user = await findOAuthUser(row.user_id, database);
  if (!user || user.status === 'disabled') {
    throw new McpToolError('授权账户不可用，请重新登录后再试');
  }
  const payload: AuthedUser = {
    id: user.id,
    username: user.username,
    display_name: user.display_name,
    role: user.role,
    session_version: Number(user.session_version || 1),
    is_system_admin: await isSystemAdminAsync(user.id, database),
  };
  // 令牌登记：jti + 授权范围落表支撑「已授权客户端」列表、撤销与只读强制；入口每次请求校验。
  const tokenId = randomBytes(16).toString('hex');
  const tokenExpiresAt = new Date(Date.now() + TOKEN_TTL_SECONDS * 1000).toISOString();
  const tokenScope = row.scope === 'read' ? 'read' : null;
  await insertOAuthToken({
    tokenId,
    clientId: input.clientId,
    userId: user.id,
    expiresAt: tokenExpiresAt,
    scope: tokenScope,
  }, database);
  return {
    access_token: signToken(payload, { jti: tokenId, mcp_client: input.clientId, ...(tokenScope ? { mcp_scope: tokenScope } : {}) }),
    token_type: 'Bearer',
    expires_in: TOKEN_TTL_SECONDS,
  };
}

export interface AuthorizedClient {
  client_id: string;
  client_name: string;
  authorized_at: string;
  expires_at: string;
  token_count: number;
  /** 聚合的最后调用时间（任一未撤销令牌），从未调用为 null。 */
  last_used_at: string | null;
  /** 聚合调用次数（全部未撤销令牌之和）。 */
  call_count: number;
  /** 授权范围：'read' = 只读授权，null = 完整授权（继承登录人权限）。 */
  scope: 'read' | null;
}

/** 当前用户已授权的 AI 客户端（未撤销且未过期）：授权页之外的可见入口。 */
export async function listAuthorizedClients(userId: number, database: AsyncQueryable = asyncDb): Promise<AuthorizedClient[]> {
  return listAuthorizedClientsRepo(userId, new Date().toISOString(), database);
}

/** 撤销某用户对某客户端的全部授权：令牌置撤销 + 作废未使用授权码；无授权时抛错。 */
export async function revokeClientAuthorization(userId: number, clientId: string, database: AsyncQueryable = asyncDb): Promise<number> {
  const revokedCount = await revokeOAuthTokens(userId, clientId, new Date().toISOString(), database);
  const deletedCodes = await deleteOAuthCodesForClient(userId, clientId, database);
  if (!revokedCount && !deletedCodes) {
    throw new McpToolError('没有可撤销的授权');
  }
  return revokedCount;
}

/* ---------- HTTP 路由 ---------- */

/** OAuth 发现端点：必须挂在站点根路径（客户端按规范探测），注册在 SPA 回退之前。 */
export const mcpWellKnownRouter = new Router();

mcpWellKnownRouter.get('/.well-known/oauth-protected-resource', async (ctx: AppContext) => {
  ctx.body = {
    resource: `${originOf(ctx)}/api/mcp-server`,
    authorization_servers: [originOf(ctx)],
  };
});

mcpWellKnownRouter.get('/.well-known/oauth-authorization-server', async (ctx: AppContext) => {
  const origin = originOf(ctx);
  ctx.body = {
    issuer: origin,
    authorization_endpoint: `${origin}/api/mcp-oauth/authorize`,
    token_endpoint: `${origin}/api/mcp-oauth/token`,
    registration_endpoint: `${origin}/api/mcp-oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
  };
});

export const mcpOauthRouter = new Router({ prefix: '/api/mcp-oauth' });
// OAuth 令牌交换使用表单编码（规范要求），全局 JSON 解析器不处理它，这里补表单解析。
mcpOauthRouter.use(formBody());

/** 动态客户端注册（RFC 7591）。 */
mcpOauthRouter.post('/register', async (ctx: AppContext) => {
  try {
    const client = await registerClient(ctx.request.body || {});
    logAudit('oauth-client', 'mcp_oauth_register', client.client_id, `注册 MCP 客户端「${client.client_name}」`);
    reply(ctx, 201, {
      client_id: client.client_id,
      client_name: client.client_name,
      redirect_uris: client.redirect_uris,
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code'],
      response_types: ['code'],
    });
  } catch (error) {
    reply(ctx, 400, { error: 'invalid_client_metadata', error_description: error instanceof Error ? error.message : '注册失败' });
  }
});

/** 浏览器打开的授权入口：转交前端授权页（登录态与确认按钮都在页面上完成）。 */
mcpOauthRouter.get('/authorize', async (ctx: AppContext) => {
  const query = new URLSearchParams(ctx.query as unknown as Record<string, string>).toString();
  ctx.redirect(`/mcp-authorize${query ? `?${query}` : ''}`);
});

/** 客户端名称查询：授权页展示「某应用请求访问」，只回名称不泄露其它信息。 */
mcpOauthRouter.get('/clients/:clientId', async (ctx: AppContext) => {
  const client = await findClient(String(ctx.params.clientId || ''));
  if (!client) {
    reply(ctx, 404, { error: 'client_not_found' });
    return;
  }
  ctx.body = { client_id: client.client_id, client_name: client.client_name };
});

/** 用户点「允许授权」：带登录 JWT 调用，校验客户端与回调地址后签发一次性授权码。 */
mcpOauthRouter.post('/authorize/approve', authRequired, async (ctx: AppContext) => {
  try {
    const { client_id, redirect_uri, code_challenge, code_challenge_method, scope, state } = ctx.request.body || {};
    // 授权范围白名单：范围由用户在授权页选定（只读 / 完整），客户端自报的其它 scope 一律拒绝
    const normalizedScope = scope === 'read' ? 'read' : '';
    if (scope && !normalizedScope) {
      reply(ctx, 400, { error: 'invalid_scope', error_description: '不支持的授权范围，仅支持只读授权（read）' });
      return;
    }
    const result = await createAuthorizationCode({
      clientId: String(client_id || ''),
      userId: ctx.state.user!.id,
      redirectUri: String(redirect_uri || ''),
      codeChallenge: String(code_challenge || ''),
      codeChallengeMethod: code_challenge_method ? String(code_challenge_method) : undefined,
      scope: normalizedScope || undefined,
      state: state ? String(state) : undefined,
    });
    logAudit(ctx.state.user!.display_name || ctx.state.user!.username, 'mcp_oauth_approve', `mcp-oauth:${String(client_id || '')}`, normalizedScope ? '用户授权 AI 客户端接入 MCP 服务（只读）' : '用户授权 AI 客户端接入 MCP 服务');
    ctx.body = result;
  } catch (error) {
    reply(ctx, 400, { error: 'invalid_request', error_description: error instanceof Error ? error.message : '授权失败' });
  }
});

/** 用户点「拒绝」：返回带 error=access_denied 的回调地址（回调地址已校验在白名单内）。 */
mcpOauthRouter.post('/authorize/deny', authRequired, async (ctx: AppContext) => {
  const client = await findClient(String(ctx.request.body?.client_id || ''));
  const redirectUri = String(ctx.request.body?.redirect_uri || '');
  if (!client || !client.redirect_uris.includes(redirectUri)) {
    reply(ctx, 400, { error: 'invalid_request', error_description: '客户端或回调地址无效' });
    return;
  }
  const target = new URL(redirectUri);
  target.searchParams.set('error', 'access_denied');
  const state = ctx.request.body?.state ? String(ctx.request.body.state) : '';
  if (state) target.searchParams.set('state', state);
  ctx.body = { redirect_url: target.toString() };
});

/** 当前用户已授权的 AI 客户端列表（含到期时间，支撑页面展示与撤销入口）。 */
mcpOauthRouter.get('/authorized-clients', authRequired, async (ctx: AppContext) => {
  ctx.body = { clients: await listAuthorizedClients(ctx.state.user!.id) };
});

/** 撤销当前用户对某客户端的授权：已发出的访问令牌立即失效，客户端需重新授权。 */
mcpOauthRouter.delete('/authorized-clients/:clientId', authRequired, async (ctx: AppContext) => {
  const clientId = String(ctx.params.clientId || '');
  try {
    const revoked = await revokeClientAuthorization(ctx.state.user!.id, clientId);
    logAudit(ctx.state.user!.display_name || ctx.state.user!.username, 'mcp_oauth_revoke', `mcp-oauth:${clientId}`, `撤销 AI 客户端授权（失效令牌 ${revoked} 个）`);
    ctx.body = { ok: true, revoked };
  } catch (error) {
    reply(ctx, 400, { error: 'revoke_failed', error_description: error instanceof Error ? error.message : '撤销失败' });
  }
});

/** 令牌交换（application/x-www-form-urlencoded，兼容 JSON 请求体）。 */
mcpOauthRouter.post('/token', async (ctx: AppContext) => {
  // OAuth 规范要求 token 响应不可缓存
  ctx.set('Cache-Control', 'no-store');
  const body = { ...(ctx.request.body || {}) } as Record<string, string>;
  if (String(body.grant_type || 'authorization_code') !== 'authorization_code') {
    reply(ctx, 400, { error: 'unsupported_grant_type' });
    return;
  }
  try {
    const token = await exchangeAuthorizationCode({
      code: String(body.code || ''),
      clientId: String(body.client_id || ''),
      redirectUri: String(body.redirect_uri || ''),
      codeVerifier: String(body.code_verifier || ''),
    });
    ctx.body = token;
  } catch (error) {
    reply(ctx, 400, { error: 'invalid_grant', error_description: error instanceof Error ? error.message : '令牌交换失败' });
  }
});

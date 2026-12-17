/**
 * MCP Server 入口守卫：401 补充 OAuth 元数据发现头、登录鉴权、OAuth 令牌撤销校验。
 *
 * 必须在路由注册之前安装（router.use 的匹配顺序即注册顺序），否则守卫会晚于端点执行。
 */
import type Router from '@koa/router';
import type { Next } from 'koa';
import { authRequired, verifyTokenClaims } from '../auth.js';
import type { AppContext } from '../http/context.js';
import { reply } from '../http/reply.js';
import { findOAuthToken, touchOAuthToken } from '../repositories/mcpOauth.js';

/** 401 时补 WWW-Authenticate：AI 客户端据此发现 OAuth 元数据并自动拉起浏览器授权。 */
function oauthDiscoveryHeader() {
  return async (ctx: AppContext, next: Next): Promise<void> => {
    await next();
    if (ctx.status === 401) {
      const metadataUrl = `${ctx.protocol}://${ctx.host}/.well-known/oauth-protected-resource`;
      ctx.set('WWW-Authenticate', `Bearer resource_metadata="${metadataUrl}"`);
    }
  };
}

/** OAuth 令牌撤销校验：带 jti 的令牌必须是登记且未撤销的（登录 JWT 无 jti，不受影响）。 */
async function oauthTokenGuard(ctx: AppContext, next: Next): Promise<void> {
  const header = ctx.get('authorization');
  const token = header.startsWith('Bearer ')
    ? header.slice(7)
    : (typeof ctx.query.token === 'string' ? ctx.query.token : '');
  const claims = token ? verifyTokenClaims(token) : null;
  const jti = claims?.jti;
  if (jti) {
    const row = await findOAuthToken(String(jti));
    if (!row || row.revoked_at) {
      reply(ctx, 401, { error: 'token_revoked', message: '授权已撤销，请在 AI 客户端中重新授权' });
      return;
    }
    // 使用留痕：每个已校验请求更新最后使用时间与调用次数，支撑授权列表的活跃度展示。
    await touchOAuthToken(String(jti), new Date().toISOString());
    // 只读授权档与客户端溯源：claim 随令牌下发，入口解出后传给工具上下文统一使用
    if (claims?.mcp_scope === 'read') ctx.state.mcpScope = 'read';
    if (claims?.mcp_client) ctx.state.mcpClient = String(claims.mcp_client);
  }
  await next();
}

export function installMcpServerGuards(router: Router): void {
  router.use(oauthDiscoveryHeader());
  router.use(authRequired);
  router.use(oauthTokenGuard);
}

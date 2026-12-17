/**
 * MCP Server HTTP 入口：Streamable HTTP 传输挂接与令牌签发。
 *
 * 协议层每请求独立 Server + Transport（无状态模式，SDK 要求不复用实例）；
 * handler 装配统一走 serverFactory，鉴权复用 authRequired（登录 JWT 链路）。
 */
import Router from '@koa/router';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { asyncDb } from '../db.js';
import { signToken, type AuthedUser } from '../auth.js';
import { logAudit } from '../modules/platform/public.js';
import type { AppContext } from '../http/context.js';
import { reply } from '../http/reply.js';
import { installMcpServerGuards } from './guards.js';
import { resolveMcpToolContext } from './registry.js';
import { buildMcpServer } from './serverFactory.js';

export const mcpServerRouter = new Router({ prefix: '/api/mcp-server' });
installMcpServerGuards(mcpServerRouter);

/**
 * 签发 MCP Server 访问令牌：复用登录 JWT 链路（signToken + authRequired）。
 * 好处是令牌继承既有失效语义——账户禁用、session_version 变更（管理员重置密码）
 * 都会让 MCP 令牌立即失效，不需要维护第二套令牌生命周期。
 */
mcpServerRouter.post('/token', (ctx: AppContext) => {
  const user = ctx.state.user;
  if (!user) {
    reply(ctx, 401, { error: '未登录' });
    return;
  }
  logAudit(user.display_name || user.username, 'mcp_token_issue', 'mcp-server', '签发 MCP Server 访问令牌');
  ctx.body = { token: signToken(user as AuthedUser) };
});

/** 无状态 Streamable HTTP：每请求新建 transport（SDK 要求：复用实例会撞请求 ID）。
 *  user 兜底 401 仅防御未来路由顺序变化，正常链路 authRequired 已保证身份存在。 */
async function handleMcpRequest(ctx: AppContext): Promise<void> {
  const user = ctx.state.user;
  if (!user) {
    reply(ctx, 401, { error: '未登录或登录已过期' });
    return;
  }
  const server = buildMcpServer(
    resolveMcpToolContext(
      user,
      asyncDb,
      (action, detail) => logAudit(user.display_name || user.username, action, 'mcp-server', detail),
      { scope: ctx.state.mcpScope, mcpClient: ctx.state.mcpClient },
    ),
  );
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  try {
    await server.connect(transport);
    // 协议层直接持有 Node 的 req/res 写响应；交给 Koa 会二次包装 headers/body。
    ctx.respond = false;
    await transport.handleRequest(ctx.req, ctx.res, ctx.request.body);
  } catch (error) {
    console.error('[mcp-server] 请求处理失败：', error);
    if (!ctx.res.headersSent) {
      ctx.respond = true;
      reply(ctx, 500, { error: 'MCP 请求处理失败' });
    }
  } finally {
    await server.close();
    await transport.close();
  }
}

// GET（SSE 流）与 DELETE（会话终止）在无状态模式下由 SDK 统一回 405；路由必须存在，否则请求会落到 SPA 回退。
mcpServerRouter.post('/', handleMcpRequest);
mcpServerRouter.get('/', handleMcpRequest);
mcpServerRouter.delete('/', handleMcpRequest);

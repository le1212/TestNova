/**
 * 开放 API 路由（对标 MeterSphere 开放平台 / Jenkins 触发）：挂 /api/openapi。
 * 鉴权：X-API-Key header（tcm_ 前缀），verifyApiKey 哈希比对；key 归属唯一项目做 scope 隔离。
 * 本文件只做 HTTP 适配；业务与 SQL 在 modules/settings 内（services/openApi.ts、repositories/openapi.ts）。
 */
import Router from '@koa/router';
import type { AppContext } from '../http/context.js';
import type { Next } from 'koa';
import * as openApi from '../modules/settings/index.js';
import { route } from '../http/route.js';
import { reply } from '../http/reply.js';

export const openApiRouter = new Router({ prefix: '/api/openapi' });

// 非数字 id 与资源不存在同形 404（path-to-regexp 8 移除了 :id(\d+)）。
openApiRouter.param('id', async (value: string, ctx: AppContext, next: Next) => {
  if (!/^\d+$/.test(String(value))) {
    reply(ctx, 404, { error: 'not_found' });
    return;
  }
  await next();
});

/** key 鉴权中间件：ctx 挂 keyId/projectId 供端点使用；失败分类 401（无效/吊销）。 */
async function authenticateApiKey(ctx: AppContext, next: Next): Promise<void> {
  const key = String(ctx.get('X-API-Key') || '');
  const verified = await openApi.verifyApiKey(key);
  if (!verified) {
    reply(ctx, 401, { error: 'invalid_api_key', message: 'API Key 无效或已吊销' });
    return;
  }
  ctx.state.apiKey = verified;
  await next();
}

openApiRouter.use(authenticateApiKey);

openApiRouter.get('/v1/scenarios', route('openapi', async (ctx: AppContext) => {
  ctx.body = await openApi.listScenarios(ctx.state.apiKey!);
}));

openApiRouter.post('/v1/scenarios/:id/run', route('openapi', async (ctx: AppContext) => {
  const result = await openApi.triggerScenarioRun(ctx.state.apiKey!, Number(ctx.params.id));
  reply(ctx, 202, result);
}));

openApiRouter.get('/v1/runs/:id', route('openapi', async (ctx: AppContext) => {
  ctx.body = await openApi.getRun(ctx.state.apiKey!, Number(ctx.params.id));
}));

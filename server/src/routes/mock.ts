/**
 * Mock 管理面路由（对标 MeterSphere Mock 规则管理）。
 * 挂载 /api/mock；router 级 authRequired（performance.ts 模板），数据面调用在 mockInvoke.ts。
 * 本文件只做参数读取、路由级角色门禁与响应赋值；业务规则、事务与数据访问分别在
 * services/mock.ts、repositories/mock.ts。
 */
import Router from '@koa/router';
import type { AppContext } from '../http/context.js';
import { route } from '../http/route.js';
import { authRequired, requireRole } from '../auth.js';
import * as mock from '../services/mock.js';

export const mockRouter = new Router({ prefix: '/api/mock' });
mockRouter.use(authRequired);

function bodyOf(ctx: AppContext): Record<string, unknown> | undefined {
  return ctx.request.body as Record<string, unknown> | undefined;
}

/* ---------- 场景 ---------- */

mockRouter.get('/scenarios', route('mock', async (ctx: AppContext) => {
  ctx.body = await mock.listScenarios(ctx.state.user!, ctx.query.project_id);
}));

mockRouter.post('/scenarios', requireRole(['admin', 'member']), route('mock', async (ctx: AppContext) => {
  ctx.body = await mock.createScenario(ctx.state.user!, bodyOf(ctx));
}));

mockRouter.put('/scenarios/:id', requireRole(['admin', 'member']), route('mock', async (ctx: AppContext) => {
  ctx.body = await mock.updateScenario(ctx.state.user!, Number(ctx.params.id), bodyOf(ctx));
}));

mockRouter.delete('/scenarios/:id', requireRole(['admin', 'member']), route('mock', async (ctx: AppContext) => {
  ctx.body = await mock.deleteScenario(ctx.state.user!, Number(ctx.params.id));
}));

mockRouter.post('/scenarios/:id/reset-token', requireRole(['admin', 'member']), route('mock', async (ctx: AppContext) => {
  ctx.body = await mock.resetScenarioToken(ctx.state.user!, Number(ctx.params.id));
}));

/* ---------- 规则 ---------- */

mockRouter.get('/scenarios/:id/rules', route('mock', async (ctx: AppContext) => {
  ctx.body = await mock.listRules(ctx.state.user!, Number(ctx.params.id), ctx.query.definition_id);
}));

mockRouter.post('/scenarios/:id/rules', requireRole(['admin', 'member']), route('mock', async (ctx: AppContext) => {
  ctx.body = await mock.createRule(ctx.state.user!, Number(ctx.params.id), bodyOf(ctx));
}));

mockRouter.put('/rules/:id', requireRole(['admin', 'member']), route('mock', async (ctx: AppContext) => {
  ctx.body = await mock.updateRule(ctx.state.user!, Number(ctx.params.id), bodyOf(ctx));
}));

mockRouter.delete('/rules/:id', requireRole(['admin', 'member']), route('mock', async (ctx: AppContext) => {
  ctx.body = await mock.deleteRule(ctx.state.user!, Number(ctx.params.id));
}));

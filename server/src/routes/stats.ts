/** 统计与报告 HTTP 适配：只做参数读取与响应赋值；版本归属与项目权限在 services/stats.ts。 */
import Router from '@koa/router';
import type { AppContext } from '../http/context.js';
import { authRequired } from '../auth.js';
import { route } from '../http/route.js';
import * as stats from '../services/stats.js';

export const statsRouter = new Router({ prefix: '/api/stats' });
statsRouter.use(authRequired);

statsRouter.get('/version/:versionId', route('stats', async (ctx: AppContext) => {
  ctx.body = await stats.getVersionStats(ctx.state.user!, Number(ctx.params.versionId));
}));

// 前端仅 GET（query 传 format）与 POST（body 传 ai）两种调用；此前 router.all 会放行 PUT/DELETE 等任意方法。
statsRouter.get('/version/:versionId/report', route('stats', async (ctx: AppContext) => {
  const format = ctx.query.format || 'md';
  ctx.body = await stats.generateVersionReport(Number(ctx.params.versionId), format, {
    actor: ctx.state.user,
    ai: false,
  });
}));

statsRouter.post('/version/:versionId/report', route('stats', async (ctx: AppContext) => {
  const format = ctx.query.format || ctx.request.body?.format || 'md';
  ctx.body = await stats.generateVersionReport(Number(ctx.params.versionId), format, {
    actor: ctx.state.user,
    ai: ctx.request.body?.ai === true,
  });
}));

statsRouter.get('/version/:versionId/plan-report', route('stats', async (ctx: AppContext) => {
  ctx.body = await stats.generatePlanReport(Number(ctx.params.versionId), { actor: ctx.state.user });
}));

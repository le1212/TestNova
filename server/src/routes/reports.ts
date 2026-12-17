/** 测试报告 HTTP 适配：只做参数读取、响应赋值；项目级权限与资源归属校验在 services/reports.ts。 */
import Router from '@koa/router';
import type { AppContext } from '../http/context.js';
import { authRequired } from '../auth.js';
import { route } from '../http/route.js';
import * as reports from '../services/reports.js';

export const reportsRouter = new Router({ prefix: '/api/reports' });
reportsRouter.use(authRequired);

function bodyOf(ctx: AppContext): Record<string, unknown> | undefined {
  return ctx.request.body as Record<string, unknown> | undefined;
}

reportsRouter.get('/', route('reports', async (ctx: AppContext) => {
  ctx.body = await reports.listReports(ctx.state.user!, ctx.query);
}));

reportsRouter.post('/', route('reports', async (ctx: AppContext) => {
  ctx.body = await reports.createReport(ctx.state.user!, bodyOf(ctx));
}));

reportsRouter.post('/generate', route('reports', async (ctx: AppContext) => {
  ctx.body = await reports.generateReportForProject(ctx.state.user!, bodyOf(ctx));
}));

reportsRouter.get('/:id', route('reports', async (ctx: AppContext) => {
  ctx.body = await reports.getReport(ctx.state.user!, ctx.params.id);
}));

reportsRouter.put('/:id', route('reports', async (ctx: AppContext) => {
  ctx.body = await reports.updateReport(ctx.state.user!, ctx.params.id, bodyOf(ctx));
}));

reportsRouter.delete('/:id', route('reports', async (ctx: AppContext) => {
  ctx.body = await reports.deleteReport(ctx.state.user!, ctx.params.id);
}));

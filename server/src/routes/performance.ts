/**
 * 性能测试模块路由（对标 Grafana k6 运行模型 + MeterSphere 性能测试域的页面结构）：
 * 本文件只做 HTTP 适配；场景/运行编排在 services/performance.ts（performance.write ACL），SQL 在 repositories/performance.ts。
 */
import Router from '@koa/router';
import type { AppContext } from '../http/context.js';
import { route } from '../http/route.js';
import { authRequired } from '../auth.js';
import * as performance from '../services/performance.js';

export { recoverPerformanceOnBoot } from '../services/performance.js';

export const performanceRouter = new Router({ prefix: '/api/performance' });
performanceRouter.use(authRequired);

function bodyOf(ctx: AppContext): Record<string, unknown> {
  return (ctx.request.body || {}) as Record<string, unknown>;
}

performanceRouter.get('/k6-status', route('performance', async (ctx: AppContext) => {
  ctx.body = performance.getK6Status();
}));

performanceRouter.get('/scenarios', route('performance', async (ctx: AppContext) => {
  ctx.body = await performance.listScenarios(
    ctx.state.user!.id,
    Number(ctx.query.project_id),
    String(ctx.query.keyword || ''),
  );
}));

performanceRouter.post('/scenarios', route('performance', async (ctx: AppContext) => {
  ctx.body = await performance.createScenario(ctx.state.user!, bodyOf(ctx));
}));

performanceRouter.put('/scenarios/:id', route('performance', async (ctx: AppContext) => {
  ctx.body = await performance.updateScenario(ctx.state.user!, Number(ctx.params.id), bodyOf(ctx));
}));

performanceRouter.delete('/scenarios/:id', route('performance', async (ctx: AppContext) => {
  ctx.body = await performance.deleteScenario(ctx.state.user!, Number(ctx.params.id));
}));

performanceRouter.post('/runs', route('performance', async (ctx: AppContext) => {
  ctx.body = await performance.startRun(ctx.state.user!, Number(bodyOf(ctx).scenario_id));
}));

performanceRouter.get('/runs', route('performance', async (ctx: AppContext) => {
  ctx.body = await performance.listRuns(
    ctx.state.user!.id,
    Number(ctx.query.project_id),
    Number(ctx.query.limit) || 50,
  );
}));

performanceRouter.get('/runs/:id', route('performance', async (ctx: AppContext) => {
  ctx.body = await performance.getRun(ctx.state.user!.id, Number(ctx.params.id));
}));

performanceRouter.post('/runs/:id/cancel', route('performance', async (ctx: AppContext) => {
  ctx.body = await performance.cancelRun(ctx.state.user!, Number(ctx.params.id));
}));

/** NDJSON 时间序列留档回读（供详情抽屉重采样/导出；默认走落库的 series_json）。 */
performanceRouter.get('/runs/:id/series-raw', route('performance', async (ctx: AppContext) => {
  ctx.body = await performance.getRawSeries(ctx.state.user!.id, Number(ctx.params.id));
}));

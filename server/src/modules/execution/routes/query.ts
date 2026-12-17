/** Execution statistics and historical-record query routes：HTTP 适配，业务/数据在 services/executionQuery.ts、repositories/executionQuery.ts。 */
import Router from '@koa/router';
import type { AppContext } from '../../../http/context.js';
import { route } from '../../../http/route.js';
import * as executionQuery from '../services/index.js';

export function registerExecutionQueryRoutes(router: Router): void {
  router.get('/stats/project/:projectId', route('execution', async (ctx: AppContext) => {
    ctx.body = await executionQuery.projectStats(Number(ctx.params.projectId));
  }));

  router.get('/stats/version/:versionId', route('execution', async (ctx: AppContext) => {
    ctx.body = await executionQuery.versionStats(Number(ctx.params.versionId));
  }));

  router.get('/records', route('execution', async (ctx: AppContext) => {
    ctx.body = await executionQuery.listRecords(ctx.query as Record<string, unknown>);
  }));

  // 导出专用端点：按当前筛选返回全量记录（CSV 在前端拼装，列序与列表页一致）。
  router.get('/records/export', route('execution', async (ctx: AppContext) => {
    ctx.body = await executionQuery.exportRecords(ctx.query as Record<string, unknown>);
  }));
}

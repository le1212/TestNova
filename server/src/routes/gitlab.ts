/**
 * GitLab 变更回归 HTTP 适配：只做路由注册、鉴权、参数读取与响应赋值。
 * 业务规则、权限校验、审计与事务在 services/gitlab.ts，数据访问在 repositories/gitlab.ts。
 */
import Router from '@koa/router';
import type { AppContext } from '../http/context.js';
import { route } from '../http/route.js';
import { authRequired } from '../auth.js';
import { reply } from '../http/reply.js';
import * as gitlab from '../services/gitlab.js';

export const gitlabRouter = new Router({ prefix: '/api/gitlab' });
gitlabRouter.use(authRequired);

function bodyOf(ctx: AppContext): Record<string, unknown> | undefined {
  return ctx.request.body as Record<string, unknown> | undefined;
}

function queryOf(ctx: AppContext): Record<string, unknown> {
  return ctx.query as Record<string, unknown>;
}

/* ---------------- 连接 ---------------- */

gitlabRouter.get('/connections', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.listConnections(ctx.state.user!);
}));

gitlabRouter.post('/connections', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.createConnection(ctx.state.user!, bodyOf(ctx));
}));

gitlabRouter.put('/connections/:id', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.updateConnection(ctx.state.user!, ctx.params.id, bodyOf(ctx));
}));

gitlabRouter.delete('/connections/:id', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.deleteConnection(ctx.state.user!, ctx.params.id);
}));

gitlabRouter.post('/connections/:id/test', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.testConnection(ctx.state.user!, ctx.params.id);
}));

/* ---------------- 仓库 ---------------- */

gitlabRouter.get('/repos', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.listRepositories(ctx.state.user!, queryOf(ctx));
}));

gitlabRouter.post('/repos', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.createRepository(ctx.state.user!, bodyOf(ctx));
}));

gitlabRouter.put('/repos/:id', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.updateRepository(ctx.state.user!, ctx.params.id, bodyOf(ctx));
}));

gitlabRouter.delete('/repos/:id', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.deleteRepository(ctx.state.user!, ctx.params.id);
}));

gitlabRouter.post('/repos/:id/sync', route('gitlab', async (ctx: AppContext) => {
  const result = await gitlab.startRepositorySync(ctx.state.user!, ctx.params.id);
  reply(ctx, 202, result);
}));

gitlabRouter.get('/repos/:id/status', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.getRepositoryStatus(ctx.state.user!, ctx.params.id);
}));

gitlabRouter.post('/sync', route('gitlab', async (ctx: AppContext) => {
  const result = await gitlab.syncRepositories(ctx.state.user!, bodyOf(ctx)?.project_id);
  reply(ctx, 202, result);
}));

/* ---------------- 推送历史 ---------------- */

gitlabRouter.get('/pushes', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.listPushes(ctx.state.user!, queryOf(ctx));
}));

gitlabRouter.get('/pushes/:id', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.getPushDetail(ctx.state.user!, ctx.params.id);
}));

gitlabRouter.patch('/candidates/:id', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.updateCandidate(ctx.state.user!, ctx.params.id, bodyOf(ctx));
}));

/** 跨推送候选汇总：批量创建回归的读模型，只读不写。 */
gitlabRouter.post('/candidates/by-pushes', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.aggregateCandidates(ctx.state.user!, bodyOf(ctx));
}));

gitlabRouter.post('/candidates/bulk', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.bulkUpdateCandidates(ctx.state.user!, bodyOf(ctx));
}));

gitlabRouter.post('/pushes/:id/analyze', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.analyzePush(ctx.state.user!, ctx.params.id);
}));

gitlabRouter.post('/pushes/bulk-analyze', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.bulkAnalyzePushes(ctx.state.user!, bodyOf(ctx));
}));

/* ---------------- 匹配规则 ---------------- */

gitlabRouter.get('/rules', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.listRules(ctx.state.user!, ctx.query.project_id);
}));

gitlabRouter.post('/rules', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.createRule(ctx.state.user!, bodyOf(ctx));
}));

gitlabRouter.put('/rules/:id', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.updateRule(ctx.state.user!, ctx.params.id, bodyOf(ctx));
}));

gitlabRouter.delete('/rules/:id', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.deleteRule(ctx.state.user!, ctx.params.id);
}));

/* ---------------- 回归批次 ---------------- */

gitlabRouter.post('/batches', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.createBatch(ctx.state.user!, bodyOf(ctx));
}));

gitlabRouter.get('/batches', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.listBatches(ctx.state.user!, ctx.query.project_id);
}));

gitlabRouter.get('/batches/:id', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.getBatch(ctx.state.user!, ctx.params.id);
}));

/* ---------------- 批次场景自动执行 ---------------- */

gitlabRouter.get('/batches/:id/automation', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.getBatchAutomation(ctx.state.user!, ctx.params.id);
}));

gitlabRouter.post('/batches/:id/automation/run', route('gitlab', async (ctx: AppContext) => {
  const result = await gitlab.runBatchAutomation(ctx.state.user!, ctx.params.id, bodyOf(ctx));
  reply(ctx, 202, result);
}));

/* ---------------- 需求点 ↔ 代码路径映射 ---------------- */

gitlabRouter.get('/point-paths', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.listPointPaths(ctx.state.user!, ctx.query.project_id);
}));

gitlabRouter.post('/point-paths', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.createPointPath(ctx.state.user!, bodyOf(ctx));
}));

gitlabRouter.delete('/point-paths/:id', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.deletePointPath(ctx.state.user!, ctx.params.id);
}));

/* ---------------- 核心回归（独立批次，不混入变更候选） ---------------- */

gitlabRouter.get('/core-baseline-cases', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.listCoreBaselineCases(ctx.state.user!, ctx.query.project_id, ctx.query.limit);
}));

gitlabRouter.post('/batches/core', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.createCoreBatch(ctx.state.user!, bodyOf(ctx));
}));

/* ---------------- 同步设置 / 运行记录 / 概览 ---------------- */

gitlabRouter.get('/settings', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.getSyncSettings(ctx.state.user!);
}));

gitlabRouter.put('/settings', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.updateSyncSettings(ctx.state.user!, bodyOf(ctx));
}));

gitlabRouter.get('/project-settings', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.getProjectSettings(ctx.state.user!, ctx.query.project_id);
}));

gitlabRouter.put('/project-settings', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.updateProjectSettings(ctx.state.user!, bodyOf(ctx));
}));

gitlabRouter.get('/sync-runs', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.listSyncRuns(ctx.state.user!, queryOf(ctx));
}));

gitlabRouter.get('/overview', route('gitlab', async (ctx: AppContext) => {
  ctx.body = await gitlab.getOverview(ctx.state.user!, ctx.query.project_id);
}));

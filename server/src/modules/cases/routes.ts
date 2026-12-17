/**
 * 用例域 HTTP 适配：只做路由注册、鉴权、参数读取与响应赋值。
 * 业务规则、权限校验、审计与事务在 services/cases.ts，数据访问在 repositories/cases.ts。
 */
import Router from '@koa/router';
import type { AppContext } from '../../http/context.js';
import { authRequired } from '../../auth.js';
import { route } from '../../http/route.js';
import * as cases from './services/index.js';
import { registerCaseExecutabilityRoutes } from './routes/executability.js';
import { registerCaseImproveRoutes } from './routes/improve.js';
import { registerCaseExecutionImproveRoutes } from './routes/executionImprove.js';

export const casesRouter = new Router({ prefix: '/api/cases' });

casesRouter.use(authRequired);
// 用例 id 寻址的路由统一守卫：用例存在但访问者非成员按 404 处理；不存在放行给路由自身 404
casesRouter.use('/:id', route('cases', async (ctx: AppContext, next) => {
  await cases.assertCaseRouteAccess(ctx.state.user!.id, ctx.params.id);
  await next();
}));

registerCaseExecutabilityRoutes(casesRouter);
registerCaseImproveRoutes(casesRouter);
registerCaseExecutionImproveRoutes(casesRouter);

function queryOf(ctx: AppContext): Record<string, any> {
  return ctx.query as Record<string, any>;
}

function bodyOf(ctx: AppContext): Record<string, any> | undefined {
  return ctx.request.body as Record<string, any> | undefined;
}

casesRouter.get('/', route('cases', async (ctx: AppContext) => {
  ctx.body = await cases.listCases(ctx.state.user, queryOf(ctx));
}));

casesRouter.get('/ids', route('cases', async (ctx: AppContext) => {
  ctx.body = await cases.listCaseIds(ctx.state.user, queryOf(ctx));
}));

// 详情页位置弹层（Jira issue navigator 范式）：同筛选序列的轻量展示列表（编号/标题/模块/优先级/状态）
casesRouter.get('/nav-list', route('cases', async (ctx: AppContext) => {
  ctx.body = await cases.listCaseNavItems(ctx.state.user, queryOf(ctx));
}));

casesRouter.get('/tags', route('cases', async (ctx: AppContext) => {
  ctx.body = await cases.listCaseTags(ctx.state.user, queryOf(ctx));
}));

casesRouter.get('/authors', route('cases', async (ctx: AppContext) => {
  ctx.body = await cases.listCaseAuthors(ctx.state.user, queryOf(ctx));
}));

casesRouter.get('/meta', route('cases', async (ctx: AppContext) => {
  ctx.body = cases.getCaseMeta();
}));

casesRouter.get('/filter-views', route('cases', async (ctx: AppContext) => {
  ctx.body = await cases.listFilterViews(ctx.state.user, queryOf(ctx));
}));

casesRouter.post('/filter-views', route('cases', async (ctx: AppContext) => {
  ctx.body = await cases.createFilterView(ctx.state.user, bodyOf(ctx));
}));

casesRouter.put('/filter-views/:id', route('cases', async (ctx: AppContext) => {
  ctx.body = await cases.updateFilterView(ctx.state.user, ctx.params.id, bodyOf(ctx));
}));

casesRouter.delete('/filter-views/:id', route('cases', async (ctx: AppContext) => {
  ctx.body = await cases.deleteFilterView(ctx.state.user, ctx.params.id);
}));

casesRouter.post('/', route('cases', async (ctx: AppContext) => {
  ctx.body = await cases.createCase(ctx.state.user, bodyOf(ctx));
}));

casesRouter.post('/transfer', route('cases', async (ctx: AppContext) => {
  ctx.body = await cases.transferCases(ctx.state.user, bodyOf(ctx));
}));

casesRouter.put('/:id', route('cases', async (ctx: AppContext) => {
  ctx.body = await cases.updateCaseForActor(ctx.state.user!, ctx.params.id, bodyOf(ctx));
}));

casesRouter.delete('/trash', route('cases', async (ctx: AppContext) => {
  ctx.body = await cases.clearCaseTrash(ctx.state.user, queryOf(ctx));
}));

casesRouter.delete('/:id', route('cases', async (ctx: AppContext) => {
  ctx.body = await cases.deleteCase(ctx.state.user, ctx.params.id);
}));

casesRouter.post('/bulk-delete', route('cases', async (ctx: AppContext) => {
  ctx.body = await cases.bulkDeleteCases(ctx.state.user, bodyOf(ctx));
}));

casesRouter.get('/deleted', route('cases', async (ctx: AppContext) => {
  ctx.body = await cases.listDeletedCases(ctx.state.user, queryOf(ctx));
}));

casesRouter.post('/:id/restore', route('cases', async (ctx: AppContext) => {
  ctx.body = await cases.restoreCase(ctx.state.user, ctx.params.id);
}));

casesRouter.delete('/:id/permanent', route('cases', async (ctx: AppContext) => {
  ctx.body = await cases.permanentDeleteCase(ctx.state.user, ctx.params.id);
}));

casesRouter.get('/:id/comments', route('cases', async (ctx: AppContext) => {
  ctx.body = await cases.listCaseComments(ctx.state.user, ctx.params.id);
}));

casesRouter.post('/:id/comments', route('cases', async (ctx: AppContext) => {
  ctx.body = await cases.addCaseComment(ctx.state.user, ctx.params.id, bodyOf(ctx));
}));

casesRouter.get('/:id/actions', route('cases', async (ctx: AppContext) => {
  ctx.body = await cases.listCaseActionLogs(ctx.state.user, ctx.params.id);
}));

/** 保存前查重：标题命中（精确/归一化）返回 duplicate；否则做内容相似度比对返回 similar。
 *  用 POST：步骤/预期可能较长，避免 GET 查询串超限；只标记不拦截，确认权在用户 */
casesRouter.post('/check-title', route('cases', async (ctx: AppContext) => {
  ctx.body = await cases.checkCaseTitle(ctx.state.user, bodyOf(ctx));
}));

casesRouter.get('/duplicates', route('cases', async (ctx: AppContext) => {
  ctx.body = await cases.listCaseDuplicates(ctx.state.user, queryOf(ctx));
}));

// 查重面板展开分组时按需拉取组内用例正文：列表接口只回元数据，正文按需取避免响应随组数×条数膨胀
casesRouter.post('/batch-content', route('cases', async (ctx: AppContext) => {
  ctx.body = await cases.listCaseBatchContent(ctx.state.user, bodyOf(ctx));
}));

casesRouter.post('/bulk-status', route('cases', async (ctx: AppContext) => {
  ctx.body = await cases.bulkUpdateCaseStatus(ctx.state.user, bodyOf(ctx));
}));

casesRouter.get('/:id', route('cases', async (ctx: AppContext) => {
  ctx.body = await cases.getCaseDetail(ctx.state.user, ctx.params.id);
}));

casesRouter.post('/import-ai', route('cases', async (ctx: AppContext) => {
  ctx.body = await cases.importAiCasesForActor(ctx.state.user, bodyOf(ctx));
}));

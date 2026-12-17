/**
 * 测试点管理 HTTP 适配：只做参数读取、路由级角色门禁与响应赋值。
 * 业务规则、事务与数据访问分别在 services/testpoints.ts、repositories/testpoints.ts。
 *
 * 测试点通过 requirement_point_id 归属到具体需求点（NULL = 未归类），
 * 归属信息是「需求点→测试点→用例」追溯链的中间一环。
 */
import Router from '@koa/router';
import type { AppContext } from '../http/context.js';
import { authRequired, requireRole } from '../auth.js';
import { route } from '../http/route.js';
import * as testpoints from '../services/testpoints.js';

export const testpointsRouter = new Router({ prefix: '/api/testpoints' });
testpointsRouter.use(authRequired);

function bodyOf(ctx: AppContext): Record<string, unknown> | undefined {
  return ctx.request.body as Record<string, unknown> | undefined;
}

testpointsRouter.get('/', route('testpoints', async (ctx: AppContext) => {
  ctx.body = await testpoints.listTestPoints(
    ctx.query.project_id,
    ctx.query.requirement_id,
    ctx.query.requirement_point_id,
  );
}));

/** 测试点批量关联已有用例（预览）：只在同一需求点下找候选，避免跨模块误挂。 */
testpointsRouter.post('/link-cases/preview', requireRole(['admin', 'member']), route('testpoints', async (ctx: AppContext) => {
  ctx.body = await testpoints.previewCaseLinks(ctx.state.user!.id, bodyOf(ctx));
}));

/** 测试点批量关联已有用例（应用）：逐条复核测试点与用例的归属，幂等写入 case_test_points。 */
testpointsRouter.post('/link-cases/apply', requireRole(['admin', 'member']), route('testpoints', async (ctx: AppContext) => {
  ctx.body = await testpoints.applyCaseLinks(ctx.state.user!, bodyOf(ctx));
}));

/**
 * 批量保存某个需求文档的测试点：带 id 的增量更新（保留人工补充与归属修正），
 * 未带 id 的新增，列表外的既有行删除。
 */
testpointsRouter.put('/replace', requireRole(['admin', 'member']), route('testpoints', async (ctx: AppContext) => {
  ctx.body = await testpoints.replaceTestPoints(bodyOf(ctx));
}));

testpointsRouter.put('/:id', requireRole(['admin', 'member']), route('testpoints', async (ctx: AppContext) => {
  ctx.body = await testpoints.updateTestPoint(ctx.state.user!.id, ctx.params.id, bodyOf(ctx));
}));

testpointsRouter.delete('/:id', requireRole(['admin', 'member']), route('testpoints', async (ctx: AppContext) => {
  ctx.body = await testpoints.deleteTestPoint(ctx.params.id);
}));

/** 文档级 AI 评审结论（持久化 + freshness）：需求文档/需求点/测试点变化后 stale = true。 */
testpointsRouter.get('/review', route('testpoints', async (ctx: AppContext) => {
  ctx.body = await testpoints.getTestPointReview(ctx.query.requirement_id);
}));

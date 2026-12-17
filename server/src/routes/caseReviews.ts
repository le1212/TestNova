/**
 * 用例评审工作流 HTTP 适配：只做参数读取、路由级角色门禁与响应赋值。
 * 业务规则、事务与数据访问分别在 services/caseReviews.ts、repositories/caseReviews.ts。
 */
import Router from '@koa/router';
import type { AppContext } from '../http/context.js';
import { authRequired, requireRole } from '../auth.js';
import { route } from '../http/route.js';
import * as caseReviews from '../services/caseReviews.js';

export const caseReviewsRouter = new Router({ prefix: '/api/case-reviews' });
caseReviewsRouter.use(authRequired);

function bodyOf(ctx: AppContext): Record<string, unknown> | undefined {
  return ctx.request.body as Record<string, unknown> | undefined;
}

/* ---------- 评审单 ---------- */

caseReviewsRouter.get('/', route('caseReviews', async (ctx: AppContext) => {
  ctx.body = await caseReviews.listReviews(ctx.state.user!.id, ctx.query.project_id);
}));

caseReviewsRouter.post('/', requireRole(['admin', 'member']), route('caseReviews', async (ctx: AppContext) => {
  ctx.body = await caseReviews.createReview(ctx.state.user!, bodyOf(ctx));
}));

caseReviewsRouter.get('/:id', route('caseReviews', async (ctx: AppContext) => {
  ctx.body = await caseReviews.getReview(ctx.state.user!, ctx.params.id);
}));

caseReviewsRouter.put('/:id/finish', requireRole(['admin', 'member']), route('caseReviews', async (ctx: AppContext) => {
  ctx.body = await caseReviews.finishReview(ctx.state.user!, ctx.params.id);
}));

caseReviewsRouter.put('/:id/cancel', requireRole(['admin', 'member']), route('caseReviews', async (ctx: AppContext) => {
  ctx.body = await caseReviews.cancelReview(ctx.state.user!, ctx.params.id);
}));

/* ---------- 结论 ---------- */

caseReviewsRouter.post('/:id/items/:caseId/conclusion', requireRole(['admin', 'member']), route('caseReviews', async (ctx: AppContext) => {
  ctx.body = await caseReviews.concludeItem(
    ctx.state.user!,
    ctx.params.id,
    ctx.params.caseId,
    bodyOf(ctx),
  );
}));

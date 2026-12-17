/**
 * 基于执行记录备注的用例改进稿 HTTP 适配：只做路由注册、角色门禁与响应赋值。
 * 生成逻辑复用统一 AI 能力，草稿落库与写回链路在 services/cases.ts。
 */
import Router from '@koa/router';
import type { AppContext } from '../../../http/context.js';
import { requireRole } from '../../../auth.js';
import { route } from '../../../http/route.js';
import * as cases from '../services/index.js';

const ACTIVE_ROLES = ['admin', 'member'];

export function registerCaseExecutionImproveRoutes(router: Router): void {
  router.post('/:id/execution-improve-draft', requireRole(ACTIVE_ROLES), route('cases', async (ctx: AppContext) => {
    ctx.body = await cases.draftExecutionImprovement(ctx.state.user!, ctx.params.id, ctx.request.body?.record_id);
  }));
}

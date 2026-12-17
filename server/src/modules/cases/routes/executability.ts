/** 用例可执行性检查 HTTP 适配：只做路由注册、角色门禁与响应赋值。 */
import Router from '@koa/router';
import type { AppContext } from '../../../http/context.js';
import { requireRole } from '../../../auth.js';
import { route } from '../../../http/route.js';
import * as cases from '../services/index.js';

const ACTIVE_ROLES = ['admin', 'member'];

export function registerCaseExecutabilityRoutes(router: Router): void {
  router.get('/:id/executability-check', requireRole(ACTIVE_ROLES), route('cases', async (ctx: AppContext) => {
    ctx.body = await cases.getCaseExecutability(ctx.state.user, ctx.params.id);
  }));

  router.post('/:id/executability-check', requireRole(ACTIVE_ROLES), route('cases', async (ctx: AppContext) => {
    ctx.body = await cases.runCaseExecutability(ctx.state.user, ctx.params.id);
  }));
}

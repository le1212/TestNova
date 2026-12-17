/**
 * 用例 AI 改进稿 HTTP 适配：只做路由注册、角色门禁、参数读取与响应赋值。
 * 生成与写回编排在 services/cases.ts；写回权限与用例编辑完全一致。
 */
import Router from '@koa/router';
import type { AppContext } from '../../../http/context.js';
import { requireRole } from '../../../auth.js';
import { route } from '../../../http/route.js';
import * as cases from '../services/index.js';

const ACTIVE_ROLES = ['admin', 'member'];

export function registerCaseImproveRoutes(router: Router): void {
  router.post('/:id/improve-draft', requireRole(ACTIVE_ROLES), route('cases', async (ctx: AppContext) => {
    const codes = Array.isArray(ctx.request.body?.codes) ? ctx.request.body.codes : undefined;
    ctx.body = await cases.draftCaseImprovement(ctx.state.user!, ctx.params.id, codes);
  }));

  router.post('/:id/improve-apply', requireRole(ACTIVE_ROLES), route('cases', async (ctx: AppContext) => {
    ctx.body = await cases.applyCaseImprovement(ctx.state.user!, ctx.params.id, ctx.request.body || {});
  }));
}

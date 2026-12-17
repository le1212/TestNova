/** Requirement point and linked-case routes. */
import Router from '@koa/router';
import type { AppContext } from '../../../http/context.js';
import { requireRole } from '../../../auth.js';
import { route } from '../../../http/route.js';
import { createRequirementPointForRoute, updateRequirementPointForRoute, RequirementWriteError } from '../services/writeApi.js';
import {
  deleteRequirementPoint,
  linkRequirementPointCases,
  listProjectRequirementPointSummaries,
  listRequirementPointCases,
  listRequirementPoints,
  setRequirementPointStatus,
  setRequirementPointStatuses,
} from '../services/points.js';
import { reply } from '../../../http/reply.js';

export function registerRequirementPointRoutes(router: Router): void {
  router.get('/points-all', route('requirements', async (ctx: AppContext) => {
    ctx.body = await listProjectRequirementPointSummaries(ctx.state.user!.id, Number(ctx.query.project_id));
  }));

  router.get('/:id/points', route('requirements', async (ctx: AppContext) => {
    ctx.body = await listRequirementPoints(ctx.state.user!.id, Number(ctx.params.id));
  }));

  /** 需求点的关联用例：追溯链最末端的读接口，供详情抽屉与列表展开行共用。 */
  router.get('/points/:id/cases', route('requirements', async (ctx: AppContext) => {
    ctx.body = await listRequirementPointCases(ctx.state.user!.id, Number(ctx.params.id));
  }));

  /**
   * 从用例库批量关联已有用例到需求点（与「AI 生成用例」并列的补齐路径）。
   * 默认只挂接未关联用例；已关联其他需求点的用例必须显式 relink 才会改挂。
   */
  router.post('/points/:id/cases', requireRole(['admin', 'member']), route('requirements', async (ctx: AppContext) => {
    ctx.body = await linkRequirementPointCases(
      Number(ctx.params.id),
      ctx.request.body?.case_ids,
      ctx.request.body?.relink === true,
      ctx.state.user,
    );
  }));

  router.post('/:id/points', requireRole(['admin', 'member']), route('requirements', async (ctx: AppContext) => {
    try {
      ctx.body = await createRequirementPointForRoute(Number(ctx.params.id), ctx.request.body || {}, ctx.state.user!);
    } catch (error) {
      if (error instanceof RequirementWriteError) {
        reply(ctx, error.status, error.payload);
        return;
      }
      throw error;
    }
  }));

  router.put('/points/:id', requireRole(['admin', 'member']), route('requirements', async (ctx: AppContext) => {
    try {
      await updateRequirementPointForRoute(Number(ctx.params.id), ctx.request.body || {}, ctx.state.user!);
      ctx.body = { ok: true };
    } catch (error) {
      if (error instanceof RequirementWriteError) {
        reply(ctx, error.status, error.payload);
        return;
      }
      throw error;
    }
  }));

  router.patch('/points/:id/status', requireRole(['admin', 'member']), route('requirements', async (ctx: AppContext) => {
    ctx.body = await setRequirementPointStatus(ctx.state.user!.id, Number(ctx.params.id), ctx.request.body?.status);
  }));

  /** 批量流转需求点状态：AI 拆点后逐个改状态成本过高，澄清阶段按范围批量确认。 */
  router.patch('/points/batch-status', requireRole(['admin', 'member']), route('requirements', async (ctx: AppContext) => {
    ctx.body = await setRequirementPointStatuses(ctx.state.user!.id, ctx.request.body?.status, ctx.request.body?.ids);
  }));

  router.delete('/points/:id', requireRole(['admin', 'member']), route('requirements', async (ctx: AppContext) => {
    ctx.body = await deleteRequirementPoint(ctx.state.user!.id, Number(ctx.params.id));
  }));
}

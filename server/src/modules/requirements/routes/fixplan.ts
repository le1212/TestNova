/** 第 2 层：存量需求文档的 AI 纠偏计划（构建不写数据）与应用（事务、幂等、可跳过）。 */
import Router from '@koa/router';
import type { AppContext } from '../../../http/context.js';
import { requireRole } from '../../../auth.js';
import {
  applyRequirementFixPlan,
  assertRequirementFixPlanTarget,
  buildRequirementFixPlan,
  RequirementFixPlanError,
} from '../services/fixplanApi.js';
import { AiError } from '../../../ai/client.js';
import { runCapability } from '../../../ai/capabilities/index.js';
import { capabilityContext, sendCapabilityError } from '../../../ai/capabilityHttp.js';
import { reply } from '../../../http/reply.js';

export function registerRequirementFixPlanRoutes(router: Router): void {
  router.post('/:id/fix-plan', requireRole(['admin', 'member']), async (ctx: AppContext) => {
    try {
      const force = ctx.request.body?.force === true;
      ctx.body = await buildRequirementFixPlan(Number(ctx.params.id), {
        force,
        userName: ctx.state.user?.display_name || ctx.state.user?.username,
      });
    } catch (error: any) {
      if (error instanceof RequirementFixPlanError) {
        reply(ctx, error.status, error.payload);
      } else if (error instanceof AiError) {
        reply(ctx, 502, { error: error.message });
      } else {
        reply(ctx, 500, { error: `构建纠偏计划失败: ${error.message}` });
      }
    }
  });

  router.post('/:id/apply-plan', requireRole(['admin', 'member']), async (ctx: AppContext) => {
    try {
      await assertRequirementFixPlanTarget(Number(ctx.params.id));
    } catch (error) {
      if (error instanceof RequirementFixPlanError) {
        reply(ctx, error.status, error.payload);
        return;
      }
      throw error;
    }
    const ops = ctx.request.body?.ops;
    if (!Array.isArray(ops) || !ops.length) {
      reply(ctx, 400, { error: '缺少计划操作项' });
      return;
    }
    if (ops.length > 300) {
      reply(ctx, 400, { error: '单次应用的操作过多，请分批确认' });
      return;
    }
    try {
      ctx.body = await applyRequirementFixPlan(
        Number(ctx.params.id),
        ops,
        ctx.state.user?.display_name || ctx.state.user?.username || '',
      );
    } catch (error) {
      if (error instanceof RequirementFixPlanError) {
        reply(ctx, error.status, error.payload);
        return;
      }
      throw error;
    }
  });

  /** 体检驱动纠偏：以体检报告为输入生成修复计划（拆分/合并/改名/分类/伪点删除），应用走同一 apply-plan。 */
  router.post('/:id/quality-fix-plan', requireRole(['admin', 'member']), async (ctx: AppContext) => {
    const input = { requirement_id: Number(ctx.params.id), force: ctx.request.body?.force === true };
    try {
      const result = await runCapability('quality-fix-plan', input, capabilityContext(ctx, input));
      ctx.body = result.data;
    } catch (error) {
      sendCapabilityError(ctx, error);
    }
  });
}

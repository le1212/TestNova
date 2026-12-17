/** 需求点可测性检查（AI 评审）：只产出建议与置信度，不修改需求点。 */
import Router from '@koa/router';
import type { AppContext } from '../../../http/context.js';
import { requireRole } from '../../../auth.js';
import { ApiError } from '../../../errors.js';
import { DecisionError } from '../../../ai/decisionEngine.js';
import {
  getRequirementPointQuality,
  runRequirementPointQualityCheck,
} from '../services/pointQuality.js';
import { reply } from '../../../http/reply.js';

const ACTIVE_ROLES = ['admin', 'member'];

export function registerRequirementPointQualityRoutes(router: Router): void {
  router.get('/points/:id/quality-check', requireRole(ACTIVE_ROLES), async (ctx: AppContext) => {
    ctx.body = await getRequirementPointQuality(ctx.state.user?.id, Number(ctx.params.id));
  });

  router.post('/points/:id/quality-check', requireRole(ACTIVE_ROLES), async (ctx: AppContext) => {
    try {
      ctx.body = await runRequirementPointQualityCheck(
        ctx.state.user?.id,
        Number(ctx.params.id),
        ctx.state.user,
      );
    } catch (error: unknown) {
      if (error instanceof ApiError) throw error;
      if (error instanceof DecisionError && error.code === 'not_configured') {
        reply(ctx, 409, { error: error.message });
        return;
      }
      reply(ctx, 502, { error: error instanceof Error ? error.message : '可测性检查失败' });
    }
  });
}

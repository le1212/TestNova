/** AI failure-analysis routes. Failure triage delegates to the unified capability runner. */
import Router from '@koa/router';
import type { AppContext } from '../../../http/context.js';
import { requireRole } from '../../../auth.js';
import { runCapability } from '../../../ai/capabilities/index.js';
import { capabilityContext, sendCapabilityError } from './capabilities.js';
import { reply } from '../../../http/reply.js';

const NORMALIZE_ROLES = ['admin', 'member'];

export function registerAiFailureRoutes(router: Router): void {
  router.post('/analyze-failures', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
    const roundId = Number(ctx.request.body?.round_id);
    if (!roundId) {
      reply(ctx, 400, { error: '缺少轮次 ID' });
      return;
    }
    try {
      const result = await runCapability('failure-analysis', { round_id: roundId }, capabilityContext(ctx, { round_id: roundId }));
      ctx.body = result.data;
    } catch (error) {
      sendCapabilityError(ctx, error);
    }
  });

  // AI 评审失败分流：逐条失败用例独立判定，部分失败不影响其余结果；只产出归类建议，不建缺陷不改执行记录
  router.post('/failure-triage', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
    const roundId = Number(ctx.request.body?.round_id);
    if (!roundId) {
      reply(ctx, 400, { error: '缺少轮次 ID' });
      return;
    }
    try {
      const result = await runCapability('failure-triage', { round_id: roundId }, capabilityContext(ctx, { round_id: roundId }));
      ctx.body = result.data;
    } catch (error) {
      sendCapabilityError(ctx, error);
    }
  });
}

/** 需求点 AI 分析路由：旧路径适配层，全部委托统一能力 runner（项目校验/超时/错误映射/审计由 runner 负责）。 */
import Router from '@koa/router';
import type { AppContext } from '../../../http/context.js';
import { requireRole } from '../../../auth.js';
import { readCapability, runCapability } from '../../../ai/capabilities/index.js';
import { capabilityContext, sendCapabilityError } from '../../../ai/capabilityHttp.js';

export function registerRequirementAnalysisRoutes(router: Router): void {
  // 文档级理解摘要：只读缓存与手动生成（缓存优先，手动重算才计费）。
  router.get('/:id/doc-summary', requireRole(['admin', 'member']), async (ctx: AppContext) => {
    const input = { requirement_id: Number(ctx.params.id) };
    try {
      const result = await readCapability('doc-summary', input, capabilityContext(ctx, input));
      ctx.body = result.data;
    } catch (error) {
      sendCapabilityError(ctx, error);
    }
  });

  router.post('/:id/doc-summary', requireRole(['admin', 'member']), async (ctx: AppContext) => {
    const input = { requirement_id: Number(ctx.params.id) };
    try {
      const result = await runCapability('doc-summary', input, capabilityContext(ctx, input));
      ctx.body = result.data;
    } catch (error) {
      sendCapabilityError(ctx, error);
    }
  });

  // 预载已完成的深度分析：只读缓存，不触发生成、不计费。
  router.get('/:id/points/:pointId/ai-analysis', requireRole(['admin', 'member']), async (ctx: AppContext) => {
    const input = { requirement_id: Number(ctx.params.id), point_id: Number(ctx.params.pointId) };
    try {
      const result = await readCapability('requirement-point-analysis', input, capabilityContext(ctx, input));
      ctx.body = result.data;
    } catch (error) {
      sendCapabilityError(ctx, error);
    }
  });

  router.post('/:id/points/:pointId/ai-analysis', requireRole(['admin', 'member']), async (ctx: AppContext) => {
    const input = {
      requirement_id: Number(ctx.params.id),
      point_id: Number(ctx.params.pointId),
      force: ctx.request.body?.force === true,
    };
    try {
      const result = await runCapability('requirement-point-analysis', input, capabilityContext(ctx, input));
      ctx.body = result.data;
    } catch (error) {
      sendCapabilityError(ctx, error);
    }
  });
}

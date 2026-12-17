/** Requirement-point AI polish routes（仅手动创建的需求文档）. */
import Router from '@koa/router';
import type { AppContext } from '../../../http/context.js';
import { requireRole } from '../../../auth.js';
import { readCapability, runCapability } from '../../../ai/capabilities/index.js';
import { capabilityContext, sendCapabilityError } from '../../../ai/capabilityHttp.js';
import { applyRequirementPointPolish } from '../services/pointPolish.js';

export function registerRequirementPolishRoutes(router: Router): void {
  // 预载已完成的润色结果：只读缓存，不触发生成、不计费；与 POST 用同一套指纹判定，
  // 需求点在生成后被改过（hash 不一致）就不回填，避免把基于旧描述的建议当有效结果。
  router.get('/:id/points/:pointId/ai-polish', requireRole(['admin', 'member']), async (ctx: AppContext) => {
    const input = { requirement_id: Number(ctx.params.id), point_id: Number(ctx.params.pointId) };
    try {
      const result = await readCapability('requirement-point-polish', input, capabilityContext(ctx, input));
      ctx.body = result.data;
    } catch (error) {
      sendCapabilityError(ctx, error);
    }
  });

  router.post('/:id/points/:pointId/ai-polish', requireRole(['admin', 'member']), async (ctx: AppContext) => {
    const input = {
      requirement_id: Number(ctx.params.id),
      point_id: Number(ctx.params.pointId),
      force: ctx.request.body?.force === true,
    };
    try {
      const result = await runCapability('requirement-point-polish', input, capabilityContext(ctx, input));
      ctx.body = result.data;
    } catch (error) {
      sendCapabilityError(ctx, error);
    }
  });

  router.post('/:id/points/:pointId/ai-polish/apply', requireRole(['admin', 'member']), async (ctx: AppContext) => {
    const description = typeof ctx.request.body?.description === 'string' ? ctx.request.body.description.trim() : '';
    ctx.body = await applyRequirementPointPolish(
      Number(ctx.params.pointId),
      Number(ctx.params.id),
      description,
      ctx.state.user,
    );
  });
}

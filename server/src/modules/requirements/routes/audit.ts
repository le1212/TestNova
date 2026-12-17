/** Requirement import quality audit route (deterministic lint, layer 0). */
import Router from '@koa/router';
import type { AppContext } from '../../../http/context.js';
import { auditRequirementDocument } from '../services/audit.js';
import { reply } from '../../../http/reply.js';

export function registerRequirementAuditRoutes(router: Router): void {
  router.get('/:id/audit', async (ctx: AppContext) => {
    const result = await auditRequirementDocument(Number(ctx.params.id));
    if (!result) {
      reply(ctx, 404, { error: 'requirement_not_found', message: '需求文档不存在' });
      return;
    }
    ctx.body = result;
  });
}

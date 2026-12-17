/** AI-assisted version case selection routes. Logic lives in the unified capability runner. */
import Router from '@koa/router';
import type { AppContext } from '../../../http/context.js';
import { requireRole } from '../../../auth.js';
import { runCapability } from '../../../ai/capabilities/index.js';
import { capabilityContext, sendCapabilityError } from './capabilities.js';
import { reply } from '../../../http/reply.js';

const NORMALIZE_ROLES = ['admin', 'member'];

export function registerAiSelectionRoutes(router: Router): void {
  router.post('/select-version-cases', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
    const projectId = Number(ctx.request.body?.project_id);
    const description = String(ctx.request.body?.description || '').trim();
    if (!projectId || !description) {
      reply(ctx, 400, { error: '缺少项目或筛选需求描述' });
      return;
    }
    const versionId = Number(ctx.request.body?.version_id) || undefined;
    try {
      const result = await runCapability(
        'version-case-selection',
        { project_id: projectId, description, version_id: versionId },
        capabilityContext(ctx, { project_id: projectId, description, version_id: versionId }),
      );
      ctx.body = result.data;
    } catch (error) {
      sendCapabilityError(ctx, error);
    }
  });
}

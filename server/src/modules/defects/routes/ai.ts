/** Defect AI draft and apply routes. Summary generation delegates to the unified capability runner. */
import Router from '@koa/router';
import { requireRole } from '../../../auth.js';
import { route } from '../../../http/route.js';
import type { AppContext } from '../../../http/context.js';
import * as defects from '../services/index.js';

const ACTIVE_ROLES = ['admin', 'member'];

export function registerDefectAiRoutes(router: Router): void {
  router.get('/:id/ai-summary', requireRole(ACTIVE_ROLES), route('defects.ai', async (ctx: AppContext) => {
    ctx.body = await defects.readDefectAiSummary(ctx.state.user, Number(ctx.params.id));
  }));

  router.post('/:id/ai-summary', requireRole(ACTIVE_ROLES), route('defects.ai', async (ctx: AppContext) => {
    ctx.body = await defects.generateDefectAiSummary(ctx.state.user, Number(ctx.params.id));
  }));

  router.post('/:id/ai-draft', requireRole(ACTIVE_ROLES), route('defects.ai', async (ctx: AppContext) => {
    ctx.body = await defects.draftDefectAi(ctx.state.user, Number(ctx.params.id));
  }));

  router.post('/:id/ai-apply', requireRole(ACTIVE_ROLES), route('defects.ai', async (ctx: AppContext) => {
    ctx.body = await defects.applyDefectAiSuggestion(ctx.state.user, Number(ctx.params.id), ctx.request.body || {});
  }));
}

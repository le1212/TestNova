/** Defect relationship management routes. */
import Router from '@koa/router';
import { requireRole } from '../../../auth.js';
import { route } from '../../../http/route.js';
import type { AppContext } from '../../../http/context.js';
import * as defects from '../services/index.js';

const ACTIVE_ROLES = ['admin', 'member'];

export function registerDefectLinkRoutes(router: Router): void {
  router.post('/:id/links', requireRole(ACTIVE_ROLES), route('defects.links', async (ctx: AppContext) => {
    ctx.body = await defects.addDefectLink(ctx.state.user, Number(ctx.params.id), ctx.request.body || {});
  }));

  router.delete('/:id/links/:kind/:targetId', requireRole(ACTIVE_ROLES), route('defects.links', async (ctx: AppContext) => {
    ctx.body = await defects.removeDefectLink(ctx.state.user, Number(ctx.params.id), String(ctx.params.kind), Number(ctx.params.targetId));
  }));
}

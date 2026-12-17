/** Defect comments routes. */
import Router from '@koa/router';
import { requireRole } from '../../../auth.js';
import { route } from '../../../http/route.js';
import type { AppContext } from '../../../http/context.js';
import * as defects from '../services/index.js';

const ACTIVE_ROLES = ['admin', 'member'];

export function registerDefectCommentRoutes(router: Router): void {
  router.get('/:id/comments', route('defects.comments', async (ctx: AppContext) => {
    ctx.body = await defects.listDefectComments(ctx.state.user, Number(ctx.params.id));
  }));

  router.post('/:id/comments', requireRole(ACTIVE_ROLES), route('defects.comments', async (ctx: AppContext) => {
    ctx.body = await defects.addDefectCommentForActor(ctx.state.user, Number(ctx.params.id), ctx.request.body || {});
  }));
}

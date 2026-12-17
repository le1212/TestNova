/** Authenticated defect share management routes. */
import Router from '@koa/router';
import { requireRole } from '../../../auth.js';
import { route } from '../../../http/route.js';
import type { AppContext } from '../../../http/context.js';
import * as defects from '../services/index.js';

const ACTIVE_ROLES = ['admin', 'member'];

export function registerDefectShareCommandRoutes(router: Router): void {
  router.get('/:id/shares', requireRole(ACTIVE_ROLES), route('defects.share', async (ctx: AppContext) => {
    ctx.body = await defects.listDefectShares(ctx.state.user, Number(ctx.params.id));
  }));

  router.post('/:id/share', requireRole(ACTIVE_ROLES), route('defects.share', async (ctx: AppContext) => {
    ctx.body = await defects.createDefectShare(ctx.state.user, Number(ctx.params.id), ctx.request.body || {});
  }));

  router.delete('/shares/:id', requireRole(ACTIVE_ROLES), route('defects.share', async (ctx: AppContext) => {
    ctx.body = await defects.revokeDefectShare(Number(ctx.params.id));
  }));
}

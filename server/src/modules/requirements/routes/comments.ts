/** Requirement point comment routes. */
import Router from '@koa/router';
import type { AppContext } from '../../../http/context.js';
import { requireRole } from '../../../auth.js';
import { addRequirementPointComment, listRequirementPointCommentsForUser } from '../services/comments.js';

export function registerRequirementCommentRoutes(router: Router): void {
  router.get('/points/:id/comments', async (ctx: AppContext) => {
    ctx.body = await listRequirementPointCommentsForUser(Number(ctx.params.id), ctx.state.user?.id);
  });

  router.post('/points/:id/comments', requireRole(['admin', 'member']), async (ctx: AppContext) => {
    ctx.body = await addRequirementPointComment(Number(ctx.params.id), ctx.request.body, ctx.state.user);
  });
}

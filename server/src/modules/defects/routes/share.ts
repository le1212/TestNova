/** Public defect-share routes, registered before authenticated routes. */
import Router from '@koa/router';
import type { AppContext } from '../../../http/context.js';
import { route } from '../../../http/route.js';
import * as defects from '../services/index.js';

export function registerPublicDefectShareRoutes(router: Router): void {
  router.get('/share/:token', route('defects.share', async (ctx: AppContext) => {
    ctx.body = await defects.getSharedDefect(String(ctx.params.token));
  }));

  router.post('/share/:token/verify', route('defects.share', async (ctx: AppContext) => {
    ctx.body = await defects.verifySharedDefect(String(ctx.params.token), ctx.request.body?.password);
  }));
}

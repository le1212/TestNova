/** 企业微信群机器人管理面：HTTP 适配；业务/数据在 services/wecom.ts、repositories/wecom.ts。 */
import Router from '@koa/router';
import type { AppContext } from '../http/context.js';
import { authRequired, requireRole } from '../auth.js';
import { route } from '../http/route.js';
import * as wecom from '../services/wecom.js';

export const wecomRouter = new Router({ prefix: '/api/wecom' });
wecomRouter.use(authRequired);

function bodyOf(ctx: AppContext): Record<string, unknown> {
  return (ctx.request.body || {}) as Record<string, unknown>;
}

wecomRouter.get('/robots', requireRole(['admin']), route('wecom', async (ctx: AppContext) => {
  ctx.body = await wecom.listRobots();
}));

wecomRouter.post('/robots', requireRole(['admin']), route('wecom', async (ctx: AppContext) => {
  ctx.body = await wecom.createRobot(bodyOf(ctx));
}));

wecomRouter.patch('/robots/:id', requireRole(['admin']), route('wecom', async (ctx: AppContext) => {
  ctx.body = await wecom.updateRobot(Number(ctx.params.id), bodyOf(ctx));
}));

wecomRouter.delete('/robots/:id', requireRole(['admin']), route('wecom', async (ctx: AppContext) => {
  ctx.body = await wecom.deleteRobot(Number(ctx.params.id));
}));

wecomRouter.post('/test-send', requireRole(['admin']), route('wecom', async (ctx: AppContext) => {
  ctx.body = await wecom.testSend(bodyOf(ctx));
}));

wecomRouter.post('/dispatch-now', requireRole(['admin']), route('wecom', async (ctx: AppContext) => {
  ctx.body = await wecom.dispatchNow();
}));

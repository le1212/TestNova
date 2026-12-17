/** 飞书机器人管理面：HTTP 适配；业务/数据在 services/feishu.ts、repositories/feishu.ts。 */
import Router from '@koa/router';
import type { AppContext } from '../http/context.js';
import { authRequired, requireRole } from '../auth.js';
import { route } from '../http/route.js';
import * as feishu from '../services/feishu.js';

export const feishuRouter = new Router({ prefix: '/api/feishu' });
feishuRouter.use(authRequired);

function bodyOf(ctx: AppContext): Record<string, unknown> {
  return (ctx.request.body || {}) as Record<string, unknown>;
}

feishuRouter.get('/config', requireRole(['admin']), route('feishu', async (ctx: AppContext) => {
  ctx.body = await feishu.getConfigView();
}));

feishuRouter.put('/config', requireRole(['admin']), route('feishu', async (ctx: AppContext) => {
  ctx.body = feishu.saveConfig(bodyOf(ctx));
}));

feishuRouter.get('/chats', requireRole(['admin']), route('feishu', async (ctx: AppContext) => {
  ctx.body = await feishu.listChats();
}));

feishuRouter.get('/bindings', requireRole(['admin']), route('feishu', async (ctx: AppContext) => {
  ctx.body = await feishu.listBindings();
}));

feishuRouter.post('/bindings', requireRole(['admin']), route('feishu', async (ctx: AppContext) => {
  ctx.body = await feishu.createBinding(bodyOf(ctx));
}));

feishuRouter.patch('/bindings/:id', requireRole(['admin']), route('feishu', async (ctx: AppContext) => {
  ctx.body = await feishu.updateBinding(Number(ctx.params.id), bodyOf(ctx));
}));

feishuRouter.delete('/bindings/:id', requireRole(['admin']), route('feishu', async (ctx: AppContext) => {
  ctx.body = await feishu.deleteBinding(Number(ctx.params.id));
}));

feishuRouter.post('/test-send', requireRole(['admin']), route('feishu', async (ctx: AppContext) => {
  ctx.body = await feishu.testSend(bodyOf(ctx));
}));

feishuRouter.post('/simulate', requireRole(['admin']), route('feishu', async (ctx: AppContext) => {
  ctx.body = await feishu.simulate(bodyOf(ctx));
}));

feishuRouter.get('/messages', requireRole(['admin']), route('feishu', async (ctx: AppContext) => {
  ctx.body = await feishu.listMessages(ctx.query as Record<string, unknown>);
}));

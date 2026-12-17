/**
 * 个人工作台 HTTP 适配：只做鉴权、查询透传与响应赋值。
 * 业务规则、聚合与数据访问分别在 services/workspace.ts、repositories/workspace.ts。
 */
import Router from '@koa/router';
import type { AppContext } from '../http/context.js';
import { authRequired } from '../auth.js';
import { route } from '../http/route.js';
import * as workspace from '../services/workspace.js';

const workspaceRouter = new Router({ prefix: '/api/workspace' });

workspaceRouter.get('/my', authRequired, route('workspace', async (ctx: AppContext) => {
  const data = await workspace.getWorkspace(ctx.state.user!, ctx.query);
  ctx.set('Cache-Control', 'no-store');
  ctx.body = data;
}));

export default workspaceRouter;

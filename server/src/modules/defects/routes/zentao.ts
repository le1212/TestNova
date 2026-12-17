/**
 * 禅道集成路由（挂 /defects/zentao/*）：连接配置（增改删查/测试）+ 手动双向同步。
 * 业务规则（地址安全校验、凭据加密、审计）在 services/defects.ts。
 */
import Router from '@koa/router';
import { requireRole } from '../../../auth.js';
import { route } from '../../../http/route.js';
import type { AppContext } from '../../../http/context.js';
import * as defects from '../services/index.js';

const ACTIVE_ROLES = ['admin', 'member'];

export function registerZentaoRoutes(router: Router): void {
  router.get('/zentao/connection', requireRole(ACTIVE_ROLES), route('defects.zentao', async (ctx: AppContext) => {
    ctx.body = await defects.getZentaoConnection(ctx.state.user, ctx.query.project_id);
  }));

  router.post('/zentao/connection', requireRole(ACTIVE_ROLES), route('defects.zentao', async (ctx: AppContext) => {
    ctx.body = await defects.saveZentaoConnection(ctx.state.user, ctx.request.body || {});
  }));

  router.post('/zentao/connection/test', requireRole(ACTIVE_ROLES), route('defects.zentao', async (ctx: AppContext) => {
    ctx.body = await defects.testZentaoConnectionForActor(ctx.state.user, ctx.request.body || {});
  }));

  router.delete('/zentao/connection', requireRole(ACTIVE_ROLES), route('defects.zentao', async (ctx: AppContext) => {
    ctx.body = await defects.deleteZentaoConnectionForActor(ctx.state.user, ctx.query.project_id);
  }));

  router.post('/zentao/sync/pull', requireRole(ACTIVE_ROLES), route('defects.zentao', async (ctx: AppContext) => {
    ctx.body = await defects.syncZentaoPull(ctx.state.user, ctx.request.body || {});
  }));

  router.post('/zentao/sync/push', requireRole(ACTIVE_ROLES), route('defects.zentao', async (ctx: AppContext) => {
    ctx.body = await defects.syncZentaoPush(ctx.state.user, ctx.request.body || {});
  }));
}

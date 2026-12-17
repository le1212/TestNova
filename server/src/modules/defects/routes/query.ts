/** Read-only defect list, board, analytics, metadata and saved-view routes. */
import Router from '@koa/router';
import { requireRole } from '../../../auth.js';
import { route } from '../../../http/route.js';
import type { AppContext } from '../../../http/context.js';
import * as defects from '../services/index.js';

const ACTIVE_ROLES = ['admin', 'member'];

export function registerDefectQueryRoutes(router: Router): void {
  router.get('/meta', route('defects.query', async (ctx: AppContext) => {
    ctx.body = await defects.getDefectMeta(ctx.state.user, ctx.query.project_id);
  }));

  router.post('/templates', requireRole(['admin']), route('defects.query', async (ctx: AppContext) => {
    ctx.body = await defects.createDefectTemplate(ctx.state.user, ctx.request.body || {});
  }));

  router.patch('/templates/:id', requireRole(['admin']), route('defects.query', async (ctx: AppContext) => {
    ctx.body = await defects.updateDefectTemplate(ctx.request.body || {}, Number(ctx.params.id));
  }));

  router.delete('/templates/:id', requireRole(['admin']), route('defects.query', async (ctx: AppContext) => {
    ctx.body = await defects.deleteDefectTemplate(Number(ctx.params.id));
  }));

  router.get('/overview', route('defects.query', async (ctx: AppContext) => {
    ctx.body = await defects.getDefectOverview(ctx.state.user, ctx.query.project_id);
  }));

  router.get('/board', route('defects.query', async (ctx: AppContext) => {
    ctx.body = await defects.getDefectBoard(ctx.state.user, ctx.query as Record<string, any>);
  }));

  router.get('/views', route('defects.query', async (ctx: AppContext) => {
    ctx.body = await defects.listDefectViews(ctx.state.user, ctx.query.project_id);
  }));

  router.get('/analytics', route('defects.query', async (ctx: AppContext) => {
    ctx.body = await defects.getDefectAnalytics(ctx.state.user, ctx.query.project_id, ctx.query as Record<string, any>);
  }));

  router.post('/views', requireRole(ACTIVE_ROLES), route('defects.query', async (ctx: AppContext) => {
    ctx.body = await defects.createDefectView(ctx.state.user, ctx.request.body || {});
  }));

  router.patch('/views/:id', requireRole(ACTIVE_ROLES), route('defects.query', async (ctx: AppContext) => {
    ctx.body = await defects.updateDefectView(ctx.state.user, Number(ctx.params.id), ctx.request.body || {});
  }));

  router.delete('/views/:id', requireRole(ACTIVE_ROLES), route('defects.query', async (ctx: AppContext) => {
    ctx.body = await defects.deleteDefectView(ctx.state.user, Number(ctx.params.id));
  }));

  router.get('/duplicates', route('defects.query', async (ctx: AppContext) => {
    ctx.body = await defects.findDuplicateDefects(ctx.state.user, ctx.query as Record<string, any>);
  }));

  router.get('/', route('defects.query', async (ctx: AppContext) => {
    ctx.body = await defects.listDefects(ctx.state.user, ctx.query as Record<string, any>);
  }));
}

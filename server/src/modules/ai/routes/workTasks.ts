/** Persistent AI work-task routes. */
import Router from '@koa/router';
import type { AppContext } from '../../../http/context.js';
import { requireRole } from '../../../auth.js';
import { reply } from '../../../http/reply.js';
import {
  createAiWorkTask,
  forkAiWorkTask,
  getAiWorkTaskDetail,
  listAiWorkTasks,
  removeAiWorkTask,
  saveAiWorkTask,
} from '../services/aiWorkTasks.js';

const NORMALIZE_ROLES = ['admin', 'member'];

export function registerAiWorkTaskRoutes(router: Router): void {
  router.get('/work-tasks', async (ctx: AppContext) => {
    const projectId = Number(ctx.query.project_id);
    if (!projectId) {
      reply(ctx, 400, { error: '缺少项目 ID' });
      return;
    }
    ctx.body = await listAiWorkTasks(projectId, ctx.state.user!.id);
  });

  router.post('/work-tasks', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
    const projectId = Number(ctx.request.body?.project_id);
    const title = String(ctx.request.body?.title || '').trim();
    const mode = String(ctx.request.body?.mode || 'copilot').trim();
    if (!projectId || !title) {
      reply(ctx, 400, { error: '项目与任务标题不能为空' });
      return;
    }
    ctx.body = await createAiWorkTask({
      projectId,
      ownerUserId: ctx.state.user!.id,
      createdBy: ctx.state.user?.display_name || ctx.state.user?.username || '',
      title: title.slice(0, 300),
      mode: mode.slice(0, 60),
    });
  });

  router.get('/work-tasks/:id', async (ctx: AppContext) => {
    const detail = await getAiWorkTaskDetail(Number(ctx.params.id), ctx.state.user!.id);
    if (!detail) {
      reply(ctx, 404, { error: 'AI 工作任务不存在' });
      return;
    }
    ctx.body = detail;
  });

  router.delete('/work-tasks/:id', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
    const id = Number(ctx.params.id);
    if (!id) {
      reply(ctx, 400, { error: '缺少任务 ID' });
      return;
    }
    const removed = await removeAiWorkTask(id, ctx.state.user!.id);
    if (!removed) {
      reply(ctx, 404, { error: 'AI 工作任务不存在' });
      return;
    }
    ctx.body = { ok: true };
  });

  router.put('/work-tasks/:id', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
    const task = await saveAiWorkTask(Number(ctx.params.id), ctx.state.user!.id, ctx.request.body || {});
    if (!task) {
      reply(ctx, 404, { error: 'AI 工作任务不存在' });
      return;
    }
    ctx.body = task;
  });

  router.post('/work-tasks/:id/fork', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
    const id = Number(ctx.params.id);
    if (!id) {
      reply(ctx, 400, { error: '缺少任务 ID' });
      return;
    }
    const forked = await forkAiWorkTask(id, ctx.state.user!.id, ctx.state.user?.display_name || ctx.state.user?.username || '');
    if (!forked) {
      reply(ctx, 404, { error: 'AI 工作任务不存在' });
      return;
    }
    ctx.body = forked;
  });
}

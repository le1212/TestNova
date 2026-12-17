import Router from '@koa/router';
import { route } from '../../http/route.js';
import { authRequired } from '../../auth.js';
import { hasPermissionAsync } from '../../rbac.js';
import { reply } from '../../http/reply.js';
import type { AppContext } from '../../http/context.js';
import {
  approveProjectRelease,
  createProjectDevTask,
  createProjectIteration,
  createProjectRelease,
  getProjectDevTask,
  getProjectIteration,
  getProjectRelease,
  getRequirementNavigationTree,
  listProjectCollaborationMembers,
  listProjectDevTasks,
  listProjectIterations,
  listProjectReleases,
  listCollaborationRequirementPoints,
  releaseGateBlockers,
  removeProjectDevTask,
  removeProjectIteration,
  saveProjectIteration,
  updateProjectDevTask,
} from './services/collaboration.js';

export const collaborationRouter = new Router({ prefix: '/api/collaboration' });
collaborationRouter.use(authRequired);

async function guard(ctx: AppContext, permission: string, projectId: number): Promise<boolean> {
  if (!ctx.state.user || !(await hasPermissionAsync(ctx.state.user.id, permission, projectId))) {
    reply(ctx, 403, { error: 'permission_denied', permission, message: `缺少权限：${permission}` });
    return false;
  }
  return true;
}

// 项目成员：负责人/指派下拉的数据源，与 dev_tasks 的 assignee 校验同口径（必须是项目在册成员）。
// role_codes 供评审发起等场景做「按角色快选」（如一键勾选全部 tester）。
collaborationRouter.get('/members', route('collaboration', async (ctx: AppContext) => {
  const projectId = Number(ctx.query.project_id);
  if (!projectId || !(await guard(ctx, 'task.read', projectId))) return;
  ctx.body = await listProjectCollaborationMembers(projectId);
}));

collaborationRouter.get('/iterations', route('collaboration', async (ctx: AppContext) => {
  const projectId = Number(ctx.query.project_id);
  if (!projectId || !(await guard(ctx, 'iteration.read', projectId))) return;
  ctx.body = await listProjectIterations(projectId);
}));

collaborationRouter.post('/iterations', route('collaboration', async (ctx: AppContext) => {
  const projectId = Number(ctx.request.body?.project_id);
  if (!projectId || !(await guard(ctx, 'iteration.write', projectId))) return;
  const name = String(ctx.request.body?.name || '').trim();
  if (!name) return reply(ctx, 400, { error: '迭代名称不能为空' });
  const id = await createProjectIteration(projectId, ctx.request.body || {}, ctx.state.user!.id);
  reply(ctx, 201, { id });
}));

collaborationRouter.put('/iterations/:id', route('collaboration', async (ctx: AppContext) => {
  const iteration = await getProjectIteration(Number(ctx.params.id));
  if (!iteration) return reply(ctx, 404, { error: '迭代不存在' });
  if (!(await guard(ctx, 'iteration.write', Number(iteration.project_id)))) return;
  await saveProjectIteration(iteration, ctx.request.body || {}, ctx.state.user!.id);
  ctx.body = { ok: true };
}));

collaborationRouter.delete('/iterations/:id', route('collaboration', async (ctx: AppContext) => {
  const iteration = await getProjectIteration(Number(ctx.params.id));
  if (!iteration) return reply(ctx, 404, { error: '迭代不存在' });
  if (!(await guard(ctx, 'iteration.write', Number(iteration.project_id)))) return;
  const result = await removeProjectIteration(iteration, ctx.state.user!.id);
  if (result.status === 'has_tasks') {
    return reply(ctx, 409, { error: 'iteration_has_tasks', message: `迭代下还有 ${result.taskCount} 个任务，请先移出或删除` });
  }
  ctx.body = { ok: true };
}));

/**
 * 需求导航树：文档 → 分类（requirement_points.category）层级与点数。
 * 需求点很碎（一份文档可上百点），选择器靠这棵树逐级下钻，不再用「前 N 个」截断。
 */
collaborationRouter.get('/requirement-tree', route('collaboration', async (ctx: AppContext) => {
  const projectId = Number(ctx.query.project_id);
  if (!projectId || !(await guard(ctx, 'task.read', projectId))) return;
  ctx.body = await getRequirementNavigationTree(projectId);
}));

/**
 * 需求点列表：按文档/分类下钻或关键字全局搜索；支持按端过滤。
 * 下钻请求不做人为截断（分类下的点全部返回），搜索请求命中上限 200 并提示可继续细化。
 */
collaborationRouter.get('/requirement-points', route('collaboration', async (ctx: AppContext) => {
  const projectId = Number(ctx.query.project_id);
  if (!projectId || !(await guard(ctx, 'task.read', projectId))) return;
  ctx.body = await listCollaborationRequirementPoints(projectId, ctx.query);
}));

collaborationRouter.get('/tasks', route('collaboration', async (ctx: AppContext) => {
  const projectId = Number(ctx.query.project_id);
  if (!projectId || !(await guard(ctx, 'task.read', projectId))) return;
  ctx.body = await listProjectDevTasks(projectId);
}));

collaborationRouter.post('/tasks', route('collaboration', async (ctx: AppContext) => {
  const projectId = Number(ctx.request.body?.project_id);
  if (!projectId || !(await guard(ctx, 'task.write', projectId))) return;
  const result = await createProjectDevTask(projectId, ctx.request.body || {}, ctx.state.user!.id);
  if (result.status !== 'ok') return reply(ctx, result.status, { error: result.error });
  reply(ctx, 201, { id: result.id });
}));

collaborationRouter.put('/tasks/:id', route('collaboration', async (ctx: AppContext) => {
  const task = await getProjectDevTask(Number(ctx.params.id));
  if (!task) return reply(ctx, 404, { error: '任务不存在' });
  const result = await updateProjectDevTask(task, ctx.request.body || {}, ctx.state.user!.id);
  if (result.status === 403) return reply(ctx, 403, { error: 'permission_denied', permission: result.permission });
  if (result.status === 400) return reply(ctx, 400, { error: result.error });
  ctx.body = { ok: true };
}));

collaborationRouter.delete('/tasks/:id', route('collaboration', async (ctx: AppContext) => {
  const task = await getProjectDevTask(Number(ctx.params.id));
  if (!task) return reply(ctx, 404, { error: '任务不存在' });
  if (!(await guard(ctx, 'task.write', Number(task.project_id)))) return;
  await removeProjectDevTask(task, ctx.state.user!.id);
  ctx.body = { ok: true };
}));

collaborationRouter.get('/releases', route('collaboration', async (ctx: AppContext) => {
  const projectId = Number(ctx.query.project_id);
  if (!projectId || !(await guard(ctx, 'release.read', projectId))) return;
  ctx.body = await listProjectReleases(projectId);
}));

collaborationRouter.post('/releases', route('collaboration', async (ctx: AppContext) => {
  const projectId = Number(ctx.request.body?.project_id);
  if (!projectId || !(await guard(ctx, 'release.write', projectId))) return;
  const name = String(ctx.request.body?.name || '').trim();
  if (!name) return reply(ctx, 400, { error: '发布名称不能为空' });
  const id = await createProjectRelease(projectId, ctx.request.body || {}, ctx.state.user!.id);
  reply(ctx, 201, { id });
}));

// 门禁预检：只读返回门禁阻塞项，供前端「全绿才允许确认发布」的检查卡使用。
collaborationRouter.get('/releases/:id/gate', route('collaboration', async (ctx: AppContext) => {
  const release = await getProjectRelease(Number(ctx.params.id));
  if (!release) return reply(ctx, 404, { error: '发布不存在' });
  if (!(await guard(ctx, 'release.read', Number(release.project_id)))) return;
  ctx.body = { blockers: await releaseGateBlockers(release) };
}));

collaborationRouter.post('/releases/:id/approve', route('collaboration', async (ctx: AppContext) => {
  const release = await getProjectRelease(Number(ctx.params.id));
  if (!release) return reply(ctx, 404, { error: '发布不存在' });
  if (!(await guard(ctx, 'release.approve', Number(release.project_id)))) return;
  const result = await approveProjectRelease(release, ctx.state.user!.id);
  if (result.status === 'gate_failed') {
    return reply(ctx, 409, { error: 'release_gate_failed', message: '发布质量门禁未通过', blockers: result.blockers });
  }
  ctx.body = { ok: true, gate_snapshot: result.gate_snapshot };
}));

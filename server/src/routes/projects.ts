/**
 * 项目域 HTTP 适配：只做参数读取与响应赋值；项目级权限与资源归属校验在 services/projects.ts。
 * 业务规则、事务与数据访问分别在 services/projects.ts、repositories/projects.ts。
 */
import Router from '@koa/router';
import type { AppContext } from '../http/context.js';
import { route } from '../http/route.js';
import { authRequired, requireRole } from '../auth.js';
import { requireProjectMember } from '../rbac.js';
import { reply } from '../http/reply.js';
import * as projects from '../services/projects.js';

export const projectsRouter = new Router({ prefix: '/api/projects' });

projectsRouter.use(authRequired);

function bodyOf(ctx: AppContext): Record<string, unknown> | undefined {
  return ctx.request.body as Record<string, unknown> | undefined;
}

projectsRouter.get('/', route('projects', async (ctx: AppContext) => {
  ctx.body = await projects.listProjects(ctx.state.user!);
}));

// 创建项目是全局动作（新项目尚无项目级权限可判），保留登录角色门禁；项目内写入一律走 service 的 project.write ACL。
projectsRouter.post('/', requireRole(['admin', 'member']), route('projects', async (ctx: AppContext) => {
  reply(ctx, 201, await projects.createProjectForActor(ctx.state.user!, bodyOf(ctx)));
}));

projectsRouter.put('/:id', route('projects', async (ctx: AppContext) => {
  ctx.body = await projects.updateProject(ctx.state.user!, ctx.params.id, bodyOf(ctx));
}));

projectsRouter.delete('/:id', requireRole(['admin']), route('projects', async (ctx: AppContext) => {
  ctx.body = await projects.deleteProject(ctx.state.user!, ctx.params.id);
}));

projectsRouter.patch('/:id/status', route('projects', async (ctx: AppContext) => {
  ctx.body = await projects.setProjectStatus(ctx.state.user!, ctx.params.id, bodyOf(ctx));
}));

/* ---------- 项目成员管理（deny-by-default 的授权入口） ---------- */

projectsRouter.get('/:id/roles', requireProjectMember((ctx) => Number(ctx.params.id)), route('projects', async (ctx: AppContext) => {
  ctx.body = await projects.listProjectRoles(ctx.state.user!);
}));

// 成员列表（按用户聚合角色），仅成员管理权可见；供项目编辑抽屉的「成员与权限」分区使用。
projectsRouter.get('/:id/members', route('projects', async (ctx: AppContext) => {
  ctx.body = await projects.listProjectMembers(ctx.state.user!, ctx.params.id);
}));

projectsRouter.get('/:id/assignable-users', route('projects', async (ctx: AppContext) => {
  ctx.body = await projects.listAssignableUsers(ctx.state.user!, ctx.params.id);
}));

projectsRouter.post('/:id/members', route('projects', async (ctx: AppContext) => {
  ctx.body = await projects.setMemberRoles(ctx.state.user!, ctx.params.id, bodyOf(ctx));
}));

projectsRouter.delete('/:id/members/:userId', route('projects', async (ctx: AppContext) => {
  ctx.body = await projects.removeProjectMember(ctx.state.user!, ctx.params.id, ctx.params.userId);
}));

projectsRouter.get('/:id/modules', route('projects', async (ctx: AppContext) => {
  ctx.body = await projects.listProjectModules(ctx.state.user!, ctx.params.id);
}));

projectsRouter.get('/:id/dimensions', route('projects', async (ctx: AppContext) => {
  // 默认只下发启用的端供选择器使用；include_disabled=1 供项目设置管理全量（含停用）。
  const includeDisabled = ['1', 'true'].includes(String(ctx.query.include_disabled ?? '').toLowerCase());
  ctx.body = await projects.getProjectDimensions(ctx.state.user!, ctx.params.id, includeDisabled);
}));

projectsRouter.delete('/:id/endpoints/:endpointId', route('projects', async (ctx: AppContext) => {
  ctx.body = await projects.deleteProjectEndpoint(ctx.state.user!, ctx.params.id, ctx.params.endpointId);
}));

projectsRouter.post('/:id/endpoints', route('projects', async (ctx: AppContext) => {
  reply(ctx, 201, await projects.createProjectEndpoint(ctx.state.user!, ctx.params.id, bodyOf(ctx)));
}));

projectsRouter.post('/:id/domains', route('projects', async (ctx: AppContext) => {
  reply(ctx, 201, await projects.createProjectDomain(ctx.state.user!, ctx.params.id, bodyOf(ctx)));
}));

projectsRouter.post('/:id/modules', route('projects', async (ctx: AppContext) => {
  ctx.body = await projects.createProjectModule(ctx.state.user!, ctx.params.id, bodyOf(ctx));
}));

/** 模块合并：源模块（含子模块）的用例并入目标模块，随后删除源模块子树。 */
projectsRouter.post('/modules/merge', route('projects', async (ctx: AppContext) => {
  ctx.body = await projects.mergeProjectModules(ctx.state.user!, bodyOf(ctx));
}));

/** 解析用户输入的模块路径。已有节点会复用，只创建缺失节点，避免重复新建同名模块。 */
projectsRouter.post('/:id/modules/ensure-path', route('projects', async (ctx: AppContext) => {
  ctx.body = await projects.ensureProjectModulePath(ctx.state.user!, ctx.params.id, bodyOf(ctx));
}));

projectsRouter.put('/modules/:id', route('projects', async (ctx: AppContext) => {
  ctx.body = await projects.updateProjectModule(ctx.state.user!, ctx.params.id, bodyOf(ctx));
}));

projectsRouter.delete('/modules/:id', route('projects', async (ctx: AppContext) => {
  ctx.body = await projects.deleteProjectModule(ctx.state.user!, ctx.params.id);
}));

projectsRouter.get('/:id/overview', route('projects', async (ctx: AppContext) => {
  ctx.body = await projects.getProjectOverview(ctx.state.user!, ctx.params.id);
}));

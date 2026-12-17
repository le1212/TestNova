/**
 * 组织协作层 HTTP 适配：只做参数读取、路由级角色门禁与响应赋值。
 * 业务规则、事务与数据访问分别在 services/organizations.ts、repositories/organizations.ts。
 */
import Router from '@koa/router';
import type { AppContext } from '../../http/context.js';
import { route } from '../../http/route.js';
import { authRequired, requireRole } from '../../auth.js';
import * as organizations from './services/organizations.js';

export const organizationsRouter = new Router({ prefix: '/api/organizations' });
organizationsRouter.use(authRequired);

function bodyOf(ctx: AppContext): Record<string, unknown> | undefined {
  return ctx.request.body as Record<string, unknown> | undefined;
}

organizationsRouter.get('/', route('organizations', async (ctx: AppContext) => {
  ctx.body = await organizations.listOrganizations(ctx.state.user!);
}));

organizationsRouter.get('/:id', route('organizations', async (ctx: AppContext) => {
  ctx.body = await organizations.getOrganization(ctx.state.user!, Number(ctx.params.id));
}));

organizationsRouter.post('/', requireRole(['admin']), route('organizations', async (ctx: AppContext) => {
  ctx.body = await organizations.createOrganization(ctx.state.user!, bodyOf(ctx));
}));

organizationsRouter.put('/:id', requireRole(['admin']), route('organizations', async (ctx: AppContext) => {
  ctx.body = await organizations.updateOrganization(ctx.state.user!, Number(ctx.params.id), bodyOf(ctx));
}));

organizationsRouter.delete('/:id', requireRole(['admin']), route('organizations', async (ctx: AppContext) => {
  ctx.body = await organizations.deleteOrganization(ctx.state.user!, Number(ctx.params.id));
}));

organizationsRouter.get('/:id/members', route('organizations', async (ctx: AppContext) => {
  ctx.body = await organizations.listMembers(ctx.state.user!, Number(ctx.params.id));
}));

organizationsRouter.get('/:id/assignable-users', requireRole(['admin', 'member']), route('organizations', async (ctx: AppContext) => {
  ctx.body = await organizations.listAssignableUsers(ctx.state.user!, Number(ctx.params.id));
}));

organizationsRouter.get('/:id/roles', route('organizations', async (ctx: AppContext) => {
  ctx.body = await organizations.listRoles(ctx.state.user!, Number(ctx.params.id));
}));

organizationsRouter.put('/:id/members/:userId', requireRole(['admin', 'member']), route('organizations', async (ctx: AppContext) => {
  ctx.body = await organizations.setMemberRoles(
    ctx.state.user!,
    Number(ctx.params.id),
    Number(ctx.params.userId),
    bodyOf(ctx),
  );
}));

organizationsRouter.post('/:id/members/batch', requireRole(['admin', 'member']), route('organizations', async (ctx: AppContext) => {
  ctx.body = await organizations.batchAddMembers(ctx.state.user!, Number(ctx.params.id), bodyOf(ctx));
}));

organizationsRouter.delete('/:id/members/:userId', requireRole(['admin', 'member']), route('organizations', async (ctx: AppContext) => {
  ctx.body = await organizations.removeMember(
    ctx.state.user!,
    Number(ctx.params.id),
    Number(ctx.params.userId),
  );
}));

organizationsRouter.put('/:id/projects/:projectId', requireRole(['admin', 'member']), route('organizations', async (ctx: AppContext) => {
  ctx.body = await organizations.assignProject(
    ctx.state.user!,
    Number(ctx.params.id),
    Number(ctx.params.projectId),
  );
}));

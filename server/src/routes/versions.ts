/**
 * 版本域 HTTP 适配：只做参数读取、路由级角色门禁与响应赋值。
 * 业务规则、事务与权限校验在 services/versions.ts，数据访问在 repositories/versions.ts。
 */
import Router from '@koa/router';
import type { AppContext } from '../http/context.js';
import type { Next } from 'koa';
import { route } from '../http/route.js';
import { authRequired, requireRole } from '../auth.js';
import * as versions from '../services/versions.js';

export const versionsRouter = new Router({ prefix: '/api/versions' });
versionsRouter.use(authRequired);

function bodyOf(ctx: AppContext): Record<string, unknown> | undefined {
  return ctx.request.body as Record<string, unknown> | undefined;
}

/** 带资源 id 的版本子路由统一守卫：跨项目与不存在同形返回。 */
versionsRouter.use('/:id', route('versions', async (ctx: AppContext, next: Next) => {
  await versions.assertVersionVisible(ctx.state.user!.id, Number(ctx.params.id));
  await next();
}));

versionsRouter.get('/', route('versions', async (ctx: AppContext) => {
  ctx.body = await versions.listVersions(Number(ctx.query.project_id));
}));

versionsRouter.post('/', requireRole(['admin', 'member']), route('versions', async (ctx: AppContext) => {
  ctx.body = await versions.createVersionRecord(ctx.state.user!, bodyOf(ctx));
}));

versionsRouter.put('/:id', requireRole(['admin', 'member']), route('versions', async (ctx: AppContext) => {
  ctx.body = await versions.updateVersion(ctx.state.user!, Number(ctx.params.id), bodyOf(ctx));
}));

versionsRouter.patch('/:id/status', requireRole(['admin', 'member']), route('versions', async (ctx: AppContext) => {
  ctx.body = await versions.setVersionStatus(ctx.state.user!, Number(ctx.params.id), bodyOf(ctx));
}));

versionsRouter.delete('/:id', requireRole(['admin', 'member']), route('versions', async (ctx: AppContext) => {
  ctx.body = await versions.deleteVersion(ctx.state.user!, Number(ctx.params.id));
}));

versionsRouter.get('/:id', route('versions', async (ctx: AppContext) => {
  ctx.body = await versions.getVersionDetail(Number(ctx.params.id));
}));

// 版本内当前失败用例：按用例取该版本下最新一条执行记录，结果为 failed 才算仍失败（后续轮次已通过的不再列出）
versionsRouter.get('/:id/failed-cases', route('versions', async (ctx: AppContext) => {
  ctx.body = await versions.listFailedCases(Number(ctx.params.id));
}));

versionsRouter.get('/:id/members', route('versions', async (ctx: AppContext) => {
  ctx.body = await versions.listMembers(Number(ctx.params.id));
}));

versionsRouter.put('/:id/members', requireRole(['admin', 'member']), route('versions', async (ctx: AppContext) => {
  ctx.body = await versions.setMembers(ctx.state.user!, Number(ctx.params.id), bodyOf(ctx));
}));

versionsRouter.put('/:id/assignments', requireRole(['admin', 'member']), route('versions', async (ctx: AppContext) => {
  ctx.body = await versions.setAssignments(ctx.state.user!, Number(ctx.params.id), bodyOf(ctx));
}));

versionsRouter.post('/:id/cases', requireRole(['admin', 'member']), route('versions', async (ctx: AppContext) => {
  ctx.body = await versions.addVersionCases(ctx.state.user!, Number(ctx.params.id), bodyOf(ctx));
}));

versionsRouter.delete('/:id/cases', requireRole(['admin', 'member']), route('versions', async (ctx: AppContext) => {
  ctx.body = await versions.removeVersionCases(ctx.state.user!, Number(ctx.params.id), bodyOf(ctx));
}));

versionsRouter.post('/:id/copy', requireRole(['admin', 'member']), route('versions', async (ctx: AppContext) => {
  ctx.body = await versions.copyVersionCases(ctx.state.user!, Number(ctx.params.id), bodyOf(ctx));
}));

versionsRouter.get('/:id/diff', route('versions', async (ctx: AppContext) => {
  ctx.body = await versions.diffVersionCases(Number(ctx.params.id), Number(ctx.query.from_version_id));
}));

versionsRouter.get('/:id/risks', route('versions', async (ctx: AppContext) => {
  ctx.body = await versions.listRisks(Number(ctx.params.id));
}));

versionsRouter.post('/:id/risks', requireRole(['admin', 'member']), route('versions', async (ctx: AppContext) => {
  ctx.body = await versions.createRisk(ctx.state.user!, Number(ctx.params.id), bodyOf(ctx));
}));

versionsRouter.patch('/:id/risks/:riskId', requireRole(['admin', 'member']), route('versions', async (ctx: AppContext) => {
  ctx.body = await versions.updateRisk(ctx.state.user!, Number(ctx.params.id), Number(ctx.params.riskId), bodyOf(ctx));
}));

versionsRouter.delete('/:id/risks/:riskId', requireRole(['admin', 'member']), route('versions', async (ctx: AppContext) => {
  ctx.body = await versions.deleteRisk(ctx.state.user!, Number(ctx.params.id), Number(ctx.params.riskId));
}));

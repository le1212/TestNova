/** 设置域 HTTP 适配的共用小工具。 */
import type { AppContext } from '../../http/context.js';
import type { Next } from 'koa';
import { hasPermissionAsync } from '../../rbac.js';
import { reply } from '../../http/reply.js';

/** 项目成员管理门禁：路由级权限校验，失败按 403 同形返回。 */
export async function requireProjectMemberManagement(ctx: AppContext, next: Next): Promise<void> {
  const projectId = Number(ctx.params.projectId);
  if (!ctx.state.user || !projectId || !await hasPermissionAsync(ctx.state.user.id, 'project.member.manage', projectId)) {
    reply(ctx, 403, { error: 'permission_denied', permission: 'project.member.manage' });
    return;
  }
  await next();
}

export function bodyOf(ctx: AppContext): Record<string, unknown> | undefined {
  return ctx.request.body as Record<string, unknown> | undefined;
}


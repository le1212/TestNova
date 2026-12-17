/**
 * 接口测试模块的项目级 HTTP 守卫（apitest.ts 与 apitestDefinitions.ts 共用一套口径）。
 *
 * 与 MCP 侧 guardProjectAccess 同语义：
 * - 非成员 / 无效项目 ID：404（与资源不存在同形，不泄露存在性，deny-by-default）；
 * - 成员但缺少权限码 case.write：403。
 *
 * 按资源 ID 寻址的端点必须传入该资源自身的 404 体（notFoundBody），
 * 保证「资源不存在」与「跨项目无权」响应完全一致；
 * 带 project_id 的 query/body 端点已由 authRequired 的全局项目守卫统一拦截。
 *
 * 前置条件：调用方已挂 authRequired（ctx.state.user 必存在）；否则 ctx.state.user!.id 会抛异常。
 */
import type { AppContext } from '../../../http/context.js';
import { canAccessProjectAsync, hasPermissionAsync } from '../../../rbac.js';
import { reply } from '../../../http/reply.js';

const PROJECT_NOT_FOUND = { error: 'project_not_found', message: '项目不存在或无权访问' };

/** 项目可见性守卫：无效 ID 与非成员一律按项目不存在处理。 */
export async function guardApiProjectView(ctx: AppContext, projectId: number | null | undefined, notFoundBody: Record<string, unknown> = PROJECT_NOT_FOUND
): Promise<boolean> {
  const pid = Number(projectId);
  if (!Number.isInteger(pid) || pid <= 0 || !(await canAccessProjectAsync(ctx.state.user!.id, pid))) {
    reply(ctx, 404, notFoundBody);
    return false;
  }
  return true;
}

/** 项目写守卫：可见性（404 同形）→ 权限码 case.write（403）。接口资产写端点统一使用该权限码。 */
export async function guardApiProjectWrite(ctx: AppContext, projectId: number | null | undefined, notFoundBody?: Record<string, unknown>
): Promise<boolean> {
  if (!(await guardApiProjectView(ctx, projectId, notFoundBody))) return false;
  if (!(await hasPermissionAsync(ctx.state.user!.id, 'case.write', Number(projectId)))) {
    // 带可读 message：全局拦截器优先展示 message，否则用户只能看到 permission_denied 机器码
    reply(ctx, 403, { error: 'permission_denied', permission: 'case.write', message: '当前项目角色无接口用例维护权限' });
    return false;
  }
  return true;
}

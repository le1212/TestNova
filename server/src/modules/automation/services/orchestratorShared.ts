/** 自动化编排用例共用的权限、错误与审计名称出口。 */
import type { AuthedUser } from '../../../auth.js';
import { ApiError } from '../../../errors.js';
import { canAccessProjectAsync, hasPermissionAsync } from '../../../rbac.js';

export type AutomationPermission = 'case.read' | 'case.write';

export function fail(status: number, body: Record<string, unknown>): never {
  throw new ApiError(status, String(body.error || body.message || '请求失败'), body);
}

export function actorName(actor: AuthedUser): string {
  return actor.display_name || actor.username;
}

/** 项目成员守卫 + 权限粒度校验（与旧 automationAssets 路由同口径：hasPermissionAsync 系统管理员直通）。 */
export async function assertProjectPermission(actor: AuthedUser, projectId: number, permission: AutomationPermission): Promise<void> {
  if (projectId && (await canAccessProjectAsync(actor.id, projectId)) && (await hasPermissionAsync(actor.id, permission, projectId))) return;
  fail(403, { error: 'permission_denied', permission });
}

/** 环境/设置/登录态的项目权限：读 automation.read，写 automation.write；管理员由 hasPermissionAsync 直通。 */
export async function canProject(
  actor: AuthedUser,
  projectId: number,
  permission: 'automation.read' | 'automation.write' = 'automation.read',
): Promise<boolean> {
  if (!projectId) return false;
  return hasPermissionAsync(actor.id, permission, projectId);
}


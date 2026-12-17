/**
 * 缺陷路由兼容门面：历史上路由与适配层共用这里的解析/事件/通知助手。
 * 实现已下沉到 services/defects.ts（SQL 在 repositories/defects.ts）；本文件只做转发，
 * 保留既有导出名以兼容服务层与测试调用方。
 */
import type { AppContext } from '../../../http/context.js';
import { hasPermissionAsync } from '../../../rbac.js';
import { reply } from '../../../http/reply.js';

export {
  DEFECT_CHANGE_FIELDS,
  actorName,
  buildDefectNo,
  buildFieldChanges,
  defectNoFromPrefix,
  labels,
  notifyUser,
  notifyWatchers,
  now,
  parseJson,
  projectCodePrefix,
  recordEvent,
  recordFieldChanges,
  sanitizeMarkdown,
  statusLabel,
} from '../services/index.js';

/** 项目级权限守卫：无权限时写出 403 并返回 false（保持既有中间件语义）。 */
export async function guardBug(
  ctx: AppContext,
  permission: string,
  projectId: number | null | undefined,
): Promise<boolean> {
  if (!ctx.state.user || !projectId || !(await hasPermissionAsync(ctx.state.user.id, permission, projectId))) {
    reply(ctx, 403, { error: 'permission_denied', permission });
    return false;
  }
  return true;
}

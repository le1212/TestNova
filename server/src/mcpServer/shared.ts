/** MCP 工具共享助手：项目访问校验、分页收敛、JSON 序列化与文本裁剪。 */
import { canAccessProjectAsync, hasPermissionAsync, isSystemAdminAsync } from '../rbac.js';
import { ApiError } from '../errors.js';
import { McpToolError } from './errors.js';
import type { McpToolContext } from './registry.js';

/** 项目访问守卫：非成员与项目不存在同形返回（不泄露存在性），缺权限返回 403 语义。 */
export async function guardProjectAccess(
  ctx: McpToolContext,
  projectId: number,
  permission: string,
): Promise<void> {
  if (!Number.isInteger(projectId) || projectId <= 0) {
    throw new McpToolError('缺少有效的项目 ID');
  }
  if (!(await canAccessProjectAsync(ctx.userId, projectId, ctx.database))) {
    throw new McpToolError('项目不存在或无权访问');
  }
  if (!(await hasPermissionAsync(ctx.userId, permission, projectId, ctx.database))) {
    throw new McpToolError(`缺少权限：${permission}`);
  }
}

/**
 * 项目成员守卫（无权限码）：对齐 REST 中只做成员校验、未定义权限码的域（如性能测试读接口）。
 * 非成员与项目不存在同形返回，不泄露存在性。
 */
export async function guardProjectMembership(ctx: McpToolContext, projectId: number): Promise<void> {
  if (!Number.isInteger(projectId) || projectId <= 0) {
    throw new McpToolError('缺少有效的项目 ID');
  }
  if (!(await canAccessProjectAsync(ctx.userId, projectId, ctx.database))) {
    throw new McpToolError('项目不存在或无权访问');
  }
}

/** 资源级守卫：先查资源项目归属，再走项目守卫；资源不存在直接报错。 */
export async function guardResourceProject(
  ctx: McpToolContext,
  projectId: number | null | undefined,
  permission: string,
  resourceLabel: string,
): Promise<void> {
  if (!projectId) {
    throw new McpToolError(`${resourceLabel}不存在`);
  }
  await guardProjectAccess(ctx, Number(projectId), permission);
}

/** 分页收敛：页码从 1 起，页大小夹紧到 max；所有列表工具共用同一上限口径。 */
export function normalizePaging(input: { page?: unknown; page_size?: unknown }, max = 50): { page: number; pageSize: number } {
  const page = Number(input.page);
  const pageSize = Number(input.page_size);
  return {
    page: Number.isFinite(page) && page >= 1 ? Math.trunc(page) : 1,
    pageSize: Number.isFinite(pageSize) && pageSize >= 1 ? Math.min(Math.trunc(pageSize), max) : Math.min(20, max),
  };
}

const MAX_TEXT_LENGTH = 20000;

/** 工具输出统一 JSON 序列化：超过 20000 字符截断加省略提示，防止撑爆客户端上下文。 */
export function toolJson(payload: unknown): string {
  const text = JSON.stringify(payload, null, 2);
  if (text.length <= MAX_TEXT_LENGTH) return text;
  return `${text.slice(0, MAX_TEXT_LENGTH)}\n…（输出超长已截断，请缩小筛选范围或分页查询）`;
}

/** REST 层的 AuthedUser 最小投影：各写入工具与服务共用同一身份形状。 */
export function actorOf(ctx: { userId: number; userName?: string }): { id: number; username: string; display_name: string; role: string; session_version: number } {
  return { id: ctx.userId, username: String(ctx.userName || ''), display_name: String(ctx.userName || ''), role: 'member', session_version: 1 };
}

/** 逗号分隔 id 解析："1,2,3" → [1,2,3]；非法输入抛用户可见错误。 */
export function parseIdList(value: unknown, label: string): number[] | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const raw = typeof value === 'string' ? value : String(value);
  const ids = raw.split(',').map((item) => Number(item.trim())).filter((id) => Number.isInteger(id) && id > 0);
  if (!ids.length) {
    throw new McpToolError(`${label}格式无效，应为逗号分隔的正整数`);
  }
  return ids;
}

/** 登录角色门禁：只读访客等非正式角色一律拒绝，与 REST requireRole(admin/member) 同口径。 */
export function assertActiveRole(ctx: McpToolContext, action: string): void {
  if (!ctx.userRole || !['admin', 'member'].includes(ctx.userRole)) {
    throw new McpToolError(`缺少权限：${action}仅对管理员与正式成员开放`);
  }
}

/** 管理员门禁：对齐 REST requireRole(['admin'])——legacy role=admin 或持有 system_admin assignment（users.role 可以不是 admin）皆放行。
 *  系统管理员身份复用集中判定 isSystemAdminAsync（与 REST 管理只读工具同一事实源），不按角色码猜测。 */
export async function assertAdminRole(ctx: McpToolContext, action: string): Promise<void> {
  if (ctx.userRole !== 'admin' && !(await isSystemAdminAsync(ctx.userId, ctx.database))) {
    throw new McpToolError(`缺少权限：${action}仅对管理员开放`);
  }
}

/** 业务异常（ApiError）转 MCP 用户可见错误；内部异常继续上抛由协议层统一兜底。 */
export async function callApiService<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof ApiError) throw new McpToolError(error.message);
    throw error;
  }
}

/** 用例域共享层：公开类型、权限守卫、留痕与字段展示。 */
import { ApiError } from '../../../errors.js';
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import type { AuthedUser } from '../../../auth.js';
import { canAccessProjectAsync, hasPermissionAsync, isSystemAdminAsync } from '../../../rbac.js';
import * as casesRepo from '../repositories/index.js';

export type CaseActor = Pick<AuthedUser, 'id' | 'username' | 'display_name' | 'role'>;
export type CaseFieldChange = { field: string; label: string; old: string; new: string };

export const CASE_NOT_FOUND = 'case_not_found';

export function fail(status: number, error: string, extra: Record<string, unknown> = {}): never {
  throw new ApiError(status, error, { error, ...extra });
}

/** 与旧路由 guardProject 同口径：未登录、缺项目 ID 或缺少权限都返回 403。 */
export async function assertPermission(actor: CaseActor | undefined, permission: string, projectId: number | null | undefined): Promise<void> {
  if (!actor || !projectId || !(await hasPermissionAsync(actor.id, permission, projectId))) {
    throw new ApiError(403, 'permission_denied', { error: 'permission_denied', permission });
  }
}

/** 留痕展示值：空值统一为「空」，超 200 字截断加省略号（与旧路由 helpers 同一口径）。 */
export function describeCaseValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '空';
  const text = String(value);
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

/** steps 的 JSON 数组文本转换行分隔纯文本，供留痕比对。 */
export function stepsText(value: unknown): string {
  return (JSON.parse(String(value || '[]')) as string[]).join('\n');
}

/** 字段变更转留痕展示：steps 的 JSON 文本转换行文本，其余值按 200 字截断；历史脏数据退回原文。 */
export function toCaseFieldChanges(changes: CaseFieldChange[]): CaseFieldChange[] {
  const display = (field: string, value: string) => {
    if (field !== 'steps') return describeCaseValue(value);
    try {
      return describeCaseValue(stepsText(value));
    } catch {
      return describeCaseValue(value);
    }
  };
  return changes.map((change) => ({
    field: change.field,
    label: change.label,
    old: display(change.field, change.old),
    new: display(change.field, change.new),
  }));
}

/** 编辑仅对用例负责人与系统管理员开放，其余角色通过留言反馈。 */
export async function canEditCaseUser(user: CaseActor | undefined, author: string | null | undefined): Promise<boolean> {
  if (!user) return false;
  if (await isSystemAdminAsync(user.id)) return true;
  return Boolean(String(author || '').trim()) && String(author).trim() === String(user.display_name || '').trim();
}

/** 用例操作留痕：写入 case_action_logs，供协作抽屉与动态展示。 */
export async function logCaseAction(
  caseId: number,
  user: CaseActor | undefined,
  action: string,
  summary: string,
  changes: CaseFieldChange[] = [],
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await casesRepo.insertCaseActionLog({
    caseId,
    userId: user?.id ?? null,
    userName: user?.display_name || user?.username || '系统',
    action,
    summary,
    changes: JSON.stringify(changes),
  }, database);
}

/** 路由级用例归属守卫：用例存在但访问者非成员按 404 处理；不存在放行给路由自身 404。 */
export async function assertCaseRouteAccess(userId: number, rawCaseId: string): Promise<void> {
  const caseId = Number(rawCaseId);
  if (!Number.isFinite(caseId)) return;
  const row = await casesRepo.findCaseProjectId(caseId);
  if (row && !(await canAccessProjectAsync(userId, row.project_id))) {
    throw new ApiError(404, CASE_NOT_FOUND, { error: CASE_NOT_FOUND });
  }
}

/** 批量守卫：任一 id 不存在返回 404；每个项目分别校验权限，任一失败返回 403。 */
export async function assertCaseIds(actor: CaseActor | undefined, ids: readonly number[], permission: string): Promise<void> {
  if (!ids.length) return;
  const uniqueIds = [...new Set(ids)];
  const rows = await casesRepo.findCaseProjectsByIds(uniqueIds);
  if (rows.length !== uniqueIds.length) {
    fail(404, '部分用例不存在或已被删除，请刷新后重试');
  }
  const projectIds = [...new Set(rows.map((row) => Number(row.project_id)))];
  for (const projectId of projectIds) await assertPermission(actor, permission, projectId);
}

/** 列表与 /ids 共用同一套筛选参数解析：详情页上下条必须和筛选后的列表口径一致。 */

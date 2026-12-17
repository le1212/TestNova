/** AI 规划工具数据编排：版本/成员/用例集的数据访问组合（不含工具协议与提示词）。 */
import { asyncDb } from '../db.js';
import {
  countVersionCases,
} from '../modules/execution/index.js';
import { listAssignableUsers, deleteProjectMemberRoles, insertProjectMemberRole, listEnabledProjectRoles } from '../modules/projects/index.js';
import {
  deleteVersionCases,
  deleteVersionMembersExcept,
  findVersionByIdSync,
  insertVersionCaseIgnore,
  insertVersionMemberIgnore,
  listAssignableCaseIds,
  listMemberCandidates,
  listVersionCaseIds,
  listVersionMemberIds,
  listVersionMembers,
} from '../modules/versions/index.js';
import { listVersionRisks } from '../repositories/versionRisks.js';
import { isActiveProjectMember } from '../modules/collaboration/public.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function loadAiVersion(versionId: unknown): Promise<any> {
  const id = Number(versionId);
  if (!id) return null;
  return await findVersionByIdSync(id);
}

/** 与 versions 路由 canManageVersion 一致：管理员、版本创建者，或无创建者时的负责人/创建人。 */
export function canManageAiVersion(
  version: any,
  actor: { userRole?: string; userKey?: number; userId?: string },
): boolean {
  if (!version) return false;
  if (actor.userRole === 'admin') return true;
  if (actor.userKey && version.created_by_user_id === Number(actor.userKey)) return true;
  return !version.created_by_user_id && [version.owner, version.created_by].includes(actor.userId || '');
}

/** 校验可选日期参数；返回 null（未提供）、日期串或错误文案。 */
export function normalizeAiDate(value: unknown, label: string): string | null | string {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const text = String(value).trim();
  return DATE_RE.test(text) ? text : `${label} 格式应为 YYYY-MM-DD`;
}

/** 把「用户名/显示名」解析为用户 ID（大小写不敏感）；未命中的原样返回。 */
export async function resolveAiUsers(names: unknown): Promise<{ ids: number[]; unknown: string[] }> {
  const requested = Array.isArray(names) ? names.map((n) => String(n).trim()).filter(Boolean) : [];
  const users = await listAssignableUsers();
  const ids: number[] = [];
  const unknown: string[] = [];
  for (const name of [...new Set(requested)]) {
    const hit = users.find((u) =>
      u.username === name || u.display_name === name
      || String(u.username).toLowerCase() === name.toLowerCase()
      || String(u.display_name || '').toLowerCase() === name.toLowerCase()
    );
    if (hit) ids.push(Number(hit.id));
    else unknown.push(name);
  }
  return { ids: [...new Set(ids)], unknown };
}

export async function assertAiProjectMember(pid: number, userId: number): Promise<boolean> {
  return isActiveProjectMember(pid, userId);
}

/** 版本用例集增删：返回变更数、非法用例与变更后总数。 */
export async function updateAiVersionCases(
  versionId: number,
  projectId: number,
  action: string,
  ids: number[],
): Promise<{ changed: number; invalid: number[]; total: number }> {
  let changed = 0;
  let invalid: number[] = [];
  if (action === 'remove') {
    changed = await deleteVersionCases(versionId, ids);
  } else {
    const valid = new Set(await listAssignableCaseIds(projectId, ids));
    invalid = ids.filter((id) => !valid.has(id));
    const existing = new Set(await listVersionCaseIds(versionId));
    const fresh = ids.filter((id) => valid.has(id) && !existing.has(id));
    await asyncDb.tx(async () => {
      for (const id of fresh) await insertVersionCaseIgnore(versionId, id);
    });
    changed = fresh.length;
  }
  const total = await countVersionCases(versionId);
  return { changed, invalid, total };
}

/** 版本成员整体替换：当前操作人始终保留，返回新增/移除计数与最终成员。 */
export async function setAiVersionMembers(
  versionId: number,
  operator: number,
  addIds: number[],
  removeIds: number[],
): Promise<{ added: number; removed: number; members: Array<Record<string, any>> }> {
  const eligible = new Set((await listMemberCandidates()).map((row) => Number(row.user_id)));
  const current = await listVersionMemberIds(versionId);
  const next = new Set<number>(current.filter((id) => eligible.has(id)));
  addIds.forEach((id) => { if (eligible.has(id)) next.add(id); });
  removeIds.forEach((id) => next.delete(id));
  next.add(operator);
  await asyncDb.tx(async () => {
    await deleteVersionMembersExcept(versionId, operator);
    for (const id of next) await insertVersionMemberIgnore(versionId, id, operator);
  });
  const members = await listVersionMembers(versionId);
  return {
    added: [...next].filter((id) => !current.includes(id)).length,
    removed: current.filter((id) => !next.has(id)).length,
    members,
  };
}

/** 项目成员角色整体替换；角色代码非法时返回可用代码。 */
export async function replaceAiProjectMemberRoles(
  projectId: number,
  userId: number,
  roleCodes: string[],
): Promise<{ ok: true; roles: string[] } | { ok: false; available: string }> {
  const all = await listEnabledProjectRoles();
  const roles = all.filter((role) => roleCodes.includes(role.code));
  if (roles.length !== roleCodes.length) {
    return { ok: false, available: all.map((role) => role.code).join('、') };
  }
  await asyncDb.tx(async (tx) => {
    await deleteProjectMemberRoles(projectId, userId, tx);
    for (const role of roles) await insertProjectMemberRole(projectId, userId, Number(role.id), tx);
  });
  return { ok: true, roles: roleCodes };
}

/** 版本未关闭风险：按严重程度（high/medium/其他）与 id 升序。 */
export async function listAiOpenVersionRisks(versionId: number): Promise<Array<Record<string, any>>> {
  return (await listVersionRisks(versionId))
    .filter((risk) => String(risk.status) !== 'closed')
    .sort((a, b) => {
      const rank = (level: unknown) => (level === 'high' ? 0 : level === 'medium' ? 1 : 2);
      return rank(a.level) - rank(b.level) || Number(a.id) - Number(b.id);
    })
    .map((risk) => ({
      title: risk.title,
      level: risk.level,
      status: risk.status,
      owner: risk.owner,
      mitigation: risk.mitigation,
    }));
}

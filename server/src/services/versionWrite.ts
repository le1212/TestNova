/**
 * 版本写入服务：版本创建、字段更新、生命周期状态与用例集圈定（REST 与 MCP 同源）。
 * 权限口径保持既有规则：版本创建者或管理员可管理；用例集变更后同步进行中的轮次范围。
 */
import { queryCaseIdsFiltered, type CaseFilter } from '../modules/cases/index.js';
import { syncRunningRoundsWithVersionCases } from '../modules/execution/public.js';
import { isSystemAdminAsync } from '../rbac.js';
import type { AsyncDatabase, AsyncQueryable } from '../db/async.js';
import {
  deleteVersionCases,
  findVersionByIdSync,
  insertVersion,
  insertVersionCaseIgnore,
  insertVersionMember,
  listAssignableCaseIds,
  listVersionCaseIds,
  listVersionSummaries,
  updateVersionFieldsById,
} from '../modules/versions/index.js';

export const VERSION_LIFECYCLE_STATUSES = ['active', 'released'] as const;

export class VersionWriteError extends Error {
  constructor(
    public readonly status: number,
    public readonly payload: Record<string, unknown>,
  ) {
    super(String(payload.error || '版本写入失败'));
    this.name = 'VersionWriteError';
  }
}

export interface VersionActor {
  id?: number;
  username?: string;
  display_name?: string;
  role?: string;
}

export async function canManageVersion(version: any, actor: VersionActor | null | undefined): Promise<boolean> {
  if (!version || !actor) return false;
  if ((actor.id != null && await isSystemAdminAsync(actor.id)) || version.created_by_user_id === actor.id) return true;
  return !version.created_by_user_id && [version.owner, version.created_by].includes(actor.display_name || actor.username || '');
}

/** 版本列表摘要（含用例数）：供 MCP 定位版本后再做创建/圈定/建轮次。 */
export async function listVersions(database: AsyncQueryable, projectId: number): Promise<any[]> {
  return listVersionSummaries(projectId, database);
}

export async function createVersion(
  database: AsyncDatabase,
  input: { project_id?: unknown; name?: unknown; code?: unknown; owner?: unknown; description?: unknown; plan_start?: unknown; plan_end?: unknown },
  actor: VersionActor,
): Promise<{ id: number }> {
  const projectId = Number(input.project_id);
  const name = String(input.name || '').trim();
  if (!projectId || !name) {
    throw new VersionWriteError(400, { error: '项目与版本名称必填' });
  }
  const versionId = await database.tx(async (tx) => {
    const id = await insertVersion({
      projectId,
      createdByUserId: actor.id ?? null,
      name,
      code: String(input.code || ''),
      owner: String(input.owner || actor.display_name || actor.username || ''),
      description: String(input.description || ''),
      planStart: input.plan_start ? String(input.plan_start) : null,
      planEnd: input.plan_end ? String(input.plan_end) : null,
    }, tx);
    await insertVersionMember(id, actor.id ?? null, actor.id ?? null, tx);
    return id;
  });
  return { id: versionId };
}

/** 字段更新：显式字段合并；状态只接受 active/released；仅创建者或管理员可改。 */
export async function updateVersionFields(
  database: AsyncDatabase,
  versionId: number,
  patch: { name?: unknown; code?: unknown; owner?: unknown; description?: unknown; plan_start?: unknown; plan_end?: unknown; status?: unknown },
  actor: VersionActor,
): Promise<{ ok: true; status: string }> {
  const version = await findVersionByIdSync(versionId, database);
  if (!version) {
    throw new VersionWriteError(404, { error: '版本不存在' });
  }
  if (!(await canManageVersion(version, actor))) {
    throw new VersionWriteError(403, { error: '只有版本创建者或管理员可以修改版本' });
  }
  const status = patch.status !== undefined
    ? String(patch.status)
    : String(version.status || 'active');
  if (!(VERSION_LIFECYCLE_STATUSES as readonly string[]).includes(status)) {
    throw new VersionWriteError(400, { error: '状态仅支持 active / released' });
  }
  await updateVersionFieldsById({
    versionId,
    name: patch.name !== undefined ? String(patch.name).trim() : version.name,
    code: patch.code !== undefined ? String(patch.code) : version.code,
    owner: patch.owner !== undefined ? String(patch.owner) : version.owner,
    description: patch.description !== undefined ? String(patch.description) : version.description,
    planStart: patch.plan_start !== undefined ? (patch.plan_start ? String(patch.plan_start) : null) : version.plan_start,
    planEnd: patch.plan_end !== undefined ? (patch.plan_end ? String(patch.plan_end) : null) : version.plan_end,
    status,
  }, database);
  return { ok: true, status };
}

/**
 * 版本用例集圈定：add 支持显式 case_ids 或筛选条件，remove 支持 case_ids；
 * 变更后同步进行中的轮次范围（新增补入、移出未执行、已执行保留）。
 */
export async function changeVersionCases(
  database: AsyncDatabase,
  versionId: number,
  input: { mode?: unknown; case_ids?: unknown; filters?: unknown },
  actor: VersionActor,
): Promise<{ added: number; removed: number; total: number; sync: unknown }> {
  const version = await findVersionByIdSync(versionId, database);
  if (!version) {
    throw new VersionWriteError(404, { error: '版本不存在' });
  }
  if (!(await canManageVersion(version, actor))) {
    throw new VersionWriteError(403, { error: '只有版本创建者或管理员可以调整版本用例集' });
  }
  const mode = input.mode === 'remove' ? 'remove' : 'add';
  if (mode === 'remove') {
    const ids = (Array.isArray(input.case_ids) ? input.case_ids : []).map(Number).filter((id) => Number.isInteger(id) && id > 0);
    if (!ids.length) {
      throw new VersionWriteError(400, { error: '移除用例需要提供 case_ids' });
    }
    const removed = await deleteVersionCases(versionId, ids, database);
    const sync = await syncRunningRoundsWithVersionCases(versionId, database);
    return { added: 0, removed: Number(removed), total: ids.length, sync };
  }
  const existing = new Set(await listVersionCaseIds(versionId, database));
  let ids: number[] = [];
  if (Array.isArray(input.case_ids) && input.case_ids.length) {
    const requested = input.case_ids.map(Number).filter(Number.isFinite);
    ids = requested.length ? await listAssignableCaseIds(Number(version.project_id), requested, database) : [];
  } else if (input.filters) {
    const f = input.filters as Record<string, unknown>;
    const numList = (value: unknown): number[] | undefined =>
      Array.isArray(value) ? value.map(Number).filter((id) => Number.isInteger(id) && id > 0) : undefined;
    const filter: CaseFilter = {
      keyword: f.keyword as string | undefined,
      module_ids: numList(f.module_ids),
      endpoint_ids: numList(f.endpoint_ids),
      priorities: f.priorities as string[] | undefined,
      types: f.types as string[] | undefined,
      tags: f.tags as string[] | undefined,
      statuses: f.statuses as string[] | undefined,
      authors: f.authors as string[] | undefined,
      page_size: 100000,
    };
    ids = await queryCaseIdsFiltered(filter, Number(version.project_id), database);
  }
  const added = await database.tx(async (tx) => {
    let count = 0;
    for (const id of ids) {
      if (existing.has(id)) continue;
      await insertVersionCaseIgnore(versionId, id, tx);
      count += 1;
    }
    return count;
  });
  const sync = await syncRunningRoundsWithVersionCases(versionId, database);
  return { added, removed: 0, total: ids.length, sync };
}

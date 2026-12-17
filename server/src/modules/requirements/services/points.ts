/** 需求点读取与状态流转服务：列表、关联用例、状态批量流转与删除。 */
import { ApiError } from '../../../errors.js';
import { asyncDb, now } from '../../../db.js';
import { hasPermissionAsync } from '../../../rbac.js';
import { logAudit } from '../../platform/public.js';
import { scheduleProjectIndex } from '../../../ai/rag.js';
import { linkCasesToRequirementPoint, MAX_LINK_CASES } from './pointCases.js';
import { requirePointPermission, requireProjectPermission, requireRequirementPermission } from './access.js';
import {
  countRequirementPoints,
  deleteRequirementPointById,
  listProjectPointSummaries,
  listRequirementPointLinkedCases,
  listRequirementPointStatusRows,
  listRequirementPointsWithCounts,
  markRequirementAnalysisStale,
  updateRequirementPointStatus,
  updateRequirementPointStatuses,
  type RequirementPointListRow,
} from '../repositories/pointQueries.js';

const POINT_STATUSES = ['open', 'clarifying', 'confirmed'];

function parsePoint(r: RequirementPointListRow) {
  return {
    id: r.id,
    requirement_id: r.requirement_id,
    title: r.title,
    description: r.description || '',
    code: r.code || null,
    priority: r.priority || 'P2',
    category: r.category || '',
    endpoint_id: r.endpoint_id || null,
    business_domain_id: r.business_domain_id || null,
    status: r.status || 'open',
    sort: r.sort,
    case_count: r.case_count,
    /** 点级专项用例数（不含 E2E）：覆盖判定口径 */
    point_case_count: r.point_case_count,
    /** 该点是否被已有 E2E 用例的场景经过（链路覆盖） */
    link_covered: r.link_covered,
    comment_count: r.comment_count,
    test_point_count: r.test_point_count,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

export async function listProjectRequirementPointSummaries(actorId: number, projectId: number) {
  await requireProjectPermission(actorId, projectId, 'story.read');
  return listProjectPointSummaries(projectId);
}

export async function listRequirementPoints(actorId: number, requirementId: number) {
  await requireRequirementPermission(actorId, requirementId, 'story.read');
  return (await listRequirementPointsWithCounts(requirementId)).map(parsePoint);
}

/** 需求点的关联用例：追溯链最末端的读接口，供详情抽屉与列表展开行共用。 */
export async function listRequirementPointCases(actorId: number, pointId: number) {
  await requirePointPermission(actorId, pointId, 'story.read');
  return (await listRequirementPointLinkedCases(pointId)).map((row) => ({ ...row, module_name: row.module_name || '' }));
}

/**
 * 从用例库批量关联已有用例到需求点。
 * 默认只挂接未关联用例；已关联其他需求点的用例必须显式 relink 才会改挂。
 */
export async function linkRequirementPointCases(
  pointId: number,
  requested: unknown,
  relink: boolean,
  user: { id?: number; display_name?: string; username?: string } | undefined,
) {
  const point = await requirePointPermission(user?.id, pointId, 'story.write');
  if (!user?.id || !await hasPermissionAsync(user.id, 'case.write', point.project_id)) {
    throw new ApiError(403, 'permission_denied', { error: 'permission_denied', permission: 'case.write' });
  }
  const requestedList: unknown[] = Array.isArray(requested) ? requested : [];
  const caseIds = [...new Set(requestedList.map((value) => Number(value)).filter((id) => Number.isInteger(id) && id > 0))];
  if (!caseIds.length) throw new ApiError(400, '请选择要关联的用例', { error: '请选择要关联的用例' });
  if (caseIds.length > MAX_LINK_CASES) {
    throw new ApiError(400, `单次最多关联 ${MAX_LINK_CASES} 条用例，请缩小筛选范围`, { error: `单次最多关联 ${MAX_LINK_CASES} 条用例，请缩小筛选范围` });
  }
  let result: Awaited<ReturnType<typeof linkCasesToRequirementPoint>>;
  try {
    result = await linkCasesToRequirementPoint(asyncDb, point.project_id, point.id, caseIds, { relink });
  } catch (error: any) {
    throw new ApiError(400, error?.message || '关联用例失败', { error: error?.message || '关联用例失败' });
  }
  const changed = result.linked + result.relinked;
  if (changed) {
    scheduleProjectIndex(point.project_id);
    logAudit(
      user.display_name || user.username,
      'requirement_point_link_cases',
      `requirement_point:${point.id}`,
      `从用例库关联 ${changed} 条用例（新挂 ${result.linked}，改挂 ${result.relinked}，跳过 ${result.skipped}，无效 ${result.invalid}）`,
    );
  }
  return result;
}

export async function setRequirementPointStatus(actorId: number, pointId: number, rawStatus: unknown): Promise<{ ok: true }> {
  const owner = await requirePointPermission(actorId, pointId, 'story.write');
  const status = POINT_STATUSES.includes(rawStatus as string) ? String(rawStatus) : 'open';
  await updateRequirementPointStatus(pointId, status, now());
  await markRequirementAnalysisStale(Number(owner.requirement_id), pointId);
  if (owner.project_id) scheduleProjectIndex(Number(owner.project_id));
  return { ok: true };
}

/** 批量流转需求点状态：澄清阶段按范围批量确认。 */
export async function setRequirementPointStatuses(actorId: number, rawStatus: unknown, rawIds: unknown): Promise<{ ok: true; updated: number }> {
  const status = POINT_STATUSES.includes(rawStatus as string) ? String(rawStatus) : null;
  const ids = Array.isArray(rawIds)
    ? rawIds.map(Number).filter((id: number) => Number.isFinite(id) && id > 0)
    : [];
  if (!status) throw new ApiError(400, '状态不合法', { error: 'invalid_status', message: '状态不合法' });
  if (!ids.length) throw new ApiError(400, '未选择需求点', { error: 'empty_ids', message: '未选择需求点' });
  const rows = await listRequirementPointStatusRows(ids);
  // 逐项目校验写权限：任一需求点属于不可访问项目即整批拒绝（与单点同形 404/403）
  const authorizedProjects = new Set<number>();
  for (const projectId of new Set(rows.map((row) => Number(row.project_id)))) {
    await requireProjectPermission(actorId, projectId, 'story.write', 'requirement_point_not_found', '需求点不存在');
    authorizedProjects.add(projectId);
  }
  await updateRequirementPointStatuses(ids, status, now());
  for (const row of rows) {
    await markRequirementAnalysisStale(Number(row.requirement_id), Number(row.id));
  }
  for (const projectId of authorizedProjects) scheduleProjectIndex(projectId);
  return { ok: true, updated: rows.length };
}

export async function deleteRequirementPoint(actorId: number, pointId: number): Promise<{ ok: true }> {
  const owner = await requirePointPermission(actorId, pointId, 'story.write');
  await deleteRequirementPointById(pointId);
  if (owner.project_id) scheduleProjectIndex(Number(owner.project_id));
  return { ok: true };
}

export async function countRequirementPointsForDocument(requirementId: number): Promise<number> {
  return countRequirementPoints(requirementId);
}

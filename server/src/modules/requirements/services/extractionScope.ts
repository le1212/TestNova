/** 需求点提取范围解析：同步路由、后台任务与 AI 能力共用同一套口径。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import { listRequirementPointsForScopeAsync, type RequirementPointScopeRow } from '../repositories/points.js';
import { findRequirementRowAsync } from '../repositories/requirements.js';

export interface ExtractionScopeResult {
  error?: string;
  status?: number;
  scope?: RequirementPointScopeRow[];
  projectId?: number;
}

/**
 * 勾选子集优先；缺省增量（只提取尚无测试点的需求点）。
 * point_ids 键未传 = 增量兜底；键传了但解析不出有效 id 说明调用方范围状态异常，显式报错防止静默扩大提取面。
 */
export async function resolveExtractionScope(
  requirementId: number,
  requestedIds: unknown,
  database: AsyncQueryable = asyncDb,
): Promise<ExtractionScopeResult> {
  const doc = await findRequirementRowAsync(requirementId, database);
  if (!doc) return { error: '需求文档不存在', status: 404 };
  const projectId = Number(doc.project_id);
  const points = await listRequirementPointsForScopeAsync(requirementId, database);
  if (!points.length) return { error: '该需求文档暂无需求点，请先添加需求点', status: 400 };
  if (!Array.isArray(requestedIds)) {
    const scope = points.filter((point) => !(point.test_point_count || 0));
    if (!scope.length) return { error: '所有需求点都已有测试点；请在前端勾选需要重新提取的需求点', status: 400 };
    return { scope, projectId };
  }
  const requested = requestedIds.map(Number).filter(Number.isFinite);
  if (!requested.length) return { error: '勾选的需求点为空，请先勾选要提取的需求点', status: 400 };
  const idSet = new Set(requested);
  const scope = points.filter((point) => idSet.has(point.id));
  if (!scope.length) return { error: '勾选的需求点不属于该文档', status: 400 };
  return { scope, projectId };
}

export function toScopedPoints(scope: RequirementPointScopeRow[]) {
  return scope.map((point) => ({
    id: point.id,
    title: point.title,
    description: point.description,
    priority: point.priority,
    category: point.category as string | undefined,
    endpoint_id: point.effective_endpoint_id == null ? null : Number(point.effective_endpoint_id),
    endpoint_name: point.effective_endpoint_name || null,
  }));
}

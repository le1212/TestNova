/** 需求文档应用服务：可见性守卫、列表/端归属审查、详情装配与原文生成。 */
import { ApiError } from '../../../errors.js';
import { now } from '../../../db.js';
import { canAccessProjectAsync } from '../../../rbac.js';
import { logAudit } from '../../platform/public.js';
import { scheduleProjectIndex } from '../../../ai/rag.js';
import { matchEndpointInText, projectEndpointsAsync } from './pointNormalize.js';
import { requireProjectPermission } from './access.js';
import { buildRawFromPoints } from './rawFromPoints.js';
import { rawContentLimitError } from './write.js';
import * as requirements from '../repositories/requirements.js';
import * as requirementDocuments from '../repositories/documents.js';
import { listRequirementPointsFullAsync } from '../repositories/pointQueries.js';

function notFound(): never {
  throw new ApiError(404, '需求文档不存在', { error: 'requirement_not_found', message: '需求文档不存在' });
}

/** 以需求文档 id 寻址的子路由守卫：不存在放行给子路由自身 404；存在但非成员按 404 同形。 */
export async function assertRequirementVisible(actorId: number, requirementId: number): Promise<void> {
  const doc = await requirements.findRequirementProjectId(requirementId);
  if (doc && !(await canAccessProjectAsync(actorId, doc.project_id))) notFound();
}

export async function getRequirementDetail(actorId: number, requirementId: number): Promise<Record<string, unknown>> {
  if (!Number.isInteger(requirementId) || requirementId <= 0) notFound();
  const doc = await requirements.findRequirementDetail(requirementId);
  if (!doc) notFound();
  await requireProjectPermission(actorId, Number(doc.project_id), 'story.read', 'requirement_not_found', '需求文档不存在');
  return doc;
}

/** 列表与 :id 子路由同一口径：非成员按 404 处理，不泄露项目是否存在。 */
export async function listRequirementDocuments(
  actorId: number,
  projectId: number,
  lite: boolean,
): Promise<Array<Record<string, unknown>>> {
  if (!projectId) throw new ApiError(400, '缺少项目 ID', { error: '缺少项目 ID' });
  await requireProjectPermission(actorId, projectId, 'story.read', 'requirement_not_found', '需求文档不存在');
  if (!lite) return requirementDocuments.listRequirementDocumentsFull(projectId);
  return (await requirementDocuments.listRequirementDocumentsLite(projectId)).map((row) => ({
    ...row,
    prototype_ids: row.prototype_ids
      ? String(row.prototype_ids).split(',').map(Number).filter((id: number) => Number.isInteger(id) && id > 0)
      : [],
  }));
}

/** 端归属待确认清单：文档名命中最优先，其次该文档下用例覆盖的端。 */
export async function requirementEndpointReview(actorId: number, projectId: number) {
  await requireProjectPermission(actorId, projectId, 'story.read');
  const endpoints = await projectEndpointsAsync(projectId);
  const docs = await requirementDocuments.listRequirementEndpointReviewDocs(projectId);
  const derivedRows = await requirementDocuments.listRequirementEndpointDerived(projectId);
  return docs.filter((doc) => !doc.endpoint_id).map((doc) => {
    const derived = derivedRows.filter((row) => row.requirement_id === doc.id);
    const byName = matchEndpointInText(doc.name, endpoints);
    const suggestion = byName
      ? { endpoint_id: byName.id, endpoint_name: byName.name, source: 'name' as const }
      : derived.length
        ? { endpoint_id: derived[0].endpoint_id, endpoint_name: derived[0].endpoint_name, source: 'cases' as const, point_count: derived[0].point_count }
        : null;
    return { id: doc.id, name: doc.name, point_total: doc.point_total, suggestion, derived };
  });
}

/** 端冲突清单：文档已标端，但需求点用例覆盖了「不含文档端」的其他端。 */
export async function requirementEndpointConflicts(actorId: number, projectId: number) {
  await requireProjectPermission(actorId, projectId, 'story.read');
  return requirementDocuments.listRequirementEndpointConflicts(projectId);
}

/** 原型修复所需的最小文档上下文；不存在返回 null。 */
export async function findRequirementContext(requirementId: number): Promise<{ id: number; project_id: number; name: string; raw_content: string | null } | null> {
  const doc = await requirements.findRequirementRowAsync(requirementId);
  return doc ? {
    id: Number(doc.id),
    project_id: Number(doc.project_id),
    name: String(doc.name),
    raw_content: (doc.raw_content as string | null) ?? null,
  } : null;
}

/**
 * 从需求点生成原文：一次性快照；已有原文拒绝重复生成，全部标题为空时明确拒绝。
 */
export async function generateRequirementRawFromPoints(
  requirementId: number,
  user: { id?: number; display_name?: string; username?: string } | undefined,
): Promise<{ ok: true; raw_content: string; section_count: number; chars: number }> {
  const existing = await requirements.findRequirementRowAsync(requirementId);
  if (!existing) throw new ApiError(404, '需求文档不存在', { error: '需求文档不存在' });
  await requireProjectPermission(user?.id, Number(existing.project_id), 'story.write', 'requirement_not_found', '需求文档不存在');
  if (existing.raw_content) {
    throw new ApiError(409, '该文档已有原文，无需重复生成；如需调整请在编辑文档中修改原文', {
      error: '该文档已有原文，无需重复生成；如需调整请在编辑文档中修改原文',
    });
  }
  const points = (await listRequirementPointsFullAsync(requirementId)) as Array<{ title: string; description: string | null }>;
  const { text: raw, section_count: sectionCount } = buildRawFromPoints(existing, points);
  if (!sectionCount) {
    throw new ApiError(400, '该文档还没有可用的需求点，无法生成原文；请先添加需求点或手动粘贴原文', {
      error: '该文档还没有可用的需求点，无法生成原文；请先添加需求点或手动粘贴原文',
    });
  }
  const rawLimitError = rawContentLimitError(raw);
  if (rawLimitError) throw new ApiError(400, rawLimitError, { error: rawLimitError });
  await requirementDocuments.updateRequirementRawContent(requirementId, raw, now());
  if (existing.project_id) scheduleProjectIndex(Number(existing.project_id));
  logAudit(
    user?.display_name || user?.username,
    'req_raw_generate',
    `req:${requirementId}`,
    `从需求点生成原文：${sectionCount} 个需求点，共 ${raw.length} 字符`,
  );
  return { ok: true, raw_content: raw, section_count: sectionCount, chars: raw.length };
}

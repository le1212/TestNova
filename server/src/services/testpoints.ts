/**
 * 测试点域应用服务：承接项目门禁、归属归一化、保存编排与评审 freshness，
 * 数据访问下沉到 repositories/testpoints.ts；测试点保存与用例关联的既有领域规则
 * 复用 services/testPointSave.ts、services/testPointCaseLinking.ts。
 */
import { createHash } from 'node:crypto';
import { ApiError } from '../errors.js';
import { asyncDb, now } from '../db.js';
import { canAccessProjectAsync, hasPermissionAsync } from '../rbac.js';
import type { AuthedUser } from '../auth.js';
import { logAudit } from '../modules/platform/public.js';
import { applyTestPointCaseLinks, previewTestPointCaseLinks } from './testPointCaseLinking.js';
import { saveTestPointsForRequirement, testPointDesignPayload, TestPointSaveError } from './testPointSave.js';
import * as testPointRepository from '../modules/requirements/public.js';

export type TestPointActor = Pick<AuthedUser, 'id' | 'username' | 'display_name'>;

/** 测试点写接口的项目门禁：先确认项目可访问，再校验权限。 */
async function assertProjectAccess(actorId: number, projectId: number, permission: string): Promise<void> {
  if (!Number.isInteger(projectId) || projectId <= 0) {
    throw new ApiError(400, '缺少项目 ID', { error: '缺少项目 ID' });
  }
  if (!(await canAccessProjectAsync(actorId, projectId))) {
    throw new ApiError(404, '项目不存在或无权访问', {
      error: 'project_not_found',
      message: '项目不存在或无权访问',
    });
  }
  if (!await hasPermissionAsync(actorId, permission, projectId)) {
    throw new ApiError(403, `缺少权限：${permission}`, { error: 'permission_denied', permission });
  }
}

function requirementNotFound(): never {
  throw new ApiError(404, '需求文档不存在或不属于当前项目', { error: '需求文档不存在或不属于当前项目' });
}

function optionalQueryNumber(raw: unknown): number | null {
  return raw ? Number(raw) : null;
}

export async function listTestPoints(
  projectIdRaw: unknown,
  requirementIdRaw: unknown,
  requirementPointIdRaw: unknown,
): Promise<testPointRepository.TestPointListRow[]> {
  const projectId = Number(projectIdRaw);
  // project_id 缺失时若继续查询会把 NaN 绑定为 NULL，静默返回空列表（面板永远为 0 的坑），宁可显式报错
  if (!projectId) throw new ApiError(400, '缺少项目 ID', { error: '缺少项目 ID' });
  return testPointRepository.listTestPoints({
    projectId,
    requirementId: optionalQueryNumber(requirementIdRaw),
    requirementPointId: optionalQueryNumber(requirementPointIdRaw),
  });
}

/** 测试点批量关联已有用例（预览）：只在同一需求点下找候选，避免跨模块误挂。 */
export async function previewCaseLinks(
  actorId: number,
  body: Record<string, unknown> | undefined,
) {
  const projectId = Number(body?.project_id);
  await assertProjectAccess(actorId, projectId, 'case.write');
  const requirementId = Number(body?.requirement_id);
  if (!await testPointRepository.findRequirementInProject(requirementId, projectId)) requirementNotFound();
  // 与 apply 端点同口径的入参上限：无上限的 id 列表会撑爆 SQL 变量绑定（>2000 直接 SqliteError）
  const rawTestPointIds = Array.isArray(body?.test_point_ids) ? body.test_point_ids : [];
  if (rawTestPointIds.length > 500) {
    throw new ApiError(400, '单次最多预览 500 个测试点', { error: '单次最多预览 500 个测试点' });
  }
  return await previewTestPointCaseLinks(asyncDb, projectId, requirementId, {
    requirementPointId: body?.requirement_point_id == null ? null : Number(body.requirement_point_id),
    testPointIds: rawTestPointIds,
    minSimilarity: Number(body?.min_similarity) || undefined,
  });
}

/** 测试点批量关联已有用例（应用）：逐条复核测试点与用例的归属，幂等写入 case_test_points。 */
export async function applyCaseLinks(
  actor: TestPointActor,
  body: Record<string, unknown> | undefined,
) {
  const projectId = Number(body?.project_id);
  await assertProjectAccess(actor.id, projectId, 'case.write');
  const requirementId = Number(body?.requirement_id);
  const rawSuggestions = Array.isArray(body?.suggestions) ? body.suggestions : [];
  if (!rawSuggestions.length) {
    throw new ApiError(400, '请提供要应用的关联建议', { error: '请提供要应用的关联建议' });
  }
  if (rawSuggestions.length > 500) {
    throw new ApiError(400, '单次最多应用 500 条关联建议', { error: '单次最多应用 500 条关联建议' });
  }
  if (!await testPointRepository.findRequirementInProject(requirementId, projectId)) requirementNotFound();
  const result = await applyTestPointCaseLinks(asyncDb, projectId, requirementId, rawSuggestions);
  logAudit(
    actor.display_name || actor.username,
    'test_points_link_cases',
    `req:${requirementId}`,
    `测试点批量关联已有用例：成功 ${result.linked} 条，无效 ${result.invalid.length} 条`,
  );
  return result;
}

/**
 * 批量保存某个需求文档的测试点：带 id 的增量更新（保留人工补充与归属修正），
 * 未带 id 的新增，列表外的既有行删除。
 */
export async function replaceTestPoints(
  body: Record<string, unknown> | undefined,
): Promise<{ ok: true; count: number; points: unknown[] }> {
  const { project_id, requirement_id, points } = body || {};
  if (!project_id || !requirement_id || !Array.isArray(points)) {
    throw new ApiError(400, '项目、需求与测试点列表必填', { error: '项目、需求与测试点列表必填' });
  }
  try {
    const result = await saveTestPointsForRequirement(asyncDb, {
      project_id: Number(project_id),
      requirement_id: Number(requirement_id),
      points,
      mode: 'replace',
    });
    return { ok: true, count: result.count, points: result.points };
  } catch (error) {
    if (error instanceof TestPointSaveError) {
      throw new ApiError(error.status, String(error.payload.error || '测试点保存失败'), error.payload);
    }
    throw error;
  }
}

/** 归属校验：需求点必须属于同一份需求文档，否则视为未归类。 */
async function normalizePointLink(requirementId: number | null, rawId: unknown): Promise<number | null> {
  const pointId = Number(rawId);
  if (!pointId || requirementId == null) return null;
  const row = await testPointRepository.findRequirementPointInRequirement(pointId, Number(requirementId));
  return row ? row.id : null;
}

/** 校验画板溯源：画板必须存在（原型删除后历史行由置空保留，不做跨文档校验——溯源是弱引用）。 */
async function normalizeBoardLink(rawId: unknown): Promise<number | null> {
  const boardId = Number(rawId);
  if (!boardId) return null;
  const row = await testPointRepository.findPrototypeBoardById(boardId);
  return row ? row.id : null;
}

export async function updateTestPoint(
  actorId: number,
  testPointId: testPointRepository.TestPointId,
  body: Record<string, unknown> | undefined,
): Promise<{ ok: true }> {
  const b = body || {};
  const row = await testPointRepository.findTestPointById(testPointId);
  if (!row) throw new ApiError(404, '测试点不存在', { error: '测试点不存在' });
  const pointDoc = await testPointRepository.findRequirementProject(row.requirement_id);
  if (!pointDoc || !await canAccessProjectAsync(actorId, pointDoc.project_id)) {
    throw new ApiError(404, '测试点不存在', { error: '测试点不存在' });
  }
  // 部分更新：只覆盖请求里显式出现的字段。此前无论调用方传什么都会重写 title/category/detail，
  // 「只改归属」的调用会把整行内容清空；标题被显式传空同样视为无效，避免保存出空标题行。
  const provided = (key: string) => key in b;
  if (provided('title') && !String(b.title || '').trim()) {
    throw new ApiError(400, '测试点标题不能为空', { error: '测试点标题不能为空' });
  }
  const merged = {
    title: provided('title') ? b.title : row.title,
    category: provided('category') ? b.category : row.category,
    priority: provided('priority') ? b.priority : row.priority,
    technique: provided('technique') ? b.technique : row.technique,
    precondition: provided('precondition') ? b.precondition : row.precondition,
    method: provided('method') ? b.method : row.method,
    test_data: provided('test_data') ? b.test_data : row.test_data,
    expected: provided('expected') ? b.expected : row.expected,
    source_excerpt: provided('source_excerpt') ? b.source_excerpt : row.source_excerpt,
    source_ref: provided('source_ref') ? b.source_ref : row.source_ref,
    detail: provided('detail') ? b.detail : row.detail,
  };
  const source = provided('source') ? (b.source === 'user' ? 'user' : 'ai') : row.source;
  const design = testPointDesignPayload(merged, source === 'ai');
  const requirementPointId = provided('requirement_point_id')
    ? await normalizePointLink(row.requirement_id, b.requirement_point_id)
    : row.requirement_point_id;
  const prototypeBoardId = provided('prototype_board_id')
    ? await normalizeBoardLink(b.prototype_board_id)
    : row.prototype_board_id;
  await testPointRepository.updateTestPoint(testPointId, {
    title: design.title,
    category: design.category,
    priority: design.priority ?? null,
    technique: design.technique ?? null,
    precondition: design.precondition ?? null,
    method: design.method ?? null,
    test_data: design.test_data ?? null,
    expected: design.expected ?? null,
    source_excerpt: design.source_excerpt ?? null,
    source_ref: design.source_ref ?? null,
    detail: design.detail,
    quality_status: design.quality_status,
    source,
    requirement_point_id: requirementPointId,
    prototype_board_id: prototypeBoardId,
    updated_at: now(),
  });
  return { ok: true };
}

export async function deleteTestPoint(
  testPointId: testPointRepository.TestPointId,
): Promise<{ ok: true }> {
  await testPointRepository.deleteTestPoint(testPointId);
  return { ok: true };
}

/** 文档级测试点评审的 freshness 口径：文档、需求点、参与评审的测试点任一变化即视为过期。 */
function testPointReviewSourceHash(
  doc: testPointRepository.RequirementReviewMetaRow | undefined,
  points: testPointRepository.RequirementPointReviewMetaRow[],
  testPoints: testPointRepository.TestPointReviewSourceRow[],
): string {
  return createHash('sha256').update(JSON.stringify({
    doc: doc ? { name: doc.name, version: doc.version || '', description: doc.description || '' } : null,
    points,
    testPoints: testPoints.map((point) => ({
      title: point.title || '',
      category: point.category || '',
      detail: point.detail || '',
      requirement_point_id: point.requirement_point_id ?? null,
      priority: point.priority || '',
      technique: point.technique || '',
      precondition: point.precondition || '',
      method: point.method || '',
      test_data: point.test_data || '',
      expected: point.expected || '',
      source_excerpt: point.source_excerpt || '',
      source_ref: point.source_ref || '',
    })),
  })).digest('hex');
}

/** 文档级 AI 评审结论（持久化 + freshness）：需求文档/需求点/测试点变化后 stale = true。 */
export async function getTestPointReview(requirementIdRaw: unknown): Promise<{
  review: unknown;
  stale: boolean;
  updated_at?: string;
}> {
  const requirementId = Number(requirementIdRaw);
  if (!requirementId) {
    throw new ApiError(400, '缺少需求文档 ID', { error: '缺少需求文档 ID' });
  }
  const saved = await testPointRepository.findTestPointReview(requirementId);
  if (!saved) return { review: null, stale: false };
  let review: unknown = null;
  try { review = JSON.parse(saved.content_json || '{}'); } catch { review = null; }
  const [currentPoints, doc, points] = await Promise.all([
    testPointRepository.listTestPointsForReviewHash(requirementId),
    testPointRepository.findRequirementReviewMeta(requirementId),
    testPointRepository.listRequirementPointsReviewMeta(requirementId),
  ]);
  return {
    review,
    stale: saved.source_hash !== testPointReviewSourceHash(doc, points, currentPoints),
    updated_at: saved.updated_at,
  };
}

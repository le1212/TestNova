/** 需求点覆盖治理用例：覆盖对账处置、统计读取、存量归属与零覆盖点 AI 补齐。 */
import { logAudit } from '../modules/platform/public.js';
import { coverageSegmentHash } from './coverageReconciliation.js';
import { applyCasePointLinks, coverageSummary, listUncoveredPoints, previewCasePointLinks } from './pointCoverage.js';
import { buildDocSummaryContext } from '../ai/docSummary.js';
import { generateCases } from '../ai/agent.js';
import { AiError } from '../ai/client.js';
import {
  deleteCoverageDisposition,
  findRequirementInProject,
  findCoverageTestPointInRequirement,
  listUncoveredRequirementPointsForGeneration,
  upsertCoverageDisposition,
} from '../modules/requirements/public.js';

export interface CoverageActionResult {
  status: number;
  body: Record<string, unknown>;
}

/** 覆盖对账人工处置：把某条原文片段标记为非测试内容，或人工关联到某个测试点。 */
export async function setCoverageDisposition(input: {
  projectId: number;
  requirementId: number;
  segmentText: string;
  status: string;
  testPointId: number | null;
  segmentNo: number;
  note: string | null;
  userId: number | null;
  actorName: string;
}): Promise<CoverageActionResult> {
  const doc = await findRequirementInProject(input.requirementId, input.projectId);
  if (!doc) {
    return { status: 404, body: { error: '需求文档不存在或不属于当前项目' } };
  }
  const segmentHash = coverageSegmentHash(input.segmentText);
  if (input.status === 'clear') {
    await deleteCoverageDisposition(input.requirementId, segmentHash);
    logAudit(input.actorName, 'coverage_disposition_clear', `req:${input.requirementId}`, '清除覆盖对账人工处置');
    return { status: 200, body: { ok: true, cleared: true, segment_hash: segmentHash } };
  }
  if (input.status !== 'ignored' && input.status !== 'linked') {
    return { status: 400, body: { error: '处置类型必须是 ignored / linked / clear' } };
  }
  let testPointId: number | null = null;
  if (input.status === 'linked') {
    testPointId = input.testPointId;
    const point = Number.isInteger(testPointId) && testPointId! > 0
      ? await findCoverageTestPointInRequirement(testPointId!, input.requirementId)
      : undefined;
    if (!point) {
      return { status: 400, body: { error: '关联的测试点不存在或不属于当前需求文档' } };
    }
  }
  await upsertCoverageDisposition({
    requirementId: input.requirementId,
    segmentHash,
    segmentNo: input.segmentNo,
    segmentText: input.segmentText.slice(0, 2_000),
    status: input.status,
    testPointId,
    note: input.note,
    createdByUserId: input.userId,
  });
  logAudit(
    input.actorName,
    'coverage_disposition_set',
    `req:${input.requirementId}`,
    input.status === 'ignored' ? '标记覆盖对账片段为非测试内容' : `覆盖对账片段人工关联测试点 #${testPointId}`,
  );
  return { status: 200, body: { ok: true, segment_hash: segmentHash, status: input.status, test_point_id: testPointId } };
}

export function getCoverageSummary(projectId: number) {
  return coverageSummary(projectId);
}

export async function getUncoveredPoints(projectId: number, limit: number) {
  const rows = await listUncoveredPoints(projectId, limit);
  return { total: rows.length, limit, rows };
}

export async function getCoverageLinkPreview(projectId: number, limit: number, minSimilarity: number) {
  const startedAt = Date.now();
  const result = await previewCasePointLinks(projectId, { limit, minSimilarity });
  return { ...result, elapsed_ms: Date.now() - startedAt };
}

export async function applyCoverageLinks(
  projectId: number,
  links: Array<{ case_id: number; point_id: number }>,
  actorName: string,
) {
  const result = await applyCasePointLinks(projectId, links);
  if (result.updated) {
    logAudit(actorName, 'point_coverage_link', `project:${projectId}`, `归属 ${result.updated} 条用例到需求点（跳过 ${result.skipped}，无效 ${result.invalid.length}）`);
  }
  return result;
}

/** 零覆盖需求点 AI 补齐：复用 generateCases 管线，生成的用例带 requirement_point_id（生成即落链）。 */
export async function generateCasesForUncoveredPoints(
  projectId: number,
  requestedPointIds: readonly number[],
  actorName: string,
): Promise<CoverageActionResult> {
  const points = await listUncoveredRequirementPointsForGeneration(projectId, requestedPointIds);
  if (!points.length) {
    return { status: 404, body: { error: '所选需求点不存在或已有用例覆盖' } };
  }
  try {
    const testPoints = points.map((point) => ({
      point: String(point.title || ''),
      category: String(point.category || '功能'),
      detail: String(point.description || ''),
      requirement_point: String(point.title || ''),
    }));
    // 零覆盖点可能横跨多个需求文档：按点携带所属文档，生成侧分组注入各自的【文档理解】，
    // 不能再用 points[0] 的文档上下文覆盖全部点（会把其他文档的术语/规则喂错）。
    const pointRequirementIds = points.map((point) => Number(point.requirement_id) || null);
    const docContextById = new Map<number, string | null>();
    for (const id of new Set(pointRequirementIds.filter((id): id is number => Boolean(id)))) {
      docContextById.set(id, await buildDocSummaryContext(id) || null);
    }
    const cases = await generateCases(projectId, testPoints, {
      count: Math.max(points.length, Math.round(points.length * 1.5)),
      style: '详细',
      pointIds: points.map((point) => Number(point.id)),
      pointRequirementIds,
      docContextById,
    });
    logAudit(actorName, 'point_coverage_generate', `project:${projectId}`, `为 ${points.length} 个零覆盖需求点生成 ${cases.length} 条用例（未落库，走 /cases/import-ai 提交）`);
    return { status: 200, body: { points: points.map((point) => ({ id: point.id, title: point.title })), cases } };
  } catch (error: any) {
    if (error instanceof AiError) return { status: 502, body: { error: error.message } };
    return { status: 500, body: { error: `生成用例失败: ${error?.message || error}` } };
  }
}

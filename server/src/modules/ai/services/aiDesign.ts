/** AI 测试点/用例设计用例：需求点生成计划、查重复核与补生成编排。 */
import { asyncDb } from '../../../db.js';
import { canAccessProjectAsync } from '../../../rbac.js';
import { logAudit } from '../../platform/public.js';
import { findExistingCasesForPoints, findSimilarCases, findTitleDuplicates } from '../../cases/public.js';
import { resolveGenerationTargets } from './caseGenerationTargets.js';
import { buildDocSummaryContext } from '../../../ai/docSummary.js';
import { generateCases } from '../../../ai/agent.js';
import type { TestPoint } from '../../../ai/caseDesign.js';
import { AiError } from '../../../ai/client.js';
import {
  canManageExtractionTask,
  caseGenerationScopeOf,
  consumeExtractionTask,
  createCaseGenerationTask,
  type CaseGenerationScope,
  type ExtractionTaskRow,
} from '../../tasks/index.js';
import { listTestPointsByRequirementPointIds } from '../../requirements/public.js';
import { listRequirementPointsByIdsInProject } from '../../requirements/index.js';

export interface DesignActionError {
  status: number;
  body: Record<string, unknown>;
}

export interface RequirementPointGenerationPlan {
  points: TestPoint[];
  pointIds: Array<number | null>;
  pointRequirementIds: Array<number | null>;
  fallbackPointCount: number;
  requirementIds: number[];
}

/** 按文档构建【文档理解】：只为实际涉及的文档取缓存，缺失/未完成时返回空值由生成侧跳过。 */
export async function buildDocContexts(requirementIds: number[] | undefined): Promise<Map<number, string | null> | undefined> {
  if (!requirementIds?.length) return undefined;
  const contexts = new Map<number, string | null>();
  for (const id of requirementIds) {
    if (!Number.isInteger(id) || id <= 0 || contexts.has(id)) continue;
    contexts.set(id, (await buildDocSummaryContext(id)) || null);
  }
  return contexts;
}

/** 生成前预检的统一响应：目标需求点已落链用例清单，客户端弹窗让用户在「使用已有 / 仍要生成」间拍板。 */
export async function findDesignPrecheck(projectId: number, pointIds: Array<number | null | undefined>) {
  const existing = await findExistingCasesForPoints(projectId, pointIds);
  if (!existing.length) return null;
  return { points: existing, total_cases: existing.reduce((sum, item) => sum + item.cases.length, 0) };
}

/** 需求点 → 测试点清单：优先使用已保存测试点，缺失时以需求点标题兜底。 */
export async function buildRequirementPointGenerationPlan(
  projectId: number,
  requested: readonly number[],
): Promise<RequirementPointGenerationPlan | DesignActionError> {
  const pointRows = await listRequirementPointsByIdsInProject(projectId, requested);
  if (pointRows.length !== requested.length) {
    return { status: 400, body: { error: `有 ${requested.length - pointRows.length} 个需求点不存在或不属于当前项目，请刷新后重试` } };
  }
  const pointRowIds = pointRows.map((row) => row.id);
  const savedPoints = await listTestPointsByRequirementPointIds(projectId, pointRowIds);
  const savedByPoint = new Map<number, TestPoint[]>();
  for (const row of savedPoints) {
    const title = String(row.title || '').trim();
    if (!title) continue;
    const list = savedByPoint.get(Number(row.requirement_point_id)) || [];
    list.push({
      point: title,
      category: row.category || '功能',
      detail: row.detail || undefined,
      priority: row.priority || undefined,
      technique: row.technique || undefined,
      precondition: row.precondition || undefined,
      method: row.method || undefined,
      test_data: row.test_data || undefined,
      expected: row.expected || undefined,
      source_excerpt: row.source_excerpt || undefined,
      source_ref: row.source_ref || undefined,
      quality_status: (row.quality_status as TestPoint['quality_status']) || 'unknown',
      test_point_id: Number(row.id),
    });
    savedByPoint.set(Number(row.requirement_point_id), list);
  }

  const points: TestPoint[] = [];
  const pointIds: Array<number | null> = [];
  const pointRequirementIds: Array<number | null> = [];
  let fallbackPointCount = 0;
  for (const row of pointRows) {
    const saved = savedByPoint.get(Number(row.id)) || [];
    if (saved.length) {
      for (const item of saved) {
        points.push(item);
        pointIds.push(Number(row.id));
        pointRequirementIds.push(Number(row.requirement_id));
      }
      continue;
    }
    fallbackPointCount += 1;
    points.push({
      point: String(row.title || '').trim() || `需求点 #${row.id}`,
      category: row.category || '功能',
      detail: row.description || undefined,
    });
    pointIds.push(Number(row.id));
    pointRequirementIds.push(Number(row.requirement_id));
  }
  const requirementIds = [...new Set(pointRequirementIds.filter((id): id is number => Boolean(id)))];
  return { points, pointIds, pointRequirementIds, fallbackPointCount, requirementIds };
}

/** 同步生成用例：目标解析 → 已有用例预检 → AI 生成。 */
export async function generateDesignCases(projectId: number, body: Record<string, any>, actorName: string) {
  const targets = await resolveGenerationTargets(projectId, body.points, body.requirement_id);
  if (targets.error || !targets.points) {
    return { status: 400, body: { error: targets.error || '测试点无效' } };
  }
  if (!body.force) {
    const precheck = await findDesignPrecheck(projectId, targets.pointIds || []);
    if (precheck) return { status: 200, body: { precheck } };
  }
  const cases = await generateCases(projectId, targets.points, {
    count: Number(body.count) || undefined,
    style: body.style,
    pointIds: targets.pointIds,
    pointRequirementIds: targets.pointRequirementIds,
    docContextById: await buildDocContexts(targets.requirementIds),
  });
  logAudit(actorName, 'ai_generate_cases', `project:${projectId}`, `生成 ${cases.length} 条用例`);
  return { status: 200, body: { cases } };
}

/** 生成结果落库前查重：标题命中（精确/归一化）优先，其余条目做内容相似度比对。 */
export async function findDesignCaseDuplicates(projectId: number, cases: any[]) {
  const titles = cases.map((c: any) => String(c?.title || ''));
  const titleHits = await findTitleDuplicates(projectId, titles);
  const titleHitIndexes = new Set(titleHits.map((hit) => hit.index));
  // 标题未命中的条目再做内容相似度：标题变了但测试方向与内容大致一样的重复，标题比对覆盖不到
  const pending = cases
    .map((c: any, index: number) => ({ index, item: c }))
    .filter((entry) => !titleHitIndexes.has(entry.index) && String(entry.item?.title || '').trim());
  const similarHits = await findSimilarCases(asyncDb, projectId, pending.map((entry) => ({
    title: entry.item.title,
    precondition: entry.item.precondition,
    steps: entry.item.steps,
    expected: entry.item.expected,
  })));
  const similarByIndex = new Map(pending.map((entry, order) => [entry.index, similarHits[order]]));
  return [
    ...titleHits,
    ...pending
      .map((entry) => ({ entry, hit: similarByIndex.get(entry.index) }))
      .filter((entry): entry is { entry: typeof pending[number]; hit: NonNullable<typeof entry.hit> } => Boolean(entry.hit))
      .map(({ entry, hit }) => ({
        index: entry.index,
        case_id: hit.case_id,
        title: hit.title,
        kind: 'similar' as const,
        similarity: hit.similarity,
      })),
  ];
}

/** 任务读取权限：项目可访问且为创建者或管理员。 */
export interface DesignTaskUser {
  id: number;
  role?: string;
}

export async function canReadDesignTask(user: DesignTaskUser | undefined, row: ExtractionTaskRow): Promise<boolean> {
  if (!user || !(await canAccessProjectAsync(user.id, row.project_id))) return false;
  return canManageExtractionTask(row, user.id, String(user.role) === 'admin');
}

export interface RetryUncoveredResult {
  status: number;
  body: Record<string, unknown>;
}

/** 补生成未覆盖点：只把没有任何生成用例的需求点重新送进生成管线，避免整单重跑。 */
export async function retryUncoveredGenerationTask(
  row: ExtractionTaskRow,
  body: Record<string, any>,
  userId: number | null,
  actorName: string,
): Promise<RetryUncoveredResult> {
  const scope = caseGenerationScopeOf(row);
  if (!scope) return { status: 409, body: { error: '生成范围数据损坏，请重新发起' } };
  const cases = (() => {
    try { return JSON.parse(row.result_json || '[]'); } catch { return []; }
  })() as any[];
  // 覆盖口径下沉到测试点：test_point_index 是提交列表下标，没有它的用例不计数（对应测试点进入补生成）。
  const coveredIndexes = new Set<number>();
  for (const item of cases) {
    const index = Number(item?.test_point_index);
    if (Number.isInteger(index) && index >= 0) coveredIndexes.add(index);
  }
  const allIndexes = scope.points.map((_, index) => index);
  const requestedIndexes = Array.isArray(body?.test_point_indexes)
    ? new Set<number>(body.test_point_indexes.map(Number).filter((index: number) => Number.isInteger(index) && index >= 0))
    : null;
  const indexes = allIndexes.filter((index) => {
    if (coveredIndexes.has(index)) return false;
    if (requestedIndexes) return requestedIndexes.has(index);
    return true;
  });
  if (!indexes.length) return { status: 409, body: { error: '所有测试点都已生成用例，无需补生成' } };
  const points = indexes.map((index) => scope.points[index]);
  const pointIds = indexes.map((index) => scope.options.pointIds?.[index] ?? null);
  const pointRequirementIds = indexes.map((index) => scope.pointRequirementIds?.[index] ?? null);
  const uncoveredRequirementCount = new Set(pointIds.filter((id): id is number => Number.isInteger(Number(id)) && Number(id) > 0)).size;
  const requirementIds = [...new Set(pointRequirementIds.filter((id): id is number => Boolean(id)))];
  const requestId = normalizeClientRequestId(body?.client_request_id);
  if (body?.client_request_id && !requestId) {
    return { status: 400, body: { error: '请求标识格式不正确，请刷新后重试' } };
  }
  let created: ExtractionTaskRow;
  try {
    created = await createCaseGenerationTask(Number(row.project_id), userId, {
      origin: scope.origin || 'point_workbench',
      requirement_id: requirementIds.length === 1 ? requirementIds[0] : (scope.requirement_id || null),
      requirement_ids: requirementIds.length ? requirementIds : scope.requirement_ids,
      pointRequirementIds,
      points,
      options: {
        count: scope.options.count,
        style: scope.options.style,
        pointIds,
        context: scope.options.context,
      },
    } as CaseGenerationScope, requestId);
  } catch (error) {
    if (error instanceof AiError) return { status: 409, body: { error: error.message } };
    throw error;
  }
  await consumeExtractionTask(row.id);
  logAudit(
    actorName,
    'ai_generate_cases_retry_uncovered',
    `project:${row.project_id}`,
    `任务 #${row.id} 补生成未覆盖测试点：${points.length} 个测试点 / ${uncoveredRequirementCount} 个需求点（新任务 #${created.id}）`,
  );
  return {
    status: 200,
    body: {
      task_id: created.id,
      point_count: points.length,
      uncovered_point_count: uncoveredRequirementCount,
      uncovered_test_point_count: points.length,
    },
  };
}

/** 客户端幂等键：UUID 或同等随机串；限制长度与字符集，避免把任意文本写进唯一索引。 */
const CLIENT_REQUEST_ID_RE = /^[A-Za-z0-9._:-]{8,128}$/;

export function normalizeClientRequestId(raw: unknown): string | null {
  if (raw == null || raw === '') return null;
  const value = String(raw).trim();
  if (!CLIENT_REQUEST_ID_RE.test(value)) return null;
  return value;
}

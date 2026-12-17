/** 用例生成任务视图：进度、用例、覆盖与范围恢复信息；路由与 AI 能力共用。 */
import { asyncDb } from '../db.js';
import type { AsyncQueryable } from '../db/async.js';
import { caseGenerationScopeOf, type ExtractionTaskRow } from '../modules/tasks/index.js';
import { listRequirementPointTitlesByIds } from '../modules/requirements/public.js';

function parseTaskJson<T>(value: string | null): T | null {
  if (!value) return null;
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

export async function caseGenerationTaskView(
  row: ExtractionTaskRow,
  includePoints = false,
  includeCoverage = false,
  database: AsyncQueryable = asyncDb,
) {
  const scope = caseGenerationScopeOf(row);
  const progress = parseTaskJson<{ done: number; total: number; cases: number }>(row.progress_json) || { done: 0, total: 0, cases: 0 };
  // 本次生成覆盖的需求点：工作台按范围恢复结果时必须有这份清单，
  // 否则同一文档下其他需求点的未消费任务会被误当成当前范围的旧用例展示出来
  const scopePointIds = [...new Set((scope?.options?.pointIds || [])
    .map((id) => Number(id))
    .filter((id) => Number.isInteger(id) && id > 0))];
  const scopedRequirementIds = scope?.requirement_ids?.length
    ? scope.requirement_ids
    : row.requirement_id > 0
      ? [row.requirement_id]
      : [];
  const requirementIds = [...new Set(scopedRequirementIds
    .map(Number)
    .filter((id) => Number.isInteger(id) && id > 0))];
  let pointCoverage: Array<{ point_id: number; title: string; cases: number }> | undefined;
  let testPointCoverage: Array<{ index: number; test_point_id: number | null; title: string; requirement_point_id: number | null; cases: number }> | undefined;
  if (includeCoverage && row.status === 'succeeded' && scope) {
    const cases = parseTaskJson<any[]>(row.result_json) || [];
    const counts = new Map<number, number>();
    for (const item of cases) {
      const pointId = Number(item?.requirement_point_id);
      if (Number.isInteger(pointId) && pointId > 0) counts.set(pointId, (counts.get(pointId) || 0) + 1);
    }
    const seen = new Set<number>();
    const coverageIds: number[] = [];
    (scope.options?.pointIds || []).forEach((rawId) => {
      const pointId = Number(rawId);
      if (!Number.isInteger(pointId) || pointId <= 0 || seen.has(pointId)) return;
      seen.add(pointId);
      coverageIds.push(pointId);
    });
    // 需求点标题必须查 requirement_points：scope.points 是测试点列表，用它会显示成测试点标题
    const titleById = new Map<number, string>();
    if (coverageIds.length) {
      const rows = await listRequirementPointTitlesByIds(coverageIds, database);
      for (const item of rows) titleById.set(Number(item.id), String(item.title || ''));
    }
    pointCoverage = coverageIds.map((pointId) => ({
      point_id: pointId,
      title: titleById.get(pointId) || `需求点 #${pointId}`,
      cases: counts.get(pointId) || 0,
    }));
    // 测试点级覆盖：用例的 test_point_index 是提交列表下标，直接与 scope.points 对齐；
    // 没有 source_point 的用例不计数，对应的测试点会进入补生成范围，而不是被需求点覆盖掩盖。
    // 旧任务（本字段上线前生成）没有任何 test_point_index，不能据此判定“全部未覆盖”，保持 undefined。
    const casePointIndex = (item: any): number | null => {
      // null 不能被 Number(null)=0 当成“第 0 个测试点已覆盖”，否则旧任务会虚报 1/N 覆盖。
      if (item?.test_point_index === null || item?.test_point_index === undefined || item?.test_point_index === '') return null;
      const index = Number(item.test_point_index);
      return Number.isInteger(index) && index >= 0 ? index : null;
    };
    const hasIndexedCases = cases.some((item) => casePointIndex(item) !== null);
    if (hasIndexedCases) {
      const testPointCounts = new Map<number, number>();
      for (const item of cases) {
        const index = casePointIndex(item);
        if (index !== null) testPointCounts.set(index, (testPointCounts.get(index) || 0) + 1);
      }
      testPointCoverage = scope.points.map((point, index) => {
        const scopePointId = Number(scope.options?.pointIds?.[index]);
        return {
          index,
          test_point_id: point.test_point_id ?? null,
          title: point.point,
          requirement_point_id: Number.isInteger(scopePointId) && scopePointId > 0 ? scopePointId : null,
          cases: testPointCounts.get(index) || 0,
        };
      });
    }
  }
  return {
    id: row.id,
    project_id: row.project_id,
    status: row.status,
    error: row.error,
    progress,
    cases: row.status === 'succeeded' ? parseTaskJson<any[]>(row.result_json) || [] : null,
    failures: parseTaskJson<string[]>(row.failures_json) || [],
    origin: row.origin || scope?.origin || 'ai_panel',
    requirement_id: row.requirement_id || null,
    requirement_ids: requirementIds,
    points: includePoints ? scope?.points || [] : [],
    scope_point_ids: scopePointIds,
    point_coverage: pointCoverage,
    requirement_coverage_complete: pointCoverage ? pointCoverage.every((item) => item.cases > 0) : undefined,
    test_point_coverage: testPointCoverage,
    coverage_complete: testPointCoverage ? testPointCoverage.every((item) => item.cases > 0) : undefined,
    consumed: Boolean(row.consumed_at),
    created_at: row.created_at,
    finished_at: row.finished_at,
  };
}

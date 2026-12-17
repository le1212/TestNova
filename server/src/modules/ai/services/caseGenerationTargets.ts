/** 生成请求的测试点归一化与归属解析：同步生成、后台任务、AI 能力共用同一套口径。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import { normalizePointCategory, type TestPoint } from '../../../ai/caseDesign.js';
import { normalizeTestPointDesign } from '../../../ai/testPointDesign.js';
import { findRequirementInProject, findRequirementPointsInProject } from '../../requirements/public.js';

export interface GenerationTargets {
  error?: string;
  points?: TestPoint[];
  pointIds?: Array<number | null>;
  pointRequirementIds?: Array<number | null>;
  requirementId?: number;
  requirementIds?: number[];
}

export function normalizeGenerationPoint(raw: any): TestPoint {
  const design = normalizeTestPointDesign(raw);
  if (!design) return { point: '', category: '功能' };
  return {
    point: design.title,
    category: normalizePointCategory(design.category),
    detail: design.detail,
    priority: design.priority,
    technique: design.technique,
    precondition: design.precondition,
    method: design.method,
    test_data: design.test_data,
    expected: design.expected,
    source_excerpt: design.source_excerpt,
    source_ref: design.source_ref,
    quality_status: 'unknown',
    test_point_id: Number(raw?.test_point_id) > 0 ? Number(raw.test_point_id) : null,
  };
}

/**
 * 文档与需求点必须属于当前项目；空标题测试点与 pointIds 同步过滤，保证 source_point 序号映射不会错位。
 * 多文档时 pointRequirementIds 与 points 一一对应，生成侧据此按文档分批注入上下文；
 * requirementId 仅在单文档时有值（0 = 多文档/未归属）。
 */
export async function resolveGenerationTargets(
  projectId: number,
  rawPoints: any[],
  rawRequirementId: unknown,
  database: AsyncQueryable = asyncDb,
): Promise<GenerationTargets> {
  const points: TestPoint[] = [];
  const pointIds: Array<number | null> = [];
  for (const raw of rawPoints) {
    const point = normalizeGenerationPoint(raw);
    if (!point.point) continue;
    points.push(point);
    const pointId = Number(raw?.requirement_point_id);
    pointIds.push(Number.isInteger(pointId) && pointId > 0 ? pointId : null);
  }
  if (!points.length) return { error: '测试点标题为空' };
  const linked = [...new Set(pointIds.filter((id): id is number => Boolean(id)))];
  const pointDocById = new Map<number, number>();
  if (linked.length) {
    const rows = await findRequirementPointsInProject(linked, projectId, database);
    if (rows.length !== linked.length) return { error: '存在不属于该项目的需求点' };
    for (const row of rows) pointDocById.set(Number(row.id), Number(row.requirement_id));
  }
  const requestedRequirementId = Number(rawRequirementId) || 0;
  if (requestedRequirementId) {
    const doc = await findRequirementInProject(requestedRequirementId, projectId, database);
    if (!doc) return { error: '需求文档不属于该项目' };
    const mismatched = linked.find((id) => pointDocById.get(id) !== doc.id);
    if (mismatched) return { error: '存在不属于该需求文档的需求点' };
    // 显式文档范围下未归属的测试点也属于该文档：统一补文档 id，避免整批退化成无【文档理解】
    return {
      points,
      pointIds,
      pointRequirementIds: points.map(() => doc.id),
      requirementId: doc.id,
      requirementIds: [doc.id],
    };
  }
  const pointRequirementIds = pointIds.map((id) => (id ? pointDocById.get(id) ?? null : null));
  const requirementIds = [...new Set(pointRequirementIds.filter((id): id is number => Boolean(id)))];
  return {
    points,
    pointIds,
    pointRequirementIds,
    requirementId: requirementIds.length === 1 ? requirementIds[0] : 0,
    requirementIds,
  };
}

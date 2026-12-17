/**
 * 需求分析陈旧标记与测试点评审指纹。
 * 原实现位于 routes/requirements/staleness.ts；SQL 已下沉到 repositories/requirementPoints.ts。
 */
import { createHash } from 'node:crypto';
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import {
  listRequirementPointsFullAsync,
  markRequirementAnalysisStale as markStaleRow,
  markRequirementPointsAnalysisStale as markStaleRows,
} from '../repositories/pointQueries.js';
import { findRequirementRowAsync } from '../repositories/requirements.js';

export async function markRequirementAnalysisStale(
  requirementId: number,
  pointId?: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await markStaleRow(requirementId, pointId, database);
}

/** 批量置陈旧：应用纠偏计划等一次改动多个点的场景，合并为单条 IN 语句。 */
export async function markRequirementPointsAnalysisStale(
  requirementId: number,
  pointIds: number[],
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await markStaleRows(requirementId, pointIds, database);
}

/** 文档级测试点评审的 freshness 口径：需求文档、需求点、参与评审的测试点任一变化即视为过期。 */
export async function testPointReviewSourceHash(
  requirementId: number,
  testPoints: Array<{
    title?: string; category?: string; detail?: string; requirement_point_id?: number | null;
    priority?: string; technique?: string; precondition?: string; method?: string;
    test_data?: string; expected?: string; source_excerpt?: string; source_ref?: string;
  }> = [],
  database: AsyncQueryable = asyncDb,
): Promise<string> {
  const doc = await findRequirementRowAsync(requirementId, database);
  const points = ((await listRequirementPointsFullAsync(requirementId, database)) as any[]).map((row) => ({
    title: row.title,
    description: row.description,
    priority: row.priority,
    category: row.category,
    status: row.status,
  }));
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

/**
 * 需求点查询与状态流转数据访问：列表聚合、关联用例、状态批量更新与 AI 分析陈旧标记。
 * 需求点增改仍保留在 repositories/requirementPoints.ts。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import type { RequirementPointOwnerRow } from './points.js';

/* ---------- 需求点查询与状态流转 ---------- */

export interface ProjectPointSummaryRow {
  id: number;
  title: string;
  priority: string;
  status: string;
  requirement_id: number;
  requirement_name: string;
  [_key: string]: unknown;
}

export interface RequirementPointListRow extends RequirementPointOwnerRow {
  comment_count: number;
  case_count: number;
  point_case_count: number;
  link_covered: number;
  test_point_count: number;
}

export interface RequirementPointLinkedCaseRow {
  id: number;
  title: string;
  priority: string;
  module_name: string | null;
}

export interface RequirementPointQualityGuardRow {
  id: number;
  title: string;
  description: string | null;
  priority: string;
  category: string | null;
  project_id: number;
}

export interface RequirementPointStatusRow {
  id: number;
  requirement_id: number;
  project_id: number;
}

export async function listProjectPointSummaries(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ProjectPointSummaryRow[]> {
  return database
    .all<ProjectPointSummaryRow>(
      `SELECT p.id, p.title, p.priority, p.status, p.requirement_id, r.name AS requirement_name
       FROM requirement_points p JOIN requirements r ON r.id = p.requirement_id
       WHERE r.project_id = ? ORDER BY r.id DESC, p.sort`,
    [projectId],
  );
}

export async function listRequirementPointsWithCounts(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementPointListRow[]> {
  return database
    .all<RequirementPointListRow>(
      `SELECT p.*, (SELECT COUNT(*) FROM req_comments c WHERE c.point_id = p.id) AS comment_count,
        (SELECT COUNT(*) FROM cases c2 WHERE c2.requirement_point_id = p.id AND c2.deleted_at IS NULL) AS case_count,
        (SELECT COUNT(*) FROM cases c3 WHERE c3.requirement_point_id = p.id AND c3.deleted_at IS NULL AND c3.scenario_id IS NULL) AS point_case_count,
        CASE WHEN EXISTS (SELECT 1 FROM requirement_scenario_items si
          JOIN requirement_scenarios ss ON ss.id = si.scenario_id
          WHERE si.requirement_point_id = p.id
            AND EXISTS (SELECT 1 FROM cases ec WHERE ec.scenario_id = ss.id AND ec.deleted_at IS NULL)) THEN 1 ELSE 0 END AS link_covered,
        (SELECT COUNT(*) FROM test_points tp WHERE tp.requirement_point_id = p.id) AS test_point_count
       FROM requirement_points p WHERE p.requirement_id = ? ORDER BY p.sort, p.id`,
    [requirementId],
  );
}

export async function listRequirementPointLinkedCases(
  pointId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementPointLinkedCaseRow[]> {
  return database
    .all<RequirementPointLinkedCaseRow>(
      `SELECT c.id, c.title, c.priority, m.name AS module_name
       FROM cases c LEFT JOIN modules m ON m.id = c.module_id
       WHERE c.requirement_point_id = ? AND c.deleted_at IS NULL
       ORDER BY c.id DESC`,
    [pointId],
  );
}

export async function findRequirementPointQualityGuard(
  pointId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementPointQualityGuardRow | undefined> {
  return database.get<RequirementPointQualityGuardRow>(
    `SELECT p.id, p.title, p.description, p.priority, p.category, r.project_id
     FROM requirement_points p JOIN requirements r ON r.id = p.requirement_id
     WHERE p.id = ?`,
    [pointId],
  );
}

export async function updateRequirementPointDescription(
  pointId: number,
  description: string,
  updatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE requirement_points SET description = ?, updated_at = ? WHERE id = ?`,
    [description, updatedAt, pointId],
  );
}

export async function updateRequirementPointStatus(
  pointId: number,
  status: string,
  updatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE requirement_points SET status = ?, updated_at = ? WHERE id = ?`,
    [status, updatedAt, pointId],
  );
}

export async function listRequirementPointStatusRows(
  pointIds: number[],
  database: AsyncQueryable = asyncDb,
): Promise<RequirementPointStatusRow[]> {
  if (!pointIds.length) return [];
  return database.all<RequirementPointStatusRow>(
    `SELECT p.id, p.requirement_id, r.project_id FROM requirement_points p
     JOIN requirements r ON r.id = p.requirement_id
     WHERE p.id IN (${pointIds.map(() => '?').join(',')})`,
    [...pointIds],
  );
}

export async function updateRequirementPointStatuses(
  pointIds: number[],
  status: string,
  updatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  if (!pointIds.length) return;
  await database.run(
    `UPDATE requirement_points SET status = ?, updated_at = ?
     WHERE id IN (${pointIds.map(() => '?').join(',')})`,
    [status, updatedAt, ...pointIds],
  );
}

export async function deleteRequirementPointById(
  pointId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`DELETE FROM requirement_points WHERE id = ?`, [pointId]);
}

export async function countRequirementPoints(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const row = await database.get<{ n?: number }>(
    `SELECT COUNT(*) AS n FROM requirement_points WHERE requirement_id = ?`,
    [requirementId],
  );
  return Number(row?.n || 0);
}

export async function listRequirementPointsFullAsync(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<Record<string, unknown>>> {
  return database.all<Record<string, unknown>>(
    `SELECT * FROM requirement_points WHERE requirement_id = ? ORDER BY sort, id`,
    [requirementId],
  );
}

/* ---------- 需求点分析陈旧标记 ---------- */

export async function markRequirementAnalysisStale(
  requirementId: number,
  pointId: number | undefined,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  if (pointId === undefined) {
    await database.run(
      `UPDATE requirement_point_ai_analysis SET status = 'stale', updated_at = datetime('now','localtime')
       WHERE requirement_id = ? AND status != 'running'`,
      [requirementId],
    );
    return;
  }
  await markRequirementPointsAnalysisStale(requirementId, [pointId], database);
}

export async function markRequirementPointsAnalysisStale(
  requirementId: number,
  pointIds: number[],
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  if (!pointIds.length) return;
  await database.run(
    `UPDATE requirement_point_ai_analysis SET status = 'stale', updated_at = datetime('now','localtime')
     WHERE requirement_id = ? AND requirement_point_id IN (${pointIds.map(() => '?').join(',')}) AND status != 'running'`,
    [requirementId, ...pointIds],
  );
}

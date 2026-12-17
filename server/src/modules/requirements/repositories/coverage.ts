/**
 * 覆盖域数据访问：需求点覆盖统计、存量归属预览/应用、覆盖对账与质量摘要只读聚合。
 * 只包含 SQL 与行映射，不含业务规则与 HTTP 语义；每个函数最后一个参数可注入连接。
 *
 * 全部函数使用 AsyncQueryable；同步 better-sqlite3 入口已移除，调用方必须 await。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

/* ---------- 点级覆盖口径（全站唯一来源） ---------- */

/**
 * 点级覆盖判定 SQL 片段：E2E 用例验证流程串联，不计入需求点覆盖；
 * 链路覆盖单独统计「该点被任一已有 E2E 用例的场景经过」，两者不可互相替代。
 * 过渡：routes 仍直接引用这些片段，路由 SQL 下沉后再收回仓储内部。
 */
export function pointCaseExistsSql(pointIdExpr: string): string {
  return `EXISTS (SELECT 1 FROM cases c WHERE c.requirement_point_id = ${pointIdExpr} AND c.deleted_at IS NULL AND c.scenario_id IS NULL)`;
}

export function pointCaseCountSql(pointIdExpr: string): string {
  return `(SELECT COUNT(*) FROM cases c WHERE c.requirement_point_id = ${pointIdExpr} AND c.deleted_at IS NULL AND c.scenario_id IS NULL)`;
}

export function pointLinkCoveredSql(pointIdExpr: string): string {
  return `EXISTS (SELECT 1 FROM requirement_scenario_items si
    JOIN requirement_scenarios ss ON ss.id = si.scenario_id
    WHERE si.requirement_point_id = ${pointIdExpr}
      AND EXISTS (SELECT 1 FROM cases ec WHERE ec.scenario_id = ss.id AND ec.deleted_at IS NULL))`;
}

/* ---------- 点级覆盖统计 ---------- */

export interface PointCoverageRow {
  point_id: number;
  requirement_id: number;
  requirement_name: string;
  point_title: string;
  point_description: string | null;
  priority: string;
  /** 点级专项用例数（不含 E2E） */
  case_count: number;
  /** 该点是否被已有 E2E 用例的场景经过（链路覆盖，不等于点级覆盖） */
  link_covered: number;
}

/** 零覆盖需求点清单：无点级专项用例挂接（E2E 不计入；按优先级排序）。 */

export interface CoverageSummaryCountsRow {
  total_points: number | null;
  covered_points: number | null;
  link_covered_points: number | null;
}



export interface CaseLinkCandidateRow {
  id: number;
  external_id: string | null;
  title: string;
  precondition: string | null;
  steps: string | null;
  expected: string | null;
  module_name: string | null;
}

/** 归属预览候选：未挂接、非 E2E 的用例，附三级模块名。 */

export interface CasePointLinkCandidateRow {
  id: number;
  requirement_point_id: number | null;
}



/** 应用归属：仅更新当前为空的行（幂等由调用方在事务内按行判断）。 */

/* ---------- 覆盖对账（异步） ---------- */
export async function findCoverageTestPointInRequirement(
  testPointId: number,
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number } | undefined> {
  return database.get<{ id: number }>(
    `SELECT id FROM test_points WHERE id = ? AND requirement_id = ?`,
    [testPointId, requirementId],
  );
}
export async function deleteCoverageDisposition(
  requirementId: number,
  segmentHash: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `DELETE FROM requirement_coverage_dispositions WHERE requirement_id = ? AND segment_hash = ?`,
    [requirementId, segmentHash],
  );
}

export async function upsertCoverageDisposition(
  input: {
    requirementId: number;
    segmentHash: string;
    segmentNo: number;
    segmentText: string;
    status: 'ignored' | 'linked';
    testPointId: number | null;
    note: string | null;
    createdByUserId: number | null;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT INTO requirement_coverage_dispositions
       (requirement_id, segment_hash, segment_no, segment_text, status, test_point_id, note, created_by_user_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(requirement_id, segment_hash) DO UPDATE SET
       segment_no = excluded.segment_no, segment_text = excluded.segment_text, status = excluded.status,
       test_point_id = excluded.test_point_id, note = excluded.note, updated_at = datetime('now','localtime')`,
    [
      input.requirementId,
      input.segmentHash,
      input.segmentNo,
      input.segmentText,
      input.status,
      input.testPointId,
      input.note,
      input.createdByUserId,
    ],
  );
}

export async function listUncoveredPointsAsync(
  projectId: number,
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<PointCoverageRow[]> {
  return database.all<PointCoverageRow>(`
    SELECT p.id AS point_id, r.id AS requirement_id, r.name AS requirement_name,
      p.title AS point_title, p.description AS point_description, p.priority,
      ${pointCaseCountSql('p.id')} AS case_count,
      CASE WHEN ${pointLinkCoveredSql('p.id')} THEN 1 ELSE 0 END AS link_covered
    FROM requirement_points p
    JOIN requirements r ON r.id = p.requirement_id
    WHERE r.project_id = ?
      AND NOT ${pointCaseExistsSql('p.id')}
    ORDER BY CASE p.priority WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 WHEN 'P2' THEN 2 ELSE 3 END, r.id, p.id
    LIMIT ?
  `, [projectId, Math.max(1, Math.min(2000, limit))]);
}

export async function findCoverageSummaryCountsAsync(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<CoverageSummaryCountsRow | undefined> {
  return database.get<CoverageSummaryCountsRow>(`
    SELECT COUNT(*) AS total_points,
      SUM(CASE WHEN ${pointCaseExistsSql('p.id')} THEN 1 ELSE 0 END) AS covered_points,
      SUM(CASE WHEN ${pointLinkCoveredSql('p.id')} THEN 1 ELSE 0 END) AS link_covered_points
    FROM requirement_points p JOIN requirements r ON r.id = p.requirement_id
    WHERE r.project_id = ?
  `, [projectId]);
}

export async function countUnlinkedCasesAsync(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const row = await database.get<{ n?: number }>(`
    SELECT COUNT(*) AS n FROM cases
    WHERE project_id = ? AND deleted_at IS NULL AND requirement_point_id IS NULL AND TRIM(title) != ''
  `, [projectId]);
  return Number(row?.n || 0);
}

export async function listUnlinkedCasesForPreviewAsync(
  projectId: number,
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<CaseLinkCandidateRow[]> {
  return database.all<CaseLinkCandidateRow>(`
    SELECT c.id, c.external_id, c.title, c.precondition, c.steps, c.expected,
      COALESCE(m3.name, m2.name, m1.name) AS module_name
    FROM cases c
    LEFT JOIN modules m1 ON m1.id = c.module_id
    LEFT JOIN modules m2 ON m2.id = m1.parent_id
    LEFT JOIN modules m3 ON m3.id = m2.parent_id
    WHERE c.project_id = ? AND c.deleted_at IS NULL
      AND c.requirement_point_id IS NULL AND c.scenario_id IS NULL AND TRIM(c.title) != ''
    ORDER BY c.id
    LIMIT ?
  `, [projectId, limit]);
}

export async function findCasesForPointLinkingAsync(
  projectId: number,
  caseIds: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<CasePointLinkCandidateRow[]> {
  if (!caseIds.length) return [];
  const placeholders = caseIds.map(() => '?').join(',');
  return database.all<CasePointLinkCandidateRow>(`
    SELECT id, requirement_point_id FROM cases
    WHERE project_id = ? AND deleted_at IS NULL AND id IN (${placeholders})
  `, [projectId, ...caseIds]);
}

export async function findValidRequirementPointIdsAsync(
  projectId: number,
  pointIds: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ id: number }>> {
  if (!pointIds.length) return [];
  const placeholders = pointIds.map(() => '?').join(',');
  return database.all<{ id: number }>(`
    SELECT p.id FROM requirement_points p JOIN requirements r ON r.id = p.requirement_id
    WHERE r.project_id = ? AND p.id IN (${placeholders})
  `, [projectId, ...pointIds]);
}

export async function updateCaseRequirementPointAsync(
  caseId: number,
  pointId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE cases SET requirement_point_id = ?, updated_at = datetime('now', 'localtime') WHERE id = ?`,
    [pointId, caseId],
  );
}

/** 零覆盖点 AI 补齐：按项目与请求点读取尚未覆盖的需求点。 */
export async function listUncoveredRequirementPointsForGeneration(
  projectId: number,
  pointIds: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ id: number; title: string; description: string | null; priority: string; category: string | null; requirement_id: number }>> {
  if (!pointIds.length) return [];
  return database.all(
    `SELECT p.id, p.title, p.description, p.priority, p.category, r.id AS requirement_id
    FROM requirement_points p JOIN requirements r ON r.id = p.requirement_id
    WHERE r.project_id = ? AND p.id IN (${pointIds.map(() => '?').join(',')})
      AND NOT ${pointCaseExistsSql('p.id')}
    ORDER BY r.id, p.id`,
    [projectId, ...pointIds],
  );
}

export interface CoverageRequirementDocHashRow {
  name?: string;
  version?: string;
  raw_content?: string;
}

export interface CoverageRequirementPointRow {
  id: number;
  title: string;
  description: string | null;
  priority: string;
  category: string | null;
  status: string;
}

export interface CoverageTestPointRow {
  id: number;
  requirement_point_id: number | null;
  title: string;
  category: string | null;
  priority: string | null;
  expected: string | null;
  source_excerpt: string | null;
  detail: string | null;
}

export interface CoverageTestPointHashRow extends CoverageTestPointRow {
  source_ref: string | null;
}

export interface CoverageDispositionRow {
  segment_hash: string;
  status: 'ignored' | 'linked';
  test_point_id: number | null;
  note: string | null;
}

export interface CoverageAuditCacheRow {
  summary_json: string;
  segments_json: string;
  point_gaps_json?: string;
  case_gaps_json?: string;
}

export interface CoveragePointStatRow {
  id: number;
  title: string;
  priority: string;
  test_point_count: number;
  case_count: number;
}

export interface CoverageCaseGapRow {
  id: number;
  title: string;
  requirement_point_id: number;
  requirement_point_title: string;
  point_case_count: number;
}

export async function findRequirementDocForAuditHash(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<CoverageRequirementDocHashRow | undefined> {
  return database.get<CoverageRequirementDocHashRow>(
    `SELECT name, version, raw_content FROM requirements WHERE id = ?`,
    [requirementId],
  );
}

export async function listRequirementPointsForAudit(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<CoverageRequirementPointRow[]> {
  return database.all<CoverageRequirementPointRow>(
    `SELECT id, title, description, priority, category, status FROM requirement_points WHERE requirement_id = ? ORDER BY sort, id`,
    [requirementId],
  );
}

export async function listTestPointsForAudit(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<CoverageTestPointRow[]> {
  return database.all<CoverageTestPointRow>(
    `SELECT id, requirement_point_id, title, category, priority, expected, source_excerpt, detail
     FROM test_points WHERE requirement_id = ? ORDER BY id`,
    [requirementId],
  );
}

export async function listRequirementPointsForAuditHash(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ title: string; description: string | null; priority: string; category: string | null; status: string; sort: number }>> {
  return database.all(
    `SELECT title, description, priority, category, status, sort FROM requirement_points WHERE requirement_id = ? ORDER BY sort, id`,
    [requirementId],
  );
}

export async function listTestPointsForAuditHash(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<CoverageTestPointHashRow[]> {
  return database.all<CoverageTestPointHashRow>(
    `SELECT id, requirement_point_id, title, category, priority, expected, source_excerpt, source_ref, detail
     FROM test_points WHERE requirement_id = ? ORDER BY id`,
    [requirementId],
  );
}

export async function findCaseStatsForAuditHash(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ total: number; latest: string } | undefined> {
  return database.get<{ total: number; latest: string }>(
    `SELECT COUNT(*) AS total, COALESCE(MAX(c.updated_at), '') AS latest
     FROM cases c JOIN requirement_points p ON p.id = c.requirement_point_id
     WHERE p.requirement_id = ? AND c.deleted_at IS NULL AND c.scenario_id IS NULL`,
    [requirementId],
  );
}

export async function findLinkStatsForAuditHash(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ total: number; latest: string } | undefined> {
  return database.get<{ total: number; latest: string }>(
    `SELECT COUNT(*) AS total, COALESCE(MAX(ctp.created_at), '') AS latest
     FROM case_test_points ctp
     JOIN test_points tp ON tp.id = ctp.test_point_id
     JOIN cases c ON c.id = ctp.case_id
     WHERE tp.requirement_id = ? AND c.deleted_at IS NULL AND c.scenario_id IS NULL`,
    [requirementId],
  );
}

export async function listCoverageDispositions(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<CoverageDispositionRow[]> {
  return database.all<CoverageDispositionRow>(
    `SELECT segment_hash, status, test_point_id, note FROM requirement_coverage_dispositions WHERE requirement_id = ? ORDER BY segment_hash`,
    [requirementId],
  );
}

export async function findCoverageAuditCache(
  requirementId: number,
  sourceHash: string,
  database: AsyncQueryable = asyncDb,
): Promise<CoverageAuditCacheRow | undefined> {
  return database.get<CoverageAuditCacheRow>(
    `SELECT summary_json, segments_json, point_gaps_json, case_gaps_json
     FROM requirement_coverage_audits WHERE requirement_id = ? AND source_hash = ?`,
    [requirementId, sourceHash],
  );
}

export async function countCasesByRequirementPoint(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ point_id: number; total: number }>> {
  return database.all<{ point_id: number; total: number }>(
    `SELECT requirement_point_id AS point_id, COUNT(*) AS total
     FROM cases WHERE deleted_at IS NULL AND scenario_id IS NULL AND requirement_point_id IS NOT NULL
       AND requirement_point_id IN (SELECT id FROM requirement_points WHERE requirement_id = ?)
     GROUP BY requirement_point_id`,
    [requirementId],
  );
}

export async function listRequirementPointStats(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<CoveragePointStatRow[]> {
  return database.all<CoveragePointStatRow>(
    `SELECT p.id, p.title, p.priority,
       (SELECT COUNT(*) FROM test_points tp WHERE tp.requirement_point_id = p.id) AS test_point_count,
       (SELECT COUNT(*) FROM cases c WHERE c.requirement_point_id = p.id AND c.deleted_at IS NULL AND c.scenario_id IS NULL) AS case_count
     FROM requirement_points p WHERE p.requirement_id = ? ORDER BY p.sort, p.id`,
    [requirementId],
  );
}

export async function countTestCaseGaps(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const row = await database.get<{ total: number }>(
    `SELECT COUNT(*) AS total FROM test_points tp
     WHERE tp.requirement_id = ?
       AND NOT EXISTS (
         SELECT 1 FROM case_test_points ctp JOIN cases c ON c.id = ctp.case_id
         WHERE ctp.test_point_id = tp.id AND c.deleted_at IS NULL AND c.scenario_id IS NULL
       )`,
    [requirementId],
  );
  return Number(row?.total || 0);
}

export async function listTestCaseGaps(
  requirementId: number,
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<CoverageCaseGapRow[]> {
  return database.all<CoverageCaseGapRow>(
    `SELECT tp.id, tp.title, tp.requirement_point_id, p.title AS requirement_point_title,
       (SELECT COUNT(*) FROM cases c WHERE c.requirement_point_id = p.id AND c.deleted_at IS NULL AND c.scenario_id IS NULL) AS point_case_count
     FROM test_points tp JOIN requirement_points p ON p.id = tp.requirement_point_id
     WHERE tp.requirement_id = ?
       AND NOT EXISTS (
         SELECT 1 FROM case_test_points ctp JOIN cases c ON c.id = ctp.case_id
         WHERE ctp.test_point_id = tp.id AND c.deleted_at IS NULL AND c.scenario_id IS NULL
       )
     ORDER BY p.sort, tp.id
     LIMIT ?`,
    [requirementId, limit],
  );
}

export async function upsertCoverageAudit(
  input: {
    requirementId: number;
    projectId: number;
    sourceHash: string;
    summaryJson: string;
    segmentsJson: string;
    pointGapsJson: string;
    caseGapsJson: string;
    createdByUserId: number | null;
    updatedAt: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT INTO requirement_coverage_audits
       (requirement_id, project_id, source_hash, summary_json, segments_json, point_gaps_json, case_gaps_json, created_by_user_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(requirement_id) DO UPDATE SET
       source_hash = excluded.source_hash, summary_json = excluded.summary_json, segments_json = excluded.segments_json,
       point_gaps_json = excluded.point_gaps_json, case_gaps_json = excluded.case_gaps_json,
       created_by_user_id = excluded.created_by_user_id, updated_at = ?`,
    [
      input.requirementId, input.projectId, input.sourceHash, input.summaryJson, input.segmentsJson,
      input.pointGapsJson, input.caseGapsJson, input.createdByUserId, input.updatedAt,
    ],
  );
}


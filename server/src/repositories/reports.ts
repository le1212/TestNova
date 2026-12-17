/**
 * 测试报告数据访问：只包含 SQL 与行映射，不含参数校验、审计与 HTTP 语义。
 * 所有函数接收可选 AsyncQueryable，便于服务层在事务内复用同一连接。
 */
import { asyncDb } from '../db.js';
import type { AsyncQueryable } from '../db/async.js';

export interface ReportListRow {
  id: number;
  name: string;
  summary: string | null;
  version_id: number | null;
  round_id: number | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  version_name: string | null;
  round_name: string | null;
}

export interface ReportDetailRow extends ReportListRow {
  project_id: number;
  content: string;
}

export interface ReportListFilters {
  projectId: number;
  versionId?: number | null;
  roundId?: number | null;
  keyword?: string;
}

export interface ReportInsertInput {
  projectId: number;
  versionId: number | null;
  roundId: number | null;
  name: string;
  summary: string;
  content: string;
  createdBy: string;
  updatedAt: string;
}

export interface ReportUpdateInput {
  id: number;
  name: string;
  summary: string;
  versionId: number | null;
  roundId: number | null;
  content: string;
  updatedAt: string;
}

export async function listReports(
  filters: ReportListFilters,
  database: AsyncQueryable = asyncDb,
): Promise<ReportListRow[]> {
  const conditions = ['r.project_id = ?'];
  const params: Array<string | number> = [filters.projectId];
  if (filters.versionId) {
    conditions.push('r.version_id = ?');
    params.push(filters.versionId);
  }
  if (filters.roundId) {
    conditions.push('r.round_id = ?');
    params.push(filters.roundId);
  }
  if (filters.keyword) {
    conditions.push('(r.name LIKE ? OR r.summary LIKE ?)');
    params.push(`%${filters.keyword}%`, `%${filters.keyword}%`);
  }
  return database.all<ReportListRow>(
    `SELECT r.id, r.name, r.summary, r.version_id, r.round_id, r.created_by, r.created_at, r.updated_at,
       v.name AS version_name, rd.name AS round_name
     FROM reports r
     LEFT JOIN versions v ON v.id = r.version_id
     LEFT JOIN rounds rd ON rd.id = r.round_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY r.updated_at DESC, r.id DESC`,
    params,
  );
}

export async function insertReport(
  input: ReportInsertInput,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO reports (project_id, version_id, round_id, name, summary, content, created_by, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.projectId,
      input.versionId,
      input.roundId,
      input.name,
      input.summary,
      input.content,
      input.createdBy,
      input.updatedAt,
    ],
  );
  return Number(result.lastInsertRowid);
}

export async function findReportDetail(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<ReportDetailRow | undefined> {
  return database.get<ReportDetailRow>(
    `SELECT r.*, v.name AS version_name, rd.name AS round_name
     FROM reports r
     LEFT JOIN versions v ON v.id = r.version_id
     LEFT JOIN rounds rd ON rd.id = r.round_id
     WHERE r.id = ?`,
    [id],
  );
}

export async function findReportById(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number; project_id: number } | undefined> {
  return database.get<{ id: number; project_id: number }>(`SELECT id, project_id FROM reports WHERE id = ?`, [id]);
}

export async function findReportName(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ name: string; project_id: number } | undefined> {
  return database.get<{ name: string; project_id: number }>(`SELECT name, project_id FROM reports WHERE id = ?`, [id]);
}

export async function updateReport(
  input: ReportUpdateInput,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE reports SET name = ?, summary = ?, version_id = ?, round_id = ?, content = ?, updated_at = ? WHERE id = ?`,
    [input.name, input.summary, input.versionId, input.roundId, input.content, input.updatedAt, input.id],
  );
  return result.changes;
}

export async function deleteReport(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`DELETE FROM reports WHERE id = ?`, [id]);
  return result.changes;
}

/* ---------- 报告聚合读取：报告生成/Word 导出/验收口径共用 ---------- */

/** 轮次分端执行结果（通过/失败/阻塞/跳过四类计数），按已执行数倒序。 */
export async function listExecEndpointStatsByRound(
  roundId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ endpoint: string; passed: number; failed: number; blocked: number; skipped: number }>> {
  return database.all(
    `SELECT COALESCE(e.name, '不分端') AS endpoint,
          SUM(CASE WHEN er.result = 'passed' THEN 1 ELSE 0 END) AS passed,
          SUM(CASE WHEN er.result = 'failed' THEN 1 ELSE 0 END) AS failed,
          SUM(CASE WHEN er.result = 'blocked' THEN 1 ELSE 0 END) AS blocked,
          SUM(CASE WHEN er.result = 'skipped' THEN 1 ELSE 0 END) AS skipped
         FROM exec_records er
         LEFT JOIN project_endpoints e ON e.id = er.endpoint_id
         WHERE er.round_id = ? GROUP BY er.endpoint_id ORDER BY (passed + failed + blocked + skipped) DESC`,
    [roundId],
  );
}

export async function listFailedCasesByRound(
  roundId: number,
  database: AsyncQueryable = asyncDb,
): Promise<any[]> {
  return database.all(
    `SELECT er.round_id AS roundId, r.name AS roundName, c.title, e.name AS endpointName, er.executor, er.executed_at AS executedAt,
          er.note, d.defect_no AS defectNo, er.defect_url AS defectUrl
         FROM exec_records er
         JOIN cases c ON c.id = er.case_id
         JOIN rounds r ON r.id = er.round_id
         LEFT JOIN project_endpoints e ON e.id = er.endpoint_id
         LEFT JOIN defects d ON d.id = er.defect_id AND d.deleted_at IS NULL
         WHERE er.round_id = ? AND er.result = 'failed'
         ORDER BY er.executed_at DESC`,
    [roundId],
  );
}

/** 版本用例总数（排除已删除用例）：报告与验收共用口径。 */
export async function countActiveVersionCases(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const row = await database.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM version_cases vc
         JOIN cases c ON c.id = vc.case_id AND c.deleted_at IS NULL
         WHERE vc.version_id = ?`,
    [versionId],
  );
  return Number(row?.n || 0);
}

export async function countDistinctExecutedCasesByRounds(
  roundIds: number[],
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  if (!roundIds.length) return 0;
  const row = await database.get<{ n: number }>(
    `SELECT COUNT(DISTINCT case_id) AS n FROM exec_records
             WHERE round_id IN (${roundIds.map(() => '?').join(',')}) AND result != 'unexecuted'`,
    roundIds,
  );
  return Number(row?.n || 0);
}

/** 版本用例清单（含一级模块名）：报告未执行清单/资产口径共用。 */
export async function listVersionCasesWithModule(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<any[]> {
  return database.all(
    `SELECT c.id, c.title, c.priority, m.name AS module_name
         FROM version_cases vc JOIN cases c ON c.id = vc.case_id AND c.deleted_at IS NULL
         LEFT JOIN modules m ON m.id = c.module_id
         WHERE vc.version_id = ? ORDER BY c.priority, c.id`,
    [versionId],
  );
}

export async function listVersionCaseCountsByPriority(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ k: string | null; n: number }>> {
  return database.all<{ k: string | null; n: number }>(
    `SELECT c.priority AS k, COUNT(*) AS n FROM version_cases vc
         JOIN cases c ON c.id = vc.case_id AND c.deleted_at IS NULL
         WHERE vc.version_id = ? GROUP BY c.priority`,
    [versionId],
  );
}

export async function listVersionCaseCountsByType(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ k: string | null; n: number }>> {
  return database.all<{ k: string | null; n: number }>(
    `SELECT c.type AS k, COUNT(*) AS n FROM version_cases vc
         JOIN cases c ON c.id = vc.case_id AND c.deleted_at IS NULL
         WHERE vc.version_id = ? GROUP BY c.type`,
    [versionId],
  );
}

export async function listVersionCaseModuleCounts(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ mid: number | null; n: number }>> {
  return database.all<{ mid: number | null; n: number }>(
    `SELECT c.module_id AS mid, COUNT(*) AS n FROM version_cases vc
       JOIN cases c ON c.id = vc.case_id AND c.deleted_at IS NULL WHERE vc.version_id = ? GROUP BY c.module_id`,
    [versionId],
  );
}

export async function listRoundExecutors(
  roundId: number,
  database: AsyncQueryable = asyncDb,
): Promise<string[]> {
  const rows = await database.all<{ executor: string }>(
    `SELECT DISTINCT executor FROM exec_records WHERE round_id = ? AND executor IS NOT NULL AND executor != ''`,
    [roundId],
  );
  return rows.map((row) => row.executor);
}

export async function getRoundExecSpan(
  roundId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ a: string | null; b: string | null; c: number } | undefined> {
  return database.get<{ a: string | null; b: string | null; c: number }>(
    `SELECT MIN(executed_at) AS a, MAX(executed_at) AS b, COUNT(DISTINCT case_id) AS c FROM exec_records WHERE round_id = ?`,
    [roundId],
  );
}

/** 版本失败记录（含用例/轮次/模块/端/缺陷）：按轮次与执行时间倒序，去重由服务层完成。 */
export async function listVersionFailedRecords(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<any[]> {
  return database.all(
    `SELECT er.id, er.round_id, er.case_id, er.endpoint_id, er.executor, er.executed_at, er.note, er.defect_url,
        c.title, c.priority, r.name AS round_name, m.name AS module_name, e.name AS endpoint_name,
        d.defect_no, d.status AS defect_status
       FROM exec_records er
       JOIN cases c ON c.id = er.case_id
       JOIN rounds r ON r.id = er.round_id
       LEFT JOIN modules m ON m.id = c.module_id
       LEFT JOIN project_endpoints e ON e.id = er.endpoint_id
       LEFT JOIN defects d ON d.id = er.defect_id AND d.deleted_at IS NULL
       WHERE r.version_id = ? AND er.result = 'failed'
       ORDER BY r.id, er.executed_at DESC, er.id DESC`,
    [versionId],
  );
}

export async function listOpenDefects(
  projectId: number,
  statuses: readonly string[],
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<any[]> {
  return database.all(
    `SELECT defect_no, title, severity, priority, status, created_at FROM defects
       WHERE project_id = ? AND status IN (${statuses.map(() => '?').join(',')}) AND deleted_at IS NULL
       ORDER BY updated_at DESC LIMIT ?`,
    [projectId, ...statuses, limit],
  );
}

export async function countDefectsByStatus(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ k: string; n: number }>> {
  return database.all<{ k: string; n: number }>(
    `SELECT status AS k, COUNT(*) AS n FROM defects WHERE project_id = ? AND deleted_at IS NULL GROUP BY status`,
    [projectId],
  );
}

export async function countDefectsBySeverity(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ k: string; n: number }>> {
  return database.all<{ k: string; n: number }>(
    `SELECT severity AS k, COUNT(*) AS n FROM defects WHERE project_id = ? AND deleted_at IS NULL GROUP BY severity`,
    [projectId],
  );
}

export async function countOpenDefectsBySeverity(
  projectId: number,
  statuses: readonly string[],
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ k: string; n: number }>> {
  return database.all<{ k: string; n: number }>(
    `SELECT severity AS k, COUNT(*) AS n FROM defects
       WHERE project_id = ? AND status IN (${statuses.map(() => '?').join(',')}) AND deleted_at IS NULL
       GROUP BY severity`,
    [projectId, ...statuses],
  );
}

export async function countAutomationExecRecords(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const row = await database.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM exec_records er JOIN rounds r ON r.id = er.round_id
         WHERE r.version_id = ? AND (er.automation_run_id IS NOT NULL OR er.execution_mode = 'automation')`,
    [versionId],
  );
  return Number(row?.n || 0);
}

export async function listVersionExecutors(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<string[]> {
  const rows = await database.all<{ executor: string }>(
    `SELECT DISTINCT er.executor FROM exec_records er JOIN rounds r ON r.id = er.round_id
         WHERE r.version_id = ? AND er.executor IS NOT NULL AND er.executor != ''`,
    [versionId],
  );
  return rows.map((row) => row.executor);
}

export async function countProjectRequirements(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const row = await database.get<{ n: number }>(`SELECT COUNT(*) AS n FROM requirements WHERE project_id = ?`, [projectId]);
  return Number(row?.n || 0);
}

export async function countProjectRequirementPoints(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const row = await database.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM requirement_points p JOIN requirements r ON r.id = p.requirement_id WHERE r.project_id = ?`,
    [projectId],
  );
  return Number(row?.n || 0);
}

/** 验收口径：版本用例集内、未删除的用例 id。 */
export async function listActiveVersionCaseIds(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number[]> {
  const rows = await database.all<{ id: number }>(
    `SELECT vc.case_id AS id FROM version_cases vc
         JOIN cases c ON c.id = vc.case_id AND c.deleted_at IS NULL
         WHERE vc.version_id = ?`,
    [versionId],
  );
  return rows.map((row) => Number(row.id));
}

/** 验收口径：版本用例集内、当前启用端的（用例 × 适用端）对。 */
export async function listVersionCaseEndpointPairs(
  versionId: number,
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ case_id: number; endpoint_id: number }>> {
  return database.all<{ case_id: number; endpoint_id: number }>(
    `SELECT ce.case_id, ce.endpoint_id FROM case_endpoints ce
         JOIN version_cases vc ON vc.case_id = ce.case_id AND vc.version_id = ?
         JOIN cases c ON c.id = ce.case_id AND c.deleted_at IS NULL
         JOIN project_endpoints e ON e.id = ce.endpoint_id AND e.enabled = 1 AND e.project_id = ?`,
    [versionId, projectId],
  );
}

/** 验收口径：每个（用例 × 记录端）在版本内最后一次有效执行结果。 */
export async function listLatestAcceptanceRecords(
  versionId: number,
  validResults: readonly string[],
  database: AsyncQueryable = asyncDb,
): Promise<any[]> {
  return database.all(
    `SELECT er.id AS record_id, er.case_id, er.endpoint_id, er.result, r.name AS round_name, er.executed_at,
        c.title, c.priority, d.defect_no
       FROM exec_records er
       JOIN (
         SELECT n.case_id AS case_id, MAX(n.id) AS max_id
         FROM exec_records n
         WHERE n.version_id = ? AND n.result IN (${validResults.map(() => '?').join(',')})
         GROUP BY n.case_id, COALESCE(n.endpoint_id, 0)
       ) newest ON newest.max_id = er.id
       JOIN version_cases vc ON vc.version_id = ? AND vc.case_id = er.case_id
       JOIN cases c ON c.id = er.case_id AND c.deleted_at IS NULL
       LEFT JOIN rounds r ON r.id = er.round_id
       LEFT JOIN defects d ON d.id = er.defect_id AND d.deleted_at IS NULL
       ORDER BY er.executed_at DESC, er.id DESC`,
    [versionId, ...validResults, versionId],
  );
}

/** 报告生成：同项目/版本/轮次的既有报告（轮次为空按 null 匹配）。 */
export async function findReportByVersionRound(
  projectId: number,
  versionId: number,
  roundId: number | null,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number } | undefined> {
  return roundId
    ? database.get<{ id: number }>(
      `SELECT id FROM reports WHERE project_id = ? AND version_id = ? AND round_id = ?`,
      [projectId, versionId, roundId],
    )
    : database.get<{ id: number }>(
      `SELECT id FROM reports WHERE project_id = ? AND version_id = ? AND round_id IS NULL`,
      [projectId, versionId],
    );
}

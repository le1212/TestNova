/** 缺陷回归验证：缺陷上下文、关联用例、最近执行人与回归批次轮次。 */
import { asyncDb } from '../db.js';
import type { AsyncQueryable } from '../db/async.js';
import { placeholders, uniquePositiveIds } from './regressionShared.js';

/* ---------------- 缺陷回归验证 ---------------- */

export interface DefectRegressionContextRow {
  id: number;
  project_id: number;
  title: string;
  status: string;
  found_in_version_id: number | null;
  fixed_in_version_id: number | null;
  verifier_user_id: number | null;
  assignee_user_id: number | null;
}

export async function findDefectRegressionContext(
  defectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<DefectRegressionContextRow | undefined> {
  return database.get<DefectRegressionContextRow>(
    `SELECT id, project_id, title, status, found_in_version_id, fixed_in_version_id, verifier_user_id, assignee_user_id FROM defects WHERE id = ? AND deleted_at IS NULL`,
    [defectId],
  );
}

export interface DefectCaseRow {
  case_id: number;
}

export async function listDefectCaseIds(
  defectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number[]> {
  const rows = await database.all<DefectCaseRow>(
    `SELECT case_id FROM defect_cases WHERE defect_id = ?`,
    [defectId],
  );
  return rows.map((row) => Number(row.case_id));
}

export interface RecentExecution {
  case_id: number;
  executor: string | null;
  executor_user_id: number | null;
}

const RECENT_EXECUTOR_SQL = `
  SELECT er.case_id, er.executor AS executor, rce.executor_user_id AS executor_user_id
  FROM exec_records er
  LEFT JOIN round_case_execution rce ON rce.round_id = er.round_id AND rce.case_id = er.case_id
  WHERE er.case_id IN (__CASES__) AND er.round_id IS NOT NULL
    AND er.id = (SELECT MAX(n.id) FROM exec_records n WHERE n.round_id = er.round_id AND n.case_id = er.case_id)
`;

export async function listRecentCaseExecutors(
  caseIds: number[],
  database: AsyncQueryable = asyncDb,
): Promise<RecentExecution[]> {
  const ids = uniquePositiveIds(caseIds);
  if (!ids.length) return [];
  return database.all<RecentExecution>(
    RECENT_EXECUTOR_SQL.replace('__CASES__', placeholders(ids.length)),
    ids,
  );
}

export interface DefectRegressionEligibleCase {
  id: number;
  title: string;
  external_id: string | null;
}

const DEFECT_ELIGIBLE_CASES_SQL = `
  SELECT c.id, c.title, c.external_id
  FROM defect_cases dc JOIN cases c ON c.id = dc.case_id
  WHERE dc.defect_id = ? AND c.deleted_at IS NULL AND c.status = 'active'
  ORDER BY c.id
`;

export async function listDefectRegressionEligibleCases(
  defectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<DefectRegressionEligibleCase[]> {
  return database.all<DefectRegressionEligibleCase>(DEFECT_ELIGIBLE_CASES_SQL, [defectId]);
}

export async function findLatestProjectVersionId(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number | null> {
  const row = await database.get<{ id?: number }>(
    `SELECT id FROM versions WHERE project_id = ? ORDER BY id DESC LIMIT 1`,
    [projectId],
  );
  return row?.id ? Number(row.id) : null;
}

export async function setRoundRegressionDefect(
  roundId: number,
  defectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`UPDATE rounds SET regression_of_defect_id = ? WHERE id = ?`, [defectId, roundId]);
}

export interface DefectRegressionRoundRow {
  id: number;
  name: string;
  status: string;
  created_at: string;
  case_count: number;
}

const DEFECT_REGRESSION_ROUNDS_SQL = `
  SELECT r.id, r.name, r.status, r.created_at,
    (SELECT COUNT(*) FROM round_cases rc WHERE rc.round_id = r.id) AS case_count
  FROM rounds r WHERE r.regression_of_defect_id = ? ORDER BY r.id DESC
`;

export async function listDefectRegressionRoundRows(
  defectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<DefectRegressionRoundRow[]> {
  return database.all<DefectRegressionRoundRow>(DEFECT_REGRESSION_ROUNDS_SQL, [defectId]);
}


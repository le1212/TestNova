/** 用例仓储 · 详情读模型与执行历史/建议。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import type { CaseRow, CaseDetailRow, CaseEndpointRow, RequirementPointDetailRow, CaseHistoryRow, CaseSuggestionRow, CaseImprovementInput } from './types.js';

export async function findActiveCaseDetail(
  caseId: number | string,
  database: AsyncQueryable = asyncDb,
): Promise<CaseDetailRow | undefined> {
  return database.get<CaseDetailRow>(
    `SELECT c.*, rs.name AS scenario_name, m1.name AS module_name,
        COALESCE(m3.name, m2.name, m1.name) AS module1_name,
        CASE WHEN m3.name IS NOT NULL THEN m2.name
             WHEN m2.name IS NOT NULL THEN m1.name
             ELSE NULL END AS module2_name,
        CASE WHEN m3.name IS NOT NULL THEN m1.name ELSE NULL END AS module3_name
       FROM cases c
       LEFT JOIN requirement_scenarios rs ON rs.id = c.scenario_id
       LEFT JOIN modules m1 ON m1.id = c.module_id
       LEFT JOIN modules m2 ON m2.id = m1.parent_id
       LEFT JOIN modules m3 ON m3.id = m2.parent_id
       WHERE c.id = ? AND c.deleted_at IS NULL`,
    [caseId],
  );
}

export async function listCaseEndpoints(
  caseId: number | string,
  database: AsyncQueryable = asyncDb,
): Promise<CaseEndpointRow[]> {
  return database.all<CaseEndpointRow>(
    `SELECT e.id, e.endpoint_key, e.name FROM case_endpoints ce JOIN project_endpoints e ON e.id = ce.endpoint_id WHERE ce.case_id = ? ORDER BY e.sort, e.id`,
    [caseId],
  );
}

export async function findRequirementPointDetail(
  requirementPointId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementPointDetailRow | undefined> {
  return database.get<RequirementPointDetailRow>(
    `SELECT p.*, r.name AS requirement_name, r.version AS requirement_version,
        r.description AS requirement_description, r.raw_content AS requirement_raw_content
     FROM requirement_points p
     LEFT JOIN requirements r ON r.id = p.requirement_id WHERE p.id = ?`,
    [requirementPointId],
  );
}

export async function listCaseExecutionHistory(
  caseId: number | string,
  database: AsyncQueryable = asyncDb,
): Promise<CaseHistoryRow[]> {
  return database.all<CaseHistoryRow>(
    `SELECT er.*, v.name AS version_name, r.name AS round_name FROM exec_records er
     LEFT JOIN versions v ON v.id = er.version_id
     LEFT JOIN rounds r ON r.id = er.round_id
     WHERE er.case_id = ? ORDER BY er.executed_at DESC LIMIT 50`,
    [caseId],
  );
}

/* ---------- 可执行性检查 / AI 改进稿 ---------- */

/** 用例存在性（未删除）唯一 SQL：执行侧同步守卫复用。 */
export const ACTIVE_CASE_BY_ID_SQL = `SELECT * FROM cases WHERE id = ? AND deleted_at IS NULL`;

export async function findActiveCaseById(
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<CaseRow | undefined> {
  return database.get<CaseRow>(ACTIVE_CASE_BY_ID_SQL, [caseId]);
}

export { findDecisionRunCreatedAtRow as findDecisionRunCreatedAt } from '../../decisions/public.js';

export async function findCaseSuggestion(
  suggestionId: number,
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<CaseSuggestionRow | undefined> {
  return database.get<CaseSuggestionRow>(
    `SELECT id, output_json FROM case_ai_suggestions WHERE id = ? AND case_id = ? AND status = 'draft'`,
    [suggestionId, caseId],
  );
}

export async function updateCaseImprovement(
  caseId: number,
  input: CaseImprovementInput,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE cases SET precondition = ?, steps = ?, expected = ?, updated_at = ? WHERE id = ?`,
    [input.precondition, input.steps, input.expected, input.updatedAt, caseId],
  );
  return Number(result.changes);
}

export async function markCaseSuggestionApplied(
  suggestionId: number,
  userId: number | null,
  appliedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE case_ai_suggestions SET status = 'applied', applied_by_user_id = ?, applied_at = ? WHERE id = ?`,
    [userId, appliedAt, suggestionId],
  );
  return Number(result.changes);
}

/* ---------- 接口用例 / 接口定义（apiCaseWrite 服务） ---------- */

export const API_CASE_SELECT = 'id, project_id, name, method, url, headers, body, body_type, assertions, scripts, description, folder, definition_id, definition_hash, created_at, updated_at';
export const API_DEFINITION_SELECT = 'id, project_id, name, method, path, folder, headers, body, body_type, response_definition, description, status, content_hash, created_at, updated_at';


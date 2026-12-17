/** GitLab 匹配规则与回归批次读取。 */
import { asyncDb } from '../db.js';
import type { AsyncQueryable } from '../db/async.js';
import type { GitLabBatchRow, GitLabRuleInput, GitLabRuleRow } from './gitlabTypes.js';

/* ---------------- 匹配规则 ---------------- */

export async function listRuleRows(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<GitLabRuleRow[]> {
  return database.all<GitLabRuleRow>(`
    SELECT rr.*, m.name AS module_name, r.name AS repository_name
    FROM regression_rules rr
    LEFT JOIN modules m ON m.id = rr.module_id
    LEFT JOIN gitlab_repositories r ON r.id = rr.repository_id
    WHERE rr.project_id = ?
    ORDER BY rr.priority, rr.id
  `, [projectId]);
}

export async function findRuleById(
  ruleId: number,
  database: AsyncQueryable = asyncDb,
): Promise<GitLabRuleRow | undefined> {
  return database.get<GitLabRuleRow>(`SELECT * FROM regression_rules WHERE id = ?`, [ruleId]);
}

// GitLab 规则需要校验模块归属：经 ModTree 窄契约取数，避免本文件重新持有模块树 SQL。
export { findModuleInProject } from '../modules/modtree/public.js';

export async function findRepositoryInProject(
  repositoryId: number,
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number } | undefined> {
  return database.get<{ id: number }>(
    `SELECT id FROM gitlab_repositories WHERE id = ? AND project_id = ?`,
    [repositoryId, projectId],
  );
}

export async function insertRule(
  input: GitLabRuleInput,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`
    INSERT INTO regression_rules
      (project_id, repository_id, rule_type, pattern, module_id, include_subtree, priority, enabled, note, created_by_user_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    input.projectId,
    input.repositoryId,
    input.ruleType,
    input.pattern,
    input.moduleId,
    input.includeSubtree ? 1 : 0,
    input.priority,
    input.enabled ? 1 : 0,
    input.note,
    input.createdByUserId,
  ]);
  return result.lastInsertRowid;
}

export async function updateRule(
  ruleId: number,
  input: Omit<GitLabRuleInput, 'projectId' | 'createdByUserId'>,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`
    UPDATE regression_rules SET
      repository_id = ?, rule_type = ?, pattern = ?, module_id = ?, include_subtree = ?,
      priority = ?, enabled = ?, note = ?, updated_at = datetime('now','localtime')
    WHERE id = ?
  `, [
    input.repositoryId,
    input.ruleType,
    input.pattern,
    input.moduleId,
    input.includeSubtree ? 1 : 0,
    input.priority,
    input.enabled ? 1 : 0,
    input.note,
    ruleId,
  ]);
  return result.changes;
}

export async function deleteRule(
  ruleId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(`DELETE FROM regression_rules WHERE id = ?`, [ruleId]);
  return result.changes;
}

/* ---------------- 回归批次 ---------------- */

export async function findBatchDetail(
  batchId: number,
  database: AsyncQueryable = asyncDb,
): Promise<GitLabBatchRow | undefined> {
  return database.get<GitLabBatchRow>(`
    SELECT b.*, v.name AS version_name, r.name AS round_name, r.status AS round_status, r.phase_type, r.goal, r.scope_endpoints,
      u.display_name AS created_by_name
    FROM regression_batches b
    JOIN versions v ON v.id = b.version_id
    JOIN rounds r ON r.id = b.round_id
    LEFT JOIN users u ON u.id = b.created_by_user_id
    WHERE b.id = ?
  `, [batchId]);
}

export async function listBatchPushes(
  batchId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<Record<string, unknown>>> {
  return database.all<Record<string, unknown>>(`
    SELECT p.*, r.name AS repository_name, r.path_with_namespace
    FROM regression_batch_pushes bp
    JOIN gitlab_pushes p ON p.id = bp.push_id
    JOIN gitlab_repositories r ON r.id = p.repository_id
    WHERE bp.batch_id = ?
    ORDER BY p.pushed_at DESC
  `, [batchId]);
}

export async function listBatchCases(
  batchId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<Record<string, unknown>>> {
  return database.all<Record<string, unknown>>(`
    SELECT bc.*, c.external_id, c.title, c.priority, c.status AS case_status,
      COALESCE(m3.name, m2.name, m1.name) AS module_name
    FROM regression_batch_cases bc
    JOIN cases c ON c.id = bc.case_id
    LEFT JOIN modules m1 ON m1.id = c.module_id
    LEFT JOIN modules m2 ON m2.id = m1.parent_id
    LEFT JOIN modules m3 ON m3.id = m2.parent_id
    WHERE bc.batch_id = ?
    ORDER BY c.id
  `, [batchId]);
}

export async function findRoundById(
  roundId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number; exit_criteria?: string | null; [key: string]: unknown } | undefined> {
  return database.get<{ id: number; exit_criteria?: string | null; [key: string]: unknown }>(
    `SELECT * FROM rounds WHERE id = ?`,
    [roundId],
  );
}

export async function findVersionProjectId(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number; project_id: number } | undefined> {
  return database.get<{ id: number; project_id: number }>(
    `SELECT id, project_id FROM versions WHERE id = ?`,
    [versionId],
  );
}

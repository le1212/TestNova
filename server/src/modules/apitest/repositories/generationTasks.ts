/** API 用例生成任务数据访问（从混合用例仓储拆出）。 */
import { asyncDb } from '../../../db.js';
import { cutoffFromSqliteModifier } from '../../../db/time.js';
import type { AsyncQueryable } from '../../../db/async.js';

export interface ApiCaseGenerationTaskRow {
  id: number;
  project_id: number;
  created_by_user_id: number | null;
  status: 'running' | 'succeeded' | 'failed' | 'canceled';
  kind: 'api_case_generation';
  scope_json: string | null;
  progress_json: string | null;
  result_json: string | null;
  error: string | null;
  consumed_at: string | null;
  created_at: string;
  updated_at: string;
  request_key: string | null;
  model: string | null;
  prompt_version: string | null;
}

const API_GENERATION_TASK_SELECT = 'id, project_id, created_by_user_id, status, kind, scope_json, progress_json, result_json, error, consumed_at, created_at, updated_at, request_key, model, prompt_version';

export async function findApiGenerationTaskById(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<ApiCaseGenerationTaskRow | undefined> {
  return database.get<ApiCaseGenerationTaskRow>(
    `SELECT ${API_GENERATION_TASK_SELECT} FROM requirement_extraction_tasks WHERE id = ? AND kind = 'api_case_generation'`,
    [id],
  );
}

export async function findApiGenerationTaskByRequestKey(
  requestKey: string,
  database: AsyncQueryable = asyncDb,
): Promise<ApiCaseGenerationTaskRow | undefined> {
  return database.get<ApiCaseGenerationTaskRow>(
    `SELECT ${API_GENERATION_TASK_SELECT} FROM requirement_extraction_tasks WHERE request_key = ? AND kind = 'api_case_generation' ORDER BY id DESC LIMIT 1`,
    [requestKey],
  );
}

/** 仅 running 行可写终态，防取消/完成竞争覆盖；返回是否命中。 */
export async function finishApiGenerationTask(
  id: number,
  status: ApiCaseGenerationTaskRow['status'],
  patch: { resultJson?: string; error?: string; resultUpdatedAt: string },
  database: AsyncQueryable = asyncDb,
): Promise<boolean> {
  const info = await database.run(
    `UPDATE requirement_extraction_tasks SET status = ?, result_json = COALESCE(?, result_json), error = ?, updated_at = ?, finished_at = ? WHERE id = ? AND status = 'running'`,
    [status, patch.resultJson ?? null, patch.error ?? null, patch.resultUpdatedAt, patch.resultUpdatedAt, id],
  );
  return Number(info.changes) > 0;
}

export async function countApiCasesByDefinition(
  projectId: number,
  definitionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const row = await database.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM api_cases WHERE project_id = ? AND definition_id = ?`,
    [projectId, definitionId],
  );
  return Number(row?.n || 0);
}

export async function listApiCaseNamesByDefinition(
  projectId: number,
  definitionId: number,
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<string[]> {
  const rows = await database.all<{ name: string }>(
    `SELECT name FROM api_cases WHERE project_id = ? AND definition_id = ? LIMIT ?`,
    [projectId, definitionId, limit],
  );
  return rows.map((row) => row.name);
}

export interface ApiDefinitionContractRow {
  id: number;
  project_id: number;
  name: string;
  method: string;
  path: string;
  headers: string | null;
  body: string | null;
  body_type: string | null;
  response_definition: string | null;
  description: string | null;
  status: string;
}

export async function findApiDefinitionContractForGeneration(
  definitionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ApiDefinitionContractRow | undefined> {
  return database.get<ApiDefinitionContractRow>(
    `SELECT id, project_id, name, method, path, headers, body, body_type, response_definition, description, status FROM api_definitions WHERE id = ?`,
    [definitionId],
  );
}

export async function insertApiGenerationTask(
  input: {
    projectId: number;
    userId: number | null;
    scopeJson: string;
    progressJson: string;
    createdAt: string;
    requestKey: string | null;
    model: string;
    promptVersion: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const info = await database.run(
    `INSERT INTO requirement_extraction_tasks
      (project_id, requirement_id, created_by_user_id, status, kind, scope_json, progress_json, created_at, updated_at, request_key, origin, model, prompt_version)
      VALUES (?, 0, ?, 'running', 'api_case_generation', ?, ?, ?, ?, ?, 'definition_detail', ?, ?)`,
    [
      input.projectId, input.userId, input.scopeJson, input.progressJson, input.createdAt, input.createdAt,
      input.requestKey, input.model, input.promptVersion,
    ],
  );
  return Number(info.lastInsertRowid);
}

export async function listStaleApiGenerationTasks(
  cutoffModifier: string,
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ id: number; updated_at: string }>> {
  return database.all<{ id: number; updated_at: string }>(
    `SELECT id, updated_at FROM requirement_extraction_tasks WHERE kind = 'api_case_generation' AND status = 'running' AND updated_at < ?`,
    [cutoffFromSqliteModifier(cutoffModifier)],
  );
}

export async function listRecentApiGenerationTasks(
  projectId: number,
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<ApiCaseGenerationTaskRow[]> {
  return database.all<ApiCaseGenerationTaskRow>(
    `SELECT ${API_GENERATION_TASK_SELECT} FROM requirement_extraction_tasks WHERE kind = 'api_case_generation' AND project_id = ? ORDER BY id DESC LIMIT ?`,
    [projectId, limit],
  );
}

export async function findApiCaseName(
  projectId: number,
  name: string,
  database: AsyncQueryable = asyncDb,
): Promise<{ one: number } | undefined> {
  return database.get<{ one: number }>(
    `SELECT 1 AS one FROM api_cases WHERE project_id = ? AND name = ?`,
    [projectId, name],
  );
}

export async function insertGeneratedApiCase(
  input: {
    projectId: number;
    name: string;
    method: string;
    url: string;
    headers: string;
    body: string;
    bodyType: string;
    description: string;
    definitionId: number;
    definitionHash: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const info = await database.run(
    `INSERT INTO api_cases(project_id, name, method, url, headers, body, body_type, description, definition_id, definition_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.projectId, input.name, input.method, input.url, input.headers, input.body, input.bodyType,
      input.description, input.definitionId, input.definitionHash,
    ],
  );
  return Number(info.lastInsertRowid);
}

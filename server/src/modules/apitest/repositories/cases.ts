/** 接口测试数据访问：api_cases / api_case_folders / api_history 与 Postman 导入写入。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export interface ApiCaseRow {
  id: number;
  project_id: number;
  name: string;
  method: string;
  url: string;
  folder: string;
  headers: string;
  body: string;
  body_type: string;
  assertions: string;
  scripts: string;
  description: string;
  created_at: string;
  updated_at: string;
  [key: string]: unknown;
}

export interface ApiHistoryRow {
  id: number;
  project_id: number;
  case_id: number | null;
  name: string;
  method: string;
  url: string;
  status: number;
  duration_ms: number;
  response_size: number;
  created_at: string;
  [key: string]: unknown;
}

export async function listApiTestCaseRows(
  projectId: number,
  keyword: string,
  database: AsyncQueryable = asyncDb,
): Promise<ApiCaseRow[]> {
  const conditions = ['project_id = ?'];
  const params: Array<string | number> = [projectId];
  if (keyword) {
    conditions.push('(name LIKE ? OR url LIKE ?)');
    params.push(`%${keyword}%`, `%${keyword}%`);
  }
  return database.all<ApiCaseRow>(
    `SELECT * FROM api_cases WHERE ${conditions.join(' AND ')} ORDER BY updated_at DESC, id DESC`,
    params,
  );
}

export async function findApiTestCaseProjectId(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ project_id: number } | undefined> {
  return database.get<{ project_id: number }>(`SELECT project_id FROM api_cases WHERE id = ?`, [id]);
}

export async function deleteApiTestCaseRow(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`DELETE FROM api_cases WHERE id = ?`, [id]);
}

export async function listApiCaseFolderNames(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<string[]> {
  const rows = await database.all<{ folder: string }>(
    `SELECT folder FROM api_case_folders WHERE project_id = ? ORDER BY folder`,
    [projectId],
  );
  return rows.map((row) => row.folder);
}

export async function renameApiCasesFolderPath(
  input: { projectId: number; from: string; to: string; suffixStart: number; likePattern: string; updatedAt: string },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE api_cases SET folder = CASE WHEN folder = ? THEN ? ELSE ? || substr(folder, ?) END, updated_at = ? WHERE project_id = ? AND (folder = ? OR folder LIKE ?)`,
    [input.from, input.to, input.to, input.suffixStart, input.updatedAt, input.projectId, input.from, input.likePattern],
  );
}

export async function renameApiCaseFolderRegistryPath(
  input: { projectId: number; from: string; to: string; suffixStart: number; likePattern: string },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE api_case_folders SET folder = CASE WHEN folder = ? THEN ? ELSE ? || substr(folder, ?) END WHERE project_id = ? AND (folder = ? OR folder LIKE ?)`,
    [input.from, input.to, input.to, input.suffixStart, input.projectId, input.from, input.likePattern],
  );
}

export async function deleteApiCaseFolderRegistryPath(
  projectId: number,
  from: string,
  likePattern: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `DELETE FROM api_case_folders WHERE project_id = ? AND (folder = ? OR folder LIKE ?)`,
    [projectId, from, likePattern],
  );
}

export async function listApiHistoryRows(
  projectId: number,
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ApiHistoryRow[]> {
  const conditions: string[] = ['project_id = ?'];
  const params: number[] = [projectId];
  if (caseId) {
    conditions.push('case_id = ?');
    params.push(caseId);
  }
  return database.all<ApiHistoryRow>(
    `SELECT id, case_id, name, method, url, status, duration_ms, response_size, created_at FROM api_history WHERE ${conditions.join(' AND ')} ORDER BY id DESC LIMIT 50`,
    params,
  );
}

export async function findApiHistoryRow(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<ApiHistoryRow | undefined> {
  return database.get<ApiHistoryRow>(`SELECT * FROM api_history WHERE id = ?`, [id]);
}

export async function deleteApiHistoryRow(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`DELETE FROM api_history WHERE id = ?`, [id]);
}

export async function insertApiHistoryRecord(
  input: {
    projectId: number | null;
    caseId: number | null;
    name: string;
    method: string;
    url: string;
    status: number;
    durationMs: number;
    responseSize: number;
    responsePreview: string;
    result: string;
    assertionSummary: string | null;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO api_history (project_id, case_id, name, method, url, status, duration_ms, response_size, response_preview, result, assertion_summary) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.projectId,
      input.caseId,
      input.name,
      input.method,
      input.url,
      input.status,
      input.durationMs,
      input.responseSize,
      input.responsePreview,
      input.result,
      input.assertionSummary,
    ],
  );
  return Number(result.lastInsertRowid);
}

export async function findActiveApiDefinitionIdByMethodPath(
  projectId: number,
  method: string,
  path: string,
  database: AsyncQueryable = asyncDb,
): Promise<number | null> {
  const row = await database.get<{ id: number }>(
    `SELECT id FROM api_definitions WHERE project_id = ? AND method = ? AND path = ? AND status = 'active' LIMIT 1`,
    [projectId, method, path],
  );
  return row ? Number(row.id) : null;
}

export async function listApiCaseNames(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<string[]> {
  const rows = await database.all<{ name: string }>(`SELECT name FROM api_cases WHERE project_id = ?`, [projectId]);
  return rows.map((row) => row.name);
}

export async function findApiCaseIdByName(
  projectId: number,
  name: string,
  database: AsyncQueryable = asyncDb,
): Promise<number | null> {
  const row = await database.get<{ id: number }>(
    `SELECT id FROM api_cases WHERE project_id = ? AND name = ?`,
    [projectId, name],
  );
  return row ? Number(row.id) : null;
}

export interface PostmanApiCaseInput {
  projectId: number;
  name: string;
  method: string;
  url: string;
  headers: string;
  body: string;
  bodyType: string;
  assertions: string;
  scripts: string;
  description: string;
  folder: string;
  definitionId: number | null;
}

export async function insertPostmanApiCase(
  input: PostmanApiCaseInput,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO api_cases (project_id, name, method, url, headers, body, body_type, assertions, scripts, description, folder, definition_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.projectId,
      input.name,
      input.method,
      input.url,
      input.headers,
      input.body,
      input.bodyType,
      input.assertions,
      input.scripts,
      input.description,
      input.folder,
      input.definitionId,
    ],
  );
  return Number(result.lastInsertRowid);
}

export async function updatePostmanApiCase(
  id: number,
  input: Omit<PostmanApiCaseInput, 'projectId' | 'name'> & { updatedAt: string },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE api_cases SET method = ?, url = ?, headers = ?, body = ?, body_type = ?, assertions = ?, scripts = ?, description = ?, folder = ?, definition_id = ?, updated_at = ? WHERE id = ?`,
    [
      input.method,
      input.url,
      input.headers,
      input.body,
      input.bodyType,
      input.assertions,
      input.scripts,
      input.description,
      input.folder,
      input.definitionId,
      input.updatedAt,
      id,
    ],
  );
}

/** API 用例/定义/生成任务的共享 SELECT 片段（原 repositories/cases.ts 迁入）。 */
export const API_CASE_SELECT = 'id, project_id, name, method, url, headers, body, body_type, assertions, scripts, description, folder, definition_id, definition_hash, created_at, updated_at';
export const API_DEFINITION_SELECT = 'id, project_id, name, method, path, folder, headers, body, body_type, response_definition, description, status, content_hash, created_at, updated_at';


export interface ApiCaseWriteInput {
  name: string;
  method: string;
  url: string;
  headers: string;
  body: string;
  body_type: string;
  assertions: string;
  scripts: string;
  description: string;
  folder: string;
  definition_id: number | null;
}

export interface ApiCaseUpdateInput {
  name: string;
  method: string;
  url: string;
  headers: string;
  body: string;
  body_type: string;
  assertions: string;
  scripts: string;
  description: string;
  folder: string;
}

export interface ApiDefinitionWriteInput {
  name: string;
  method: string;
  path: string;
  folder: string;
  headers: string;
  body: string;
  body_type: string;
  response_definition: string;
  description: string;
}

export async function findApiCaseById(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<Record<string, unknown> | undefined> {
  return database.get<Record<string, unknown>>(`SELECT ${API_CASE_SELECT} FROM api_cases WHERE id = ?`, [id]);
}

export async function insertApiCase(
  projectId: number,
  input: ApiCaseWriteInput,
  definitionHash: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO api_cases (project_id, name, method, url, headers, body, body_type, assertions, scripts, description, folder, definition_id, definition_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      projectId, input.name, input.method, input.url, input.headers, input.body, input.body_type,
      input.assertions, input.scripts, input.description, input.folder, input.definition_id, definitionHash,
    ],
  );
  return Number(result.lastInsertRowid);
}

export async function updateApiCaseById(
  id: number,
  projectId: number,
  input: ApiCaseUpdateInput,
  nextDefinitionHash: string | null,
  updatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE api_cases SET name = ?, method = ?, url = ?, headers = ?, body = ?, body_type = ?, assertions = ?, scripts = ?, description = ?, folder = ?, definition_hash = COALESCE(?, definition_hash), updated_at = ? WHERE id = ? AND project_id = ?`,
    [
      input.name, input.method, input.url, input.headers, input.body, input.body_type, input.assertions,
      input.scripts, input.description, input.folder, nextDefinitionHash, updatedAt, id, projectId,
    ],
  );
  return Number(result.changes);
}

export async function findApiDefinitionById(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<Record<string, unknown> | undefined> {
  return database.get<Record<string, unknown>>(`SELECT ${API_DEFINITION_SELECT} FROM api_definitions WHERE id = ?`, [id]);
}

export async function findApiDefinitionForLink(
  id: number,
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Record<string, string> | undefined> {
  return database.get<Record<string, string>>(
    `SELECT method, path, headers, body_type, body, status FROM api_definitions WHERE id = ? AND project_id = ?`,
    [id, projectId],
  );
}

export async function findApiDefinitionContract(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<Record<string, string> | undefined> {
  return database.get<Record<string, string>>(
    `SELECT method, path, headers, body_type, body FROM api_definitions WHERE id = ?`,
    [id],
  );
}

export async function findApiDefinitionByMethodPath(
  projectId: number,
  method: string,
  path: string,
  excludeId: number | null,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number; status: string } | undefined> {
  if (excludeId == null) {
    return database.get<{ id: number; status: string }>(
      `SELECT id, status FROM api_definitions WHERE project_id = ? AND method = ? AND path = ?`,
      [projectId, method, path],
    );
  }
  return database.get<{ id: number; status: string }>(
    `SELECT id, status FROM api_definitions WHERE project_id = ? AND method = ? AND path = ? AND id != ?`,
    [projectId, method, path, excludeId],
  );
}

export async function insertApiDefinition(
  projectId: number,
  input: ApiDefinitionWriteInput,
  contentHash: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO api_definitions (project_id, name, method, path, folder, headers, body, body_type, response_definition, description, content_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      projectId, input.name, input.method, input.path, input.folder, input.headers, input.body,
      input.body_type, input.response_definition, input.description, contentHash,
    ],
  );
  return Number(result.lastInsertRowid);
}

export async function updateApiDefinitionRow(
  id: number,
  projectId: number,
  input: ApiDefinitionWriteInput,
  contentHash: string,
  updatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE api_definitions SET name = ?, method = ?, path = ?, folder = ?, headers = ?, body = ?, body_type = ?, response_definition = ?, description = ?, content_hash = ?, updated_at = ? WHERE id = ? AND project_id = ?`,
    [
      input.name, input.method, input.path, input.folder, input.headers, input.body, input.body_type,
      input.response_definition, input.description, contentHash, updatedAt, id, projectId,
    ],
  );
  return Number(result.changes);
}

export async function insertApiCaseFolder(
  projectId: number,
  folder: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`INSERT OR IGNORE INTO api_case_folders (project_id, folder) VALUES (?, ?)`, [projectId, folder]);
}

/** 软删定义复用：按新内容覆盖并重新激活。 */
export async function reactivateApiDefinition(
  id: number,
  input: ApiDefinitionWriteInput,
  contentHash: string,
  updatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE api_definitions SET name = ?, method = ?, path = ?, folder = ?, headers = ?, body = ?, body_type = ?, response_definition = ?, description = ?, status = 'active', content_hash = ?, updated_at = ? WHERE id = ?`,
    [
      input.name, input.method, input.path, input.folder, input.headers, input.body, input.body_type,
      input.response_definition, input.description, contentHash, updatedAt, id,
    ],
  );
}

export async function apiCaseNameExists(
  projectId: number,
  name: string,
  database: AsyncQueryable = asyncDb,
): Promise<boolean> {
  return Boolean(await database.get(`SELECT 1 FROM api_cases WHERE project_id = ? AND name = ?`, [projectId, name]));
}

export async function insertSpawnedApiCase(
  input: {
    projectId: number;
    name: string;
    method: string;
    path: string;
    headers: string;
    body: string;
    bodyType: string;
    description: string;
    definitionId: number;
    definitionHash: string;
    folder: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO api_cases (project_id, name, method, url, headers, body, body_type, description, definition_id, definition_hash, folder)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.projectId, input.name, input.method, input.path, input.headers, input.body, input.bodyType,
      input.description, input.definitionId, input.definitionHash, input.folder,
    ],
  );
  return Number(result.lastInsertRowid);
}

export async function updateApiCaseFromDefinition(
  caseId: number,
  projectId: number,
  input: { method: string; headers: string; body: string; bodyType: string; definitionHash: string },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE api_cases SET method = ?, headers = ?, body = ?, body_type = ?, definition_hash = ? WHERE id = ? AND project_id = ?`,
    [input.method, input.headers, input.body, input.bodyType, input.definitionHash, caseId, projectId],
  );
  return Number(result.changes);
}

/* ---------- 接口用例生成任务（同步过渡：apiCaseGenerationTasks 服务） ---------- */


/** 接口定义库数据访问：定义列表、引用关系、执行历史与 OpenAPI 导入写入。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

const DEFINITION_SELECT = 'id, project_id, name, method, path, folder, headers, body, body_type, response_definition, description, status, content_hash, created_at, updated_at';

export interface ApiDefinitionListRow {
  id: number;
  project_id: number;
  name: string;
  method: string;
  path: string;
  folder: string;
  headers: string;
  body: string;
  body_type: string;
  response_definition: string;
  description: string;
  status: string;
  content_hash: string;
  created_at: string;
  updated_at: string;
}

export async function listApiDefinitionRows(
  projectId: number,
  keyword: string,
  database: AsyncQueryable = asyncDb,
): Promise<ApiDefinitionListRow[]> {
  if (keyword) {
    return database.all<ApiDefinitionListRow>(
      `SELECT ${DEFINITION_SELECT} FROM api_definitions WHERE project_id = ? AND status = 'active' AND (name LIKE ? OR path LIKE ?) ORDER BY folder, method, path`,
      [projectId, `%${keyword}%`, `%${keyword}%`],
    );
  }
  return database.all<ApiDefinitionListRow>(
    `SELECT ${DEFINITION_SELECT} FROM api_definitions WHERE project_id = ? AND status = 'active' ORDER BY folder, method, path`,
    [projectId],
  );
}

export async function countApiCasesLinkedToDefinition(
  definitionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const row = await database.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM api_cases WHERE definition_id = ?`,
    [definitionId],
  );
  return Number(row?.n || 0);
}

export async function unlinkApiCasesFromDefinition(
  definitionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`UPDATE api_cases SET definition_id = NULL WHERE definition_id = ?`, [definitionId]);
}

export async function retireApiDefinition(
  definitionId: number,
  updatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`UPDATE api_definitions SET status = 'retired', updated_at = ? WHERE id = ?`, [updatedAt, definitionId]);
}

export async function listApiCasesForDefinition(
  projectId: number,
  definitionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<Record<string, unknown>>> {
  return database.all(
    `SELECT id, name, method, url, headers, body, body_type, folder, definition_id, definition_hash, updated_at
     FROM api_cases WHERE project_id = ? AND definition_id = ? ORDER BY updated_at DESC`,
    [projectId, definitionId],
  );
}

export async function listApiCaseReferencesForDefinition(
  projectId: number,
  definitionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ id: number; name: string; method: string; url: string; folder: string; updated_at: string }>> {
  return database.all(
    `SELECT id, name, method, url, folder, updated_at FROM api_cases WHERE project_id = ? AND definition_id = ? ORDER BY updated_at DESC LIMIT 50`,
    [projectId, definitionId],
  );
}

export async function listApiScenariosForDefinitionReferences(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ id: number; name: string; format: string; source: string; updated_at: string }>> {
  return database.all(
    `SELECT id, name, format, source, updated_at FROM automation_scenarios WHERE project_id = ? AND format = 'api' ORDER BY updated_at DESC`,
    [projectId],
  );
}

export async function listApiHistoryForDefinition(
  projectId: number,
  definitionId: number,
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<Record<string, unknown>>> {
  return database.all(
    `SELECT h.id, h.case_id, c.name AS case_name, h.status, h.result, h.duration_ms, h.response_size, h.created_at
     FROM api_history h
     JOIN api_cases c ON c.id = h.case_id
     WHERE c.project_id = ? AND c.definition_id = ?
     ORDER BY h.id DESC LIMIT ?`,
    [projectId, definitionId, limit],
  );
}

export async function findApiDefinitionForImport(
  projectId: number,
  method: string,
  path: string,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number; name: string; description: string; status: string } | undefined> {
  return database.get(
    `SELECT id, name, description, status FROM api_definitions WHERE project_id = ? AND method = ? AND path = ?`,
    [projectId, method, path],
  );
}

export async function updateImportedApiDefinition(
  id: number,
  input: { name: string; description: string; updatedAt: string },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE api_definitions SET name = ?, description = ?, status = 'active', updated_at = ? WHERE id = ?`,
    [input.name, input.description, input.updatedAt, id],
  );
}

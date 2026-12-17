/** 用例/项目/模块标识生成与回填的数据访问。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export interface ProjectIdentifierRow {
  id: number;
  code: string | null;
  name: string | null;
}

export interface ModuleIdentifierRow {
  id: number;
  name: string | null;
  code: string | null;
}

export interface CaseIdentifierRow {
  id: number;
  project_id: number;
  module_id: number | null;
  external_id: string | null;
}

export async function findProjectIdentifier(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ code: string | null; name: string | null } | undefined> {
  return database.get<{ code: string | null; name: string | null }>(
    `SELECT code, name FROM projects WHERE id = ?`,
    [projectId],
  );
}

export async function findModuleIdentifier(
  moduleId: number,
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ name: string | null; code: string | null } | undefined> {
  return database.get<{ name: string | null; code: string | null }>(
    `SELECT name, code FROM modules WHERE id = ? AND project_id = ?`,
    [moduleId, projectId],
  );
}

export async function assignCaseExternalIdIfEmpty(
  caseId: number,
  identifier: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE cases SET external_id = ? WHERE id = ? AND (external_id IS NULL OR TRIM(external_id) = '')`,
    [identifier, caseId],
  );
}

export async function listProjectIdentifiers(
  database: AsyncQueryable = asyncDb,
): Promise<ProjectIdentifierRow[]> {
  return database.all<ProjectIdentifierRow>(`SELECT id, code, name FROM projects`);
}

export async function listModuleIdentifiers(
  database: AsyncQueryable = asyncDb,
): Promise<ModuleIdentifierRow[]> {
  return database.all<ModuleIdentifierRow>(`SELECT id, name, code FROM modules`);
}

export async function listCaseIdentifiers(
  database: AsyncQueryable = asyncDb,
): Promise<CaseIdentifierRow[]> {
  return database.all<CaseIdentifierRow>(
    `SELECT id, project_id, module_id, external_id FROM cases`,
  );
}

export async function updateCaseExternalId(
  caseId: number,
  externalId: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`UPDATE cases SET external_id = ? WHERE id = ?`, [externalId, caseId]);
}

export async function updateProjectCode(
  projectId: number,
  code: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`UPDATE projects SET code = ? WHERE id = ?`, [code, projectId]);
}

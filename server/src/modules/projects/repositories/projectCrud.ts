/** 项目基础信息读写。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export interface ProjectRow {
  id: number;
  name: string;
  code: string | null;
  description: string | null;
  status: string;
  org_id?: number | null;
  created_at: string;
  updated_at: string;
}

export async function findProjectById(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<ProjectRow | undefined> {
  return database.get<ProjectRow>(`SELECT * FROM projects WHERE id = ?`, [id]);
}

export async function updateProjectInfo(
  id: number,
  input: { name: string; code: string; description: string; updatedAt: string },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE projects SET name = ?, code = ?, description = ?, updated_at = ? WHERE id = ?`,
    [input.name, input.code, input.description, input.updatedAt, id],
  );
  return result.changes;
}

export async function updateProjectEndpoint(
  id: number,
  projectId: number,
  input: { name: string; sort: number; enabled: number },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE project_endpoints SET name = ?, sort = ?, enabled = ? WHERE id = ? AND project_id = ?`,
    [input.name, input.sort, input.enabled, id, projectId],
  );
  return result.changes;
}

export async function deleteProjectById(id: number, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = await database.run(`DELETE FROM projects WHERE id = ?`, [id]);
  return result.changes;
}

export async function updateProjectStatus(
  id: number,
  status: string,
  updatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE projects SET status = ?, updated_at = ? WHERE id = ?`,
    [status, updatedAt, id],
  );
  return result.changes;
}


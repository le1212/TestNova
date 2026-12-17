/** 项目适用端与业务域：读取、绑定、删除与轮次端范围。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export interface ProjectEndpointRow {
  id: number;
  project_id: number;
  endpoint_key: string;
  name: string;
  sort: number;
  enabled: number;
  created_at: string;
}

export interface BusinessDomainRow {
  id: number;
  project_id: number;
  name: string;
  code: string | null;
  endpoint_id: number | null;
  sort: number;
  enabled: number;
  created_at: string;
}

export interface EndpointReferenceSource {
  table: string;
  column: string;
  label: string;
}

export interface EndpointRefRow {
  id: number;
}

export interface RoundScopeRow {
  id: number;
  scope_endpoints: string;
}

export async function listProjectEndpoints(
  projectId: number,
  includeDisabled: boolean,
  database: AsyncQueryable = asyncDb,
): Promise<ProjectEndpointRow[]> {
  return database.all<ProjectEndpointRow>(
    `SELECT * FROM project_endpoints WHERE project_id = ?${includeDisabled ? '' : ' AND enabled = 1'} ORDER BY sort, id`,
    [projectId],
  );
}

export async function listBusinessDomains(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<BusinessDomainRow[]> {
  return database.all<BusinessDomainRow>(
    `SELECT * FROM business_domains WHERE project_id = ? ORDER BY sort, id`,
    [projectId],
  );
}

export async function findProjectEndpointById(
  endpointId: number,
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<EndpointRefRow | undefined> {
  return database.get<EndpointRefRow>(
    `SELECT id FROM project_endpoints WHERE id = ? AND project_id = ?`,
    [endpointId, projectId],
  );
}

/** 端被真实业务数据引用时禁止删除；business_domains 的挂靠不算引用（删除时解绑）。 */
export async function findEndpointReferenceLabels(
  endpointId: number,
  sources: readonly EndpointReferenceSource[],
  database: AsyncQueryable = asyncDb,
): Promise<string[]> {
  const usedBy: string[] = [];
  for (const source of sources) {
    const row = await database.get<{ one: number }>(
      `SELECT 1 AS one FROM ${source.table} WHERE ${source.column} = ? LIMIT 1`,
      [endpointId],
    );
    if (row) usedBy.push(source.label);
  }
  return usedBy;
}

export async function detachDomainsFromEndpoint(
  endpointId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`UPDATE business_domains SET endpoint_id = NULL WHERE endpoint_id = ?`, [endpointId]);
}

export async function deleteProjectEndpoint(
  endpointId: number,
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `DELETE FROM project_endpoints WHERE id = ? AND project_id = ?`,
    [endpointId, projectId],
  );
  return result.changes;
}

export async function listRoundsWithEndpointScopes(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RoundScopeRow[]> {
  return database.all<RoundScopeRow>(
    `SELECT id, scope_endpoints FROM rounds WHERE version_id IN (SELECT id FROM versions WHERE project_id = ?)`,
    [projectId],
  );
}

export async function updateRoundScopeEndpoints(
  roundId: number,
  scopeEndpoints: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`UPDATE rounds SET scope_endpoints = ? WHERE id = ?`, [scopeEndpoints, roundId]);
}

export async function insertProjectEndpoint(
  input: { projectId: number; endpointKey: string; name: string },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO project_endpoints (project_id, endpoint_key, name, sort) VALUES (?, ?, ?, COALESCE((SELECT MAX(sort) + 1 FROM project_endpoints WHERE project_id = ?), 0))`,
    [input.projectId, input.endpointKey, input.name, input.projectId],
  );
  return result.lastInsertRowid;
}

export async function insertBusinessDomain(
  input: { projectId: number; name: string; code: string | null; endpointId: number | null },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO business_domains (project_id, name, code, endpoint_id, sort) VALUES (?, ?, ?, ?, COALESCE((SELECT MAX(sort) + 1 FROM business_domains WHERE project_id = ?), 0))`,
    [input.projectId, input.name, input.code, input.endpointId, input.projectId],
  );
  return result.lastInsertRowid;
}

/* ---------- 项目概览聚合 ---------- */


/** 用例适用端与项目端数据访问：多对多维护、批量端名与端参数解析。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export interface EndpointIdRow {
  endpoint_id: number;
}

export interface CaseEndpointPairRow {
  case_id: number;
  endpoint_id: number;
}

export interface EndpointNameRow {
  id: number;
  name: string;
}

export interface CaseEndpointNameRow {
  case_id: number;
  name: string;
}

export interface ProjectEndpointRow {
  id: number;
  endpoint_key: string;
  name: string;
  enabled: number;
}

function placeholders(values: readonly unknown[]): string {
  return values.map(() => '?').join(',');
}

export async function listCaseEndpointIds(
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number[]> {
  const rows = await database.all<EndpointIdRow>(
    `SELECT endpoint_id FROM case_endpoints WHERE case_id = ? ORDER BY endpoint_id`,
    [caseId],
  );
  return rows.map((row) => Number(row.endpoint_id));
}

export async function deleteCaseEndpoints(
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`DELETE FROM case_endpoints WHERE case_id = ?`, [caseId]);
}

export async function insertCaseEndpoint(
  caseId: number,
  endpointId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`INSERT OR IGNORE INTO case_endpoints (case_id, endpoint_id) VALUES (?, ?)`, [caseId, endpointId]);
}


/** 异步事务入口：调用方在 asyncDb.tx 内传入 tx；不自行开事务。 */
export async function replaceCaseEndpoints(
  caseId: number,
  endpointIds: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`DELETE FROM case_endpoints WHERE case_id = ?`, [caseId]);
  for (const endpointId of [...new Set(endpointIds)]) {
    await insertCaseEndpoint(caseId, Number(endpointId), database);
  }
}
export async function listCaseEndpointPairs(
  caseIds: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<CaseEndpointPairRow[]> {
  if (!caseIds.length) return [];
  return database.all<CaseEndpointPairRow>(
    `SELECT case_id, endpoint_id FROM case_endpoints WHERE case_id IN (${placeholders(caseIds)}) ORDER BY case_id, endpoint_id`,
    [...caseIds],
  );
}

export async function listEndpointNamesByIds(
  endpointIds: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<EndpointNameRow[]> {
  if (!endpointIds.length) return [];
  return database.all<EndpointNameRow>(
    `SELECT id, name FROM project_endpoints WHERE id IN (${placeholders(endpointIds)})`,
    [...endpointIds],
  );
}

export async function listCaseEndpointNames(
  caseIds: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<CaseEndpointNameRow[]> {
  if (!caseIds.length) return [];
  return database.all<CaseEndpointNameRow>(
    `SELECT ce.case_id, e.name FROM case_endpoints ce
       JOIN project_endpoints e ON e.id = ce.endpoint_id
       WHERE ce.case_id IN (${placeholders(caseIds)})
       ORDER BY e.sort, e.id`,
    [...caseIds],
  );
}

export async function listProjectEndpoints(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ProjectEndpointRow[]> {
  return database.all<ProjectEndpointRow>(
    `SELECT id, endpoint_key, name, enabled FROM project_endpoints WHERE project_id = ? ORDER BY sort, id`,
    [projectId],
  );
}

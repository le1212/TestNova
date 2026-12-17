/** 用例更新数据访问：整行读取、模块路径、整行更新与涉及端归属计数。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export interface CaseUpdateFields {
  external_id: string | null;
  module_id: number | null;
  requirement_point_id: number | null;
  endpoint_id: number | null;
  business_domain_id: number | null;
  title: string;
  priority: string;
  type: string | null;
  tags: string;
  precondition: string;
  steps: string;
  expected: string;
  author: string;
  status: string;
  custom: string;
}

export interface ModulePathRow {
  name: string;
  parent_id: number | null;
}

export async function findCaseRowById(
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<any | undefined> {
  return database.get<any>(`SELECT * FROM cases WHERE id = ?`, [caseId]);
}

export async function findModulePathRow(
  moduleId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ModulePathRow | undefined> {
  return database.get<ModulePathRow>(
    `SELECT name, parent_id FROM modules WHERE id = ?`,
    [moduleId],
  );
}

export async function updateCaseRow(
  caseId: number,
  input: CaseUpdateFields,
  updatedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE cases SET external_id = ?, module_id = ?, requirement_point_id = ?, endpoint_id = ?, business_domain_id = ?, title = ?, priority = ?, type = ?, tags = ?, precondition = ?, steps = ?, expected = ?, author = ?, status = ?, custom = ?, updated_at = ? WHERE id = ?`,
    [
      input.external_id,
      input.module_id,
      input.requirement_point_id,
      input.endpoint_id,
      input.business_domain_id,
      input.title,
      input.priority,
      input.type,
      input.tags,
      input.precondition,
      input.steps,
      input.expected,
      input.author,
      input.status,
      input.custom,
      updatedAt,
      caseId,
    ],
  );
  return Number(result.changes);
}

function placeholders(values: readonly unknown[]): string {
  return values.map(() => '?').join(',');
}

/** 涉及端归属校验：只统计同项目且已启用的端。 */
export async function countEnabledEndpoints(
  endpointIds: readonly number[],
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  if (!endpointIds.length) return 0;
  const row = await database.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM project_endpoints WHERE id IN (${placeholders(endpointIds)}) AND project_id = ? AND enabled = 1`,
    [...endpointIds, projectId],
  );
  return Number(row?.n || 0);
}

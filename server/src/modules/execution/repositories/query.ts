/** 执行记录查询数据访问：统计聚合、记录筛选、导出查询；只含 SQL 与行映射。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export const EXPORT_MAX_ROWS = 50000;

export interface RecordFilter {
  where: string;
  params: Array<string | number>;
}

const RECORD_SELECT = `
  SELECT er.id, er.case_id, er.version_id, er.round_id, er.executor, er.result, er.duration_ms,
    er.note, er.defect_url, er.defect_id, er.execution_mode, er.automation_run_id, d.defect_no, d.status AS defect_status, er.executed_at, c.title AS case_title, c.external_id, er.endpoint_id, e.name AS endpoint_name,
    v.name AS version_name, r.name AS round_name,
    COALESCE(m3.name, m2.name, m1.name) AS module1_name,
    CASE WHEN m3.name IS NOT NULL THEN m2.name
         WHEN m2.name IS NOT NULL THEN m1.name
         ELSE NULL END AS module2_name,
    CASE WHEN m3.name IS NOT NULL THEN m1.name ELSE NULL END AS module3_name
  FROM exec_records er
  JOIN cases c ON c.id = er.case_id
  LEFT JOIN versions v ON v.id = er.version_id
  LEFT JOIN rounds r ON r.id = er.round_id
  LEFT JOIN defects d ON d.id = er.defect_id
  LEFT JOIN project_endpoints e ON e.id = er.endpoint_id
  LEFT JOIN modules m1 ON m1.id = c.module_id
  LEFT JOIN modules m2 ON m2.id = m1.parent_id
  LEFT JOIN modules m3 ON m3.id = m2.parent_id`;

/** /records 与 /records/export 共用同一套筛选，保证两端口径不漂移。 */
export function buildRecordFilter(query: Record<string, unknown>): RecordFilter {
  const conds: string[] = [];
  const params: Array<string | number> = [];
  if (query.project_id) {
    conds.push('c.project_id = ?');
    params.push(Number(query.project_id));
  }
  if (query.version_id) {
    conds.push('er.version_id = ?');
    params.push(Number(query.version_id));
  }
  if (query.round_id) {
    conds.push('er.round_id = ?');
    params.push(Number(query.round_id));
  }
  if (query.result && query.result !== 'all') {
    conds.push('er.result = ?');
    params.push(String(query.result));
  }
  if (query.endpoint_id && query.endpoint_id !== 'all') {
    conds.push('COALESCE(er.endpoint_id, 0) = ?');
    params.push(Number(query.endpoint_id) || 0);
  }
  if (query.executor) {
    conds.push('er.executor LIKE ?');
    params.push(`%${query.executor}%`);
  }
  if (query.keyword) {
    conds.push(`(c.title LIKE ? OR c.external_id LIKE ? OR er.note LIKE ?)`);
    const keyword = `%${String(query.keyword)}%`;
    params.push(keyword, keyword, keyword);
  }
  if (query.start_date) {
    conds.push('er.executed_at >= ?');
    params.push(String(query.start_date) + ' 00:00:00');
  }
  if (query.end_date) {
    conds.push('er.executed_at <= ?');
    params.push(String(query.end_date) + ' 23:59:59');
  }
  return { where: conds.length ? `WHERE ${conds.join(' AND ')}` : '', params };
}

export async function projectExecutionStats(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ by_result: unknown[]; by_module: unknown[] }> {
  const byResult = await listProjectExecStats(projectId, database);
  const byModule = await database.all(
    `SELECT COALESCE(m.name, '未分类') AS module, er.result, COUNT(*) AS n
     FROM exec_records er JOIN cases c ON c.id = er.case_id
     LEFT JOIN modules m ON m.id = c.module_id
     WHERE c.project_id = ? GROUP BY module, er.result`,
    [projectId],
  );
  return { by_result: byResult, by_module: byModule };
}

export async function countVersionCases(versionId: number, database: AsyncQueryable = asyncDb): Promise<number> {
  const row = await database.get<{ n: number }>(`SELECT COUNT(*) AS n FROM version_cases WHERE version_id = ?`, [versionId]);
  return Number(row?.n || 0);
}

export async function listVersionRounds(versionId: number, database: AsyncQueryable = asyncDb): Promise<any[]> {
  return database.all(`SELECT * FROM rounds WHERE version_id = ? ORDER BY id`, [versionId]);
}

/** 多轮结果分布：统计页/报告共用，替代逐轮 N+1。 */
export async function listExecResultCountsByRoundIds(
  roundIds: number[],
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ round_id: number; result: string; n: number }>> {
  if (!roundIds.length) return [];
  return database.all(
    `SELECT round_id, result, COUNT(*) AS n FROM exec_records WHERE round_id IN (${roundIds.map(() => '?').join(',')}) GROUP BY round_id, result`,
    roundIds,
  );
}

export async function listExecResultCountsByRoundId(
  roundId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ result: string; n: number }>> {
  return database.all<{ result: string; n: number }>(
    `SELECT result, COUNT(*) AS n FROM exec_records WHERE round_id = ? GROUP BY result`,
    [roundId],
  );
}

export interface EndpointStatRow {
  endpoint: string;
  passed: number;
  failed: number;
  executed: number;
}

export async function listEndpointStatsByVersionId(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<EndpointStatRow[]> {
  return database.all<EndpointStatRow>(
    `SELECT COALESCE(e.name, '不分端') AS endpoint,
      SUM(CASE WHEN er.result = 'passed' THEN 1 ELSE 0 END) AS passed,
      SUM(CASE WHEN er.result = 'failed' THEN 1 ELSE 0 END) AS failed,
      SUM(CASE WHEN er.result IN ('passed','failed','blocked','skipped') THEN 1 ELSE 0 END) AS executed
     FROM exec_records er
     LEFT JOIN project_endpoints e ON e.id = er.endpoint_id
     WHERE er.round_id IN (SELECT id FROM rounds WHERE version_id = ?)
     GROUP BY er.endpoint_id ORDER BY executed DESC`,
    [versionId],
  );
}

export async function listProjectExecStats(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ result: string; n: number }>> {
  return database.all<{ result: string; n: number }>(
    `SELECT er.result, COUNT(*) AS n FROM exec_records er
     JOIN cases c ON c.id = er.case_id WHERE c.project_id = ?
     GROUP BY er.result`,
    [projectId],
  );
}

export async function listVersionFailedCases(versionId: number, database: AsyncQueryable = asyncDb): Promise<any[]> {
  return database.all(
    `SELECT c.id, c.title, m.name AS module_name, er.note, er.executed_at, er.round_id, r.name AS round_name, e.name AS endpoint_name
     FROM exec_records er
     JOIN cases c ON c.id = er.case_id
     LEFT JOIN modules m ON m.id = c.module_id
     JOIN rounds r ON r.id = er.round_id
     LEFT JOIN project_endpoints e ON e.id = er.endpoint_id
     WHERE er.round_id IN (SELECT id FROM rounds WHERE version_id = ?) AND er.result = 'failed'
     ORDER BY er.executed_at DESC LIMIT 200`,
    [versionId],
  );
}

export async function countExecutionRecords(filter: RecordFilter, database: AsyncQueryable = asyncDb): Promise<number> {
  const row = await database.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM exec_records er JOIN cases c ON c.id = er.case_id ${filter.where}`,
    filter.params,
  );
  return Number(row?.n || 0);
}

export async function listExecutionRecords(
  filter: RecordFilter,
  limit: number,
  offset: number,
  database: AsyncQueryable = asyncDb,
): Promise<any[]> {
  return database.all(
    `${RECORD_SELECT} ${filter.where} ORDER BY er.executed_at DESC LIMIT ? OFFSET ?`,
    [...filter.params, limit, offset],
  );
}

export async function summarizeExecutionRecords(
  filter: RecordFilter,
  database: AsyncQueryable = asyncDb,
): Promise<any[]> {
  return database.all(
    `SELECT er.result, COUNT(*) AS n FROM exec_records er JOIN cases c ON c.id = er.case_id ${filter.where} GROUP BY er.result`,
    filter.params,
  );
}

export async function exportExecutionRecords(
  filter: RecordFilter,
  maxRows: number = EXPORT_MAX_ROWS,
  database: AsyncQueryable = asyncDb,
): Promise<any[]> {
  return database.all(
    `${RECORD_SELECT} ${filter.where} ORDER BY er.executed_at DESC LIMIT ${Number(maxRows)}`,
    filter.params,
  );
}

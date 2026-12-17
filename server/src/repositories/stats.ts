/**
 * 统计与报告数据访问：集中版本统计、轮次聚合、模块/端聚合与报告明细 SQL。
 * 只包含 SQL 与行映射，不含业务规则与 HTTP 语义；每个函数最后一个参数可注入连接，
 * 便于服务层在 asyncDb.tx 事务内复用同一连接。
 */
import { asyncDb } from '../db.js';
import type { AsyncQueryable } from '../db/async.js';
import { listVersionRounds } from '../modules/execution/index.js';

export interface VersionRow {
  id: number;
  project_id: number;
  name: string;
  code: string | null;
  owner: string | null;
  description: string | null;
  plan_start: string | null;
  plan_end: string | null;
  status: string;
  created_by_user_id: number | null;
  created_at: string;
}

export interface RoundRow {
  id: number;
  version_id: number;
  name: string;
  status: string;
  created_by: string | null;
  created_at: string;
}

export interface ModuleStatRow {
  module: string;
  passed: number;
  failed: number;
  executed: number;
}

export interface EndpointStatRow {
  endpoint: string;
  passed: number;
  failed: number;
  executed: number;
}

export interface UnexecutedCaseRow {
  id: number;
  title: string;
  priority: string;
  module_name: string | null;
}

export interface VersionFailedCaseRow {
  id: number;
  title: string;
  module_name: string | null;
  note: string | null;
  executed_at: string;
  round_name: string;
  endpoint_name: string | null;
}

export interface RoundFailedCaseRow {
  id: number;
  title: string;
  note: string | null;
  defect_url: string | null;
  executed_at: string;
  executor: string | null;
  endpoint_name: string | null;
}

export async function findVersionByIdSync(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<VersionRow | undefined> {
  return database.get<VersionRow>(`SELECT * FROM versions WHERE id = ?`, [versionId]);
}

/** 版本轮次：唯一实现在 executionQuery.ts，保持既有 RoundRow 返回形状。 */
export async function listRoundsByVersionId(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RoundRow[]> {
  return listVersionRounds(versionId, database);
}

/**
 * 过渡：报告生成链路（reportGenerator/reportDocx，本批禁改）仍从 stats 导入；
 * 唯一实现在 executionQuery.ts，避免同一 SQL 两份。
 */
export { listExecResultCountsByRoundId } from '../modules/execution/index.js';

export async function listModuleStatsByVersionId(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ModuleStatRow[]> {
  return database.all<ModuleStatRow>(
    `SELECT COALESCE(m.name, '未分类') AS module,
        SUM(CASE WHEN er.result = 'passed' THEN 1 ELSE 0 END) AS passed,
        SUM(CASE WHEN er.result = 'failed' THEN 1 ELSE 0 END) AS failed,
        SUM(CASE WHEN er.result IN ('passed','failed','blocked','skipped') THEN 1 ELSE 0 END) AS executed
       FROM exec_records er
       JOIN cases c ON c.id = er.case_id
       LEFT JOIN modules m ON m.id = c.module_id
       WHERE er.round_id IN (SELECT id FROM rounds WHERE version_id = ?)
       GROUP BY module ORDER BY executed DESC`,
    [versionId],
  );
}

export async function listUnexecutedCasesByVersionId(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<UnexecutedCaseRow[]> {
  return database.all<UnexecutedCaseRow>(
    `SELECT c.id, c.title, c.priority, m.name AS module_name
       FROM version_cases vc JOIN cases c ON c.id = vc.case_id
       LEFT JOIN modules m ON m.id = c.module_id
       WHERE vc.version_id = ? AND c.id NOT IN
         (SELECT case_id FROM exec_records WHERE round_id IN (SELECT id FROM rounds WHERE version_id = ?))
       ORDER BY c.priority`,
    [versionId, versionId],
  );
}

export async function listFailedCasesByVersionId(
  versionId: number,
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<VersionFailedCaseRow[]> {
  return database.all<VersionFailedCaseRow>(
    `SELECT c.id, c.title, m.name AS module_name, er.note, er.executed_at, r.name AS round_name, e.name AS endpoint_name
       FROM exec_records er
       JOIN cases c ON c.id = er.case_id
       LEFT JOIN modules m ON m.id = c.module_id
       JOIN rounds r ON r.id = er.round_id
       LEFT JOIN project_endpoints e ON e.id = er.endpoint_id
       WHERE er.round_id IN (SELECT id FROM rounds WHERE version_id = ?) AND er.result = 'failed'
       ORDER BY er.executed_at DESC LIMIT ?`,
    [versionId, limit],
  );
}

export async function listFailedCasesByRoundId(
  roundId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RoundFailedCaseRow[]> {
  return database.all<RoundFailedCaseRow>(
    `SELECT c.id, c.title, er.note, er.defect_url, er.executed_at, er.executor, e.name AS endpoint_name FROM exec_records er
         JOIN cases c ON c.id = er.case_id
         LEFT JOIN project_endpoints e ON e.id = er.endpoint_id
         WHERE er.round_id = ? AND er.result = 'failed'
         ORDER BY er.executed_at DESC`,
    [roundId],
  );
}

export async function listEndpointStatsByRoundId(
  roundId: number,
  database: AsyncQueryable = asyncDb,
): Promise<EndpointStatRow[]> {
  return database.all<EndpointStatRow>(
    `SELECT COALESCE(e.name, '不分端') AS endpoint,
          SUM(CASE WHEN er.result = 'passed' THEN 1 ELSE 0 END) AS passed,
          SUM(CASE WHEN er.result = 'failed' THEN 1 ELSE 0 END) AS failed,
          SUM(CASE WHEN er.result IN ('passed','failed','blocked','skipped') THEN 1 ELSE 0 END) AS executed
         FROM exec_records er
         LEFT JOIN project_endpoints e ON e.id = er.endpoint_id
         WHERE er.round_id = ? GROUP BY er.endpoint_id ORDER BY executed DESC`,
    [roundId],
  );
}

/**
 * 用例筛选查询数据访问：列表 / id 序列 / 导航列表 / 全量导出与轮次结果。
 *
 * 该域调用方（列表服务、版本写入、MCP 工具、导入导出）目前仍是同步契约，
 * 因此保留 *Sync 过渡签名并沿用同步连接；SQL 与行映射只在这里维护。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export interface CaseFilter {
  keyword?: string;
  module_ids?: number[];
  /** 模块为空（未分类）的用例；与 module_ids 同时给出时取并集 */
  no_module?: boolean;
  endpoint_ids?: number[];
  business_domain_ids?: number[];
  priorities?: string[];
  types?: string[];
  tags?: string[];
  statuses?: string[];
  authors?: string[];
  /** 按用户 ID 筛选负责人（优先级高于 authors 文本筛选） */
  author_user_ids?: number[];
  exec_status?: string;
  /** 用例与需求点的关联筛选：'yes' 已关联 / 'no' 未关联 */
  has_requirement?: 'yes' | 'no';
  /** 场景用例筛选：'yes' 仅 E2E（scenario_id 非空）/ 'no' 仅普通用例 */
  has_scenario?: 'yes' | 'no';
  /** 按具体需求场景筛选（E2E 用例的场景归属） */
  scenario_ids?: number[];
  version_id?: number;
  round_id?: number;
  custom?: Record<string, any>;
  include_deleted?: boolean;
  page?: number;
  page_size?: number;
}

export interface FilterResult {
  total: number;
  page: number;
  page_size: number;
  rows: any[];
}

export interface CaseIdResult {
  ids: number[];
  total: number;
}

export interface CaseNavItem {
  id: number;
  external_id: string | null;
  title: string;
  module_name: string | null;
  priority: string;
  status: string;
}

/** 单次 IN 查询的 id 数量：低于 SQLite 绑定变量上限（32766），也避免超长 SQL 文本。 */
const ENDPOINT_BATCH = 500;

const MODULE_COLS = `COALESCE(m3.name, m2.name, m1.name) AS module1_name,
        CASE WHEN m3.name IS NOT NULL THEN m2.name
             WHEN m2.name IS NOT NULL THEN m1.name
             ELSE NULL END AS module2_name,
        CASE WHEN m3.name IS NOT NULL THEN m1.name ELSE NULL END AS module3_name`;

const MODULE_JOINS = `LEFT JOIN modules m1 ON m1.id = c.module_id
       LEFT JOIN modules m2 ON m2.id = m1.parent_id
       LEFT JOIN modules m3 ON m3.id = m2.parent_id`;

function addInFilter(column: string, values: readonly any[], conditions: string[], params: any[]): void {
  if (!values.length) return;
  conditions.push(`${column} IN (${values.map(() => '?').join(',')})`);
  params.push(...values);
}

export function buildCaseWhere(filter: CaseFilter, projectId?: number): { sql: string; params: any[] } {
  // 同步构造条件和参数，避免把筛选值直接拼进 SQL。
  const conds: string[] = [];
  const params: any[] = [];
  conds.push('c.deleted_at IS NULL');
  if (projectId !== undefined) {
    conds.push('c.project_id = ?');
    params.push(projectId);
  }
  if (filter.keyword) {
    conds.push('(c.title LIKE ? OR c.precondition LIKE ? OR c.expected LIKE ? OR c.steps LIKE ? OR c.requirement_point_id IN (SELECT p.id FROM requirement_points p WHERE p.title LIKE ?))');
    const kw = `%${filter.keyword}%`;
    params.push(kw, kw, kw, kw, kw);
  }
  if (filter.has_requirement === 'yes') conds.push('c.requirement_point_id IS NOT NULL');
  if (filter.has_requirement === 'no') conds.push('c.requirement_point_id IS NULL');
  if (filter.has_scenario === 'yes') conds.push('c.scenario_id IS NOT NULL');
  if (filter.has_scenario === 'no') conds.push('c.scenario_id IS NULL');
  addInFilter('c.scenario_id', filter.scenario_ids || [], conds, params);
  addInFilter('c.priority', filter.priorities || [], conds, params);
  if (filter.endpoint_ids?.length) {
    conds.push(`EXISTS (SELECT 1 FROM case_endpoints fce WHERE fce.case_id = c.id AND fce.endpoint_id IN (${filter.endpoint_ids.map(() => '?').join(',')}))`);
    params.push(...filter.endpoint_ids.map(Number));
  }
  addInFilter('c.business_domain_id', filter.business_domain_ids || [], conds, params);
  addInFilter('c.type', filter.types || [], conds, params);
  addInFilter('c.status', filter.statuses || [], conds, params);
  // 优先按 author_user_id 筛选，向后兼容 authors 文本筛选
  if (filter.author_user_ids?.length) {
    addInFilter('c.author_user_id', filter.author_user_ids, conds, params);
  } else {
    addInFilter('c.author', filter.authors || [], conds, params);
  }
  for (const tag of filter.tags || []) {
    conds.push('c.tags LIKE ?');
    params.push(`%${tag}%`);
  }
  if (filter.exec_status) {
    if (filter.round_id) {
      const sub = `SELECT case_id FROM exec_records WHERE round_id = ?`;
      if (filter.exec_status === 'unexecuted') {
        conds.push(`c.id NOT IN (${sub} AND result != 'unexecuted')`);
        params.push(filter.round_id);
      } else {
        conds.push(`c.id IN (${sub} AND result = ?)`);
        params.push(filter.round_id, filter.exec_status);
      }
    } else if (filter.exec_status === 'unexecuted') {
      conds.push(`NOT EXISTS (SELECT 1 FROM exec_records er WHERE er.case_id = c.id AND er.result != 'unexecuted')`);
    } else {
      conds.push(`EXISTS (SELECT 1 FROM exec_records er WHERE er.case_id = c.id AND er.result = ?)`);
      params.push(filter.exec_status);
    }
  }
  if (filter.custom) {
    for (const [k, v] of Object.entries(filter.custom)) {
      if (!v) continue;
      conds.push(`c.custom LIKE ?`);
      params.push(`%"${k}":"${v}"%`);
    }
  }
  return { sql: conds.length ? `WHERE ${conds.join(' AND ')}` : '', params };
}

/** 模块筛选：子树 CTE + 「选中模块或未分类」条件；列表与上下条序列共用，避免 OR 括号被外层 AND 破坏。 */
function buildModuleFilter(filter: CaseFilter): { cte: string; cteParams: any[]; condition: string } {
  const cteParams = filter.module_ids || [];
  const cte = cteParams.length
    ? `WITH RECURSIVE sub(id) AS (
         SELECT id FROM modules WHERE id IN (${cteParams.map(() => '?').join(',')})
         UNION ALL
         SELECT m.id FROM modules m JOIN sub s ON m.parent_id = s.id
       )`
    : '';
  const conds: string[] = [];
  if (cteParams.length) conds.push('c.module_id IN (SELECT id FROM sub)');
  if (filter.no_module) conds.push('c.module_id IS NULL');
  return { cte, cteParams, condition: conds.length ? `(${conds.join(' OR ')})` : '' };
}

/** 分页列表：总数与数据行共用同一组筛选条件；涉及端按批附加，避免超长 IN 绑定。 */
export async function queryCaseIdsFiltered(
  filter: CaseFilter,
  projectId: number | undefined,
  database: AsyncQueryable = asyncDb,
): Promise<number[]> {
  const { sql, params } = buildCaseWhere(filter, projectId);
  const module = buildModuleFilter(filter);
  const clauses = [sql.replace(/^WHERE\s+/i, ''), module.condition].filter(Boolean);
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = await database.all<{ id: number }>(
    `${module.cte}${module.cte ? ' ' : ''}SELECT c.id FROM cases c ${where} ORDER BY c.id DESC`,
    [...module.cteParams, ...params],
  );
  return rows.map((row) => Number(row.id));
}

/** 异步版分页列表：筛选/排序与 queryCasePageSync 一致。 */
export async function queryCasePage(
  filter: CaseFilter,
  projectId: number | undefined,
  page: number,
  pageSize: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ total: number; rows: any[] }> {
  const { sql, params } = buildCaseWhere(filter, projectId);
  const module = buildModuleFilter(filter);
  const moduleCond = module.condition;
  const where = `${sql} ${moduleCond ? (sql ? 'AND ' : 'WHERE ') + moduleCond : ''}`;
  const totalRow = await database.get<{ n: number }>(
    `${module.cte} SELECT COUNT(*) AS n FROM cases c ${where}`,
    [...module.cteParams, ...params],
  );
  const offset = (page - 1) * pageSize;
  const rows = await database.all<any>(
    `${module.cte} SELECT c.*, m1.name AS module_name, rs.name AS scenario_name,
      rp.title AS requirement_point_title, rq.name AS requirement_name, ${MODULE_COLS}
     FROM cases c
     ${MODULE_JOINS}
     LEFT JOIN requirement_scenarios rs ON rs.id = c.scenario_id
     LEFT JOIN requirement_points rp ON rp.id = c.requirement_point_id
     LEFT JOIN requirements rq ON rq.id = rp.requirement_id
     ${where}
     ORDER BY c.id DESC LIMIT ? OFFSET ?`,
    [...module.cteParams, ...params, pageSize, offset],
  );
  if (rows.length) {
    const byCase = new Map<number, Array<{ id: number; name: string }>>();
    for (let start = 0; start < rows.length; start += ENDPOINT_BATCH) {
      const ids = rows.slice(start, start + ENDPOINT_BATCH).map((row) => Number(row.id));
      const pairs = await database.all<{ case_id: number; id: number; name: string }>(
        `SELECT ce.case_id, e.id, e.name FROM case_endpoints ce JOIN project_endpoints e ON e.id = ce.endpoint_id
         WHERE ce.case_id IN (${ids.map(() => '?').join(',')}) ORDER BY e.sort, e.id`,
        ids,
      );
      for (const pair of pairs) {
        const list = byCase.get(Number(pair.case_id)) || [];
        list.push({ id: pair.id, name: pair.name });
        byCase.set(Number(pair.case_id), list);
      }
    }
    for (const row of rows) row.endpoints = byCase.get(Number(row.id)) || [];
  }
  return { total: Number(totalRow?.n || 0), rows };
}

/** 与列表同一套筛选的 id 序列（扫码/详情导航共用；异步版）。 */
export async function queryCaseIds(
  filter: CaseFilter,
  projectId: number | undefined,
  database: AsyncQueryable = asyncDb,
): Promise<CaseIdResult> {
  const { sql, params } = buildCaseWhere(filter, projectId);
  const module = buildModuleFilter(filter);
  const clauses = [sql.replace(/^WHERE\s+/i, ''), module.condition].filter(Boolean);
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = await database.all<{ id: number }>(
    `${module.cte}${module.cte ? ' ' : ''}SELECT c.id FROM cases c ${where} ORDER BY c.id DESC`,
    [...module.cteParams, ...params],
  );
  return { ids: rows.map((row) => Number(row.id)), total: rows.length };
}

/** 导航列表：详情页上一条/下一条的位置弹层（异步版）。 */
export async function queryCaseNavList(
  filter: CaseFilter,
  projectId: number | undefined,
  database: AsyncQueryable = asyncDb,
): Promise<CaseNavItem[]> {
  const { sql, params } = buildCaseWhere(filter, projectId);
  const module = buildModuleFilter(filter);
  const clauses = [sql.replace(/^WHERE\s+/i, ''), module.condition].filter(Boolean);
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = await database.all<any>(
    `${module.cte}${module.cte ? ' ' : ''}SELECT c.id, c.external_id, c.title, c.priority, c.status, COALESCE(m3.name, m2.name, m1.name) AS module_name
     FROM cases c
     LEFT JOIN modules m1 ON m1.id = c.module_id
     LEFT JOIN modules m2 ON m2.id = m1.parent_id
     LEFT JOIN modules m3 ON m3.id = m2.parent_id
     ${where} ORDER BY c.id DESC`,
    [...module.cteParams, ...params],
  );
  return rows.map((row) => ({
    id: Number(row.id),
    external_id: row.external_id || null,
    title: row.title,
    module_name: row.module_name || null,
    priority: row.priority,
    status: row.status,
  }));
}

/** 导出/报告用的全量用例（异步版）。 */
export async function listAllCases(
  projectId: number,
  versionId: number | null | undefined,
  database: AsyncQueryable = asyncDb,
): Promise<any[]> {
  const cols = `c.*, m1.name AS module_name, ${MODULE_COLS}`;
  if (versionId) {
    return database.all<any>(
      `SELECT ${cols} FROM cases c
         JOIN version_cases vc ON vc.case_id = c.id
         ${MODULE_JOINS}
         WHERE vc.version_id = ? AND c.deleted_at IS NULL ORDER BY vc.id`,
      [versionId],
    );
  }
  return database.all<any>(
    `SELECT ${cols} FROM cases c
       ${MODULE_JOINS}
       WHERE c.project_id = ? AND c.deleted_at IS NULL ORDER BY c.id`,
    [projectId],
  );
}

/** 版本最近一轮执行结果（异步版）。 */
export async function lastResultByVersion(
  versionId: number | null | undefined,
  roundId: number | null | undefined,
  database: AsyncQueryable = asyncDb,
): Promise<any[]> {
  if (!versionId || roundId == null) return [];
  return database.all<any>(
    `SELECT case_id, result, note, executed_at, executor FROM exec_records
         WHERE round_id = ? GROUP BY case_id HAVING MAX(id)`,
    [roundId],
  );
}

/** 根据页面筛选条件构造安全的用例查询，并返回分页结果。SQL 全部在 repositories/caseQuery.ts。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import { readPage, readPageSize } from '../../../http/pagination.js';
import {
  buildCaseWhere,
  listAllCases as listAllCasesRepo,
  lastResultByVersion as lastResultByVersionRepo,
  queryCaseIds as queryCaseIdsRepo,
  queryCaseNavList as queryCaseNavListRepo,
  queryCasePage,
} from '../repositories/caseQuery.js';
import type { CaseFilter, CaseIdResult, CaseNavItem, FilterResult } from '../repositories/caseQuery.js';

export type { CaseFilter, CaseIdResult, CaseNavItem, FilterResult } from '../repositories/caseQuery.js';

/** 与列表同一套筛选条件；保留导出供筛选口径测试与诊断使用。 */
export const buildWhere = buildCaseWhere;

const LIMIT = 100000;

export async function queryCases(filter: CaseFilter, projectId?: number, database: AsyncQueryable = asyncDb): Promise<FilterResult> {
  const page = readPage(filter.page);
  const pageSize = readPageSize(filter.page_size, { fallback: 50, max: LIMIT });
  const result = await queryCasePage(filter, projectId, page, pageSize, database);
  return { total: result.total, page, page_size: pageSize, rows: result.rows };
}

/** 与列表同一套筛选的 id 序列，供详情页上一条/下一条使用（列表什么顺序，序列就是什么顺序）。 */
export async function queryCaseIds(filter: CaseFilter, projectId?: number, database: AsyncQueryable = asyncDb): Promise<CaseIdResult> {
  return queryCaseIdsRepo(filter, projectId, database);
}

/**
 * 与列表同一套筛选的导航列表（详情页位置弹层用）：只取展示所需列，不附涉及端等重数据。
 * 与 queryCaseIds 同一筛选与排序，保证弹层顺序与上下条序列一致。
 */
export async function queryCaseNavList(filter: CaseFilter, projectId?: number, database: AsyncQueryable = asyncDb): Promise<CaseNavItem[]> {
  return queryCaseNavListRepo(filter, projectId, database);
}

export async function listAllCases(projectId: number, versionId?: number, database: AsyncQueryable = asyncDb) {
  return listAllCasesRepo(projectId, versionId, database);
}

export async function lastResultByVersion(versionId?: number, roundId?: number, database: AsyncQueryable = asyncDb) {
  return lastResultByVersionRepo(versionId, roundId, database);
}

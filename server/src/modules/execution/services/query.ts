/** 执行记录查询应用服务：分页、聚合口径与导出编排；SQL 在 repositories/executionQuery.ts。 */
import { readPage, readPageSize } from '../../../http/pagination.js';
import * as execution from '../repositories/query.js';

export async function projectStats(projectId: number) {
  return execution.projectExecutionStats(projectId);
}

export async function versionStats(versionId: number) {
  const totalCases = await execution.countVersionCases(versionId);
  const rounds = await execution.listVersionRounds(versionId);
  const resultCounts = await execution.listExecResultCountsByRoundIds(rounds.map((round: any) => Number(round.id)));
  const roundIdToStats = new Map<number, Record<string, number>>();
  for (const row of resultCounts) {
    const stats = roundIdToStats.get(row.round_id) || { passed: 0, failed: 0, blocked: 0, skipped: 0 };
    stats[row.result] = row.n;
    roundIdToStats.set(row.round_id, stats);
  }
  const roundStats = rounds.map((round: any) => {
    const stats = roundIdToStats.get(round.id) || { passed: 0, failed: 0, blocked: 0, skipped: 0 };
    stats.executed = Object.values(stats).reduce((sum, value) => sum + Number(value), 0);
    stats.pass_rate = stats.executed ? Math.round((stats.passed / stats.executed) * 100) : 0;
    return { round, ...stats };
  });
  return {
    total_cases: totalCases,
    round_stats: roundStats,
    failed_cases: await execution.listVersionFailedCases(versionId),
    by_endpoint: await execution.listEndpointStatsByVersionId(versionId),
  };
}

export async function listRecords(query: Record<string, unknown>) {
  const filter = execution.buildRecordFilter(query);
  const page = readPage(query.page as string | undefined);
  const pageSize = readPageSize(query.page_size as string | undefined, { fallback: 50, max: 500 });
  const offset = (page - 1) * pageSize;
  return {
    total: await execution.countExecutionRecords(filter),
    page,
    page_size: pageSize,
    rows: await execution.listExecutionRecords(filter, pageSize, offset),
    summary: await execution.summarizeExecutionRecords(filter),
  };
}

export async function exportRecords(query: Record<string, unknown>) {
  const filter = execution.buildRecordFilter(query);
  const total = await execution.countExecutionRecords(filter);
  const rows = await execution.exportExecutionRecords(filter);
  return {
    total,
    returned: rows.length,
    truncated: rows.length >= execution.EXPORT_MAX_ROWS,
    rows,
  };
}

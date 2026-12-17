/** 验收报告取数：版本/轮次/模块/缺陷/执行统计。 */
import type { AsyncQueryable } from '../db/async.js';
import { OPEN_DEFECT_STATUSES } from '../defectStatuses.js';
import { scenarioCoverageByProject } from '../modules/requirements/index.js';
import { computeVersionAcceptance } from './versionAcceptance.js';
import { findProjectById, listProjectEndpoints } from '../modules/projects/index.js';
import { listRoundsByVersionId, listExecResultCountsByRoundId } from '../repositories/stats.js';
import { listProjectModules } from '../modules/defects/index.js';
import { findVersionByIdSync } from '../modules/versions/index.js';
import {
  countActiveVersionCases, countAutomationExecRecords, countDefectsBySeverity,
  countDefectsByStatus, countOpenDefectsBySeverity, countProjectRequirementPoints,
  countProjectRequirements, getRoundExecSpan, listExecEndpointStatsByRound,
  listOpenDefects, listRoundExecutors, listVersionCaseCountsByPriority,
  listVersionCaseCountsByType, listVersionCaseModuleCounts, listVersionCasesWithModule,
  listVersionExecutors, listVersionFailedRecords,
} from '../repositories/reports.js';
import * as S from './reportDocxStyle.js';
const { ratio } = S;
type RoundStats = { passed: number; failed: number; blocked: number; skipped: number; executed: number; pass_rate: number };
export type EndpointRow = RoundStats & { endpoint: string };
export type RoundBlock = {
  round: any;
  stats: RoundStats;
  executors: string[];
  first_at: string;
  last_at: string;
  distinct_cases: number;
  byEndpoint: EndpointRow[];
};

export async function gatherReportData(database: AsyncQueryable, versionId: number) {
  const version = await findVersionByIdSync(versionId, database);
  if (!version) throw new Error('版本不存在');
  const project = await findProjectById(version.project_id, database);
  const endpoints = await listProjectEndpoints(version.project_id, false, database);

  // 用例规模与分布统一排除已删除用例：否则软删用例会把执行率分母抬高、并出现在「未执行」清单之外。
  const totalCases = await countActiveVersionCases(versionId, database);
  const byPriority: Record<string, number> = {};
  for (const row of await listVersionCaseCountsByPriority(versionId, database)) byPriority[String(row.k || '未设置')] = row.n;
  const byType: Record<string, number> = {};
  for (const row of await listVersionCaseCountsByType(versionId, database)) byType[String(row.k || '未设置')] = row.n;

  // 模块归并到一级模块：执行结果与资产都按一级模块口径呈现
  const modules = await listProjectModules(version.project_id, database);
  const moduleMap = new Map<number, any>(modules.map((m: any) => [m.id, m]));
  const rootNameOf = (moduleId: number | null): string => {
    if (!moduleId) return '未分类';
    let node = moduleMap.get(moduleId);
    const guard = new Set<number>();
    while (node?.parent_id && moduleMap.has(node.parent_id) && !guard.has(node.id)) {
      guard.add(node.id);
      node = moduleMap.get(node.parent_id);
    }
    return node?.name || '未分类';
  };
  const moduleCounts = new Map<string, number>();
  const moduleRows = await listVersionCaseModuleCounts(versionId, database);
  for (const row of moduleRows) {
    const name = rootNameOf(row.mid);
    moduleCounts.set(name, (moduleCounts.get(name) || 0) + row.n);
  }
  const byModule = [...moduleCounts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);

  const rounds = await listRoundsByVersionId(versionId, database);
  const blocks: RoundBlock[] = [];
  for (const round of rounds) {
    const resultRows = await listExecResultCountsByRoundId(round.id, database);
    const stats: RoundStats = { passed: 0, failed: 0, blocked: 0, skipped: 0, executed: 0, pass_rate: 0 };
    const byResult: Record<string, number> = {};
    for (const row of resultRows) byResult[row.result] = row.n;
    stats.passed = byResult.passed || 0;
    stats.failed = byResult.failed || 0;
    stats.blocked = byResult.blocked || 0;
    stats.skipped = byResult.skipped || 0;
    stats.executed = stats.passed + stats.failed + stats.blocked + stats.skipped;
    stats.pass_rate = ratio(stats.passed, stats.executed);
    const byEndpoint: EndpointRow[] = (await listExecEndpointStatsByRound(round.id, database)).map((row: any) => {
      const executed = Number(row.passed || 0) + Number(row.failed || 0) + Number(row.blocked || 0) + Number(row.skipped || 0);
      return { ...row, executed, pass_rate: ratio(Number(row.passed || 0), executed) };
    });
    const executors = await listRoundExecutors(round.id, database);
    const span = await getRoundExecSpan(round.id, database);
    blocks.push({ round, stats, executors, first_at: span?.a as string, last_at: span?.b as string, distinct_cases: span?.c || 0, byEndpoint });
  }

  // 失败明细按（轮次×用例×端）去重，保留最新一次执行
  const failedAll = await listVersionFailedRecords(versionId, database);
  const seen = new Set<string>();
  const failedRecords = failedAll.filter((row) => {
    const key = `${row.round_id}:${row.case_id}:${row.endpoint_id || 0}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const acceptance = await computeVersionAcceptance(database, versionId);

  // 未执行清单直接取自验收口径的已执行集合：适用端漂移等边界与验收数字完全一致。
  const executedCaseIds = new Set(acceptance.executedCaseIds);
  const unexecuted = (await listVersionCasesWithModule(versionId, database))
    .filter((row) => !executedCaseIds.has(Number(row.id)));

  const defectByStatus = await countDefectsByStatus(version.project_id, database);
  const defectBySeverity = await countDefectsBySeverity(version.project_id, database);
  const defectTotal = defectByStatus.reduce((sum: number, row: any) => sum + row.n, 0);
  const openDefects = await listOpenDefects(version.project_id, OPEN_DEFECT_STATUSES, 50, database);
  // 未闭环总数与严重级分布须全量聚合：openDefects 供清单列示（LIMIT 50），其 length 不能当总数用
  const openDefectBySeverity = await countOpenDefectsBySeverity(version.project_id, OPEN_DEFECT_STATUSES, database);
  const openDefectTotal = openDefectBySeverity.reduce((sum: number, row: any) => sum + row.n, 0);
  const criticalOpenTotal = openDefectBySeverity
    .filter((row: any) => row.k === 'critical' || row.k === 'high')
    .reduce((sum: number, row: any) => sum + row.n, 0);

  const automationCount = await countAutomationExecRecords(versionId, database);
  const executorsAll = await listVersionExecutors(versionId, database);

  const requirementCount = await countProjectRequirements(version.project_id, database);
  const requirementPointCount = await countProjectRequirementPoints(version.project_id, database);

  // 过程口径（各轮执行记录累加）只用于描述执行量；验收结论一律取跨轮最新结论（acceptance）。
  const sumOverRounds = (pick: (stats: RoundStats) => number) => blocks.reduce((sum, block) => sum + pick(block.stats), 0);
  const overall: RoundStats = {
    passed: sumOverRounds((stats) => stats.passed),
    failed: sumOverRounds((stats) => stats.failed),
    blocked: sumOverRounds((stats) => stats.blocked),
    skipped: sumOverRounds((stats) => stats.skipped),
    executed: sumOverRounds((stats) => stats.executed),
    pass_rate: 0,
  };
  overall.pass_rate = ratio(overall.passed, overall.executed);

  return {
    version,
    project,
    endpoints,
    totalCases,
    byPriority,
    byType,
    byModule,
    rounds,
    blocks,
    overall,
    acceptance,
    unexecuted,
    executors: executorsAll,
    failedRecords,
    automationCount,
    defectByStatus,
    defectBySeverity,
    defectTotal,
    openDefects,
    openDefectTotal,
    criticalOpenTotal,
    linkedDefectNos: [...new Set(failedRecords.map((row) => row.defect_no).filter(Boolean))] as string[],
    requirementCount,
    requirementPointCount,
    coverage: await scenarioCoverageByProject(version.project_id, database),
    generatedAt: new Date().toLocaleString('sv-SE').replace('T', ' '),
  };
}

export type ReportDocxData = Awaited<ReturnType<typeof gatherReportData>>;
export type ReportData = ReportDocxData;

/** 项目概览装配：独立于项目写入服务，保持响应结构与统计口径不变。 */
import type { AuthedUser } from '../auth.js';
import { hasPermissionAsync } from '../rbac.js';
import { asyncDb } from '../db.js';
import type { AsyncQueryable } from '../db/async.js';
import { ApiError } from '../errors.js';
import { mapWithConcurrency } from '../ai/concurrency.js';
import { OPEN_DEFECT_STATUSES } from '../defectStatuses.js';
import { listProjectExecStats } from '../modules/execution/index.js';
import * as projectsRepo from '../modules/projects/index.js';
import type { LatestRoundPanelRow, LatestRoundStats } from '../modules/projects/index.js';

const OVERVIEW_CONCURRENCY = 3;
const SEVERITY_LABELS: Record<string, string> = { critical: '致命', high: '严重', medium: '一般', low: '轻微' };

/** 可注入连接，供同事务调用与隔离测试复用；HTTP 入口保持原签名。 */
export async function getProjectOverviewWithDatabase(
  actor: Pick<AuthedUser, 'id' | 'username' | 'display_name'>,
  rawProjectId: unknown,
  database: AsyncQueryable,
): Promise<Record<string, unknown>> {
  const rawId = Number(rawProjectId);
  const projectId = Number.isFinite(rawId) ? rawId : -1;
  if (!(await hasPermissionAsync(actor.id, 'project.read', projectId, database))) {
    throw new ApiError(403, '无权限访问项目', { error: 'permission_denied', permission: 'project.read' });
  }
  const project = await projectsRepo.findProjectById(projectId, database);
  if (!project) throw new ApiError(404, '项目不存在', { error: '项目不存在' });

  // 阶段一：相互独立的项目范围查询；每批最多三路，不用一次 Promise.all 打满全部查询。
  const counts = await mapWithConcurrency<() => Promise<unknown>, unknown>([
    () => projectsRepo.countProjectCases(projectId, database),
    () => projectsRepo.countProjectVersions(projectId, database),
    () => projectsRepo.countProjectModules(projectId, database),
    () => listProjectExecStats(projectId, database),
    () => projectsRepo.listRecentVersions(projectId, 5, database),
    () => projectsRepo.findLatestVersionWithRound(projectId, database),
    () => projectsRepo.listPendingRequirementPoints(projectId, 8, database),
    () => projectsRepo.listUncoveredRequirementPoints(projectId, 8, database),
    () => projectsRepo.listRecentActivity(projectId, 8, database),
  ], OVERVIEW_CONCURRENCY, (load) => load());
  const [caseCount, versionCount, moduleCount, execStats, recentVersions, latest, pendingRequirements, uncoveredRequirements, recentActivity] = counts as [
    number, number, number, Array<{ result: string; n: number }>, projectsRepo.RecentVersionRow[],
    projectsRepo.LatestVersionWithRoundRow | undefined, projectsRepo.RequirementWorkRow[],
    projectsRepo.RequirementWorkRow[], projectsRepo.RecentActivityRow[],
  ];
  const { latestVersion, latestRound } = latest ? projectsRepo.splitLatestVersionRound(latest) : { latestVersion: undefined, latestRound: null };

  // 阶段二：轮次统计/风险/未执行/模块共用一次 latest_records；其余聚合有界并行。
  const secondPhase = await mapWithConcurrency<() => Promise<unknown>, unknown>([
    () => latestRound
      ? projectsRepo.getLatestRoundPanel(projectId, latestRound.id, 8, 8, 8, database)
      : Promise.resolve([] as LatestRoundPanelRow[]),
    () => latestVersion ? projectsRepo.listVersionBurndown(Number(latestVersion.id), database) : Promise.resolve([]),
    () => projectsRepo.listDefectTrend(projectId, database),
    () => projectsRepo.listDefectSeverityCounts(projectId, OPEN_DEFECT_STATUSES, database),
    () => projectsRepo.listTopDefectModules(projectId, OPEN_DEFECT_STATUSES, 5, database),
    () => projectsRepo.averageDefectResolutionHours(projectId, database),
  ], OVERVIEW_CONCURRENCY, (load) => load());
  const [panel, burndownRows, defectTrendRows, defectSeverityRows, topDefectModulesRows, avgResolutionHours] = secondPhase as [
    LatestRoundPanelRow[], projectsRepo.BurndownRow[], projectsRepo.DefectTrendRow[],
    projectsRepo.DefectSeverityRow[], projectsRepo.TopDefectModuleRow[], number,
  ];

  const latestRoundStats: LatestRoundStats = projectsRepo.emptyLatestRoundStats();
  const riskCases: Array<{ id: number; external_id: string | null; title: string; priority: string; result: string; executed_at: string; version_name: string; round_name: string }> = [];
  const unexecutedCases: Array<{ id: number; external_id: string | null; title: string; priority: string; module_name: string | null }> = [];
  const moduleStats: Array<{ module_id: number | null; module_name: string; total: number; executed: number; passed: number; failed: number }> = [];
  for (const row of panel) {
    if (row.kind === 'stats') {
      for (const key of Object.keys(latestRoundStats) as Array<keyof LatestRoundStats>) latestRoundStats[key] = Number(row[key] || 0);
    } else if (row.kind === 'risk') {
      riskCases.push({
        id: Number(row.case_id ?? row.id), external_id: row.external_id, title: row.title, priority: row.priority,
        result: String(row.result), executed_at: String(row.executed_at),
        version_name: String(row.version_name), round_name: String(row.round_name),
      });
    } else if (row.kind === 'unexecuted') {
      unexecutedCases.push({
        id: Number(row.case_id ?? row.id), external_id: row.external_id, title: row.title,
        priority: row.priority, module_name: row.module_name,
      });
    } else {
      moduleStats.push({
        module_id: row.module_id == null ? null : Number(row.module_id), module_name: row.module_name,
        total: Number(row.total || 0), executed: Number(row.executed || 0),
        passed: Number(row.passed || 0), failed: Number(row.failed || 0),
      });
    }
  }

  const recentActivityItems = recentActivity.map((item) => ({
    ...item,
    target: { path: item.round_id ? `/execute/${item.round_id}?case_id=${item.case_id}` : `/cases/${item.case_id}` },
  }));
  const moduleStatsItems = moduleStats.map((item) => ({
    ...item,
    target: { path: item.module_id ? `/cases?module_id=${item.module_id}` : '/cases' },
  }));
  const total = Number(latestRoundStats.total || 0);
  const executed = Number(latestRoundStats.executed || 0);
  const passed = Number(latestRoundStats.passed || 0);
  const unexecuted = Math.max(0, total - executed);
  const passRate = executed ? Math.round((passed / executed) * 1000) / 10 : 0;
  const roundScope = latestRound ? {
    id: latestRound.id,
    name: latestRound.name,
    status: latestRound.status,
    total,
    executed,
    passed,
    failed: Number(latestRoundStats.failed || 0),
    blocked: Number(latestRoundStats.blocked || 0),
    skipped: Number(latestRoundStats.skipped || 0),
    unexecuted,
    pass_rate: passRate,
  } : null;
  const workItems = [
    ...riskCases.map((item) => ({
      id: `risk-case-${item.id}`,
      kind: 'case_risk',
      severity: 'critical',
      title: item.title,
      meta: `${item.priority} · ${item.result === 'failed' ? '失败' : '阻塞'} · ${item.round_name}`,
      target: { path: `/execute/${latestRound?.id}?case_id=${item.id}` },
      action_label: '查看执行',
    })),
    ...unexecutedCases.filter((item) => ['P0', 'P1'].includes(item.priority)).map((item) => ({
      id: `unexecuted-case-${item.id}`,
      kind: 'unexecuted_case',
      severity: 'warning',
      title: item.title,
      meta: `${item.priority} · 未执行 · ${item.module_name || '未分类'}`,
      target: { path: `/execute/${latestRound?.id}?case_id=${item.id}` },
      action_label: '开始执行',
    })),
    ...pendingRequirements.map((item) => ({
      id: `requirement-${item.id}`,
      kind: 'requirement_clarification',
      severity: 'warning',
      title: item.title,
      meta: `${item.requirement_name} · ${item.priority || 'P2'} · ${item.status === 'clarifying' ? '澄清中' : '待确认'}`,
      target: { path: `/requirements?requirement_id=${item.requirement_id}&point_id=${item.id}` },
      action_label: '处理需求',
    })),
    ...uncoveredRequirements.map((item) => ({
      id: `uncovered-${item.id}`,
      kind: 'uncovered_requirement',
      severity: 'info',
      title: item.title,
      meta: `${item.requirement_name} · ${item.priority || 'P2'} · 尚未关联用例`,
      target: { path: `/requirements?requirement_id=${item.requirement_id}&point_id=${item.id}` },
      action_label: '补充用例',
    })),
  ].slice(0, 12);

  const burndown = burndownRows.map((row) => ({
    round_name: row.round_name,
    total: Number(row.total || 0),
    executed: Number(row.executed || 0),
    unexecuted: Number(row.total || 0) - Number(row.executed || 0),
  }));
  const defectTrend = defectTrendRows.map((row) => ({
    date: row.date,
    created: Number(row.created || 0),
    resolved: Number(row.resolved || 0),
  }));
  const defectBySeverity = defectSeverityRows.map((row) => ({
    severity: row.severity,
    label: SEVERITY_LABELS[row.severity] || row.severity,
    count: Number(row.count || 0),
  }));
  const topDefectModules = topDefectModulesRows.map((row) => ({
    module_name: row.module_name,
    module_id: row.module_id,
    defect_count: Number(row.defect_count || 0),
  }));

  return {
    project,
    case_count: caseCount,
    version_count: versionCount,
    exec_stats: execStats,
    recent_versions: recentVersions,
    latest_version: latestVersion || null,
    latest_round: latestRound ? { ...latestRound, stats: { ...latestRoundStats, pass_rate: passRate } } : null,
    execution: { ...latestRoundStats, pass_rate: passRate, unexecuted },
    risk_cases: riskCases,
    unexecuted_cases: unexecutedCases,
    pending_requirements: pendingRequirements,
    uncovered_requirements: uncoveredRequirements,
    module_stats: moduleStatsItems,
    recent_activity: recentActivityItems,
    project_scope: { case_count: caseCount, version_count: versionCount, module_count: moduleCount },
    version_scope: latestVersion ? { id: latestVersion.id, name: latestVersion.name, case_count: Number(latestVersion.case_count || 0) } : null,
    round_scope: roundScope,
    work_items: workItems,
    burndown,
    defect_trend: defectTrend,
    defect_quality: {
      by_severity: defectBySeverity,
      top_modules: topDefectModules,
      avg_resolution_hours: avgResolutionHours,
    },
  };
}

export async function getProjectOverview(
  actor: Pick<AuthedUser, 'id' | 'username' | 'display_name'>,
  rawProjectId: unknown,
): Promise<Record<string, unknown>> {
  return getProjectOverviewWithDatabase(actor, rawProjectId, asyncDb);
}

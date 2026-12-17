/**
 * 个人工作台应用服务：承接路由层的参数解析、项目可见性校验与响应组装，
 * 数据访问全部下沉到 repositories/workspace.ts。
 *
 * 口径保持不变：
 * - 人维度一律取当前登录用户 id（exec_records.executor 是存量文本字段，按显示名匹配）；
 * - 未指定项目时按「全部可访问项目」聚合；
 * - 动态源合并通知、执行记录、缺陷评论、用例变更日志，统一排序分页。
 */
import { ApiError } from '../errors.js';
import { asyncDb } from '../db.js';
import type { AsyncQueryable } from '../db/async.js';
import { canAccessProjectAsync, isSystemAdminAsync } from '../rbac.js';
import { readPage, readPageSize } from '../http/pagination.js';
import { OPEN_DEFECT_STATUSES } from '../defectStatuses.js';
import { findNotificationPreferences, NOTIFICATION_TYPES } from '../modules/notifications/public.js';
import * as workspace from '../repositories/workspace.js';
import {
  ACTIVITY_KINDS, DEFECT_SCOPES, WORKSPACE_RANGES,
  type ActivityKind, type DefectScope, type WorkspaceActivityRow, type WorkspaceRange,
} from '../repositories/workspace.js';

export { ACTIVITY_KINDS, DEFECT_SCOPES, WORKSPACE_RANGES };
export type { ActivityKind, DefectScope, WorkspaceRange };

const ALLOWED_NOTIFICATION_TYPES = new Set<string>(NOTIFICATION_TYPES);

export interface WorkspaceQuery {
  projectId: number | null;
  range: WorkspaceRange;
  defectScope: DefectScope;
  defectPage: number;
  defectPageSize: number;
  activityKind: ActivityKind;
  activityPage: number;
  activityPageSize: number;
}

export interface WorkspaceOptions {
  userId: number;
  myName: string;
  isAdmin: boolean;
  query: WorkspaceQuery;
}

export interface WorkspaceFocusItem {
  key: string;
  label: string;
  value: string;
  hint: string;
  link: string;
  tone: string;
}

export interface WorkspaceTrendPoint {
  date: string;
  executed: number;
  created: number;
}

export interface WorkspaceActivityItem extends WorkspaceActivityRow {
  link: string;
  unread: boolean;
}

export interface WorkspaceRecentActivity {
  type: 'execution' | 'comment';
  title: string;
  meta: string;
  timestamp: string;
  link: string;
  result: string | null;
}

export interface WorkspaceData {
  my_cases_count: number;
  my_defects_count: number;
  pending_verify_count: number;
  executed_this_week: number;
  created_this_week: number;
  verified_this_week: number;
  my_defects: workspace.WorkspaceDefectRow[];
  my_cases: workspace.WorkspaceCaseRow[];
  recent_activity: WorkspaceRecentActivity[];
  scope: {
    project_id: number | null;
    project_name: string;
    range: WorkspaceRange;
    range_label: string;
    generated_at: string;
  };
  deltas: {
    executed_this_week: { current: number; previous: number };
    created_this_week: { current: number; previous: number };
    verified_this_week: { current: number; previous: number };
  };
  focus_items: WorkspaceFocusItem[];
  defect_counts: Record<DefectScope, number>;
  defect_total: number;
  defect_page: number;
  defect_page_size: number;
  trend: WorkspaceTrendPoint[];
  activity: WorkspaceActivityItem[];
  activity_total: number;
  activity_page: number;
  activity_page_size: number;
  activity_unread: number;
}

export interface WorkspaceActor {
  id: number;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? value as T : fallback;
}

function apiError(status: number, code: string, message: string): never {
  throw new ApiError(status, message, { error: code, message });
}

/** 项目过滤：不传=全部可访问项目；传值必须是当前用户可见的项目，否则 404 不泄露存在性。 */
async function resolveProjectId(userId: number, raw: unknown): Promise<number | null> {
  if (raw === undefined || raw === null || String(raw).trim() === '' || String(raw) === '0') return null;
  const id = Number(raw);
  if (!Number.isInteger(id) || id < 1) apiError(400, 'invalid_project_id', '项目参数无效');
  const exists = await workspace.projectExists(id);
  if (!exists || !(await canAccessProjectAsync(userId, id))) apiError(404, 'project_not_found', '项目不存在或无权访问');
  return id;
}

export function parseWorkspaceQuery(raw: Record<string, unknown>, projectId: number | null): WorkspaceQuery {
  return {
    projectId,
    range: oneOf<WorkspaceRange>(raw.range, WORKSPACE_RANGES, 'week'),
    defectScope: oneOf<DefectScope>(raw.defect_scope, DEFECT_SCOPES, 'all'),
    defectPage: readPage(raw.defect_page),
    defectPageSize: readPageSize(raw.defect_page_size, { fallback: 8, max: 30 }),
    activityKind: oneOf<ActivityKind>(raw.activity_kind, ACTIVITY_KINDS, 'all'),
    activityPage: readPage(raw.activity_page),
    activityPageSize: readPageSize(raw.activity_page_size, { fallback: 10, max: 50 }),
  };
}

function parseStringArray(value: unknown): string[] {
  try {
    const parsed = JSON.parse(String(value || '[]'));
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function parseNumberArray(value: unknown): number[] {
  try {
    const parsed = JSON.parse(String(value || '[]'));
    return Array.isArray(parsed)
      ? parsed.map(Number).filter((item) => Number.isInteger(item) && item > 0)
      : [];
  } catch {
    return [];
  }
}

/** 通知类动态与通知中心共用同一套深链口径（字段优先级保持一致）。 */
async function notificationLink(item: WorkspaceActivityRow): Promise<string> {
  if (item.notification_type === 'import_structure') return '/requirements?import_task=1';
  if (item.notification_type === 'scenario_e2e_batch' && item.requirement_id) return `/requirements?requirement_id=${item.requirement_id}&scenario_batch=1`;
  if (item.notification_type === 'scenario_extraction' && item.requirement_id) return `/requirements?requirement_id=${item.requirement_id}&scenario_extract=1`;
  if (item.case_task_id) {
    if (item.notification_type === 'api_case_generation' && item.notification_id) {
      // notifications 表无 scope_json：从任务行反查 definition_id（任务行有该列）
      try {
        const scopeRow = await workspace.findRequirementExtractionScopeJson(Number(item.case_task_id));
        const scope = JSON.parse(scopeRow?.scope_json || '{}') as { definition_id?: number };
        if (scope.definition_id) return `/apitest?definition_id=${scope.definition_id}&case_task=${item.case_task_id}`;
      } catch { /* 落到通用 case_task 分支 */ }
    }
    if (item.notification_type === 'case_generation_batch') return `/requirements?batch_case_task=${item.case_task_id}`;
    return item.requirement_id
      ? `/requirements?requirement_id=${item.requirement_id}&case_task=${item.case_task_id}`
      : `/ai?case_task=${item.case_task_id}`;
  }
  if (item.automation_run_id) return `/automation?run_id=${item.automation_run_id}`;
  if (item.annotation_id && item.requirement_id) return `/requirements?requirement_id=${item.requirement_id}&raw=1&annotation_id=${item.annotation_id}`;
  if (item.round_id) return `/execute/${item.round_id}`;
  if (item.requirement_id) return `/requirements?requirement_id=${item.requirement_id}`;
  if (item.defect_id) return `/defects/${item.defect_id}`;
  if (item.case_id) return `/cases/${item.case_id}`;
  if (item.version_id) return `/versions/${item.version_id}`;
  if (item.notification_type === 'project_member') return '/projects';
  if (item.notification_type === 'gitlab_push_synced' || item.notification_type === 'gitlab_core_batch') return '/regression';
  if (item.notification_type === 'quality_digest') return '/stats';
  if (item.notification_type === 'proto_doc_task' || item.notification_type === 'proto_auto_sync') return '/prototypes';
  return '';
}

function buildTrend(
  dateRows: workspace.WorkspaceTrendDayRow[],
  execRows: workspace.WorkspaceTrendCountRow[],
  createdRows: workspace.WorkspaceTrendCountRow[],
): WorkspaceTrendPoint[] {
  const execByDay = new Map(execRows.map((row) => [String(row.day), Number(row.n)]));
  const createdByDay = new Map(createdRows.map((row) => [String(row.day), Number(row.n)]));
  return dateRows.map((row) => ({
    date: String(row.day),
    executed: execByDay.get(String(row.day)) || 0,
    created: createdByDay.get(String(row.day)) || 0,
  }));
}

async function loadNotificationFilter(userId: number): Promise<workspace.NotificationFilter> {
  const row = await findNotificationPreferences(userId);
  return {
    mutedTypes: [...new Set(parseStringArray(row?.muted_types))].filter((type) => ALLOWED_NOTIFICATION_TYPES.has(type)),
    mutedProjectIds: [...new Set(parseNumberArray(row?.muted_project_ids))],
  };
}

/** 工作台聚合：单一事实来源，供 GET /api/workspace/my 使用。 */
export async function buildWorkspaceData(
  database: AsyncQueryable,
  options: WorkspaceOptions,
): Promise<WorkspaceData> {
  const { userId, myName, query } = options;
  const ids = query.projectId
    ? [query.projectId]
    : options.isAdmin
      ? await workspace.listAllProjectIds(database)
      : await workspace.listMemberProjectIds(userId, database);
  /** exec_records 关联 cases，按 c.project_id 限定；无显示名时用不可能匹配的哨兵值。 */
  const executor = myName || '\u0000';

  // ---- 6 张 KPI：总量型固定为「我的全部」，时间型随范围联动并带上期对比 ----
  const [myCasesCount, myDefectsCount, pendingVerifyCount] = await Promise.all([
    workspace.countAuthoredCases(userId, ids, 'all', 'current', database),
    workspace.countAssignedOpenDefects(userId, ids, OPEN_DEFECT_STATUSES, database),
    workspace.countPendingVerificationDefects(userId, ids, database),
  ]);

  const [executedThisWeek, executedPrevious] = await Promise.all([
    workspace.countExecutedRecords(executor, ids, query.range, 'current', database),
    query.range === 'all'
      ? Promise.resolve(0)
      : workspace.countExecutedRecords(executor, ids, query.range, 'previous', database),
  ]);

  const [createdCasesThisWeek, createdDefectsThisWeek] = await Promise.all([
    workspace.countAuthoredCases(userId, ids, query.range, 'current', database),
    workspace.countCreatedDefects(userId, ids, query.range, 'current', database),
  ]);
  const createdThisWeek = createdCasesThisWeek + createdDefectsThisWeek;
  const createdPrevious = query.range === 'all'
    ? 0
    : (await workspace.countAuthoredCases(userId, ids, query.range, 'previous', database))
      + (await workspace.countCreatedDefects(userId, ids, query.range, 'previous', database));

  const [verifiedThisWeek, verifiedPrevious] = await Promise.all([
    workspace.countVerifiedDefects(userId, ids, query.range, 'current', database),
    query.range === 'all'
      ? Promise.resolve(0)
      : workspace.countVerifiedDefects(userId, ids, query.range, 'previous', database),
  ]);

  // ---- 待办：四段计数 + 当前段分页列表 ----
  const defectCounts = {} as Record<DefectScope, number>;
  for (const scope of DEFECT_SCOPES) {
    defectCounts[scope] = await workspace.countDefectsForScope(scope, userId, ids, OPEN_DEFECT_STATUSES, database);
  }
  const [defectTotal, myDefects, myCases] = await Promise.all([
    workspace.countDefectsForScope(query.defectScope, userId, ids, OPEN_DEFECT_STATUSES, database),
    workspace.listDefectsForScope(
      query.defectScope,
      userId,
      ids,
      OPEN_DEFECT_STATUSES,
      query.defectPageSize,
      (query.defectPage - 1) * query.defectPageSize,
      database,
    ),
    workspace.listAuthoredCases(userId, ids, 10, database),
  ]);

  // ---- 焦点项：进行中轮次 / 待验证 / 逾期 ----
  const runningRound = await workspace.findRunningRound(ids, database);
  const focusItems: WorkspaceFocusItem[] = [];
  if (runningRound) {
    focusItems.push({
      key: 'round', label: '继续当前轮次', value: `${Number(runningRound.executed)}/${Number(runningRound.total)}`,
      hint: `${runningRound.name} · 已执行用例`, link: `/execute/${runningRound.id}`, tone: 'primary',
    });
  }
  focusItems.push({
    key: 'verify', label: '待我验证', value: `${pendingVerifyCount}`, hint: '已解决等待验证关闭',
    link: '/defects?status=pending_verification', tone: pendingVerifyCount ? 'warning' : 'muted',
  });
  focusItems.push({
    key: 'overdue', label: '已逾期', value: `${defectCounts.overdue}`, hint: '超过计划修复日期',
    link: '/defects?due=overdue', tone: defectCounts.overdue ? 'danger' : 'muted',
  });

  // ---- 节奏：近 7 天 / 本月 / 近 30 天，日期骨架补零 ----
  const days = query.range === 'week'
    ? 7
    : query.range === 'month'
      ? await workspace.getMonthElapsedDays()
      : 30;
  const [dateRows, execTrendRows, createdTrendRows] = await Promise.all([
    workspace.listTrendDateSkeleton(days),
    workspace.listExecutionTrend(executor, ids, days, database),
    workspace.listCreatedTrend(userId, ids, days, database),
  ]);
  const trend = buildTrend(dateRows, execTrendRows, createdTrendRows);

  // ---- 协作动态：按类型选择来源，UNION ALL 后统一排序分页 ----
  const notificationFilter = await loadNotificationFilter(userId);
  const [activityTotal, activityRows, activityUnread] = await Promise.all([
    workspace.countActivity(query.activityKind, userId, executor, ids, notificationFilter, database),
    workspace.listActivity(
      query.activityKind,
      userId,
      executor,
      ids,
      notificationFilter,
      query.activityPageSize,
      (query.activityPage - 1) * query.activityPageSize,
      database,
    ),
    workspace.countUnreadNotifications(userId, ids, database),
  ]);
  const activity: WorkspaceActivityItem[] = await Promise.all(activityRows.map(async (row) => ({
    ...row,
    link: row.link || (row.kind === 'notification' ? await notificationLink(row) : ''),
    unread: row.kind === 'notification' && !row.read_at,
  })));

  // ---- 旧契约字段：recent_activity 保持「执行 + 评论」两类、上限 10 条 ----
  const recentActivity: WorkspaceRecentActivity[] = activity
    .filter((item) => item.kind === 'execution' || item.kind === 'comment')
    .slice(0, 10)
    .map((item) => ({
      type: item.kind === 'execution' ? 'execution' : 'comment',
      title: item.title, meta: item.meta || '', timestamp: item.ts, link: item.link,
      result: item.result || null,
    }));

  const projectName = query.projectId
    ? String((await workspace.findProjectName(query.projectId, database))?.name || '')
    : '全部项目';

  return {
    my_cases_count: myCasesCount,
    my_defects_count: myDefectsCount,
    pending_verify_count: pendingVerifyCount,
    executed_this_week: executedThisWeek,
    created_this_week: createdThisWeek,
    verified_this_week: verifiedThisWeek,
    my_defects: myDefects,
    my_cases: myCases,
    recent_activity: recentActivity,
    scope: {
      project_id: query.projectId,
      project_name: projectName,
      range: query.range,
      range_label: query.range === 'week' ? '本周' : query.range === 'month' ? '本月' : '全部时间',
      generated_at: new Date().toISOString(),
    },
    deltas: {
      executed_this_week: { current: executedThisWeek, previous: executedPrevious },
      created_this_week: { current: createdThisWeek, previous: createdPrevious },
      verified_this_week: { current: verifiedThisWeek, previous: verifiedPrevious },
    },
    focus_items: focusItems,
    defect_counts: defectCounts,
    defect_total: defectTotal,
    defect_page: query.defectPage,
    defect_page_size: query.defectPageSize,
    trend,
    activity,
    activity_total: activityTotal,
    activity_page: query.activityPage,
    activity_page_size: query.activityPageSize,
    activity_unread: activityUnread,
  };
}

/** HTTP 用例：解析查询、校验项目可见性、聚合工作台；未知异常统一留痕并转 500。 */
export async function getWorkspace(
  actor: WorkspaceActor,
  rawQuery: Record<string, unknown>,
): Promise<WorkspaceData> {
  const projectId = await resolveProjectId(actor.id, rawQuery.project_id);
  const query = parseWorkspaceQuery(rawQuery, projectId);
  const me = await workspace.findUserDisplayName(actor.id);
  try {
    return await buildWorkspaceData(asyncDb, {
      userId: actor.id,
      myName: me?.name || '',
      isAdmin: await isSystemAdminAsync(actor.id),
      query,
    });
  } catch (error) {
    // 聚合失败不做静默降级：带上下文留痕，前端已有错误态与重试入口
    console.error('[workspace/my] 聚合失败', { userId: actor.id, projectId: query.projectId, error });
    throw new ApiError(500, '工作台数据加载失败，请稍后重试', {
      error: 'workspace_aggregate_failed',
      message: '工作台数据加载失败，请稍后重试',
    });
  }
}

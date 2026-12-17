/**
 * 个人工作台数据访问：只包含 SQL、时间口径与行映射，不含项目可见性与响应组装。
 * 所有函数接收可选 AsyncQueryable，便于服务层在事务内复用同一连接。
 */
import { asyncDb } from '../db.js';
import type { AsyncQueryable } from '../db/async.js';

export const WORKSPACE_RANGES = ['week', 'month', 'all'] as const;
export const DEFECT_SCOPES = ['all', 'assigned', 'verify', 'overdue'] as const;
export const ACTIVITY_KINDS = ['all', 'execution', 'collaboration', 'task'] as const;

export type WorkspaceRange = typeof WORKSPACE_RANGES[number];
export type DefectScope = typeof DEFECT_SCOPES[number];
export type ActivityKind = typeof ACTIVITY_KINDS[number];
export type WorkspaceWindow = 'current' | 'previous';

export interface CountRow {
  n: number;
}

export interface WorkspaceNameRow {
  name: string;
}

export interface WorkspaceDefectRow {
  id: number;
  defect_no: string;
  title: string;
  severity: string;
  priority: string;
  status: string;
  target_fix_date: string | null;
  assignee_user_id: number | null;
  verifier_user_id: number | null;
  updated_at: string;
  project_name: string;
}

export interface WorkspaceCaseRow {
  id: number;
  external_id: string | null;
  title: string;
  priority: string;
  updated_at: string;
  module_name: string;
}

export interface WorkspaceRunningRoundRow {
  id: number;
  name: string;
  total: number;
  executed: number;
}

export interface WorkspaceTrendDayRow {
  day: string;
}

export interface WorkspaceTrendCountRow {
  day: string;
  n: number;
}

export interface WorkspaceActivityRow {
  kind: 'execution' | 'comment' | 'case_change' | 'notification';
  id: string;
  ts: string;
  title: string;
  meta: string | null;
  result: string | null;
  link: string | null;
  notification_id: number | null;
  notification_type: string | null;
  read_at: string | null;
  project_id: number | null;
  defect_id: number | null;
  case_id: number | null;
  requirement_id: number | null;
  automation_run_id: number | null;
  case_task_id: number | null;
  annotation_id: number | null;
  version_id: number | null;
  round_id: number | null;
}

export interface NotificationFilter {
  mutedTypes: string[];
  mutedProjectIds: number[];
}

interface SqlFragment {
  sql: string;
  params: Array<string | number>;
}

/** 本地日期（YYYY-MM-DD）：周/月窗口边界一律在 JS 计算后绑定参数，避免依赖 SQLite 日期函数。 */
function formatDateOnly(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function localDateOnly(offsetDays = 0): string {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + offsetDays);
  return formatDateOnly(d);
}

function localMonthStart(offsetMonths = 0): string {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(1);
  d.setMonth(d.getMonth() + offsetMonths);
  return formatDateOnly(d);
}

/** 当前窗口起点与上一窗口的 [起点, 终点)；终点为开区间，与改造前的 SQL 语义一致。 */
function period(range: WorkspaceRange): { start: string | null; previousStart: string | null; previousEnd: string | null } {
  if (range === 'week') {
    const today = new Date();
    today.setHours(12, 0, 0, 0);
    const sinceMonday = (today.getDay() + 6) % 7;
    return {
      start: localDateOnly(-sinceMonday),
      previousStart: localDateOnly(-(sinceMonday + 7)),
      // 上周同一星期几的次日：固定为今天 - 6 天
      previousEnd: localDateOnly(-6),
    };
  }
  if (range === 'month') {
    const today = new Date();
    return {
      start: localMonthStart(0),
      previousStart: localMonthStart(-1),
      previousEnd: formatDateOnly(new Date(today.getFullYear(), today.getMonth() - 1, 1 + today.getDate())),
    };
  }
  return { start: null, previousStart: null, previousEnd: null };
}

/**
 * 时间窗口条件：本周按「周一至今」，上期为「上周一至上周同一星期几」；
 * 本月按「月初至今」与上月的同一日区间。边界值全部由 JS 计算并绑定参数。
 */
function timeFilter(range: WorkspaceRange, window: WorkspaceWindow, ts: string): SqlFragment {
  const { start, previousStart, previousEnd } = period(range);
  if (!start) return { sql: '', params: [] };
  if (window === 'current') return { sql: ` AND date(${ts}) >= ?`, params: [start] };
  return { sql: ` AND date(${ts}) >= ? AND date(${ts}) < ?`, params: [previousStart!, previousEnd!] };
}

function placeholders(values: readonly unknown[]): string {
  return values.map(() => '?').join(',');
}

/** 项目过滤：无可见项目时用恒假条件，杜绝越权数据泄漏。 */
function projectScope(ids: number[], column: string): SqlFragment {
  if (!ids.length) return { sql: ' AND 1 = 0', params: [] };
  return { sql: ` AND ${column} IN (${placeholders(ids)})`, params: ids };
}

/** 通知允许 project_id 为空的系统级消息，但只限当前用户可见项目范围内的通知。 */
function notificationScope(ids: number[]): SqlFragment {
  if (!ids.length) return { sql: ' AND n.project_id IS NULL', params: [] };
  return {
    sql: ` AND (n.project_id IS NULL OR n.project_id IN (${placeholders(ids)}))`,
    params: ids,
  };
}

/** 系统管理员可见全部项目。 */
export async function listAllProjectIds(database: AsyncQueryable = asyncDb): Promise<number[]> {
  const rows = await database.all<{ id: number }>(`SELECT id FROM projects ORDER BY id`);
  return rows.map((row) => Number(row.id));
}

/** 普通成员只可见 project_members 中登记的项目。 */
export async function listMemberProjectIds(
  userId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number[]> {
  const rows = await database.all<{ id: number }>(
    `SELECT project_id AS id FROM project_members WHERE user_id = ? ORDER BY project_id`,
    [userId],
  );
  return rows.map((row) => Number(row.id));
}

export { findUserDisplayName } from '../modules/organizations/public.js';

export async function findProjectName(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<WorkspaceNameRow | undefined> {
  return database.get<WorkspaceNameRow>(`SELECT name FROM projects WHERE id = ?`, [projectId]);
}

export async function projectExists(projectId: number, database: AsyncQueryable = asyncDb): Promise<boolean> {
  const row = await database.get<{ present: number }>(`SELECT 1 AS present FROM projects WHERE id = ?`, [projectId]);
  return Boolean(row);
}

export async function countAuthoredCases(
  userId: number,
  projectIds: number[],
  range: WorkspaceRange,
  window: WorkspaceWindow,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const scope = projectScope(projectIds, 'c.project_id');
  const filter = timeFilter(range, window, 'c.created_at');
  const row = await database.get<CountRow>(
    `SELECT COUNT(*) AS n FROM cases c
     WHERE c.author_user_id = ? AND c.deleted_at IS NULL${scope.sql}${filter.sql}`,
    [userId, ...scope.params, ...filter.params],
  );
  return Number(row?.n || 0);
}

export async function countAssignedOpenDefects(
  userId: number,
  projectIds: number[],
  openStatuses: string[],
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const scope = projectScope(projectIds, 'd.project_id');
  const row = await database.get<CountRow>(
    `SELECT COUNT(*) AS n FROM defects d
     WHERE (d.assignee_user_id = ? OR d.verifier_user_id = ?) AND d.status IN (${placeholders(openStatuses)})${scope.sql}`,
    [userId, userId, ...openStatuses, ...scope.params],
  );
  return Number(row?.n || 0);
}

export async function countPendingVerificationDefects(
  userId: number,
  projectIds: number[],
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const scope = projectScope(projectIds, 'd.project_id');
  const row = await database.get<CountRow>(
    `SELECT COUNT(*) AS n FROM defects d
     WHERE d.verifier_user_id = ? AND d.status = 'pending_verification'${scope.sql}`,
    [userId, ...scope.params],
  );
  return Number(row?.n || 0);
}

export async function countExecutedRecords(
  executor: string,
  projectIds: number[],
  range: WorkspaceRange,
  window: WorkspaceWindow,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const scope = projectScope(projectIds, 'c.project_id');
  const filter = timeFilter(range, window, 'er.executed_at');
  const row = await database.get<CountRow>(
    `SELECT COUNT(*) AS n FROM exec_records er JOIN cases c ON c.id = er.case_id
     WHERE er.executor = ?${scope.sql}${filter.sql}`,
    [executor, ...scope.params, ...filter.params],
  );
  return Number(row?.n || 0);
}

export async function countCreatedDefects(
  userId: number,
  projectIds: number[],
  range: WorkspaceRange,
  window: WorkspaceWindow,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const scope = projectScope(projectIds, 'd.project_id');
  const filter = timeFilter(range, window, 'd.created_at');
  const row = await database.get<CountRow>(
    `SELECT COUNT(*) AS n FROM defects d
     WHERE d.reporter_user_id = ?${scope.sql}${filter.sql}`,
    [userId, ...scope.params, ...filter.params],
  );
  return Number(row?.n || 0);
}

export async function countVerifiedDefects(
  userId: number,
  projectIds: number[],
  range: WorkspaceRange,
  window: WorkspaceWindow,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const scope = projectScope(projectIds, 'd.project_id');
  const filter = timeFilter(range, window, 'd.verified_at');
  const row = await database.get<CountRow>(
    `SELECT COUNT(*) AS n FROM defects d
     WHERE d.verifier_user_id = ? AND d.verified_at IS NOT NULL${scope.sql}${filter.sql}`,
    [userId, ...scope.params, ...filter.params],
  );
  return Number(row?.n || 0);
}

/** 待办分段 where：四段计数与列表共用同一份条件，保证计数与实际状态一致。 */
function defectScopeClause(scope: DefectScope, userId: number, openStatuses: string[]): SqlFragment {
  const openList = placeholders(openStatuses);
  if (scope === 'verify') {
    return { sql: `d.verifier_user_id = ? AND d.status = 'pending_verification'`, params: [userId] };
  }
  if (scope === 'assigned') {
    return {
      sql: `d.assignee_user_id = ? AND d.status IN (${openList}) AND d.status <> 'pending_verification'`,
      params: [userId, ...openStatuses],
    };
  }
  if (scope === 'overdue') {
    return {
      sql: `(d.assignee_user_id = ? OR d.verifier_user_id = ?) AND d.status IN (${openList})`
        + ` AND d.target_fix_date IS NOT NULL AND date(d.target_fix_date) < date('now','localtime')`,
      params: [userId, userId, ...openStatuses],
    };
  }
  return {
    sql: `(d.assignee_user_id = ? OR d.verifier_user_id = ?) AND d.status IN (${openList})`,
    params: [userId, userId, ...openStatuses],
  };
}

export async function countDefectsForScope(
  scope: DefectScope,
  userId: number,
  projectIds: number[],
  openStatuses: string[],
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const clause = defectScopeClause(scope, userId, openStatuses);
  const project = projectScope(projectIds, 'd.project_id');
  const row = await database.get<CountRow>(
    `SELECT COUNT(*) AS n FROM defects d WHERE ${clause.sql}${project.sql}`,
    [...clause.params, ...project.params],
  );
  return Number(row?.n || 0);
}

export async function listDefectsForScope(
  scope: DefectScope,
  userId: number,
  projectIds: number[],
  openStatuses: string[],
  limit: number,
  offset: number,
  database: AsyncQueryable = asyncDb,
): Promise<WorkspaceDefectRow[]> {
  const clause = defectScopeClause(scope, userId, openStatuses);
  const project = projectScope(projectIds, 'd.project_id');
  return database.all<WorkspaceDefectRow>(
    `SELECT d.id, d.defect_no, d.title, d.severity, d.priority, d.status, d.target_fix_date,
       d.assignee_user_id, d.verifier_user_id, d.updated_at, COALESCE(p.name, '') AS project_name
     FROM defects d LEFT JOIN projects p ON p.id = d.project_id
     WHERE ${clause.sql}${project.sql}
     ORDER BY CASE d.priority WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 WHEN 'P2' THEN 2 ELSE 3 END,
       d.target_fix_date IS NULL, d.target_fix_date ASC, d.id DESC
     LIMIT ? OFFSET ?`,
    [...clause.params, ...project.params, limit, offset],
  );
}

export async function listAuthoredCases(
  userId: number,
  projectIds: number[],
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<WorkspaceCaseRow[]> {
  const scope = projectScope(projectIds, 'c.project_id');
  return database.all<WorkspaceCaseRow>(
    `SELECT c.id, c.external_id, c.title, c.priority, c.updated_at, COALESCE(m.name, '未分类') AS module_name
     FROM cases c LEFT JOIN modules m ON m.id = c.module_id
     WHERE c.author_user_id = ? AND c.deleted_at IS NULL${scope.sql}
     ORDER BY c.updated_at DESC, c.id DESC LIMIT ?`,
    [userId, ...scope.params, limit],
  );
}

/** 进行中轮次：分母用独立子查询，避免 LEFT JOIN 笛卡尔积。 */
export async function findRunningRound(
  projectIds: number[],
  database: AsyncQueryable = asyncDb,
): Promise<WorkspaceRunningRoundRow | undefined> {
  const scope = projectScope(projectIds, 'v.project_id');
  return database.get<WorkspaceRunningRoundRow>(
    `SELECT r.id, r.name,
       (SELECT COUNT(*) FROM round_cases rc WHERE rc.round_id = r.id) AS total,
       (SELECT COUNT(DISTINCT er.case_id) FROM exec_records er WHERE er.round_id = r.id) AS executed
     FROM rounds r JOIN versions v ON v.id = r.version_id
     WHERE r.status = 'running'${scope.sql}
     ORDER BY r.created_at DESC, r.id DESC LIMIT 1`,
    scope.params,
  );
}

/** 本月已过天数（含今天），供服务层决定趋势骨架长度。 */
export async function getMonthElapsedDays(): Promise<number> {
  return new Date().getDate();
}

export async function listTrendDateSkeleton(days: number): Promise<WorkspaceTrendDayRow[]> {
  return Array.from({ length: Math.max(1, days) }, (_, index) => ({
    day: localDateOnly(index - (days - 1)),
  }));
}

export async function listExecutionTrend(
  executor: string,
  projectIds: number[],
  days: number,
  database: AsyncQueryable = asyncDb,
): Promise<WorkspaceTrendCountRow[]> {
  const scope = projectScope(projectIds, 'c.project_id');
  return database.all<WorkspaceTrendCountRow>(
    `SELECT date(er.executed_at) AS day, COUNT(*) AS n
     FROM exec_records er JOIN cases c ON c.id = er.case_id
     WHERE er.executor = ?${scope.sql} AND date(er.executed_at) >= ?
     GROUP BY date(er.executed_at)`,
    [executor, ...scope.params, localDateOnly(-(days - 1))],
  );
}

export async function listCreatedTrend(
  userId: number,
  projectIds: number[],
  days: number,
  database: AsyncQueryable = asyncDb,
): Promise<WorkspaceTrendCountRow[]> {
  const caseScope = projectScope(projectIds, 'c.project_id');
  const defectScope = projectScope(projectIds, 'd.project_id');
  const startDay = localDateOnly(-(days - 1));
  return database.all<WorkspaceTrendCountRow>(
    `SELECT day, SUM(n) AS n FROM (
       SELECT date(c.created_at) AS day, COUNT(*) AS n FROM cases c
       WHERE c.author_user_id = ?${caseScope.sql} AND date(c.created_at) >= ?
       GROUP BY date(c.created_at)
       UNION ALL
       SELECT date(d.created_at) AS day, COUNT(*) AS n FROM defects d
       WHERE d.reporter_user_id = ?${defectScope.sql} AND date(d.created_at) >= ?
       GROUP BY date(d.created_at)
     ) trend GROUP BY day`,
    [userId, ...caseScope.params, startDay, userId, ...defectScope.params, startDay],
  );
}

function notificationPreferenceSql(filter: NotificationFilter): SqlFragment | null {
  const clauses: string[] = [];
  const params: Array<string | number> = [];
  if (filter.mutedTypes.length) {
    clauses.push(`n.type NOT IN (${placeholders(filter.mutedTypes)})`);
    params.push(...filter.mutedTypes);
  }
  if (filter.mutedProjectIds.length) {
    clauses.push(`(n.project_id IS NULL OR n.project_id NOT IN (${placeholders(filter.mutedProjectIds)}))`);
    params.push(...filter.mutedProjectIds);
  }
  return clauses.length ? { sql: clauses.join(' AND '), params } : null;
}

/** 按类型选择动态来源，UNION ALL 后由调用方统一排序分页。 */
function activitySources(
  kind: ActivityKind,
  userId: number,
  executor: string,
  projectIds: number[],
  notificationFilter: NotificationFilter,
): SqlFragment[] {
  const sources: SqlFragment[] = [];
  if (kind === 'all' || kind === 'execution') {
    const scope = projectScope(projectIds, 'c.project_id');
    sources.push({
      sql: `SELECT 'execution' AS kind, 'er-' || er.id AS id, er.executed_at AS ts,
              ('执行用例 ' || COALESCE(c.external_id, c.id) || ' · ' || c.title) AS title,
              COALESCE(r.name, '') AS meta, er.result AS result,
              (CASE WHEN er.round_id IS NOT NULL THEN '/execute/' || er.round_id || '?case_id=' || er.case_id ELSE '/cases/' || er.case_id END) AS link,
              NULL AS notification_id, NULL AS notification_type, NULL AS read_at, NULL AS project_id,
              NULL AS defect_id, NULL AS case_id, NULL AS requirement_id, NULL AS automation_run_id, NULL AS case_task_id, NULL AS annotation_id, NULL AS version_id, NULL AS round_id
            FROM exec_records er JOIN cases c ON c.id = er.case_id
            LEFT JOIN rounds r ON r.id = er.round_id
            WHERE er.executor = ?${scope.sql}`,
      params: [executor, ...scope.params],
    });
  }
  if (kind === 'all' || kind === 'collaboration') {
    const defectScope = projectScope(projectIds, 'd.project_id');
    sources.push({
      sql: `SELECT 'comment' AS kind, 'dc-' || dc.id AS id, dc.created_at AS ts,
              ('评论缺陷 ' || d.defect_no || ' · ' || d.title) AS title,
              substr(COALESCE(dc.content, ''), 1, 60) AS meta, NULL AS result,
              ('/defects/' || d.id) AS link,
              NULL AS notification_id, NULL AS notification_type, NULL AS read_at, NULL AS project_id,
              d.id AS defect_id, NULL AS case_id, NULL AS requirement_id, NULL AS automation_run_id, NULL AS case_task_id, NULL AS annotation_id, NULL AS version_id, NULL AS round_id
            FROM defect_comments dc JOIN defects d ON d.id = dc.defect_id
            WHERE dc.user_id = ?${defectScope.sql}`,
      params: [userId, ...defectScope.params],
    });
    const caseScope = projectScope(projectIds, 'c.project_id');
    sources.push({
      sql: `SELECT 'case_change' AS kind, 'cal-' || cal.id AS id, cal.created_at AS ts,
              ('用例' || cal.action || ' · ' || c.title) AS title,
              COALESCE(cal.summary, '') AS meta, NULL AS result,
              ('/cases/' || c.id) AS link,
              NULL AS notification_id, NULL AS notification_type, NULL AS read_at, NULL AS project_id,
              NULL AS defect_id, c.id AS case_id, NULL AS requirement_id, NULL AS automation_run_id, NULL AS case_task_id, NULL AS annotation_id, NULL AS version_id, NULL AS round_id
            FROM case_action_logs cal JOIN cases c ON c.id = cal.case_id
            WHERE cal.user_id = ?${caseScope.sql}`,
      params: [userId, ...caseScope.params],
    });
  }
  if (kind === 'all' || kind === 'task') {
    const scope = notificationScope(projectIds);
    const preference = notificationPreferenceSql(notificationFilter);
    sources.push({
      sql: `SELECT 'notification' AS kind, 'nt-' || n.id AS id, n.created_at AS ts,
              n.title AS title, COALESCE(n.content, '') AS meta, NULL AS result, NULL AS link,
              n.id AS notification_id, n.type AS notification_type, n.read_at AS read_at, n.project_id AS project_id,
              n.defect_id AS defect_id, n.case_id AS case_id, n.requirement_id AS requirement_id,
              n.automation_run_id AS automation_run_id, n.case_task_id AS case_task_id,
              n.annotation_id AS annotation_id, n.version_id AS version_id, n.round_id AS round_id
            FROM notifications n WHERE n.user_id = ?${scope.sql}${preference ? ` AND ${preference.sql}` : ''}`,
      params: [userId, ...scope.params, ...(preference?.params || [])],
    });
  }
  return sources;
}

function activityUnion(
  kind: ActivityKind,
  userId: number,
  executor: string,
  projectIds: number[],
  notificationFilter: NotificationFilter,
): SqlFragment {
  const sources = activitySources(kind, userId, executor, projectIds, notificationFilter);
  return {
    sql: sources.map((source, index) => `SELECT * FROM (${source.sql}) AS source_${index}`).join(' UNION ALL '),
    params: sources.flatMap((source) => source.params),
  };
}

export async function countActivity(
  kind: ActivityKind,
  userId: number,
  executor: string,
  projectIds: number[],
  notificationFilter: NotificationFilter,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const union = activityUnion(kind, userId, executor, projectIds, notificationFilter);
  const row = await database.get<CountRow>(`SELECT COUNT(*) AS n FROM (${union.sql}) AS union_rows`, union.params);
  return Number(row?.n || 0);
}

export async function listActivity(
  kind: ActivityKind,
  userId: number,
  executor: string,
  projectIds: number[],
  notificationFilter: NotificationFilter,
  limit: number,
  offset: number,
  database: AsyncQueryable = asyncDb,
): Promise<WorkspaceActivityRow[]> {
  const union = activityUnion(kind, userId, executor, projectIds, notificationFilter);
  return database.all<WorkspaceActivityRow>(
    `${union.sql} ORDER BY ts DESC, id DESC LIMIT ? OFFSET ?`,
    [...union.params, limit, offset],
  );
}

export async function countUnreadNotifications(
  userId: number,
  projectIds: number[],
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const scope = notificationScope(projectIds);
  const row = await database.get<CountRow>(
    `SELECT COUNT(*) AS n FROM notifications n WHERE n.user_id = ? AND n.read_at IS NULL${scope.sql}`,
    [userId, ...scope.params],
  );
  return Number(row?.n || 0);
}

export async function findRequirementExtractionScopeJson(
  taskId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ scope_json?: string | null } | undefined> {
  return database.get<{ scope_json?: string | null }>(
    `SELECT scope_json FROM requirement_extraction_tasks WHERE id = ?`,
    [taskId],
  );
}

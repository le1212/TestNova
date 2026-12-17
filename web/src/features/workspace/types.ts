/** 我的工作台：与 GET /api/workspace/my 对齐的数据契约与展示工具。 */
import { RESULT_MAP } from '../../entities/execution';
import { STATUS_LABEL, severityLabel } from '../../entities/defect';

export type WorkspaceRange = 'week' | 'month' | 'all';
export type DefectScope = 'all' | 'assigned' | 'verify' | 'overdue';
export type ActivityKind = 'all' | 'execution' | 'collaboration' | 'task';

export interface WorkspaceDefect {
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

export interface WorkspaceCase {
  id: number;
  external_id: string | null;
  title: string;
  priority: string;
  module_name: string;
  updated_at: string;
}

export interface FocusItem {
  key: string;
  label: string;
  value: string;
  hint: string;
  link: string;
  tone: 'primary' | 'warning' | 'danger' | 'muted';
}

export interface TrendPoint {
  date: string;
  executed: number;
  created: number;
}

export interface ActivityItem {
  kind: 'execution' | 'comment' | 'case_change' | 'notification';
  id: string;
  ts: string;
  title: string;
  meta: string;
  result: string | null;
  link: string;
  notification_id: number | null;
  notification_type: string | null;
  read_at: string | null;
  project_id: number | null;
  defect_id: number | null;
  case_id: number | null;
  requirement_id: number | null;
  automation_run_id: number | null;
  case_task_id: number | null;
  unread: boolean;
}

export interface WorkspaceData {
  my_cases_count: number;
  my_defects_count: number;
  pending_verify_count: number;
  executed_this_week: number;
  created_this_week: number;
  verified_this_week: number;
  my_defects: WorkspaceDefect[];
  my_cases: WorkspaceCase[];
  recent_activity: Array<{ type: string; title: string; meta: string; timestamp: string; link: string; result: string | null }>;
  scope: { project_id: number | null; project_name: string; range: WorkspaceRange; range_label: string; generated_at: string };
  deltas: Record<string, { current: number; previous: number }>;
  focus_items: FocusItem[];
  defect_counts: Record<DefectScope, number>;
  defect_total: number;
  defect_page: number;
  defect_page_size: number;
  trend: TrendPoint[];
  activity: ActivityItem[];
  activity_total: number;
  activity_page: number;
  activity_page_size: number;
  activity_unread: number;
}

export interface WorkspaceFilters {
  range: WorkspaceRange;
  defectScope: DefectScope;
  activityKind: ActivityKind;
  defectPage: number;
  activityPage: number;
}

export const DEFAULT_FILTERS: WorkspaceFilters = {
  range: 'week', defectScope: 'all', activityKind: 'all', defectPage: 1, activityPage: 1,
};

export const RANGE_OPTIONS: Array<{ value: WorkspaceRange; label: string }> = [
  { value: 'week', label: '本周' }, { value: 'month', label: '本月' }, { value: 'all', label: '全部' },
];

export const DEFECT_SCOPE_OPTIONS: Array<{ value: DefectScope; label: string }> = [
  { value: 'all', label: '全部' }, { value: 'assigned', label: '待我处理' },
  { value: 'verify', label: '待我验证' }, { value: 'overdue', label: '已逾期' },
];

export const ACTIVITY_KIND_OPTIONS: Array<{ value: ActivityKind; label: string }> = [
  { value: 'all', label: '全部' }, { value: 'execution', label: '执行' },
  { value: 'collaboration', label: '协作' }, { value: 'task', label: '通知与任务' },
];

export const DEFECT_PAGE_SIZE = 8;
export const ACTIVITY_PAGE_SIZE = 10;

/** 工作台是跨项目个人汇总，不再携带项目维度参数。 */
export function workspaceQuery(filters: WorkspaceFilters): Record<string, string | number> {
  return {
    range: filters.range,
    defect_scope: filters.defectScope,
    defect_page: filters.defectPage,
    defect_page_size: DEFECT_PAGE_SIZE,
    activity_kind: filters.activityKind,
    activity_page: filters.activityPage,
    activity_page_size: ACTIVITY_PAGE_SIZE,
  };
}

/** 时间问候：只取本地小时，避免时区库依赖。 */
export function greeting(date = new Date()): string {
  const hour = date.getHours();
  if (hour < 6) return '夜深了';
  if (hour < 12) return '早上好';
  if (hour < 14) return '中午好';
  if (hour < 18) return '下午好';
  return '晚上好';
}

export function weekdayText(date = new Date()): string {
  return `星期${'日一二三四五六'[date.getDay()]}`;
}

export function deltaText(delta?: { current: number; previous: number }): string {
  if (!delta || delta.previous === 0) return '';
  const diff = delta.current - delta.previous;
  if (diff === 0) return '与上一周期持平';
  return `较上一周期 ${diff > 0 ? '+' : ''}${diff}`;
}

export function dueLabel(target: string | null): { text: string; tone: 'overdue' | 'due_soon' | 'none' } {
  if (!target) return { text: '', tone: 'none' };
  const today = new Date();
  const base = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const diff = Math.round((new Date(`${String(target).slice(0, 10)}T00:00:00`).getTime() - base) / 86_400_000);
  if (diff < 0) return { text: `逾期 ${Math.abs(diff)} 天`, tone: 'overdue' };
  if (diff <= 3) return { text: diff === 0 ? '今天到期' : `${diff} 天后到期`, tone: 'due_soon' };
  return { text: `计划 ${String(target).slice(5, 10)}`, tone: 'none' };
}

export function defectStatusText(status: string): string {
  return STATUS_LABEL[status] || status;
}

export function severityText(severity: string): string {
  return severityLabel(severity);
}

export function resultText(result: string | null): string {
  return result ? RESULT_MAP[result]?.label || result : '';
}

export function resultColor(result: string | null): string {
  if (!result) return 'var(--primary)';
  return RESULT_MAP[result]?.color || 'var(--ink-muted)';
}

/** 按通知中心既有口径给动态事件分类标签。 */
export function activityKindLabel(item: ActivityItem): string {
  if (item.kind === 'execution') return '执行';
  if (item.kind === 'comment') return '评论';
  if (item.kind === 'case_change') return '用例变更';
  const type = item.notification_type || '';
  if (type === 'assignment' || type === 'verification') return '待办提醒';
  if (type === 'overdue' || type === 'due_soon') return '到期提醒';
  if (type.includes('task') || type.includes('batch')) return '任务结果';
  if (item.defect_id) return '缺陷动态';
  if (item.case_id) return '用例留言';
  return '系统通知';
}

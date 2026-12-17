/** 缺陷队列共享类型与稳定筛选项：UI、列定义和数据加载共用同一口径。 */
import { HANDLING_STATUSES, RESOLUTION_LABEL, SEVERITY_LABEL, STATUS_LABEL } from '../../../entities/defect';

export type DefectFilters = {
  keyword: string; status: string; severity: string; priority: string; defect_type: string;
  source: string; version_id: string; reporter_user_id: string; verifier_user_id: string; due: string; view: string; resolution_type?: string; label?: string;
  created_from?: string; created_to?: string;
};
export type DefectUser = { id: number; username?: string; display_name?: string };
export type DefectRow = {
  id: number; defect_no: string; title: string; status: string; severity: string; priority: string;
  defect_type?: string; source?: string; assignee_user_id?: number | null; verifier_user_id?: number | null;
  assignee_name?: string | null; verifier_name?: string | null; current_node_assignee_id?: number | null; current_node_assignee_name?: string | null;
  target_fix_date?: string | null; due_state?: string; created_at?: string | null; resolution_type?: string | null; case_count?: number; execution_count?: number; requirement_count?: number; age_days?: number;
};
export type DefectView = { id: number; name: string; scope: 'private' | 'shared'; filters?: Partial<DefectFilters> };
export type DefectMeta = { statuses: string[]; users: DefectUser[]; versions: Array<{ id: number; name: string }>; resolution_types: string[] };
export type BoardColumn = { count: number; rows: DefectRow[] };

export const EMPTY_DEFECT_META: DefectMeta = { statuses: [], users: [], versions: [], resolution_types: [] };
export const EMPTY_FILTERS: DefectFilters = { keyword: '', status: '', severity: '', priority: '', defect_type: '', source: '', version_id: '', reporter_user_id: '', verifier_user_id: '', due: '', view: '', resolution_type: '', label: '', created_from: '', created_to: '' };
export const FILTER_KEYS: Array<keyof DefectFilters> = ['keyword', 'status', 'severity', 'priority', 'defect_type', 'source', 'version_id', 'reporter_user_id', 'verifier_user_id', 'due', 'view', 'resolution_type', 'label', 'created_from', 'created_to'];
export const COLUMN_KEYS = ['defect_no', 'title', 'severity', 'priority', 'status', 'resolution_type', 'reporter_name', 'verifier_name', 'current_node_assignee_name', 'created_at', 'target_fix_date', 'source', 'age_days', 'links', 'operation'];
export const DEFAULT_COLUMNS = ['defect_no', 'title', 'severity', 'priority', 'status', 'created_at', 'current_node_assignee_name', 'target_fix_date', 'operation'];
export const HANDLING_FILTER_VALUE = HANDLING_STATUSES.join(',');

export const PRIORITY_OPTIONS = ['P0', 'P1', 'P2', 'P3'].map((value) => ({ value, label: value }));
export const SEVERITY_OPTIONS = Object.entries(SEVERITY_LABEL).map(([value, label]) => ({ value, label }));
export const SOURCE_OPTIONS = [{ value: 'manual', label: '手工' }, { value: 'execution', label: '执行' }, { value: 'ai', label: 'AI' }];
export const DUE_OPTIONS = [{ value: 'overdue', label: '已逾期' }, { value: 'due_soon', label: '3 天内到期' }];
export const QUICK_VIEW_OPTIONS = [{ value: 'mine', label: '我的待办' }, { value: 'unassigned', label: '未分配' }];
export const DENSITY_OPTIONS = [{ value: 'small', label: '紧凑行高' }, { value: 'middle', label: '标准行高' }];
export const VIEW_MODE_OPTIONS = [{ value: 'list', label: '列表视图' }, { value: 'board', label: '看板视图' }];
export const VIEW_SCOPE_OPTIONS = [{ value: 'private', label: '仅自己可见' }, { value: 'shared', label: '项目共享（管理员）' }];
export const PAGE_SIZE_OPTIONS = ['20', '50', '100'];
export const DEFAULT_STATUS_OPTIONS = Object.keys(STATUS_LABEL).map((value) => ({ value, label: STATUS_LABEL[value] || value }));
export const DEFAULT_RESOLUTION_OPTIONS = Object.keys(RESOLUTION_LABEL).map((value) => ({ value, label: RESOLUTION_LABEL[value] || value }));

/** 不包含未提交关键词，避免输入过程中的筛选值改变已生效查询的标识。 */
export function activeDefectFilterKey(filters: DefectFilters, keyword: string): string {
  return JSON.stringify(FILTER_KEYS.map((key) => [key, key === 'keyword' ? keyword : filters[key] || '']));
}

export function sameDefectFilters(left: DefectFilters | undefined, right: DefectFilters | undefined): boolean {
  const a = activeFilterEntries(left || ({} as DefectFilters));
  const b = activeFilterEntries(right || ({} as DefectFilters));
  return a.length === b.length && a.every(([key, value]) => b.some(([k, v]) => k === key && v === value));
}

function activeFilterEntries(filters: DefectFilters): Array<[string, string]> {
  return FILTER_KEYS.map((key) => [key, String(filters[key] || '').trim()] as [string, string]).filter(([, value]) => value);
}

/** 用例库配置：筛选维度标签、列元数据与行展示小件。 */
import { CASE_STATUS_MAP } from '../../../entities/case';

export const FILTER_LABELS: Record<string, string> = {
  keyword: '搜索', module_ids: '模块', business_domain_ids: '业务域', endpoint_ids: '涉及端', priorities: '优先级',
  types: '类型', tags: '标签', statuses: '状态', authors: '负责人', exec_status: '执行状态', has_requirement: '来源需求',
  has_scenario: '场景用例', scenario_ids: '场景', no_module: '未分类',
};
export const SINGLE_VALUE_FILTERS = new Set(['keyword', 'exec_status', 'has_requirement', 'has_scenario', 'no_module']);
/** 筛选栏常驻的维度；其余维度收进「筛选」浮层，避免工具区被控件挤满。 */
export const PRIMARY_FILTER_KEYS = new Set(['keyword', 'priorities', 'types', 'statuses']);

export const COLUMN_WIDTHS: Record<string, number> = {
  external_id: 136, module: 124, priority: 70, type: 74, endpoints: 114, status: 78,
  author: 96, requirement: 168, scenario: 148, tags: 150, updated_at: 112, operation: 104,
};
export const COLUMN_LABELS: Record<string, string> = {
  external_id: '编号', module: '模块', priority: '优先级', type: '类型', endpoints: '涉及端',
  status: '状态', author: '负责人', requirement: '来源需求', scenario: '场景', tags: '标签', updated_at: '更新时间',
};
/** 列顺序以此为准；标题固定可见，其余列由用户配置显隐。 */
export const COLUMN_ORDER = ['external_id', 'title', 'module', 'priority', 'type', 'endpoints', 'status', 'author', 'requirement', 'scenario', 'tags', 'updated_at'];
export const TOGGLEABLE_COLUMNS = COLUMN_ORDER.filter((key) => key !== 'title');
export const DEFAULT_VISIBLE_COLUMNS = ['external_id', 'priority', 'type', 'endpoints', 'status', 'scenario'];
export const TITLE_MIN_WIDTH = 260;
export const DEFAULT_PAGE_SIZE = 50;

/** 模块字段是「顶层 / 中层 / 底层」的顺序，逐级去掉空值。 */
export function moduleSegmentsOf(row: any): string[] {
  return [row.module1_name, row.module2_name, row.module3_name].filter(Boolean);
}

export function modulePathOf(row: any): string {
  return moduleSegmentsOf(row).join(' / ');
}

/** 多值列的紧凑写法：只显示首个，其余折成 +N；完整值由调用方放进 title。 */
export function overflowLabel(values: string[]): string {
  if (!values.length) return '';
  return values.length === 1 ? values[0] : `${values[0]} +${values.length - 1}`;
}

export function PriorityTag({ value }: { value?: string }) {
  if (!value) return <span className="muted">—</span>;
  return <span className={`case-priority case-priority-${value.toLowerCase()}`}>{value}</span>;
}

export function StatusTag({ value }: { value?: string }) {
  const label = CASE_STATUS_MAP[value || ''] || value || '—';
  // 「生效」是绝大多数用例的常态，弱化成纯文本，避免整列彩色标签造成的视觉噪音。
  if (value === 'active') return <span className="case-status is-plain">{label}</span>;
  return <span className={`case-status case-status-${value || 'none'}`}>{label}</span>;
}

export function parseTags(value: unknown): string[] {
  try {
    const parsed = JSON.parse(String(value || '[]'));
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

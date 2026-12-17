/** 版本工作区：筛选类型、阶段/准出常量与纯函数。 */
import type { Dayjs } from 'dayjs';
import { RESULT_MAP } from '../../../entities/execution';

export function matchesCaseKeyword(row: any, keyword: string): boolean {
  return !keyword || `${row.external_id || ''} ${row.title || ''}`.toLowerCase().includes(keyword);
}

/** 最近执行口径：执行记录已由服务端按用例去重；无记录或结果为 unexecuted 均视为未执行。 */
export function latestResultOf(recordMap: Record<number, any>, caseId: number): string {
  const rec = recordMap[caseId];
  return rec && rec.result !== 'unexecuted' ? rec.result : 'unexecuted';
}

/** 服务端保证每用例只返回最近一条记录，这里仅按 case_id 建索引。 */
export function recordsByCase(rows: any[]): Record<number, any> {
  const map: Record<number, any> = {};
  for (const row of rows) map[row.case_id] = row;
  return map;
}

export const PRIORITY_OPTIONS = ['P0', 'P1', 'P2', 'P3'].map((value) => ({ value, label: value }));
export const RESULT_FILTER_OPTIONS = Object.entries(RESULT_MAP).map(([value, item]) => ({ value, label: item.label }));
/** 版本页「最近执行」的口径说明：版本资产视图按用例取本版本最近一次，不能被单轮次范围左右。 */
export const LATEST_EXEC_HINT = '本版本内该用例最近一次执行（跨轮次、跨端）；未执行 = 本版本从未执行过';

/** 用例集表格的列宽：标题列吸收剩余宽度，其余列宽合计用于推导标题列宽与横向滚动宽度。 */
export const CASE_COLUMN_WIDTHS = {
  externalId: 110,
  module: 130,
  priority: 80,
  type: 100,
  tags: 200,
  status: 90,
  assignee: 110,
  lastExecutor: 100,
  lastExec: 170,
  operation: 90,
};
export const CASE_SELECTION_WIDTH = 44;
export const CASE_TITLE_MIN_WIDTH = 260;
export const CASE_FIXED_WIDTH = Object.values(CASE_COLUMN_WIDTHS).reduce((sum, width) => sum + width, 0);

/** 创建执行轮次弹窗的用例范围筛选；空字段 = 不限。 */
export type RoundCaseFilter = { keyword: string; moduleIds: string[]; priorities: string[]; latestResults: string[]; types: string[]; tags: string[] };
export const EMPTY_ROUND_FILTER: RoundCaseFilter = { keyword: '', moduleIds: [], priorities: [], latestResults: [], types: [], tags: [] };

/** 创建轮次的快捷范围：叠加在带入范围与属性筛选之上；all = 不再额外收窄。 */
export type RoundQuickScope = 'all' | 'version_unexecuted' | 'last_round_unpassed';

/** 轮次阶段（测试计划 P0）：与服务端 ROUND_PHASE_TYPES 同源。 */
export const ROUND_PHASE_OPTIONS = [
  { value: 'smoke', label: '冒烟' },
  { value: 'functional', label: '功能' },
  { value: 'regression', label: '回归' },
  { value: 'acceptance', label: '验收' },
];
export const ROUND_PHASE_META: Record<string, { label: string; color: string }> = {
  smoke: { label: '冒烟', color: 'gold' },
  functional: { label: '功能', color: 'blue' },
  regression: { label: '回归', color: 'purple' },
  acceptance: { label: '验收', color: 'green' },
};

/** 轮次准出准则（与服务端口径一致）：null = 该维度不设闸。 */
export type RoundExitCriteria = { min_exec_rate: number | null; max_open_p0: number | null; max_open_p1: number | null };
export const DEFAULT_EXIT_CRITERIA: RoundExitCriteria = { min_exec_rate: 100, max_open_p0: 0, max_open_p1: 0 };

/** 解析轮次的 exit_criteria JSON：未自定义时回默认闸（执行率 100、开放 P0/P1 为 0）。 */
export function parseExitCriteria(raw: string | null | undefined): RoundExitCriteria {
  if (!raw) return { ...DEFAULT_EXIT_CRITERIA };
  try {
    const parsed = JSON.parse(raw);
    return {
      min_exec_rate: typeof parsed?.min_exec_rate === 'number' ? parsed.min_exec_rate : null,
      max_open_p0: typeof parsed?.max_open_p0 === 'number' ? parsed.max_open_p0 : null,
      max_open_p1: typeof parsed?.max_open_p1 === 'number' ? parsed.max_open_p1 : null,
    };
  } catch {
    return { ...DEFAULT_EXIT_CRITERIA };
  }
}

/** 编辑轮次计划弹窗：阶段/目标/时间盒/准出准则。 */
export type RoundEditState = { id: number; name: string; phase?: string; goal: string; dates: [Dayjs | null, Dayjs | null] | null; criteria: RoundExitCriteria };

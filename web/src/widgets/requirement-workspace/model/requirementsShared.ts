/** 需求管理页：筛选/排序类型与纯函数。 */
import type { LinkedCase, PersistedTestPoint } from '../../../entities/requirement';

export interface PointFilter {
  keyword: string;
  priorities: string[];
  categories: string[];
  statuses: string[];
  coverage: '' | 'covered' | 'uncovered';
}

export const EMPTY_POINT_FILTER: PointFilter = { keyword: '', priorities: [], categories: [], statuses: [], coverage: '' };

export type PointSort = 'default' | 'priority' | 'gap';

export const POINT_SORT_OPTIONS = [
  { value: 'default', label: '默认顺序' },
  { value: 'priority', label: '优先级优先' },
  { value: 'gap', label: '缺口优先' },
];

export const DOC_SORT_OPTIONS = [
  { value: 'recent', label: '最近更新' },
  { value: 'gap', label: '缺口优先' },
];

export const PRIORITY_RANK: Record<string, number> = { P0: 0, P1: 1, P2: 2, P3: 3 };

/** 原文预览（章节结构 / 字符数）防抖：需求原文可达数十万字符，逐键整理会拖慢输入。 */
export const RAW_PREVIEW_DEBOUNCE = 200;
/** 逐键预览的原文上限：超过此长度不再请求预览（保存时仍会整理），避免请求体过大 */
export const RAW_PREVIEW_MAX_CHARS = 200_000;
/** 预览里直接列出的章节条数上限：其余折叠为「等共 N 个章节」 */
export const RAW_OUTLINE_PREVIEW_LIMIT = 12;
/** 章节清单的层级缩进步长（px）：层级取自整理结果的 Markdown # 数量（1-6） */
export const RAW_OUTLINE_INDENT_STEP = 14;

/** 章节识别规则的界面文案：与 server/src/services/requirements/outline.ts 的 OutlineRule 一一对应 */
export const OUTLINE_RULE_LABELS: Record<string, string> = {
  'cn-chapter': '中文序号（一、/ 第 X 章）',
  'cn-item': '括号序号（（一）/ (1)）',
  numbered: '多级编号（1.1 / 1.1.1）',
  'numbered-item': '单级编号（1. / 1、）',
  standalone: '独立短标题行',
};

/** 保存结果文案：带原文时把整理出的章节数一并说明，0 章节如实提示而不是静默成功。 */
export function rawSavedText(action: string, rawContent: string, sectionCount: number): string {
  if (!rawContent.trim()) return action;
  return sectionCount ? `${action}，整理出 ${sectionCount} 个章节` : `${action}（原文未识别到章节）`;
}

/** 需求点 AI 深度分析结果（requirement_point_ai_analysis 的 content_json） */
export interface PointAiAnalysis {
  understanding?: string[];
  acceptance_criteria?: string[];
  risks?: string[];
  test_scenarios?: string[];
  coverage_suggestions?: string[];
  updated_at?: string;
  status?: string;
}

/** 需求点 AI 润色结果（requirement_point_polish 的 content_json，仅手动创建的文档） */
export interface PointPolish {
  description: string;
  summary?: string;
  notes?: string[];
  updated_at?: string;
}

/** 展开行的惰性缓存：用例与测试点各一次请求，展开后复用 */
export interface ExpandedDetail {
  testPoints: PersistedTestPoint[];
  cases: LinkedCase[];
}

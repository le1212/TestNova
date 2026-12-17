/**
 * 测试点设计对象：结构化字段的归一化、详细度评估与上下文拼装。
 *
 * 测试点是「测什么」的设计对象，用例是「怎么测」的执行对象。历史实现把两者压成一句 detail，
 * 导致生成用例时既看不到方法/数据，也看不到需求依据；本模块把测试点拆成可校验的字段，
 * 供提取、生成、评审、覆盖统计四个环节共用，避免各处自行解析字符串。
 */
import { formatNumberedList } from '../lib/caseText.js';

export const TEST_POINT_PRIORITIES = ['P0', 'P1', 'P2', 'P3'] as const;
export const TEST_POINT_TECHNIQUES = [
  '等价类', '边界值', '决策表', '状态迁移', '场景', '错误推测', '正交组合', '因果图', '探索性', '无',
] as const;

export type TestPointQualityStatus = 'complete' | 'incomplete' | 'unknown';

/** 未确认占位：出现即视为测试设计未完成，生成侧会优先生成/提示补齐，而不是把不确定性写进用例。 */
const PLACEHOLDER_RE = /待确认|待定|待补充|视情况|暂不明确|尚不明确|暂不确定|如有需要|按需处理/;

/** 各字段长度上限：与 test_points 落库截断保持一致，避免保存时静默丢内容。 */
const LIMITS = {
  title: 300,
  method: 1_000,
  testData: 1_000,
  expected: 2_000,
  precondition: 1_000,
  sourceExcerpt: 500,
  sourceRef: 200,
  detail: 2_000,
} as const;

export interface TestPointDesignFields {
  title: string;
  category: string;
  technique?: string;
  priority?: string;
  precondition?: string;
  method?: string;
  test_data?: string;
  expected?: string;
  source_excerpt?: string;
  source_ref?: string;
  detail?: string;
}

/** 模型偶发把可读文本输出成数组（steps/expected/coverage 等）：先按行拼接再走统一清洗。 */
function rawText(value: unknown): string {
  if (Array.isArray(value)) {
    return value.map((item) => String(item ?? '').trim()).filter(Boolean).join('\n');
  }
  return String(value ?? '');
}

function text(value: unknown, max: number): string | undefined {
  if (value === null || value === undefined) return undefined;
  const normalized = rawText(value).replace(/\r\n?/g, '\n').trim();
  if (!normalized) return undefined;
  return normalized.slice(0, max);
}

function firstPresent(raw: any, keys: string[]): unknown {
  for (const key of keys) {
    const value = raw?.[key];
    if (value !== undefined && value !== null && String(value).trim() !== '') return value;
  }
  return undefined;
}

/** 一眼可判定的完整度说明：供 UI 标记、AI 评审与生成侧补全共用，单一口径。
 *  人工录入的测试点不强制要求原文依据（source_excerpt 只约束 AI 提取），由调用方按来源传入。 */
export function assessTestPointDesign(
  fields: TestPointDesignFields,
  opts?: { requireEvidence?: boolean }
): { status: TestPointQualityStatus; issues: string[] } {
  const issues: string[] = [];
  const expected = fields.expected || '';
  const detail = fields.detail || '';
  // 有结构化字段时 detail 是服务端拼装的摘要，不能用它反过来证明“预期/方法已填”；
  // 只有历史 detail-only 行才允许用 detail 兜住这两个检查。
  const hasDesignFields = Boolean(fields.method || fields.test_data || expected);
  const legacyDetail = hasDesignFields ? '' : detail;
  const combined = [fields.method, fields.test_data, expected, detail].filter(Boolean).join(' ');
  if (!expected && !legacyDetail) issues.push('缺少预期结果');
  if (!fields.method && !legacyDetail) issues.push('缺少执行方法');
  if (opts?.requireEvidence !== false && !fields.source_excerpt) issues.push('缺少需求原文依据');
  if (PLACEHOLDER_RE.test(combined)) issues.push('含未确认占位');
  if (expected && expected.replace(/\s/g, '').length < 8) issues.push('预期过于笼统');
  return { status: issues.length ? 'incomplete' : 'complete', issues };
}

/**
 * detail 是历史兼容字段，也是 AI 评审/列表展示的人类可读摘要：
 * 有结构化字段时由服务端确定性拼装，避免模型同时输出 detail 与字段造成两套事实互相矛盾。
 */
export function composeTestPointDetail(fields: TestPointDesignFields): string | undefined {
  const method = fields.method;
  const data = fields.test_data;
  const expected = fields.expected;
  if (!method && !data && !expected) return fields.detail;
  const parts: string[] = [];
  parts.push(`方法：${method || fields.title}`);
  parts.push(`数据/条件：${data || '按需求给出的有效数据'}`);
  parts.push(`预期：${expected || '按需求定义的可观察结果'}`);
  return text(parts.join('；'), LIMITS.detail);
}

/** 模型输出 → 受控测试点字段；字段别名兼容中英文与历史 detail-only 形状。 */
export function normalizeTestPointDesign(raw: any): TestPointDesignFields | null {
  // 别名同时覆盖本系统契约与模型常见的「测试点 API」形状（title/steps/expected[]/coverage），
  // 避免一次字段命名漂移就让整批结果作废；字段语义仍由本函数统一归一化。
  const title = text(firstPresent(raw, ['point', 'title', 'name', 'test_point']), LIMITS.title);
  if (!title) return null;
  const category = text(firstPresent(raw, ['category', 'type', 'dimension', '分类']), 50) || '功能';
  const techniqueRaw = text(firstPresent(raw, ['technique', 'design_method', '设计方法']), 50);
  const snapshot: TestPointDesignFields = {
    title,
    category,
    technique: techniqueRaw && TEST_POINT_TECHNIQUES.includes(techniqueRaw as typeof TEST_POINT_TECHNIQUES[number]) ? techniqueRaw : undefined,
    priority: normalizePriority(firstPresent(raw, ['priority', '级别', '优先级'])),
    precondition: formatField(firstPresent(raw, ['precondition', 'pre_condition', 'preconditions', '前置条件', '前置']), LIMITS.precondition),
    method: formatField(firstPresent(raw, ['method', 'steps', 'step', '操作步骤', '方法', '操作', '执行方法']), LIMITS.method),
    test_data: formatField(firstPresent(raw, ['test_data', 'testData', 'data', '数据', '测试数据', '数据/条件']), LIMITS.testData),
    expected: formatField(firstPresent(raw, ['expected', 'expect', 'expectations', '预期', '预期结果', '可验证预期']), LIMITS.expected),
    source_excerpt: text(firstPresent(raw, ['source_excerpt', 'evidence', '原文依据', '依据']), LIMITS.sourceExcerpt),
    source_ref: text(firstPresent(raw, ['source_ref', 'source', '来源', '原文位置']), LIMITS.sourceRef),
    detail: text(firstPresent(raw, ['detail', 'description', 'coverage', 'note', 'notes', '描述', '备注']), LIMITS.detail),
  };
  snapshot.detail = composeTestPointDetail(snapshot);
  return snapshot;
}

function normalizePriority(value: unknown): string | undefined {
  const raw = String(value ?? '').trim().toUpperCase();
  return TEST_POINT_PRIORITIES.includes(raw as typeof TEST_POINT_PRIORITIES[number]) ? raw : undefined;
}

/** 多条目字段（前置/预期）统一为编号分行；括号内的分号不切分。 */
function formatField(value: unknown, max: number): string | undefined {
  if (value === null || value === undefined) return undefined;
  const normalized = formatNumberedList(rawText(value));
  return normalized ? normalized.slice(0, max) : undefined;
}

/** 生成/评审 prompt 用的紧凑文本：只放设计所需信息，不重复标题。 */
export function testPointDesignPromptText(fields: TestPointDesignFields): string {
  const lines = [`[${fields.category}${fields.technique ? `/${fields.technique}` : ''}${fields.priority ? `/${fields.priority}` : ''}] ${fields.title}`];
  if (fields.precondition) lines.push(`前置条件：${fields.precondition}`);
  if (fields.method) lines.push(`方法：${fields.method}`);
  if (fields.test_data) lines.push(`数据/条件：${fields.test_data}`);
  if (fields.expected) lines.push(`预期：${fields.expected}`);
  if (fields.source_excerpt) lines.push(`需求依据：${fields.source_excerpt}`);
  return lines.join('\n');
}

/** 是否包含未确认占位：生成用例时作为二次补全的触发条件。 */
export function hasUnconfirmedPlaceholder(value: unknown): boolean {
  return PLACEHOLDER_RE.test(String(value ?? ''));
}

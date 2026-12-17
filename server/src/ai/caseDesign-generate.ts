/** 需求测试点/用例生成：generate。 */
/** Requirement test-point extraction, case generation and failure analysis. */
import { type TestPoint, TECHNIQUE_HEAVY } from './caseDesign-pointsA.js';
import { type GeneratedCase } from './caseDesign-scenarios.js';
import { expectedStructureIssue } from './caseExpectation.js';
import { formatNumberedList } from '../lib/caseText.js';
import { hasUnconfirmedPlaceholder } from './testPointDesign.js';

/** 长文档分块后逐块调用模型（单次十秒级），以小并发池执行；并发再高容易触发服务限流（client 已带 429 退避）。 */
export const ENTRY_HINT_RE = /登录|进入|打开|入口|启动|点单|扫码|访问/;

/** 端名 → 登录地点：小程序端→小程序；含管理/后台→管理后台；其余去尾字「端」。 */
export function entryPlaceOf(endpointName?: string): string {
  const name = String(endpointName || '').trim();
  if (!name) return '系统';
  if (/管理|后台/.test(name)) return '管理后台';
  return name.replace(/端$/, '') || '系统';
}

/**
 * 前置条件兜底：模型漏填时优先沿用测试点的前置条件；仍为空则按用例类型给出可执行的入口前提。
 * 模型只给了数据/状态而没写入口时，自动把「已登录 + 进入被测页面」补到第一条——
 * 生成用例必须能从零开始执行，不能留下空白让执行者猜入口。
 */
export function ensureCasePrecondition(
  raw: unknown,
  context: { pointPrecondition?: unknown; type?: string; target?: string; endpointName?: string; feature?: string } = {},
): string {
  const caseType = String(context.type || '功能');
  // 接口用例的入口就是鉴权凭据，不注入界面入口；其余按端拼「已登录 + 进入被测页面」
  const entryLine = caseType === '接口'
    ? ''
    : `已登录${entryPlaceOf(context.endpointName)}${context.feature ? `并进入「${context.feature}」` : ''}`;
  const withEntry = (body: string): string => (ENTRY_HINT_RE.test(body) ? body : formatNumberedList(`${entryLine}\n${body}`));
  const explicit = formatNumberedList(raw);
  if (explicit) return caseType === '接口' ? explicit : withEntry(explicit);
  const fromPoint = formatNumberedList(context.pointPrecondition);
  if (fromPoint) return caseType === '接口' ? fromPoint : withEntry(fromPoint);
  const target = String(context.target || '').trim();
  const targetText = target ? `「${target}」` : '目标页面';
  if (caseType === '接口') return '1. 接口服务与测试环境可访问\n2. 已准备有效的鉴权凭据与测试数据';
  if (caseType === '性能') return '1. 测试环境、压测数据与监控已就绪\n2. 已确认性能基线与观察指标';
  if (caseType === '安全') return '1. 已准备不同权限的测试账号\n2. 已确认目标页面或接口的鉴权策略';
  return `1. 已登录${entryPlaceOf(context.endpointName)}并具备对应功能权限\n2. 从系统入口进入${targetText}`;
}

/** 生成用例的事实源：测试点是唯一事实来源，用例断言必须与它一致。 */
export interface GeneratedCaseFactSource {
  point: string;
  expected?: string;
  test_data?: string;
  source_excerpt?: string;
}

/** 行尾截断形态：时间值只剩 "00:44:"、或以未闭合引号/括号收尾。 */
export const TRUNCATED_VALUE_RE = /(?:\d{1,2}:\d{2}:|(?:^|[^\d])\d{1,2}:|[（「])$/;
/** 无法唯一判定的表述：二选一结果或用"按实际"替代具体预期。 */
export const AMBIGUOUS_EXPECT_RE = /为空或不|不展示或不|或不展示|按实际|视情况|酌情/;
export const STATE_QUOTED_RE = /[「]([^」]{1,12})[」]\s*(?:按钮|标签|页签|入口)?\s*(?:为|呈|处于|显示为|保持|当前|默认)*\s*(非高亮|未选中|高亮|选中)/g;
export const STATE_REVERSE_RE = /(高亮|选中|非高亮|未选中)\s*(?:为|的是)\s*[「]([^」]{1,12})[」]/g;
export const STATE_DEFAULT_HINT_RE = /默认|初始|当前|其中|首次|页面加载|进入|打开/;
export const STATE_ACTION_RE = /点击|选择|切换|勾选|输入|提交|上传|删除|保存|拖动|搜索|滑动/;
export const VALUE_TOKEN_RE = /\d{1,4}[-/月]\d{1,2}[-/月]\d{1,2}日?\s*\d{1,2}:\d{2}(?::\d{2})?|\d{1,2}:\d{2}(?::\d{2})?|\d+(?:\.\d{1,2})?\s*(?:元|积分)|1\d{10}|\d{6,}/g;

/**
 * 抽取「实体 → 是否正向状态」断言：只认引号内的控件名（需求原文与测试点的控件名都带「」），
 * 避免把「状态筛选默认选中」这类长短语误当成控件。onlyDefault 只看初始态句子（含默认/当前/其中等词且无操作动作）。
 */
export function stateAssertions(text: string, onlyDefault = false): Map<string, boolean> {
  const out = new Map<string, boolean>();
  for (const raw of String(text || '').split(/[\n。；;]/)) {
    const segment = raw.trim();
    if (!segment) continue;
    if (onlyDefault && (!STATE_DEFAULT_HINT_RE.test(segment) || STATE_ACTION_RE.test(segment))) continue;
    for (const match of segment.matchAll(STATE_QUOTED_RE)) {
      out.set(match[1].trim(), !/^非|^未/.test(match[2]));
    }
    for (const match of segment.matchAll(STATE_REVERSE_RE)) {
      out.set(match[2].trim(), !/^非|^未/.test(match[1]));
    }
  }
  return out;
}

/** 抽取原文中的具体数值（时间/金额/积分/单号/手机号），用于核对用例是否完整复制。 */
export function valueTokens(text: string): string[] {
  return [...new Set(String(text || '').match(VALUE_TOKEN_RE) || [])];
}

/**
 * 长数值截断检测：只认时间/单号/手机号这类长值（≥8 位），且用例在匹配中断处结束或接非数字。
 * 金额与积分不参与：价格去尾零、小数格式化（88.90 → 88.9）天然会引用多个相近数值，
 * 前缀匹配会把 88.99 误当成 88.90 的截断。
 */
export function detectTruncatedSourceValue(sourceText: string, caseCompact: string): string | null {
  for (const value of valueTokens(sourceText)) {
    const source = value.replace(/\s+/g, '');
    if (source.length < 8) continue;
    const anchor = source.slice(0, Math.min(6, source.length));
    const index = caseCompact.indexOf(anchor);
    if (index < 0) continue;
    let matched = 0;
    while (matched < source.length && caseCompact[index + matched] === source[matched]) matched += 1;
    if (matched >= source.length || matched < 6) continue;
    const boundary = caseCompact[index + matched];
    if (boundary === undefined || !/[0-9.]/.test(boundary)) return value;
  }
  return null;
}

/** 词面重合度：与用例查重引擎同一算法（半角化 + 去标点 + bigram Dice）。
 *  这里独立实现是为了避免 ai/caseDesign ↔ services/caseSimilarity 的循环依赖，口径保持一致。 */
export function factSimilarity(a: string, b: string): number {
  const keyOf = (text: string) => String(text || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const gramsOf = (value: string) => {
    const grams = new Set<string>();
    for (let i = 0; i + 1 < value.length; i += 1) grams.add(value.slice(i, i + 2));
    return grams;
  };
  const left = gramsOf(keyOf(a));
  const right = gramsOf(keyOf(b));
  if (!left.size || !right.size) return 0;
  let common = 0;
  for (const gram of left) if (right.has(gram)) common += 1;
  return (2 * common) / (left.size + right.size);
}

/**
 * 生成用例自检：结构详细度只提示（issues），事实性问题（blocking）必须在复核界面人工确认后才允许导入。
 * 事实校验全部可确定性判定，不额外调用模型：数值完整性、断言方向、归属相似度、判定唯一性。
 */
export function assessGeneratedCase(
  item: { title: string; precondition: string; steps: string[]; expected: string },
  style: '简短' | '详细',
  point?: GeneratedCaseFactSource | null,
  context?: { sourceText?: string },
): { issues: string[]; blocking: string[] } {
  const issues: string[] = [];
  if (!item.title) issues.push('缺少标题');
  if (!item.precondition.trim()) issues.push('缺少前置条件');
  if (item.steps.length < 2) issues.push('步骤少于 2 步');
  else if (style === '详细' && item.steps.length < 3) issues.push('详细风格步骤少于 3 步');
  const expectedLines = item.expected.split('\n').map((line) => line.trim()).filter(Boolean);
  if (!expectedLines.length) issues.push('缺少预期结果');
  const structureIssue = expectedStructureIssue(item.expected, item.steps.length);
  if (structureIssue) issues.push(structureIssue);
  if (hasUnconfirmedPlaceholder([item.precondition, ...item.steps, item.expected].join(' '))) issues.push('含未确认占位');
  // 入口可执行性：前置与首步都没有「登录/进入/打开」类动作，执行者无法从零开始
  if (!ENTRY_HINT_RE.test(item.precondition) && !ENTRY_HINT_RE.test(item.steps[0] || '')) {
    issues.push('前置缺少入口路径（登录/进入被测页面），执行者无法从零开始');
  }

  const blocking: string[] = [];
  const caseText = [item.title, ...item.steps, item.expected].join('\n');
  const truncatedLine = expectedLines.find((line) => TRUNCATED_VALUE_RE.test(line));
  if (truncatedLine) {
    blocking.push(`数值截断：预期行末尾「${truncatedLine.slice(-40)}」不完整，请按原文补全`);
  }
  if (point) {
    // 长数值在用例里只剩前段（如 00:44:55 → 00:44:），说明复制时丢字；短金额格式差异不算截断
    const truncatedValue = detectTruncatedSourceValue(
      [point.expected, point.test_data, point.source_excerpt].filter(Boolean).join('\n'),
      caseText.replace(/\s+/g, ''),
    );
    if (truncatedValue) {
      blocking.push(`数值截断：原文「${truncatedValue}」在用例里只保留了前段，必须完整复制`);
    }
    const sourceStates = stateAssertions(`${point.point}\n${point.expected || ''}`);
    const caseStates = stateAssertions(caseText);
    let conflict = '';
    for (const [entity, positive] of sourceStates) {
      const caseValue = caseStates.get(entity);
      if (caseValue !== undefined && caseValue !== positive) {
        conflict = `事实冲突：测试点判定「${entity}」${positive ? '为高亮/选中' : '为非高亮/未选中'}，用例写成相反状态`;
        break;
      }
    }
    if (!conflict) {
      // 默认态断言以需求原文为最终事实源（测试点也可能写错）：原文说「预定」当前高亮，用例写成「堂食」默认高亮 → 冲突
      const authority = context?.sourceText?.trim() || `${point.point}\n${point.expected || ''}`;
      const sourceDefault = stateAssertions(authority, true);
      const caseDefault = stateAssertions(caseText, true);
      const sourceEntities = [...sourceDefault.keys()];
      const caseEntities = [...caseDefault.keys()];
      if (sourceEntities.length && caseEntities.length && !caseEntities.some((entity) => sourceDefault.has(entity))) {
        conflict = `事实冲突：原文默认状态断言「${sourceEntities.join('、')}」，用例写成「${caseEntities.join('、')}」，断言对象不一致`;
      }
    }
    if (conflict) blocking.push(conflict);
    const similarity = factSimilarity(`${item.title} ${item.steps.slice(0, 2).join(' ')}`, `${point.point} ${point.expected || ''}`);
    if (similarity < 0.08) {
      blocking.push(`归属存疑：与所引用测试点的词面重合度 ${(similarity * 100).toFixed(0)}%，请确认是否挂错测试点`);
    }
  }
  const ambiguous = expectedLines.find((line) => AMBIGUOUS_EXPECT_RE.test(line));
  if (ambiguous) {
    blocking.push(`判定不唯一：预期「${ambiguous.slice(0, 40)}」含二选一或按实际表述，请改成唯一可判定结果`);
  }
  return { issues, blocking };
}

/**
 * 复杂测试点只产出 1 条用例时的复核标记：覆盖由设计方法决定，不用固定条数硬凑，
 * 但“边界值/等价类/决策表/状态迁移”或明确列出多组数据的点只出 1 条，存在漏项风险，必须让人看见。
 */
export function flagThinComplexCoverage(cases: GeneratedCase[], testPoints: TestPoint[]): void {
  const counts = new Map<number, number>();
  for (const item of cases) {
    if (typeof item.test_point_index === 'number') {
      counts.set(item.test_point_index, (counts.get(item.test_point_index) || 0) + 1);
    }
  }
  for (const item of cases) {
    if (typeof item.test_point_index !== 'number' || (counts.get(item.test_point_index) || 0) > 1) continue;
    const point = testPoints[item.test_point_index];
    if (!point) continue;
    const techniqueHeavy = TECHNIQUE_HEAVY.has(String(point.technique || ''));
    const enumeratedDataCount = String(point.test_data || '')
      .split(/\r?\n/)
      .filter((line) => /^\s*(?:\d+[.、)]|[-*])\s*\S/.test(line)).length;
    if (!techniqueHeavy && enumeratedDataCount < 3) continue;
    const issue = techniqueHeavy
      ? `该测试点使用「${point.technique}」设计方法但仅生成 1 条用例，请确认是否已覆盖全部等价类/边界/规则`
      : `该测试点列出 ${enumeratedDataCount} 组数据/条件但仅生成 1 条用例，请确认是否已逐项覆盖`;
    if (!item.quality_issues?.includes(issue)) item.quality_issues = [...(item.quality_issues || []), issue];
  }
}

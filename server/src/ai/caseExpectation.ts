/** 预期结果结构：标准是按步骤分组；兼容历史平铺编号并做确定性规范化。 */
import { formatNumberedList } from '../lib/caseText.js';

export interface NormalizedExpected {
  expected: string;
  issue: string | null;
}

const STEP_GROUP_RE = /^步骤\s*(\d+)\s*预期\s*[：:]\s*(.*)$/;
const FLAT_NUMBER_RE = /^(\d+)\s*[.、)]\s*(.*)$/;

function linesOf(text: string): string[] {
  return String(text || '').replace(/\r\n/g, '\n').split('\n');
}

/** 解析「步骤N预期：」分组；首个非空行不是分组标题时返回 null。 */
function parseGrouped(expected: string): Array<{ num: number; body: string[] }> | null {
  const lines = linesOf(expected);
  const first = lines.find((line) => line.trim());
  if (!first || !STEP_GROUP_RE.test(first.trim())) return null;
  const groups: Array<{ num: number; body: string[] }> = [];
  let current: { num: number; body: string[] } | null = null;
  for (const line of lines) {
    const match = line.trim().match(STEP_GROUP_RE);
    if (match) {
      current = { num: Number(match[1]), body: match[2] ? [match[2]] : [] };
      groups.push(current);
      continue;
    }
    if (current) current.body.push(line);
  }
  return groups.length ? groups : null;
}

/** 解析逐行 1. 2. 3. 平铺编号；不足两条或首行不是编号时返回 null。 */
function parseFlatNumbered(expected: string): string[] | null {
  const lines = linesOf(expected).map((line) => line.trim()).filter(Boolean);
  if (!lines.length) return null;
  const items: string[] = [];
  let current: string | null = null;
  let numbered = 0;
  for (const line of lines) {
    const match = line.match(FLAT_NUMBER_RE);
    if (match) {
      numbered += 1;
      if (current !== null) items.push(current.trim());
      current = match[2];
      continue;
    }
    if (current === null) return null;
    current += ` ${line}`;
  }
  if (current !== null) items.push(current.trim());
  return numbered >= 2 ? items.filter(Boolean) : null;
}

/** 解析「1. A；2. B；3. C」行内编号；任一段不匹配或不足两段时返回 null。 */
function parseInlineNumbered(expected: string): string[] | null {
  const text = expected.trim();
  if (!text) return null;
  const parts = text.split(/[；;]\s*(?=\d+\s*[.、)])/).map((part) => part.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  const items: string[] = [];
  for (const part of parts) {
    const match = part.match(FLAT_NUMBER_RE);
    if (!match) return null;
    items.push(match[2].trim());
  }
  return items.filter(Boolean);
}

/** 统一格式：步骤N预期：\n- 断言。 */
export function formatExpectedBySteps(items: string[]): string {
  return items
    .map((item, index) => {
      const lines = linesOf(item).map((line) => line.trim()).filter(Boolean);
      const body = lines.length
        ? lines.map((line) => `- ${line.replace(/^[-*]\s*/, '')}`).join('\n')
        : '- 未提供可观察结果';
      return `步骤${index + 1}预期：\n${body}`;
    })
    .join('\n');
}

/**
 * 规范化预期结果：
 * - 已是合法步骤分组 → 原样保留；
 * - 平铺编号/行内编号/逐行断言数量与步骤数一致 → 确定性转成分组；
 * - 数量不一致 → 保留原文并返回 issue，交由质量复核拦截。
 */
export function normalizeExpectedBySteps(expected: string, steps: string[]): NormalizedExpected {
  const stepCount = steps.length;
  const text = String(expected || '').trim();
  if (!text) return { expected: '', issue: '缺少预期结果' };
  if (stepCount <= 0) return { expected: text, issue: null };

  const grouped = parseGrouped(text);
  if (grouped) {
    const numbers = grouped.map((group) => group.num);
    const valid = numbers.length === stepCount && numbers.every((num, index) => num === index + 1);
    return {
      expected: text,
      issue: valid
        ? null
        : `预期结果步骤分组与步骤数不一致（步骤 ${stepCount}，预期组 ${numbers.length}）`,
    };
  }

  const flat = parseFlatNumbered(text);
  if (flat) {
    return flat.length === stepCount
      ? { expected: formatExpectedBySteps(flat), issue: null }
      : {
          expected: text,
          issue: `预期结果条数与步骤数不一致（步骤 ${stepCount}，预期 ${flat.length}）`,
        };
  }

  const inline = parseInlineNumbered(text);
  if (inline) {
    return inline.length === stepCount
      ? { expected: formatExpectedBySteps(inline), issue: null }
      : {
          expected: text,
          issue: `预期结果条数与步骤数不一致（步骤 ${stepCount}，预期 ${inline.length}）`,
        };
  }

  const lines = linesOf(text).map((line) => line.trim()).filter(Boolean);
  if (lines.length === stepCount) return { expected: formatExpectedBySteps(lines), issue: null };
  if (stepCount === 1) return { expected: formatExpectedBySteps([text]), issue: null };
  return {
    expected: text,
    issue: `预期结果未按步骤分组（步骤 ${stepCount}，预期 ${lines.length} 行）`,
  };
}

/** 只取结构问题，供生成质量自检复用。 */
export function expectedStructureIssue(expected: string, stepCount: number): string | null {
  return normalizeExpectedBySteps(expected, new Array(Math.max(stepCount, 0)).fill('')).issue;
}

/**
 * 落库口径：与生成侧 normalizeExpectedBySteps 一致，但保底行为不同——
 * 分组原样保留（组数与步骤数不一致也保结构，不在导入口破坏既有分组）；
 * 无法归属步骤的平铺文本维持 formatNumberedList 的整洁行为，不引入回归。
 */
export function normalizeExpectedForImport(expected: unknown, steps: unknown): string {
  const text = String(expected ?? '').trim();
  if (!text) return '';
  const grouped = parseGrouped(text);
  if (grouped) return text;

  const stepCount = Array.isArray(steps) ? steps.length : 0;
  if (stepCount > 0) {
    const normalized = normalizeExpectedBySteps(text, steps as string[]);
    // 数量一致已被转成分组；数量不一致时 normalizeExpectedBySteps 会原样返回，落到下方保底
    if (parseGrouped(normalized.expected)) return normalized.expected;
  }
  return formatNumberedList(text);
}

/**
 * 还原被 formatNumberedList 拍平的分组预期（存量修复专用，确定性指纹匹配）：
 * 仅当所有非空行都是「N. 内容」编号行、编号行内容出现 ≥2 个「步骤N预期：」组头、
 * 且首个组头前没有普通条目时才还原为分组结构；任一条件不满足返回 null，绝不误伤。
 */
export function repairFlattenedExpectedGroups(expected: unknown): string | null {
  const lines = linesOf(String(expected ?? '')).filter((line) => line.trim());
  if (!lines.length) return null;
  const numbered = lines.map((line) => line.trim().match(/^(\d{1,3})\.\s*(.*)$/));
  if (numbered.some((match) => !match)) return null;

  const restored: string[] = [];
  let groupCount = 0;
  let groupHasBody = false;
  let bodyBeforeFirstHead = false;
  for (const match of numbered) {
    const content = match![2].trim();
    const head = content.match(STEP_GROUP_RE);
    if (head) {
      // 上一组必须有断言；首个组头前出现普通条目说明不是纯粹的拍平分组
      if (groupCount > 0 && !groupHasBody) return null;
      if (groupCount === 0 && bodyBeforeFirstHead) return null;
      groupCount += 1;
      groupHasBody = false;
      restored.push(`步骤${Number(head[1])}预期：`);
      // 组头行内的正文（「1. 步骤1预期：成功进入首页」）是该组的第一条断言，不能丢弃
      const inlineBody = head[2].trim();
      if (inlineBody) {
        groupHasBody = true;
        restored.push(`- ${inlineBody}`);
      }
      continue;
    }
    if (groupCount === 0) {
      bodyBeforeFirstHead = true;
      continue;
    }
    groupHasBody = true;
    restored.push(`- ${content}`);
  }
  if (groupCount < 2 || !groupHasBody) return null;
  return restored.join('\n');
}

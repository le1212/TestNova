/** 需求原文分段与片段哈希（覆盖对账的纯文本层）。 */
import { createHash } from 'node:crypto';
import { normalizeSimilarityText } from '../modules/cases/public.js';

/** 条目最小长度：短于该值的碎片并入前一条，避免「页面状态：」这类标题行单独成段 */
const SEGMENT_MIN_CHARS = 12;
/** 单次对账的条目上限：超出显式标注截断 */
const MAX_SEGMENTS = 1_000;

interface RawAuditSegment {
  text: string;
  section: string;
  nonTestableReason: string | null;
}

/* ---------------- 原文分段 ---------------- */

/** 列表项前缀：编号或项目符号。分段时不能把短步骤并回上一句，否则「4. …；5. …」会被粘成一团。 */
function isListSegment(text: string): boolean {
  return /^\s*(?:\d+[.、)．]|[-•·])\s*/.test(text);
}

/** 长行在括号外的句读处切分；列表编号与项目符号前单独切一刀。 */
function splitInlineParts(text: string): string[] {
  const parts: string[] = [];
  for (const chunk of text.split(/(?<=[。；;])\s*(?=(?:\d+[.、)．])|[-•·]\s)/)) {
    // split 的 lookbehind 会把分隔用的「；」留在前一段末尾，展示前去掉，避免出现「…。；」
    const trimmed = chunk.trim().replace(/[；;]$/, '').trim();
    if (!trimmed) continue;
    if (trimmed.length <= 120) {
      parts.push(trimmed);
      continue;
    }
    let buffer = '';
    let depth = 0;
    for (const ch of trimmed) {
      buffer += ch;
      if ('（「【'.includes(ch)) depth += 1;
      else if ('）」】'.includes(ch)) depth = Math.max(0, depth - 1);
      else if (depth === 0 && '。；;？！?'.includes(ch)) {
        parts.push(buffer.trim());
        buffer = '';
      }
    }
    if (buffer.trim()) parts.push(buffer.trim());
  }
  return parts;
}

/**
 * 结构化分段：跳过 Markdown 标题和纯标签行，只保留可验证条目；
 * 「## 切图」章节与「**待确认**」段落直接标记为非测试内容，不再送进匹配与 AI。
 */
export function segmentRequirementDocument(raw: string): { segments: RawAuditSegment[]; truncated: boolean } {
  const lines = String(raw || '').replace(/\r\n?/g, '\n').split('\n');
  const collected: RawAuditSegment[] = [];
  let section = '';
  let cutSection = false;
  let pendingSection = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || /^[|\-—:：\s]+$/.test(trimmed)) continue;
    if (/^#{1,6}\s+/.test(trimmed)) {
      section = trimmed.replace(/^#{1,6}\s+/, '').trim();
      cutSection = /切图|画板走查|设计稿说明/.test(section);
      pendingSection = false;
      continue;
    }
    if (/^\*\*待确认\*\*\s*[：:]?\s*$/.test(trimmed)) {
      pendingSection = true;
      continue;
    }
    if (/^\*\*(?:功能描述|字段与规则|页面状态|操作流程|边界与异常)\*\*\s*[：:]?\s*$/.test(trimmed)) {
      pendingSection = false;
      continue;
    }
    const labelMatch = trimmed.match(/^\*\*(功能描述|字段与规则|页面状态|操作流程|边界与异常|待确认)\*\*\s*[：:]\s*/);
    let nonTestableReason: string | null = null;
    if (labelMatch) {
      if (labelMatch[1] === '待确认') pendingSection = true;
      nonTestableReason = '章节说明/结构化标签，非可验证需求规则';
    }
    if (cutSection) nonTestableReason = '切图/画板说明，非可验证需求规则';
    else if (pendingSection) nonTestableReason = '原文待确认项，非可验证需求规则';
    for (const part of splitInlineParts(trimmed)) {
      collected.push({ text: part, section, nonTestableReason });
    }
  }
  const segments: RawAuditSegment[] = [];
  for (const segment of collected) {
    const shouldMerge = segment.text.length < SEGMENT_MIN_CHARS
      && segments.length > 0
      && !isListSegment(segment.text)
      && !segment.nonTestableReason
      && !segments[segments.length - 1].nonTestableReason;
    if (shouldMerge) {
      const previous = segments[segments.length - 1];
      previous.text = `${previous.text}${/[：:]$/.test(previous.text) ? '' : '；'}${segment.text}`;
      continue;
    }
    segments.push({ ...segment });
  }
  return { segments: segments.slice(0, MAX_SEGMENTS), truncated: segments.length > MAX_SEGMENTS };
}

/** 兼容旧调用方的纯文本分段入口。 */
export function segmentRequirementText(raw: string): { segments: string[]; truncated: boolean } {
  const { segments, truncated } = segmentRequirementDocument(raw);
  return { segments: segments.map((segment) => segment.text), truncated };
}

/** 去掉列表编号、标题标记与首尾加粗标签，得到用于归属/证据判断的正文。 */
export function cleanSegmentText(text: string): string {
  let value = String(text || '').trim();
  value = value.replace(/^\s*(?:\d+[.、)．]|[-•·])\s*/, '');
  value = value.replace(/^#{1,6}\s*/, '');
  value = value.replace(/^\*\*[^*]{1,30}\*\*\s*[：:]?\s*/, '');
  value = value.replace(/[；;]\s*\*\*[^*]{1,30}\*\*\s*[：:]?\s*$/, '');
  return value.trim();
}

/** 片段处置哈希：归一化正文的 sha256；同一段文本在重新分段后仍能命中同一处置。 */
export function coverageSegmentHash(text: string): string {
  return createHash('sha256').update(normalizeSimilarityText(cleanSegmentText(text))).digest('hex');
}


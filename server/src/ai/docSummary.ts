/** 文档级 AI 理解摘要：生成、派生式失效（source_hash）、给下游 AI 功能的共享上下文块。 */
import { createHash } from 'node:crypto';
import { asyncDb } from '../db.js';
import type { AsyncQueryable } from '../db/async.js';

import { findRequirementRowAsync } from '../modules/requirements/public.js';
import { AiError, jsonCompletion } from './client.js';
import { findDocSummary, markDocSummaryFailed, upsertDocSummaryCompleted } from '../modules/ai/index.js';

/** 可测模式：显式传入数据库句柄（内存库夹具）；缺省用进程单例。 */
type DatabaseHandle = AsyncQueryable;

export const DOC_SUMMARY_VERSION = 1;

/** 摘要生成读取的原文预算：与测试点提取同量级，头截断保关键信息。 */
const DOC_SOURCE_BUDGET = 12_000;

export interface DocSummaryContent {
  theme: string;
  background: string;
  terminology: Array<{ term: string; meaning: string }>;
  chapters: Array<{ title: string; summary: string }>;
  rules: string[];
  boundaries: string[];
}

export interface DocSummaryRow {
  requirement_id: number;
  content_json: string;
  schema_version: number;
  source_hash: string;
  status: string;
  model: string;
  tokens: number;
  updated_at: string;
}

const LIMITS = { terminology: 8, chapters: 12, rules: 5, boundaries: 3 } as const;

function textValue(value: any): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value).trim();
  return '';
}

export function normalizeDocSummary(value: any): DocSummaryContent {
  const terms = Array.isArray(value?.terminology || value?.术语) ? value.terminology || value.术语 : [];
  const chapters = Array.isArray(value?.chapters || value?.章节) ? value.chapters || value.章节 : [];
  const list = (input: any, limit: number) => (Array.isArray(input) ? input.map(textValue).filter(Boolean).slice(0, limit) : []);
  return {
    theme: textValue(value?.theme || value?.主题),
    background: textValue(value?.background || value?.背景),
    terminology: terms
      .map((item: any) => ({ term: textValue(item?.term || item?.term_name || item?.name), meaning: textValue(item?.meaning || item?.definition || item?.description) }))
      .filter((item: { term: string; meaning: string }) => item.term)
      .slice(0, LIMITS.terminology),
    chapters: chapters
      .map((item: any) => ({ title: textValue(item?.title || item?.name), summary: textValue(item?.summary || item?.content) }))
      .filter((item: { title: string; summary: string }) => item.title && item.summary)
      .slice(0, LIMITS.chapters),
    rules: list(value?.rules || value?.业务规则, LIMITS.rules),
    boundaries: list(value?.boundaries || value?.边界, LIMITS.boundaries),
  };
}

export function docSourceHash(doc: { name: string; version: string; description: string; raw_content: string }): string {
  return createHash('sha256')
    .update(JSON.stringify({ name: doc.name, version: doc.version || '', description: doc.description || '', raw: doc.raw_content || '' }))
    .digest('hex');
}

async function loadDoc(requirementId: number, database: DatabaseHandle = asyncDb) {
  return await findRequirementRowAsync(requirementId, database) as
    | { id: number; project_id: number; name: string; version: string; description: string; raw_content: string }
    | undefined;
}

/** 摘要行 + 派生式新鲜度：存储 hash 与当前文档 hash 不一致即视为待更新。 */
export async function getDocSummary(requirementId: number, database: DatabaseHandle = asyncDb): Promise<{ status: 'none' | 'completed' | 'stale' | 'failed'; summary: DocSummaryContent | null; row: DocSummaryRow | null; hashMatches: boolean }> {
  const doc = await loadDoc(requirementId, database);
  if (!doc) return { status: 'none', summary: null, row: null, hashMatches: false };
  const row = await findDocSummary(requirementId, database);
  if (!row) return { status: 'none', summary: null, row: null, hashMatches: false };
  const hashMatches = row.source_hash === docSourceHash(doc) && row.schema_version >= DOC_SUMMARY_VERSION;
  let summary: DocSummaryContent | null = null;
  try {
    summary = JSON.parse(row.content_json || 'null');
  } catch {
    summary = null;
  }
  if (!summary) return { status: 'none', summary: null, row, hashMatches: false };
  return { status: hashMatches ? 'completed' : 'stale', summary, row, hashMatches };
}

/** 下游 AI 功能的共享上下文块：仅当摘要存在且与文档版本一致时返回，否则空串（调用方按无摘要组装）。 */
export async function buildDocSummaryContext(requirementId: number, maxChars = 1200, database: DatabaseHandle = asyncDb): Promise<string> {
  const { status, summary } = await getDocSummary(requirementId, database);
  if (status !== 'completed' || !summary) return '';
  const parts: string[] = [];
  if (summary.theme) parts.push(`主题：${summary.theme}`);
  if (summary.background) parts.push(`背景：${summary.background}`);
  if (summary.terminology.length) {
    parts.push(`术语：${summary.terminology.map((item) => `${item.term}=${item.meaning}`).join('；')}`);
  }
  if (summary.rules.length) parts.push(`业务规则：${summary.rules.join('；')}`);
  if (summary.boundaries.length) parts.push(`边界：${summary.boundaries.join('；')}`);
  if (!parts.length) return '';
  const block = `【文档理解】${parts.join('\n')}`;
  return block.length <= maxChars ? block : block.slice(0, maxChars - 1) + '…';
}

const generationLocks = new Set<number>();

export async function generateDocSummary(requirementId: number, userId: number | null, database: DatabaseHandle = asyncDb): Promise<DocSummaryContent> {
  const doc = await loadDoc(requirementId, database);
  if (!doc) throw new AiError('需求文档不存在');
  if (generationLocks.has(requirementId)) throw new AiError('该文档正在生成理解摘要，请稍候刷新结果');
  generationLocks.add(requirementId);
  try {
    const source = [doc.description, doc.raw_content].filter(Boolean).join('\n').trim();
    if (!source) throw new AiError('该文档没有可理解的内容（简介与原文均为空）');
    const budgeted = source.length > DOC_SOURCE_BUDGET ? source.slice(0, DOC_SOURCE_BUDGET) : source;
    const prompt =
      `需求文档「${doc.name}」（版本 ${doc.version || '未标注'}）内容如下：\n${budgeted}\n\n` +
      '请通读并输出对这份需求文档的整体理解，JSON 格式：{"theme": "一句话业务主题", "background": "业务背景与目标(≤120字)", ' +
      '"terminology": [{"term": "业务术语", "meaning": "在本需求中的准确含义"}], ' +
      '"chapters": [{"title": "章节/功能块名", "summary": "该部分讲了什么(≤80字)"}], ' +
      '"rules": ["明确的业务规则或约束"], "boundaries": ["明确不在范围内/边界情况"]}。' +
      '术语只收录理解后续工作（提取测试点、设计用例）所必需的；规则与边界只写文档中明确写出的，禁止推测。';
    const result = await jsonCompletion(prompt, {
      system: '你是资深需求分析师。只依据给定文档内容输出理解结果，不确定的内容留空数组；禁止编造文档中不存在的信息。',
      max_tokens: 4000,
    });
    const summary = normalizeDocSummary(result);
    if (!summary.theme && !summary.chapters.length) throw new AiError('AI 返回内容中没有可用的理解结果');
    const hash = docSourceHash(doc);
    const model = '';
    await upsertDocSummaryCompleted({
      requirementId,
      contentJson: JSON.stringify(summary),
      schemaVersion: DOC_SUMMARY_VERSION,
      sourceHash: hash,
      model,
      tokens: 0,
      userId,
    }, database);
    return summary;
  } catch (error) {
    const message = error instanceof AiError ? error.message : error instanceof Error ? error.message : '生成失败';
    await markDocSummaryFailed({ requirementId, schemaVersion: DOC_SUMMARY_VERSION, message, userId }, database);
    throw error;
  } finally {
    generationLocks.delete(requirementId);
  }
}

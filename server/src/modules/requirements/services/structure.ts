/**
 * 第 1 层：导入时 AI 结构化纠偏。
 * 以 raw_content 为唯一事实源，按 ## 章节分片送模型归一化：
 * 合并章节伪需求点、拆分一点多义、把表格/附录内容落进描述。
 * 模型只允许改写原文支撑的内容，编造风险通过 notes 上报而不是混进需求点。
 */
import { AiError, jsonCompletion } from '../../../ai/client.js';
import { isMetaPointTitle, normalizePointTitle } from './audit.js';

export interface StructuredPoint {
  title: string;
  description: string;
  priority: string;
  category: string;
  /** PRD 侧编号（REQ-xx / TP-xxx），原文没有则留空；供用例导入受控匹配 */
  code: string;
}

export interface StructureResult {
  points: StructuredPoint[];
  /** 失败分片的提示；失败分片保留规则解析结果，由前端提示用户 */
  warnings: string[];
  shard_count: number;
}

const STRUCTURE_CONCURRENCY = 3;
const MAX_POINTS_PER_SHARD = 40;
const PRIORITIES = new Set(['P0', 'P1', 'P2', 'P3']);

/** 结构化提示词/规则版本：递增会使纠偏计划的结构化缓存整体失效（缓存键组成部分）。 */
export const STRUCTURE_PROMPT_VERSION = 2;

const STRUCTURE_SYSTEM =
  '你是资深的测试需求分析师。只输出合法 JSON：{"points":[{"title":"","description":"","priority":"P2","category":"","code":""}],"notes":[]}。\n' +
  '规则：\n' +
  '1. 只允许使用原文内容归纳与改写，禁止编造原文没有的功能；原文没有依据、需要人确认的信息写进 notes，不要混进需求点。\n' +
  '2. 章节标题（一、二、…、概述、附录、模块对比）本身不是需求点：内容归属到具体功能点；整章确实是多条独立规则集合时拆成多条需求点。\n' +
  '3. 文档说明类章节——使用说明/阅读指南、文档结构与来源、版本与冲突裁决/修订历史、标记含义/图例、完整目录、需求来源与相关文档、待确认事项与需求缺口、术语表/名词解释等——不是需求点，禁止为它们输出条目；其中对需求有约束的内容（如冲突裁决规则、待确认的需求缺口）写进 notes，或并入相关的具体需求点描述。\n' +
  '4. 每条需求点是一个可独立验证的行为：title 具体到能力（如「支持手机号验证码登录」），description 保留数值、边界、状态流转等硬约束，不要只写「详见附录」。\n' +
  '5. priority 从 P0/P1/P2/P3 中按业务关键性判断；category 用章节的业务名称（如「登录」「订单」），不要带「三、」这类章节编号。\n' +
  '6. 原文里出现需求/测试点编号（如 REQ-08、TP-001、需求编号）时，把该条对应编号原样写入 code；没有编号就留空，禁止编造编号。';

/** 单片目标长度：超过则按空行段落二次切分，保证模型能逐节细化而不是压缩摘要 */
const MAX_SHARD_CHARS = 6000;
/** 相邻小片合并阈值：避免几十个碎片段各发一次模型调用 */
const MIN_SHARD_CHARS = 2000;

/**
 * 按文档层级分片：优先 ###（功能需求粒度），无 ### 时回退 ## 章节；
 * 相邻小片合并到 MIN_SHARD_CHARS，单片超 MAX_SHARD_CHARS 按空行段落二次切分。
 * 章节式长文档（如按 ## 分大部分）依赖细粒度分片才能提取出可验证需求点，而不是章节摘要。
 */
export function shardByChapter(rawContent: string): string[] {
  const lines = String(rawContent || '').split(/\r?\n/);
  const level = lines.some((line) => /^###\s+/.test(line)) ? 3 : 2;
  const marker = new RegExp(`^#{${level}}\\s+`);
  const blocks: string[] = [];
  let current: string[] = [];
  const flushBlock = () => {
    if (current.some((line) => line.trim())) blocks.push(current.join('\n'));
    current = [];
  };
  for (const line of lines) {
    if (marker.test(line) && current.some((item) => item.trim())) flushBlock();
    current.push(line);
  }
  flushBlock();

  const shards: string[] = [];
  let buffer: string[] = [];
  const flushBuffer = () => {
    if (buffer.some((line) => line.trim())) shards.push(buffer.join('\n'));
    buffer = [];
  };
  for (const block of blocks) {
    // 一二级标题（前导/章节）永远独立成片：分片的兜底分类取片首标题，跨章节合并会污染分类
    if (/^#{1,2}\s+/.test(block) && !/^###\s+/.test(block)) flushBuffer();
    if (block.length > MAX_SHARD_CHARS) {
      flushBuffer();
      shards.push(...splitOversizeBlock(block));
      continue;
    }
    buffer.push(block);
    if (buffer.join('\n').length >= MIN_SHARD_CHARS) flushBuffer();
  }
  flushBuffer();
  if (!shards.length) return String(rawContent || '').trim() ? [String(rawContent)] : [];
  return shards;
}

/** 超长块按空行段落聚合切分；单段仍超限的按行硬切 */
function splitOversizeBlock(block: string): string[] {
  const out: string[] = [];
  let buffer: string[] = [];
  const flush = () => {
    if (buffer.some((line) => line.trim())) out.push(buffer.join('\n\n'));
    buffer = [];
  };
  for (const paragraph of block.split(/\n\s*\n/)) {
    if (paragraph.length > MAX_SHARD_CHARS) {
      flush();
      let acc: string[] = [];
      for (const line of paragraph.split('\n')) {
        acc.push(line);
        if (acc.join('\n').length >= MAX_SHARD_CHARS) {
          out.push(acc.join('\n'));
          acc = [];
        }
      }
      if (acc.some((line) => line.trim())) out.push(acc.join('\n'));
      continue;
    }
    buffer.push(paragraph);
    if (buffer.join('\n\n').length >= MAX_SHARD_CHARS) flush();
  }
  flush();
  return out;
}

/** 分片首个小节标题，作为该片的兜底分类。 */
function chapterTitleOf(shard: string): string {
  const heading = shard.split(/\r?\n/).find((line) => /^#{1,3}\s+/.test(line));
  return heading ? heading.replace(/^#{1,3}\s+/, '').trim() : '';
}

/** 去编号去空白后的标题键（与体检/纠偏共用的归一化），用于全局去重。 */
function titleKey(title: string): string {
  return normalizePointTitle(title).toLowerCase();
}

function asText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

/** 模型输出 → 受控的需求点列表：非法项丢弃、说明类章节条目丢弃、字段兜底、片内去重、数量封顶。 */
export function normalizeStructuredPoints(value: unknown, fallbackCategory: string): StructuredPoint[] {
  const raw = Array.isArray((value as any)?.points) ? (value as any).points : [];
  const seen = new Set<string>();
  const points: StructuredPoint[] = [];
  for (const item of raw) {
    const title = asText((item as any)?.title);
    if (!title) continue;
    // 模型偶发仍会为说明类章节输出条目（提示词已禁止），这里确定性兜底过滤
    if (isMetaPointTitle(title)) continue;
    const key = titleKey(title);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const priority = asText((item as any)?.priority).toUpperCase();
    points.push({
      title: title.slice(0, 120),
      description: asText((item as any)?.description).slice(0, 10000),
      priority: PRIORITIES.has(priority) ? priority : 'P2',
      category: (asText((item as any)?.category) || fallbackCategory).slice(0, 60),
      code: asText((item as any)?.code).slice(0, 100),
    });
    if (points.length >= MAX_POINTS_PER_SHARD) break;
  }
  return points;
}

/** 逐片调模型归一化，片间有限并发；失败片告警并由前端保留规则解析结果。opts.signal：后台任务取消用。 */
export async function structureRequirementDoc(rawContent: string, opts?: { signal?: AbortSignal }): Promise<StructureResult> {
  const shards = shardByChapter(rawContent);
  const collected: StructuredPoint[] = [];
  const warnings: string[] = [];
  let cursor = 0;

  const worker = async () => {
    while (cursor < shards.length) {
      if (opts?.signal?.aborted) return;
      const index = cursor++;
      const shard = shards[index];
      const fallbackCategory = chapterTitleOf(shard);
      try {
        const value = await jsonCompletion(
          `【需求文档章节原文】\n${shard}\n\n请把这一章规范化为需求点列表，按系统提示的 JSON 结构输出。`,
          { system: STRUCTURE_SYSTEM, max_tokens: 3000, signal: opts?.signal }
        );
        collected.push(...normalizeStructuredPoints(value, fallbackCategory));
      } catch (error) {
        if (opts?.signal?.aborted) return;
        const message = error instanceof Error ? error.message : String(error);
        warnings.push(`第 ${index + 1}/${shards.length} 片结构化失败，该片保留规则解析结果：${message}`);
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(STRUCTURE_CONCURRENCY, shards.length || 1) }, () => worker()));
  if (opts?.signal?.aborted) throw new AiError('任务已取消');

  // 跨片去重：不同章节偶有重复描述的功能点
  const seen = new Set<string>();
  const points = collected.filter((point) => {
    const key = titleKey(point.title);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  return { points, warnings, shard_count: shards.length };
}

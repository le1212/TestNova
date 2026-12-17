/**
 * 用例内容相似度查重：识别「标题变了、测试方向与内容大致一样」的疑似重复用例。
 *
 * 词面信号设计（相对向量方案的取舍）：
 * - 中文用例文本分词成本高，字符二元语法（bigram）的 Dice 系数对「内容大致一样」足够敏感，
 *   且结果确定、可单测，不依赖 embedding 端点配置（DeepSeek 无 /embeddings，属部署可选件）；
 * - 零调用成本、毫秒级，可安全进入同步校验路径（导入试算 / 保存前确认）；
 * - 如后续需要同义改写（语义级）识别，可在本引擎上并联向量信号，调用方入口不变。
 *
 * 度量语义：相似度 = 内容 Dice。正文（前置条件 + 步骤 + 预期）双方可用时取正文 Dice，
 * 否则退化标题 Dice——标题重复已由标题查重（findTitleDuplicates / findTitleDuplicateHit）覆盖，
 * 本引擎专注「标题不同、内容大致一样」，标题不参与加权，纯改写标题 + 一字不差正文才能得满分。
 * 正文归一化后不足 12 字符不足以代表测试内容（易被通用步骤话术撑高），同样退化标题 Dice。
 *
 * 只标记不拦截：调用方（导入试算 / AI 落库标记 / 保存前确认）自行决定提示形态。
 */
import type { AsyncQueryable } from '../../../db/async.js';
import { CASE_MODULE_PATH_NAMES } from './caseReuse.js';
import {
  listCaseSimilarityMiningRows,
  listCaseSimilarityRows,
  listCasesForSimilarGroups,
} from '../repositories/caseSimilarity.js';

/** 相似度阈值：内容 Dice ≥ 0.75 基本排除「仅主题相同」的误报 */
const SIMILARITY_THRESHOLD = 0.75;
/** 正文信号可信的最小归一化长度：低于该值退化为标题 Dice */
const MIN_BODY_KEY_LENGTH = 12;
/**
 * 长度比预筛上限：Dice ≤ 2·min/(min+max)，故 Dice ≥ 0.75 要求 max/min ≤ 2/0.75 − 1 ≈ 1.67。
 * 超出该比例的组合不可能过阈值，直接跳过，避免逐对求交集（批量试算的主要剪枝手段）。
 */
const LENGTH_RATIO_MAX = 2 / SIMILARITY_THRESHOLD - 1;

/** 待查重新用例的内容输入；steps 兼容数组（AI / 库内 JSON）与纯文本（换行分步）两种形态 */
export interface CaseContentInput {
  title: string;
  precondition?: string | null;
  steps?: string | string[] | null;
  expected?: string | null;
}

export interface SimilarCaseHit {
  case_id: number;
  external_id: string | null;
  title: string;
  module: string;
  /** 内容相似度 0..1，千分位精度 */
  similarity: number;
}

export interface CaseSimilarityIndex {
  findSimilar(item: CaseContentInput): SimilarCaseHit | null;
}

/** 库内用例的相似度指纹：标题与正文各自的归一化长度与 bigram 集合 */
interface CaseFingerprint {
  id: number;
  externalId: string | null;
  title: string;
  module: string;
  titleKeyLength: number;
  titleGrams: Set<string>;
  bodyGrams: Set<string>;
  bodyKeyLength: number;
}

/** steps 的两种落库形态统一为字符串数组：JSON 数组文本按数组解析，纯文本按换行拆分 */
export function normalizeSteps(steps: string | string[] | null | undefined): string[] {
  if (Array.isArray(steps)) return steps.map((step) => String(step ?? ''));
  const raw = String(steps ?? '').trim();
  if (!raw) return [];
  if (raw.startsWith('[')) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.map((step) => String(step ?? ''));
    } catch {
      // 非 JSON 数组文本按纯文本处理
    }
  }
  return raw.split(/\r?\n/);
}

/** 全角转半角（含全角空格），使全半角写法差异不参与相似度 */
function toHalfWidth(text: string): string {
  let out = '';
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code === 0x3000) out += ' ';
    else if (code >= 0xff01 && code <= 0xff5e) out += String.fromCharCode(code - 0xfee0);
    else out += char;
  }
  return out;
}

/** 相似度归一化：半角化 + 小写，仅保留字母 / 数字 / 汉字（空白与标点不参与匹配） */
export function normalizeSimilarityText(text: string): string {
  return toHalfWidth(String(text ?? '')).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/** 字符二元语法集合；长度不足 2 的文本返回空集（由调用方按「无法比对」处理） */
function bigrams(key: string): Set<string> {
  const grams = new Set<string>();
  for (let i = 0; i + 1 < key.length; i++) grams.add(key.slice(i, i + 2));
  return grams;
}

/** Dice 系数 = 2|A∩B| / (|A|+|B|)；任一为空集返回 0（无法比对不等于相似） */
function diceCoefficient(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let intersection = 0;
  for (const gram of small) if (large.has(gram)) intersection++;
  return (2 * intersection) / (a.size + b.size);
}

/** 通用文本指纹：归一化后的长度 + bigram 集合。供用例查重与章节去重共用同一度量。 */
export interface TextSimilarityFingerprint {
  /** 归一化后的字符数；0 表示文本没有可比内容 */
  length: number;
  grams: Set<string>;
}

/** 生成文本指纹：归一化规则与用例内容查重完全一致（半角化、小写、去标点）。 */
export function similarityFingerprint(text: string): TextSimilarityFingerprint {
  const key = normalizeSimilarityText(text);
  return { length: key.length, grams: bigrams(key) };
}

/** 两个指纹的 Dice 相似度（0..1）；任一指纹为空返回 0（无法比对不等于相似）。 */
export function fingerprintSimilarity(a: TextSimilarityFingerprint, b: TextSimilarityFingerprint): number {
  return diceCoefficient(a.grams, b.grams);
}

/** 正文的归一化文本：前置条件 + 步骤 + 预期；库内指纹与查询输入共用同一拼装，保证两侧语义一致 */
function bodyKeyOf(item: { precondition?: string | null; steps?: string | string[] | null; expected?: string | null }): string {
  return normalizeSimilarityText(
    [item.precondition, ...normalizeSteps(item.steps), item.expected].map((part) => String(part ?? '').trim()).filter(Boolean).join('\n')
  );
}

function fingerprintOf(row: {
  id: number;
  external_id: string | null;
  title: string;
  module1_name: string | null;
  module2_name: string | null;
  module3_name: string | null;
  precondition: string | null;
  steps: string | null;
  expected: string | null;
}): CaseFingerprint {
  const titleKey = normalizeSimilarityText(row.title);
  const bodyKey = bodyKeyOf(row);
  return {
    id: Number(row.id),
    externalId: row.external_id,
    title: row.title,
    module: CASE_MODULE_PATH_NAMES(row.module1_name, row.module2_name, row.module3_name),
    titleKeyLength: titleKey.length,
    titleGrams: bigrams(titleKey),
    bodyGrams: bigrams(bodyKey),
    bodyKeyLength: bodyKey.length,
  };
}

/** 项目的库内用例相似度指纹：含模块路径展示名，排除软删除用例（回收站内容不参与查重）；
 *  excludeIds 供编辑场景排除自身，在建索引时排除，保证被排除用例不会挡住次优命中 */
export async function buildCaseSimilarityIndex(
  database: AsyncQueryable,
  projectId: number,
  options: { excludeIds?: number[] } = {}
): Promise<CaseSimilarityIndex> {
  const excluded = [...new Set((options.excludeIds ?? []).map(Number).filter((id) => Number.isFinite(id) && id > 0))];
  const rows = await listCaseSimilarityRows(projectId, excluded, database);
  const fingerprints = rows.map(fingerprintOf);
  // 库内是否存在正文可信的用例：决定批内全部查询的比对模式，建索引时算一次
  const hasUsableBody = fingerprints.some((fingerprint) => fingerprint.bodyKeyLength >= MIN_BODY_KEY_LENGTH);
  return {
    findSimilar(item: CaseContentInput): SimilarCaseHit | null {
      const titleKey = normalizeSimilarityText(item.title);
      const bodyKey = bodyKeyOf(item);
      const queryTitleGrams = bigrams(titleKey);
      const queryBodyGrams = bigrams(bodyKey);
      // 双方正文都足以代表测试内容时比正文，否则退化标题比对
      const bodyMode = bodyKey.length >= MIN_BODY_KEY_LENGTH && hasUsableBody;
      const queryLength = bodyMode ? bodyKey.length : titleKey.length;
      const queryGrams = bodyMode ? queryBodyGrams : queryTitleGrams;
      if (!queryLength) return null;
      let best: { fingerprint: CaseFingerprint; similarity: number } | null = null;
      for (const fingerprint of fingerprints) {
        const targetLength = bodyMode ? fingerprint.bodyKeyLength : fingerprint.titleKeyLength;
        if (!targetLength) continue;
        const ratio = Math.max(targetLength, queryLength) / Math.min(targetLength, queryLength);
        if (ratio > LENGTH_RATIO_MAX) continue;
        const targetGrams = bodyMode ? fingerprint.bodyGrams : fingerprint.titleGrams;
        const similarity = diceCoefficient(queryGrams, targetGrams);
        if (similarity < SIMILARITY_THRESHOLD) continue;
        // 同分取较小 id，保证结果确定
        if (!best || similarity > best.similarity || (similarity === best.similarity && fingerprint.id < best.fingerprint.id)) {
          best = { fingerprint, similarity };
        }
      }
      if (!best) return null;
      return {
        case_id: best.fingerprint.id,
        external_id: best.fingerprint.externalId,
        title: best.fingerprint.title,
        module: best.fingerprint.module,
        similarity: Math.round(best.similarity * 1000) / 1000,
      };
    },
  };
}

/** 便捷入口：一次建索引、逐条返回每条输入的最相似命中（无命中为 null），与入参顺序对齐 */
export async function findSimilarCases(
  database: AsyncQueryable,
  projectId: number,
  items: CaseContentInput[],
  options: { excludeIds?: number[] } = {}
): Promise<Array<SimilarCaseHit | null>> {
  if (!items.length) return [];
  const index = await buildCaseSimilarityIndex(database, projectId, options);
  return items.map((item) => index.findSimilar(item));
}

/* ------------------------------------------------------------ 全项目相似配对挖掘 */

export interface SimilarCasePair {
  aId: number;
  bId: number;
  similarity: number;
}

interface MiningFingerprint extends CaseFingerprint {
  bodyUsable: boolean;
}

/**
 * 全项目两两相似配对（查重工具用）：返回内容 Dice ≥ 阈值的用例对，标题去首尾空格后一致的
 * 用例对不返回——它们已由标题同名分组覆盖，避免同一组重复在两个清单里重复出现。
 *
 * 候选剪枝：bigram 倒排索引统计共享 gram 数，2C ≥ 阈值×(|A|+|B|) 是 Dice 达标的必要条件，
 * 只对满足必要条件的候选做精确 Dice；正文不可信的用例（< MIN_BODY_KEY_LENGTH）退化为标题比对。
 */
export async function findSimilarCasePairs(database: AsyncQueryable, projectId: number): Promise<SimilarCasePair[]> {
  const rows = await listCaseSimilarityMiningRows(projectId, database);
  const fingerprints: MiningFingerprint[] = rows.map((row) => {
    const titleKey = normalizeSimilarityText(row.title);
    const bodyKey = bodyKeyOf(row);
    return {
      id: Number(row.id),
      externalId: row.external_id,
      title: row.title,
      module: '',
      titleKeyLength: titleKey.length,
      titleGrams: bigrams(titleKey),
      bodyGrams: bigrams(bodyKey),
      bodyKeyLength: bodyKey.length,
      bodyUsable: bodyKey.length >= MIN_BODY_KEY_LENGTH,
    };
  });

  const pairs: SimilarCasePair[] = [];
  const addPair = (a: MiningFingerprint, b: MiningFingerprint, similarity: number) => {
    // 标题去首尾空格后一致的配对由标题同名分组覆盖，不进相似清单
    if (a.title.trim() === b.title.trim()) return;
    pairs.push({ aId: a.id, bId: b.id, similarity: Math.round(similarity * 1000) / 1000 });
  };
  /** Dice 达标的必要条件：2C ≥ 阈值×(|A|+|B|)；整数乘法避免浮点漂移 */
  const meetsNecessary = (shared: number, sizeA: number, sizeB: number) => 2 * shared >= SIMILARITY_THRESHOLD * (sizeA + sizeB);

  // 正文可信的用例之间比正文：倒排索引 gram → 用例下标，只统计 j > i 的共享数，配对不重不漏
  const bodyIndexes = fingerprints.map((fingerprint, index) => (fingerprint.bodyUsable ? index : -1)).filter((index) => index >= 0);
  const postings = new Map<string, number[]>();
  for (const index of bodyIndexes) {
    for (const gram of fingerprints[index].bodyGrams) {
      const posting = postings.get(gram);
      if (posting) posting.push(index);
      else postings.set(gram, [index]);
    }
  }
  const sharedCounts = new Map<number, number>();
  for (const i of bodyIndexes) {
    const grams = fingerprints[i].bodyGrams;
    if (!grams.size) continue;
    sharedCounts.clear();
    for (const gram of grams) {
      const posting = postings.get(gram);
      if (!posting) continue;
      for (const j of posting) {
        if (j <= i) continue;
        sharedCounts.set(j, (sharedCounts.get(j) ?? 0) + 1);
      }
    }
    for (const [j, shared] of sharedCounts) {
      const target = fingerprints[j];
      if (!meetsNecessary(shared, grams.size, target.bodyGrams.size)) continue;
      const similarity = diceCoefficient(grams, target.bodyGrams);
      if (similarity >= SIMILARITY_THRESHOLD) addPair(fingerprints[i], target, similarity);
    }
  }

  // 正文不可信的用例退化标题比对：数量少，直接逐个扫描；与正文可信用例的配对只在此处产生（任意顺序），
  // 与另一不可信用例的配对按下标去重（j > i），避免同一对重复入列
  const titleOnlyIndexes = fingerprints.map((fingerprint, index) => (fingerprint.bodyUsable ? -1 : index)).filter((index) => index >= 0);
  for (const i of titleOnlyIndexes) {
    const query = fingerprints[i];
    if (!query.titleGrams.size) continue;
    for (let j = 0; j < fingerprints.length; j++) {
      const target = fingerprints[j];
      if (i === j || (!target.bodyUsable && j <= i)) continue;
      const ratio = Math.max(target.titleKeyLength, query.titleKeyLength) / Math.min(target.titleKeyLength, query.titleKeyLength);
      if (target.titleKeyLength && ratio > LENGTH_RATIO_MAX) continue;
      const similarity = diceCoefficient(query.titleGrams, target.titleGrams);
      if (similarity >= SIMILARITY_THRESHOLD) addPair(query, target, similarity);
    }
  }
  return pairs;
}

/** 相似分组输出上限：查重面板是人工审查场景，超限提示用户先处理现有分组 */
const SIMILAR_GROUP_LIMIT = 200;
/** 单组展示上限，与同名分组的 LIMIT 100 对齐 */
const SIMILAR_GROUP_CASE_CAP = 100;

export interface SimilarCaseGroupCase {
  id: number;
  external_id: string | null;
  title: string;
  priority: string;
  module: string;
  created_at: string;
  updated_at: string;
  /** 与组内代表用例（最新更新的一条）的直接相似度；链式连通（经中间用例相连）无直接配对时为 null */
  similarity: number | null;
}

export interface SimilarCaseGroup {
  count: number;
  /** 组内最大配对相似度，千分位精度 */
  similarity: number;
  /** 组内最小配对相似度：=1 表示组内全部配对内容完全相同，可安全批量清理；
   *  链式连通（经中间用例相连）会把不同相似度的用例拉进同一组，此时最小值 < 1，需人工甄别 */
  min_similarity: number;
  cases: SimilarCaseGroupCase[];
}

export interface SimilarCaseGroups {
  groups: SimilarCaseGroup[];
  /** 冗余条数：Σ（组内条数 − 1），即按「每组保留一条」口径可处理的数量 */
  total_redundant: number;
}

/** 把相似配对聚成连通分组：每组按 updated_at 降序排列，首条为代表；供查重工具与「保留最新」操作直接使用 */
export async function findSimilarCaseGroups(database: AsyncQueryable, projectId: number): Promise<SimilarCaseGroups> {
  const pairs = await findSimilarCasePairs(database, projectId);
  if (!pairs.length) return { groups: [], total_redundant: 0 };
  const parent = new Map<number, number>();
  const find = (id: number): number => {
    const root = parent.get(id);
    if (root === undefined) return id;
    if (root === id) return id;
    const top = find(root);
    parent.set(id, top);
    return top;
  };
  const union = (a: number, b: number) => {
    parent.set(find(a), find(b));
  };
  for (const id of pairs.flatMap((pair) => [pair.aId, pair.bId])) parent.set(id, parent.get(id) ?? id);
  const pairSimByCase = new Map<number, Map<number, number>>();
  for (const pair of pairs) {
    union(pair.aId, pair.bId);
    if (!pairSimByCase.has(pair.aId)) pairSimByCase.set(pair.aId, new Map());
    if (!pairSimByCase.has(pair.bId)) pairSimByCase.set(pair.bId, new Map());
    pairSimByCase.get(pair.aId)!.set(pair.bId, pair.similarity);
    pairSimByCase.get(pair.bId)!.set(pair.aId, pair.similarity);
  }
  const components = new Map<number, Set<number>>();
  for (const id of parent.keys()) {
    const root = find(id);
    const bucket = components.get(root);
    if (bucket) bucket.add(id);
    else components.set(root, new Set([id]));
  }
  // 组相似度取组件内配对的极值（链式连通时最大配对未必直接连着代表用例）；最小值供「完全重复 / 待甄别」分档
  const simRangeByRoot = new Map<number, { min: number; max: number }>();
  for (const pair of pairs) {
    const root = find(pair.aId);
    const range = simRangeByRoot.get(root);
    if (range) {
      range.min = Math.min(range.min, pair.similarity);
      range.max = Math.max(range.max, pair.similarity);
    } else simRangeByRoot.set(root, { min: pair.similarity, max: pair.similarity });
  }
  const ordered = [...components.values()].sort((a, b) => b.size - a.size).slice(0, SIMILAR_GROUP_LIMIT);
  const groups: SimilarCaseGroup[] = [];
  for (const members of ordered) {
    const ids = [...members];
    const rows = await listCasesForSimilarGroups(ids, database);
    // 代表用例 = 最新更新的一条，与「保留最新」操作口径一致
    rows.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)) || b.id - a.id);
    const representative = rows[0];
    const sims = pairSimByCase.get(representative.id);
    const cases = rows.slice(0, SIMILAR_GROUP_CASE_CAP).map((row) => ({
      id: row.id,
      external_id: row.external_id,
      title: row.title,
      priority: row.priority,
      module: CASE_MODULE_PATH_NAMES(row.module1_name, row.module2_name, row.module3_name) || '未分类',
      created_at: row.created_at,
      updated_at: row.updated_at,
      similarity: sims?.get(row.id) ?? null,
    }));
    const range = simRangeByRoot.get(find(representative.id));
    groups.push({ count: cases.length, similarity: range?.max ?? 0, min_similarity: range?.min ?? 0, cases });
  }
  return { groups, total_redundant: groups.reduce((sum, group) => sum + group.count - 1, 0) };
}

/**
 * 第 2 层：存量需求文档的 AI 纠偏计划。
 * 计划 = 对既有需求点的 update / merge / delete / create 操作清单，由用户逐条确认后经
 * applyFixPlan 事务落库；构建阶段不写任何数据。
 *
 * 安全约束：
 * - 复用第 1 层 structureRequirementDoc 的原文归一化结果做本地 diff，不发明第二次提示词；
 *   结构化结果按（文档, 原文哈希, 提示词版本）缓存，原文未变的重复构建不再重复计费，
 *   force=true 可绕过缓存强制重建；
 * - AI 点与现有点的配对：标题归一化精确匹配优先，再用向量语义匹配兜底措辞差异；
 *   Embedding 服务不可用时自动退回纯标题匹配并在 warnings 说明；
 * - AI 没有再输出的既有需求点一律不删（避免模型遗漏变成数据丢失）：
 *   与已匹配点语义重复的并入主点（merge，测试点/场景/评论引用随迁保追溯链），
 *   命中「章节伪需求点」特征的才建议 delete，且结构化有失败分片时不给删除建议；
 * - 已确认（confirmed）需求点的改动必须显式带 on_confirmed 才会执行。
 */
import { createHash } from 'node:crypto';
import { asyncDb, now } from '../../../db.js';
import type { AsyncDatabase, AsyncQueryable } from '../../../db/async.js';
import { getEmbeddings } from '../../../ai/client.js';
import { isMetaPointTitle, normalizePointTitle } from './audit.js';
import { STRUCTURE_PROMPT_VERSION, structureRequirementDoc, type StructuredPoint } from './structure.js';
import { applyFixPlan, countPointReferences, flatText, validateFixPlanOp, type ApplyFixPlanOptions, type ApplyResult, type ExistingPoint, type FixOp, type FixOpFields, type FixOpType, type FixPlan, type FixPlanSummary, type PlanValidation } from './fixplanApply.js';
export { applyFixPlan, countPointReferences, validateFixPlanOp, type ApplyFixPlanOptions, type ApplyResult, type ExistingPoint, type FixOp, type FixOpFields, type FixOpType, type FixPlan, type FixPlanSummary, type PlanValidation } from './fixplanApply.js';
import {
  deleteOtherFixPlanCaches,
  deleteOtherStructureCaches,
  readFixPlanCache as readFixPlanCacheRow,
  readStructureCache as readStructureCacheRow,
  upsertFixPlanCache,
  upsertStructureCache,
} from '../repositories/requirements.js';

const SEMANTIC_MATCH_SIMILARITY = 0.84;
/** 现有点之间的重复合并阈值：合并是破坏性操作，阈值比配对更严。 */
const SEMANTIC_MERGE_SIMILARITY = 0.9;
/** 单次 embedding 请求的文本条数上限：避免超大单批请求被服务端拒绝。 */
const EMBED_BATCH = 64;
/** 参与向量化的单条文本长度上限：标题 + 描述前段已足够判定语义。 */
const EMBED_TEXT_CHARS = 500;
const CHAPTER_TITLE = /^(?:[一二三四五六七八九十]{1,3}\s*、|第\s*[一二三四五六七八九十百\d]+\s*[章节篇部分]|附录\s*[一二三四五六七八九十A-Za-z\d]?)/;
/** 计划算法版本：配对阈值/守卫等逻辑变化时递增，使整份计划缓存失效（缓存键组成部分）。
 *  v2：合并主点不再同时生成 update+merge 双操作（旧计划会触发漂移守卫误判跳过）。 */
export const FIXPLAN_VERSION = 2;
const clipEvidence = (text: string, max = 80) => {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
};

type StructureFn = (rawContent: string) => Promise<{ points: StructuredPoint[]; warnings: string[]; shard_count?: number }>;

/** 参与向量化的文本：标题承载主语义，描述截前段补充区分度。 */
function embedTextOf(point: { title: string; description?: string }): string {
  return `${point.title}\n${String(point.description || '').slice(0, EMBED_TEXT_CHARS)}`;
}

/** 走客户端 embedding 服务，按固定批量分段请求；服务不可用时返回 null 占位（调用方降级）。 */
async function embedWithClient(texts: string[]): Promise<(number[] | null)[]> {
  const out: (number[] | null)[] = [];
  for (let start = 0; start < texts.length; start += EMBED_BATCH) {
    out.push(...(await getEmbeddings(texts.slice(start, start + EMBED_BATCH))));
  }
  return out;
}

/** AI 点与现有点的字段差异；标题只在去编号去标点后仍不同才改名，避免编号差异反复横跳。 */
function diffFields(existing: ExistingPoint, ai: StructuredPoint): FixOpFields {
  const fields: FixOpFields = {};
  if (normalizePointTitle(existing.title) !== normalizePointTitle(ai.title)) fields.title = ai.title;
  if (flatText(existing.description) !== flatText(ai.description)) fields.description = ai.description;
  if ((existing.priority || 'P2') !== ai.priority) fields.priority = ai.priority;
  if ((existing.category || '') !== ai.category) fields.category = ai.category;
  return fields;
}

function oldFieldsOf(existing: ExistingPoint, fields: FixOpFields): FixOpFields {
  return {
    ...(fields.title !== undefined ? { title: existing.title } : {}),
    ...(fields.description !== undefined ? { description: existing.description } : {}),
    ...(fields.priority !== undefined ? { priority: existing.priority } : {}),
    ...(fields.category !== undefined ? { category: existing.category } : {}),
  };
}

/** 计划缓存键的需求点指纹：任何点的内容/优先级/分类/确认状态变化都会改变指纹，使计划整体失效。 */
export function pointsFingerprint(existingPoints: ExistingPoint[]): string {
  return createHash('sha1')
    .update(JSON.stringify(existingPoints.map((point) => [point.id, point.title, point.description, point.priority, point.category, point.status || 'open'])))
    .digest('hex');
}

/** 读取计划级缓存；损坏行按未命中处理，重建后覆写。携带生成时间供前端明示「这是缓存结果」。 */
export async function readPlanCache(
  database: AsyncQueryable,
  requirementId: number,
  contentHash: string,
  pointsHash: string,
  planVersion: number
): Promise<FixPlan | null> {
  const row = await readFixPlanCacheRow(requirementId, contentHash, pointsHash, planVersion, database);
  if (!row) return null;
  try {
    return { ops: JSON.parse(row.ops) as FixOp[], summary: { ...JSON.parse(row.summary), cached: true, cached_at: row.created_at } };
  } catch {
    return null;
  }
}

/** 写入计划级缓存；同文档的其他指纹行（原文或需求点演进后的旧计划）一并清理，每文档每模式只保留最新一份。 */
export async function writePlanCache(
  database: AsyncDatabase,
  requirementId: number,
  contentHash: string,
  pointsHash: string,
  planVersion: number,
  plan: FixPlan
): Promise<void> {
  const summary = { ...plan.summary } as Partial<FixPlanSummary>;
  delete summary.cached;
  delete summary.cached_at;
  await database.tx(async (tx) => {
    await upsertFixPlanCache({
      requirementId,
      contentHash,
      pointsHash,
      planVersion,
      ops: JSON.stringify(plan.ops),
      summary: JSON.stringify(summary),
    }, tx);
    await deleteOtherFixPlanCaches(requirementId, contentHash, pointsHash, planVersion, tx);
  });
}

/** 预归一化向量：配对阶段每次比对只剩一次点积，不再重复计算模长（O(N×M) 比对的主要优化）。 */
function normalizedVector(vec: number[] | null): Float32Array | null {
  if (!Array.isArray(vec) || !vec.length) return null;
  let sum = 0;
  for (let i = 0; i < vec.length; i++) sum += vec[i] * vec[i];
  if (!sum) return null;
  const norm = Math.sqrt(sum);
  const out = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i++) out[i] = vec[i] / norm;
  return out;
}

/** 预归一化向量的余弦即点积；维度不一致按不可比处理。 */
function dotSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

/** 大规模两两比对分块让出事件循环：几千个点的文档做配对期间，其他请求仍可穿插响应。 */
const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/** 结构化结果缓存：原文哈希 + 提示词版本命中即直接复用，force 绕过并覆写；写入时清理同文档的过期键行。 */
async function structureWithCache(
  database: AsyncDatabase,
  requirementId: number,
  contentHash: string,
  rawContent: string,
  force: boolean,
  structure: StructureFn
): Promise<{ points: StructuredPoint[]; warnings: string[]; cached: boolean }> {
  if (!force) {
    const row = await readStructureCacheRow(requirementId, contentHash, STRUCTURE_PROMPT_VERSION, database);
    if (row) {
      try {
        return { points: JSON.parse(row.points) as StructuredPoint[], warnings: JSON.parse(row.warnings) as string[], cached: true };
      } catch {
        // 缓存内容损坏按未命中处理，重建后覆写
      }
    }
  }
  const result = await structure(rawContent);
  await database.tx(async (tx) => {
    await upsertStructureCache({
      requirementId,
      contentHash,
      promptVersion: STRUCTURE_PROMPT_VERSION,
      points: JSON.stringify(result.points),
      warnings: JSON.stringify(result.warnings),
      shardCount: result.shard_count ?? 0,
      createdAt: now(),
    }, tx);
    await deleteOtherStructureCaches(requirementId, contentHash, STRUCTURE_PROMPT_VERSION, tx);
  });
  return { ...result, cached: false };
}

/** 需求点被下游引用的数量（测试点 / 场景步骤 / 点上评论）；删除建议与删除执行都以此为守卫。 */
export interface BuildFixPlanOptions {
  /** 提供文档 id 后启用结构化与计划两级缓存；force=true 跳过缓存强制重新调模型 */
  requirementId?: number;
  force?: boolean;
  /** 测试注入点 */
  structure?: StructureFn;
  /** 测试注入点 */
  embed?: (texts: string[]) => Promise<(number[] | null)[]>;
  /** 测试注入点：缓存读写使用的连接，默认全局 db */
  database?: AsyncDatabase;
}

/** 用 AI 归一化结果与既有需求点做本地 diff，产出可确认的操作计划。 */
export async function buildFixPlan(existingPoints: ExistingPoint[], rawContent: string, options: BuildFixPlanOptions = {}): Promise<FixPlan> {
  const structure = options.structure || structureRequirementDoc;
  const database = options.database || asyncDb;
  const contentHash = createHash('sha1').update(String(rawContent)).digest('hex');
  const pointsHash = pointsFingerprint(existingPoints);
  // 计划级缓存：原文与需求点都未变时整份计划直接复用，模型、向量请求与 O(N×M) 配对全部跳过
  if (options.requirementId !== undefined && options.force !== true) {
    const cachedPlan = await readPlanCache(database, options.requirementId, contentHash, pointsHash, FIXPLAN_VERSION);
    if (cachedPlan) return cachedPlan;
  }
  const structured = options.requirementId !== undefined
    ? await structureWithCache(database, options.requirementId, contentHash, rawContent, options.force === true, structure)
    : { ...(await structure(rawContent)), cached: false };
  const warnings = [...structured.warnings];
  const shardFailed = structured.warnings.length > 0;

  let aiPoints = structured.points;
  const vectors = await (options.embed || embedWithClient)([
    ...aiPoints.map(embedTextOf),
    ...existingPoints.map(embedTextOf),
  ]);
  const semanticReady = vectors.every((vec) => Array.isArray(vec) && vec.length > 0);
  if (!semanticReady) {
    warnings.push('Embedding 服务不可用，本次仅按标题匹配：措辞不同的同义点可能被当成新增（可在设置中配置向量服务后重新生成）');
  }
  let aiVecs = vectors.slice(0, aiPoints.length).map((vec) => (semanticReady ? normalizedVector(vec as number[]) : null));
  const exVecs = vectors.slice(aiPoints.length).map((vec) => (semanticReady ? normalizedVector(vec as number[]) : null));

  // AI 输出的跨片语义去重：不同章节对同一功能的重复描述只保留最先出现的一条
  if (semanticReady) {
    const kept: StructuredPoint[] = [];
    const keptVecs: Float32Array[] = [];
    let dropped = 0;
    for (let index = 0; index < aiPoints.length; index++) {
      if (index > 0 && index % 64 === 0) await yieldToEventLoop();
      if (keptVecs.some((vec) => dotSimilarity(vec, aiVecs[index]!) >= SEMANTIC_MERGE_SIMILARITY)) {
        dropped += 1;
        continue;
      }
      kept.push(aiPoints[index]);
      keptVecs.push(aiVecs[index]!);
    }
    if (dropped) warnings.push(`不同章节的输出中有 ${dropped} 条语义重复的需求点，已合并为一条`);
    aiPoints = kept;
    aiVecs = keptVecs;
  }

  const byTitle = new Map<string, ExistingPoint[]>();
  for (const point of existingPoints) {
    const key = normalizePointTitle(point.title).toLowerCase();
    if (!key) continue;
    const group = byTitle.get(key) || [];
    group.push(point);
    byTitle.set(key, group);
  }
  const indexOfId = new Map(existingPoints.map((point, index) => [point.id, index]));
  const consumed = new Set<number>();
  /** AI 点下标 → 配对到的现有点 */
  const matched = new Map<number, { point: ExistingPoint; similarity: number }>();

  // 第 1 步：标题归一化精确匹配
  for (let index = 0; index < aiPoints.length; index++) {
    const key = normalizePointTitle(aiPoints[index].title).toLowerCase();
    const match = (byTitle.get(key) || []).find((point) => !consumed.has(point.id));
    if (match) {
      consumed.add(match.id);
      matched.set(index, { point: match, similarity: 1 });
    }
  }

  // 第 2 步：语义匹配兜底（贪心一对一，相似度高的配对先占位）
  if (semanticReady) {
    const candidates: Array<{ ai: number; existing: number; similarity: number }> = [];
    for (let ai = 0; ai < aiPoints.length; ai++) {
      if (matched.has(ai) || !aiVecs[ai]) continue;
      if (ai > 0 && ai % 32 === 0) await yieldToEventLoop();
      const aiVec = aiVecs[ai];
      for (let ex = 0; ex < existingPoints.length; ex++) {
        if (consumed.has(existingPoints[ex].id)) continue;
        const exVec = exVecs[ex];
        if (!exVec) continue;
        const similarity = dotSimilarity(aiVec!, exVec);
        if (similarity >= SEMANTIC_MATCH_SIMILARITY) candidates.push({ ai, existing: ex, similarity });
      }
    }
    candidates.sort((a, b) => b.similarity - a.similarity);
    for (const candidate of candidates) {
      const point = existingPoints[candidate.existing];
      if (matched.has(candidate.ai) || consumed.has(point.id)) continue;
      consumed.add(point.id);
      matched.set(candidate.ai, { point, similarity: candidate.similarity });
    }
  }

  const anchors = [...matched.values()].map((entry) => entry.point);
  const anchorByTitle = new Map(anchors.map((point) => [normalizePointTitle(point.title).toLowerCase(), point]));
  const aiIndexOfAnchor = new Map<number, number>();
  for (const [aiIndex, entry] of matched) aiIndexOfAnchor.set(entry.point.id, aiIndex);

  const ops: FixOp[] = [];
  let untouched = 0;
  const absorbedIds = new Set<number>();
  const absorbByPrimary = new Map<number, ExistingPoint[]>();

  // 未配对的现有点：与主点语义重复的进 merge（引用随迁），章节伪点进 delete，其余保留。
  // 先算好合并归宿，AI 点循环才能把主点的字段更新并入 merge 操作而不是单发 update
  let scanned = 0;
  for (const point of existingPoints) {
    if (consumed.has(point.id)) continue;
    if (++scanned % 128 === 0) await yieldToEventLoop();
    const key = normalizePointTitle(point.title).toLowerCase();
    let primary = anchorByTitle.get(key) || null;
    if (!primary && semanticReady) {
      const pointVector = exVecs[indexOfId.get(point.id)!];
      if (pointVector) {
        let bestSimilarity = 0;
        for (const anchor of anchors) {
          const anchorVec = exVecs[indexOfId.get(anchor.id)!];
          if (!anchorVec) continue;
          const similarity = dotSimilarity(pointVector, anchorVec);
          if (similarity >= SEMANTIC_MERGE_SIMILARITY && similarity > bestSimilarity) {
            bestSimilarity = similarity;
            primary = anchor;
          }
        }
      }
    }
    if (primary) {
      const group = absorbByPrimary.get(primary.id) || [];
      group.push(point);
      absorbByPrimary.set(primary.id, group);
      absorbedIds.add(point.id);
    }
  }

  // AI 点：有配对走 update（含改名），没配对是原文新拆出的点走 create。
  // 合并主点的字段更新由 merge 操作统一携带——若对主点再单发 update，同批应用会
  // 先写入 AI 值、merge 的漂移守卫随即把「自己刚写的值」误判成人工修改而跳过
  for (let index = 0; index < aiPoints.length; index++) {
    const ai = aiPoints[index];
    const match = matched.get(index);
    if (!match) {
      ops.push({ op: 'create', point: ai, reason: 'AI 拆分新增（原文内容独立成点）' });
      continue;
    }
    if (absorbByPrimary.has(match.point.id)) continue;
    const fields = diffFields(match.point, ai);
    if (!Object.keys(fields).length) {
      untouched += 1;
      continue;
    }
    ops.push({
      op: 'update',
      point_id: match.point.id,
      point_title: match.point.title,
      fields,
      old: oldFieldsOf(match.point, fields),
      reason: match.similarity >= 1
        ? '标题一致，内容与原文对齐（表格转写补全 / 章节内容归并）'
        : `语义匹配 ${Math.round(match.similarity * 100)}%，对齐原文（含标题校正）`,
      evidence: clipEvidence(match.point.description),
      on_confirmed: match.point.status === 'confirmed' || undefined,
    });
  }

  for (const [primaryId, absorbed] of absorbByPrimary) {
    const primary = existingPoints.find((point) => point.id === primaryId)!;
    const aiIndex = aiIndexOfAnchor.get(primaryId);
    const fields = aiIndex !== undefined ? diffFields(primary, aiPoints[aiIndex]) : {};
    const confirmedInvolved = primary.status === 'confirmed' || absorbed.some((row) => row.status === 'confirmed');
    ops.push({
      op: 'merge',
      point_id: primary.id,
      point_title: primary.title,
      absorb_ids: absorbed.map((row) => row.id),
      absorb_titles: absorbed.map((row) => row.title),
      ...(Object.keys(fields).length ? { fields, old: oldFieldsOf(primary, fields) } : {}),
      reason: absorbed.length > 1
        ? `有 ${absorbed.length} 条需求点与本点语义重复，并入本点（测试点/场景/评论引用随迁，不丢追溯链）`
        : `与「${absorbed[0].title}」语义重复，并入本点（测试点/场景/评论引用随迁，不丢追溯链）`,
      evidence: clipEvidence(absorbed[0].description),
      on_confirmed: confirmedInvolved || undefined,
    });
  }

  // 未配对的剩余点：章节伪点给 delete 建议（结构化有失败分片时模型没看到全文，一律不给；
  // 仍被测试点/场景/评论引用的也不建议删，应用侧同样有守卫兜底），其余保留不动
  const allowDeleteSuggestions = aiPoints.length > 0 && !shardFailed;
  for (const point of existingPoints) {
    if (consumed.has(point.id) || absorbedIds.has(point.id)) continue;
    const metaTitle = isMetaPointTitle(point.title);
    if (allowDeleteSuggestions && (CHAPTER_TITLE.test(point.title.trim()) || metaTitle)) {
      const refs = await countPointReferences(database, point.id);
      if (refs > 0) {
        warnings.push(`章节伪点「${point.title}」仍被 ${refs} 条测试点/场景步骤/评论引用，未纳入删除建议`);
      } else {
        ops.push({
          op: 'delete',
          point_id: point.id,
          point_title: point.title,
          reason: metaTitle ? '文档说明/附录类章节被当成了需求点，不是可验证的需求行为' : '章节标题被当成了需求点，内容已并入具体功能点',
          evidence: clipEvidence(point.description),
          on_confirmed: point.status === 'confirmed' || undefined,
        });
        continue;
      }
    }
    untouched += 1;
  }

  const updates = ops.filter((op) => op.op === 'update').length;
  const creates = ops.filter((op) => op.op === 'create').length;
  const deletes = ops.filter((op) => op.op === 'delete').length;
  const merges = absorbByPrimary.size;
  const plan: FixPlan = {
    ops,
    summary: {
      existing: existingPoints.length,
      ai_points: aiPoints.length,
      matched: matched.size,
      updates,
      creates,
      deletes,
      merges,
      absorbed: absorbedIds.size,
      splits: 0,
      untouched,
      net: creates - deletes - absorbedIds.size,
      warnings,
      cached: structured.cached,
    },
  };
  if (options.requirementId !== undefined) await writePlanCache(database as AsyncDatabase, options.requirementId, contentHash, pointsHash, FIXPLAN_VERSION, plan);
  return plan;
}


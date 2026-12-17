/**
 * 原型草稿章节去重与合并落库（服务端权威实现）。
 *
 * 背景：原型反复迭代时，用户会用新画板重新生成需求草稿并更新旧文档。此前的落库规则只有
 * 「标题重名 → 拒绝 → 用户手工改名 → 追加」，结果是同一页面出现「商品详情页」与
 * 「商品详情页-2」两个章节、两套需求点，文档越更新越脏。正确语义是「匹配 → 更新原章节」，
 * 只有真正的新章节才追加。
 *
 * 三层判定（确定性、零模型成本，可在同步请求内执行）：
 * 1. 标题归一化后相等（去序号/标点/空白/大小写）→ 更新；
 * 2. 内容 Dice ≥ 0.75（复用用例查重同一度量）→ 更新（标题变了但内容基本一致）；
 * 3. 标题 Dice ≥ 0.80（「商品详情」与「商品详情页」）→ 更新；
 * 4. 其余 → 新增。
 * 草稿内部的同标题章节先合并（内容块去重、画板取并集），避免一次生成产出重复章节。
 *
 * 落库时只替换目标章节的「直接正文」，其下级小节与文档其余内容保持逐字节不变——
 * 未插入额外标题时章节 s-N 不因更新而重排；若整理规则在正文里插入了额外标题，
 * 再用 locateSectionIds 统一重映射章节绑定（见 remapped）。
 */
import {
  fingerprintSimilarity,
  normalizeSimilarityText,
  similarityFingerprint,
  type TextSimilarityFingerprint,
} from '../../cases/public.js';
import {
  applyRequirementOutline,
  locateSectionIds,
  normalizeSectionTitle,
  parseRequirementSections,
  sanitizeSectionContent,
  sanitizeSectionTitle,
  type ParsedRequirementSection,
} from '../../requirements/index.js';

/** 内容相似度阈值：与用例内容查重同口径（≥ 0.75 基本排除「仅主题相同」的误报） */
export const CONTENT_SIMILARITY_THRESHOLD = 0.75;
/** 标题相似度阈值：覆盖「商品详情」↔「商品详情页」这类同页面改名；再低会误伤相邻页面 */
export const TITLE_SIMILARITY_THRESHOLD = 0.8;
/** 草稿内不同标题但内容几乎一致：只提示，不自动合并（不同画板可能确实描述同一页面的不同状态） */
const DRAFT_SIMILARITY_THRESHOLD = 0.9;
/** 内容信号可信的最小归一化长度：过短正文（如「见上图」）不参与内容匹配 */
const MIN_CONTENT_KEY_LENGTH = 12;

export type DraftSectionAction = 'update' | 'add' | 'skip';
export type SectionMatchReason = 'exact_title' | 'title_similarity' | 'content_similarity';

export interface DraftSectionInput {
  title: string;
  content: string;
  /** 该章节所属业务模块：落库时写入需求点分类（空串 = 未给出，保留人工分类） */
  category?: string;
  /** 章节优先级 P0-P3：落库时仅在原优先级为默认 P2 时更新，避免覆盖人工评级 */
  priority?: string;
  board_ids: number[];
}

export interface DraftSectionOperation extends DraftSectionInput {
  /** 用户在预览中选定的落库动作；省略表示采用服务端建议 */
  action?: DraftSectionAction;
  /** 更新动作的目标章节 s-N；省略表示采用服务端匹配结果 */
  target_section_id?: string | null;
  /** 目标章节标题快照：并发编辑后用于确认目标仍是同一章节（防止更新错章） */
  target_section_title?: string | null;
}

export interface PlanSection {
  index: number;
  title: string;
  action: DraftSectionAction;
  reason: SectionMatchReason | null;
  matched_section_id: string | null;
  matched_title: string | null;
  matched_level: number | null;
  /** 匹配相似度（标题精确匹配为 1，其余为 Dice） */
  similarity: number | null;
  /** 标题与内容均与已有章节一致：无需写入 */
  unchanged: boolean;
  /** 草稿内同标题重复：本条被合并进前面章节的下标（仅被合并项有值） */
  merged_into_index: number | null;
  /** 本条合并了多少个后续同标题章节（仅保留项有值） */
  merged_count: number;
  merged_indexes: number[];
  /** 不同标题但内容高度相似的前序草稿章节（仅提示，不自动处理） */
  similar_to_index: number | null;
  similar_similarity: number | null;
}

export interface MergedDraftSection {
  keep_index: number;
  merge_indexes: number[];
  content: string;
  board_ids: number[];
}

export interface PlanConflict {
  index: number;
  title: string;
  existing_section_id: string;
  existing_title: string;
}

export interface DraftMergePlan {
  sections: PlanSection[];
  merged: MergedDraftSection[];
  conflicts: PlanConflict[];
  summary: {
    update: number;
    add: number;
    skip: number;
    unchanged: number;
    merged: number;
  };
}

interface IndexedExistingSection extends ParsedRequirementSection {
  titleKey: string;
  titleFp: TextSimilarityFingerprint;
  contentFp: TextSimilarityFingerprint;
}

interface IndexedDraftSection {
  index: number;
  title: string;
  titleKey: string;
  content: string;
  boardIds: number[];
  titleFp: TextSimilarityFingerprint;
  contentFp: TextSimilarityFingerprint;
}

/** 长度比预筛：Dice ≥ threshold 要求 max/min ≤ 2/threshold − 1，超出该比例的组合不可能达标 */
function lengthRatioAllowed(a: number, b: number, threshold: number): boolean {
  if (!a || !b) return false;
  const ratio = Math.max(a, b) / Math.min(a, b);
  return ratio <= 2 / threshold - 1;
}

/** 草稿内同标题章节合并：保留各内容块中未重复的部分（完全重复与子集内容不重复叠加）。 */
function mergeSectionContents(contents: string[]): string {
  const kept: Array<{ text: string; key: string }> = [];
  for (const content of contents) {
    const text = sanitizeSectionContent(content);
    const key = normalizeSimilarityText(text);
    if (!text || !key) continue;
    if (kept.some((item) => item.key === key || item.key.includes(key))) continue;
    const containedIndex = kept.findIndex((item) => key.includes(item.key));
    if (containedIndex >= 0) {
      kept[containedIndex] = { text, key };
      continue;
    }
    kept.push({ text, key });
  }
  return kept.map((item) => item.text).join('\n\n');
}

function normalizeBoardIds(ids: number[]): number[] {
  return [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))];
}

function mergeBoards(groups: number[][]): number[] {
  return normalizeBoardIds(groups.flat());
}

/** 被草稿内合并掉的章节：只保留合并去向，不参与落库 */
function mergedAwayPlan(index: number, title: string, keepIndex: number): PlanSection {
  return {
    index,
    title,
    action: 'skip',
    reason: null,
    matched_section_id: null,
    matched_title: null,
    matched_level: null,
    similarity: null,
    unchanged: false,
    merged_into_index: keepIndex,
    merged_count: 0,
    merged_indexes: [],
    similar_to_index: null,
    similar_similarity: null,
  };
}

/** 已有章节的相似度索引 */
function indexExisting(existingRaw: string): IndexedExistingSection[] {
  return parseRequirementSections(existingRaw).sections.map((section) => ({
    ...section,
    titleKey: normalizeSectionTitle(section.title),
    titleFp: similarityFingerprint(section.title),
    contentFp: similarityFingerprint(section.body),
  }));
}

/** 在未消费的已有章节中找最佳匹配：标题精确 → 内容相似 / 标题相似取高分。 */
function findMatch(
  section: IndexedDraftSection,
  existing: IndexedExistingSection[],
  consumed: Set<number>,
  exactByKey: Map<string, number[]>
): { index: number; reason: SectionMatchReason; score: number } | null {
  const exact = (exactByKey.get(section.titleKey) || []).find((index) => !consumed.has(index));
  if (exact !== undefined) return { index: exact, reason: 'exact_title', score: 1 };

  let best: { index: number; reason: SectionMatchReason; score: number } | null = null;
  existing.forEach((candidate, index) => {
    if (consumed.has(index)) return;
    if (section.contentFp.length >= MIN_CONTENT_KEY_LENGTH
      && lengthRatioAllowed(section.contentFp.length, candidate.contentFp.length, CONTENT_SIMILARITY_THRESHOLD)) {
      const score = fingerprintSimilarity(section.contentFp, candidate.contentFp);
      if (score >= CONTENT_SIMILARITY_THRESHOLD && (!best || score > best.score)) {
        best = { index, reason: 'content_similarity', score };
      }
    }
    if (lengthRatioAllowed(section.titleFp.length, candidate.titleFp.length, TITLE_SIMILARITY_THRESHOLD)) {
      const score = fingerprintSimilarity(section.titleFp, candidate.titleFp);
      if (score >= TITLE_SIMILARITY_THRESHOLD && (!best || score > best.score)) {
        best = { index, reason: 'title_similarity', score };
      }
    }
  });
  return best;
}

/**
 * 计算草稿与目标文档的去重/合并计划。
 * 纯函数、无数据库依赖：plan 预检与 confirm 落库共用同一实现，保证预览所见即落库所得。
 */
export function planDraftMerge(existingRaw: string, draft: DraftSectionInput[]): DraftMergePlan {
  const existing = indexExisting(existingRaw);
  const exactByKey = new Map<string, number[]>();
  existing.forEach((section, index) => {
    if (!section.titleKey) return;
    const bucket = exactByKey.get(section.titleKey);
    if (bucket) bucket.push(index);
    else exactByKey.set(section.titleKey, [index]);
  });

  const indexed: IndexedDraftSection[] = draft.map((section, index) => {
    const title = sanitizeSectionTitle(section.title);
    return {
      index,
      title,
      titleKey: normalizeSectionTitle(title),
      content: String(section.content || ''),
      boardIds: normalizeBoardIds(section.board_ids || []),
      titleFp: similarityFingerprint(title),
      contentFp: similarityFingerprint(section.content || ''),
    };
  });

  /* ---------- 草稿内部同标题合并：先组内合并，再与已有文档匹配 ---------- */
  const groups = new Map<string, number[]>();
  for (const section of indexed) {
    if (!section.titleKey) continue;
    const bucket = groups.get(section.titleKey);
    if (bucket) bucket.push(section.index);
    else groups.set(section.titleKey, [section.index]);
  }
  const mergedInto = new Map<number, number>();
  const mergedIndexes = new Map<number, number[]>();
  const merged: MergedDraftSection[] = [];
  for (const indexes of groups.values()) {
    if (indexes.length < 2) continue;
    const [keep, ...rest] = indexes;
    const mergedContent = mergeSectionContents(indexes.map((index) => indexed[index].content));
    const mergedBoardIds = mergeBoards(indexes.map((index) => indexed[index].boardIds));
    // 合并结果参与后续匹配与「内容未变」判定，不能只看保留项自身的内容
    indexed[keep].content = mergedContent;
    indexed[keep].boardIds = mergedBoardIds;
    indexed[keep].contentFp = similarityFingerprint(mergedContent);
    rest.forEach((index) => mergedInto.set(index, keep));
    mergedIndexes.set(keep, rest);
    merged.push({ keep_index: keep, merge_indexes: rest, content: mergedContent, board_ids: mergedBoardIds });
  }
  const keptSections = indexed.filter((section) => !mergedInto.has(section.index));

  /* ---------- 与已有文档匹配 ---------- */
  const consumed = new Set<number>();
  const plans = new Map<number, PlanSection>();
  const conflicts: PlanConflict[] = [];
  for (const section of keptSections) {
    const match = findMatch(section, existing, consumed, exactByKey);
    if (!match) {
      // 归一化标题仍与其他已有章节重复（典型：旧文档本来就有同名章节，且已被更前面的草稿章节占用）
      const conflictIndex = existing.findIndex((candidate) => candidate.titleKey === section.titleKey);
      if (conflictIndex >= 0) {
        conflicts.push({
          index: section.index,
          title: section.title,
          existing_section_id: existing[conflictIndex].id,
          existing_title: existing[conflictIndex].title,
        });
      }
      plans.set(section.index, {
        index: section.index,
        title: section.title,
        action: 'add',
        reason: null,
        matched_section_id: null,
        matched_title: null,
        matched_level: null,
        similarity: null,
        unchanged: false,
        merged_into_index: null,
        merged_count: mergedIndexes.get(section.index)?.length || 0,
        merged_indexes: mergedIndexes.get(section.index) || [],
        similar_to_index: null,
        similar_similarity: null,
      });
      continue;
    }
    consumed.add(match.index);
    const target = existing[match.index];
    const unchanged = section.titleKey === target.titleKey
      && normalizeSimilarityText(section.content) === normalizeSimilarityText(target.body);
    plans.set(section.index, {
      index: section.index,
      title: section.title,
      action: unchanged ? 'skip' : 'update',
      reason: match.reason,
      matched_section_id: target.id,
      matched_title: target.title,
      matched_level: target.level,
      similarity: match.reason === 'exact_title' ? 1 : Math.round(match.score * 1000) / 1000,
      unchanged,
      merged_into_index: null,
      merged_count: mergedIndexes.get(section.index)?.length || 0,
      merged_indexes: mergedIndexes.get(section.index) || [],
      similar_to_index: null,
      similar_similarity: null,
    });
  }
  // 被合并掉的条目只保留「合并去向」，不参与落库
  for (const [index, keep] of mergedInto) {
    plans.set(index, mergedAwayPlan(index, indexed[index].title, keep));
  }

  /* ---------- 草稿内不同标题但内容高度相似：提示用 ---------- */
  keptSections.forEach((section, position) => {
    const plan = plans.get(section.index);
    if (!plan || section.contentFp.length < MIN_CONTENT_KEY_LENGTH) return;
    for (let index = 0; index < position; index += 1) {
      const previous = keptSections[index];
      if (!lengthRatioAllowed(section.contentFp.length, previous.contentFp.length, DRAFT_SIMILARITY_THRESHOLD)) continue;
      const score = fingerprintSimilarity(section.contentFp, previous.contentFp);
      if (score < DRAFT_SIMILARITY_THRESHOLD) continue;
      if (!plan.similar_similarity || score > plan.similar_similarity) {
        plan.similar_to_index = previous.index;
        plan.similar_similarity = Math.round(score * 1000) / 1000;
      }
    }
  });

  const ordered = [...plans.values()].sort((a, b) => a.index - b.index);
  return {
    sections: ordered,
    merged,
    conflicts,
    summary: {
      update: ordered.filter((plan) => plan.action === 'update').length,
      add: ordered.filter((plan) => plan.action === 'add').length,
      skip: ordered.filter((plan) => plan.action === 'skip').length,
      unchanged: ordered.filter((plan) => plan.unchanged).length,
      merged: merged.reduce((sum, group) => sum + group.merge_indexes.length, 0),
    },
  };
}

export interface MergeUpdate {
  old_section_id: string;
  title: string;
  content: string;
  /** 业务模块分类：仅当需求点原分类为空时补写，不覆盖人工分类 */
  category: string;
  /** 优先级：仅当需求点原优先级为默认 P2 时更新，不覆盖人工评级 */
  priority: string;
  /** 该章节依据的画板：写入正文后用于建立/重定向章节↔画板绑定 */
  board_ids: number[];
}

export interface MergeAppend {
  title: string;
  content: string;
  category: string;
  priority: string;
  board_ids: number[];
}

export interface WrittenSection {
  kind: 'update' | 'append';
  old_section_id: string | null;
  /** 写入后阅读器口径的章节 id；null = 整理后未能定位（仍写入原文，仅跳过绑定） */
  section_id: string | null;
  title: string;
  level: number;
}

export interface MergedDocument {
  /** 经 applyRequirementOutline 整理后的最终原文 */
  text: string;
  written: WrittenSection[];
  /** 旧章节 s-N → 新 s-N：更新正文可能诱发整理规则插入额外标题，其后章节序号会顺延 */
  remapped: Array<{ from: string; to: string }>;
  /** 未能定位的写入章节（理论不可达；落库时跳过画板绑定并回传告警） */
  unlocated: Array<{ kind: 'update' | 'append'; title: string }>;
}

/**
 * 把「更新 + 新增」写入现有原文，返回整理后的最终文本与章节重映射。
 * - 更新只替换目标章节标题行与其直接正文，下级小节与其余原文保持不变；
 * - 新增章节追加到文末；
 * - 统一跑 applyRequirementOutline（幂等）后用 locateSectionIds 定位所有写入章节。
 */
export function buildMergedDocument(existingRaw: string, updates: MergeUpdate[], appends: MergeAppend[]): MergedDocument {
  const { sections } = parseRequirementSections(existingRaw);
  const byId = new Map(sections.map((section) => [section.id, section]));
  const updateById = new Map<string, MergeUpdate>();
  for (const update of updates) {
    if (updateById.has(update.old_section_id)) {
      throw new Error(`同一章节被重复更新：${update.old_section_id}`);
    }
    if (!byId.has(update.old_section_id)) {
      throw new Error(`要更新的章节不存在：${update.old_section_id}`);
    }
    updateById.set(update.old_section_id, update);
  }

  const eol = existingRaw.includes('\r\n') ? '\r\n' : '\n';
  const lines = existingRaw.split('\n').map((line) => line.replace(/\r$/, ''));
  const orderedUpdates = [...updateById.values()]
    .map((update) => ({ update, section: byId.get(update.old_section_id)! }))
    .sort((a, b) => b.section.headingLine - a.section.headingLine);
  for (const { update, section } of orderedUpdates) {
    const heading = `${'#'.repeat(section.level)} ${sanitizeSectionTitle(update.title)}`;
    const contentLines = sanitizeSectionContent(update.content).split('\n');
    lines.splice(section.headingLine, section.bodyEndLine - section.headingLine, heading, '', ...contentLines, '');
  }

  const hasExisting = lines.some((line) => line.trim());
  const appendedLines: string[] = [];
  for (const append of appends) {
    if (appendedLines.length || hasExisting) appendedLines.push('');
    appendedLines.push(`## ${sanitizeSectionTitle(append.title)}`, '', ...sanitizeSectionContent(append.content).split('\n'));
  }
  const combined = [...lines];
  while (combined.length && !combined[combined.length - 1].trim()) combined.pop();
  combined.push(...appendedLines);
  while (combined.length && !combined[combined.length - 1].trim()) combined.pop();
  combined.push('');
  const outline = applyRequirementOutline(combined.join(eol));

  // 最终章节顺序 = 旧章节（更新后标题）+ 追加章节；outline 可能插入额外标题，按顺序消费定位
  const entries = [
    ...sections.map((section) => {
      const update = updateById.get(section.id);
      return { title: update ? sanitizeSectionTitle(update.title) : section.title, level: section.level };
    }),
    ...appends.map((append) => ({ title: sanitizeSectionTitle(append.title), level: 2 })),
  ];
  const located = locateSectionIds(outline.text, entries);
  const remapped: Array<{ from: string; to: string }> = [];
  sections.forEach((section, index) => {
    const newId = located[index];
    if (newId && newId !== section.id) remapped.push({ from: section.id, to: newId });
  });
  const written: WrittenSection[] = [];
  const unlocated: MergedDocument['unlocated'] = [];
  sections.forEach((section, index) => {
    const update = updateById.get(section.id);
    if (!update) return;
    const sectionId = located[index];
    if (!sectionId) unlocated.push({ kind: 'update', title: update.title });
    written.push({ kind: 'update', old_section_id: section.id, section_id: sectionId, title: sanitizeSectionTitle(update.title), level: section.level });
  });
  appends.forEach((append, index) => {
    const sectionId = located[sections.length + index];
    if (!sectionId) unlocated.push({ kind: 'append', title: append.title });
    written.push({ kind: 'append', old_section_id: null, section_id: sectionId, title: sanitizeSectionTitle(append.title), level: 2 });
  });

  return { text: outline.text, written, remapped, unlocated };
}

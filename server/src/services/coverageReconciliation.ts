/**
 * 需求覆盖对账（v2，三级追溯）：
 *
 * 1. 原文 → 需求点：把原文切成可验证条目，先按需求点 description 做清洗后的逐字归属；
 *    归不到任何需求点的条目才叫「原文未提取」。
 * 2. 需求点 → 测试点：条目所属需求点已有测试点时，继续找测试点的原文摘录/设计字段证据；
 *    有直接证据=已覆盖，没有直接证据=点内待人工确认（不再武断判成遗漏）。
 * 3. 测试点 → 用例：单独统计没有关联任何用例的测试点，作为可补齐的第三级缺口。
 *
 * 与旧版的区别：不再把 698 个测试点平铺给 AI 做逐行字面猜谜，也不再忽略 requirement_point_id /
 * case_test_points 这两条已存在的追溯链。AI 只处理「归不到任何需求点」的残余条目，且候选只有需求点。
 *
 * 缓存口径：文档、需求点、测试点、用例关联、人工处置或算法版本任一变化（source_hash）即失效。
 */
import { createHash } from 'node:crypto';
import { AiError, extractJsonFromText, jsonCompletion } from '../ai/client.js';
import { mapWithConcurrency } from '../ai/concurrency.js';
import { fingerprintSimilarity, normalizeSimilarityText, similarityFingerprint } from '../modules/cases/public.js';
import { now } from '../db.js';
import type { AsyncQueryable } from '../db/async.js';
import {
  countCasesByRequirementPoint,
  countTestCaseGaps,
  findCaseStatsForAuditHash,
  findCoverageAuditCache,
  findLinkStatsForAuditHash,
  findRequirementDocForAuditHash,
  listCoverageDispositions,
  listRequirementPointStats,
  listRequirementPointsForAudit,
  listRequirementPointsForAuditHash,
  listTestCaseGaps,
  listTestPointsForAudit,
  listTestPointsForAuditHash,
  upsertCoverageAudit,
  findRequirementForAudit,
} from '../modules/requirements/public.js';
import { cleanSegmentText, coverageSegmentHash, segmentRequirementDocument } from './coverageSegments.js';
import { parseAiPointMappings, type AiPointMapping } from './coverageAiParse.js';

export { cleanSegmentText, coverageSegmentHash, segmentRequirementDocument, segmentRequirementText } from './coverageSegments.js';

/** 算法版本：口径变化必须递增，否则旧缓存会继续返回旧结论 */
export const COVERAGE_AUDIT_VERSION = 2;
/** AI 兜底按批执行：只处理归不到需求点的残余条目 */
const AI_BATCH_SIZE = 80;
const AI_MAX_BATCHES = 10;
const AI_CONCURRENCY = 2;
const AI_SEGMENT_CHARS = 160;
/** 测试点字段与条目之间的词面 Dice 阈值：逐字段比较，不再用「标题+预期+摘录」的长文本稀释短条目 */
const TEXT_MATCH_DICE = 0.3;
/** 逐字认领的最短归一化长度：低于该值的包含判断不可信 */
const MIN_CONTAIN_CHARS = 8;
/** Dice 比较的最短字段长度：太短的字段只会制造噪音 */
const MIN_DICE_FIELD_CHARS = 6;
/** 单次返回的未落用例测试点上限：超出显式标注截断 */
const CASE_GAP_LIMIT = 500;

export type CoverageSegmentStatus = 'covered' | 'gap' | 'review' | 'non_testable';
export type CoverageEvidence = 'excerpt' | 'point' | 'disposition' | 'none';

export interface CoverageAuditSegment {
  no: number;
  text: string;
  status: CoverageSegmentStatus;
  /** 归属的需求点（可能多个：同一句原文出现在多个点描述里） */
  requirement_point_ids: number[];
  requirement_point_titles: string[];
  /** 直接认领该条目的测试点（source_excerpt / 设计字段文本证据） */
  point_ids: number[];
  point_titles: string[];
  /** excerpt=测试点原文证据；point=仅归属到有测试点的需求点；disposition=人工处置；none=无 */
  evidence: CoverageEvidence;
  /** 所属需求点下的测试点数 / 点级用例数（用于判断缺口在哪一级） */
  test_point_count: number;
  case_count: number;
  reason: string;
  /** 人工处置：ignored=标记非测试内容；linked=人工关联测试点 */
  disposition: 'ignored' | 'linked' | null;
}

export interface CoveragePointGap {
  requirement_point_id: number;
  title: string;
  priority: string;
  test_point_count: number;
  case_count: number;
  reason: string;
}

export interface CoverageCaseGap {
  test_point_id: number;
  title: string;
  requirement_point_id: number;
  requirement_point_title: string;
  point_case_count: number;
}

export interface CoverageAuditSummary {
  total_segments: number;
  covered: number;
  gaps: number;
  review: number;
  non_testable: number;
  /** 有测试点原文/设计字段直接证据的条目数 */
  matched_by_evidence: number;
  /** 仅归属到需求点、但没有测试点直接证据的条目数 */
  matched_by_point: number;
  requirement_points_total: number;
  requirement_points_without_test_points: number;
  requirement_points_without_cases: number;
  test_points_total: number;
  test_points_with_cases: number;
  test_points_without_cases: number;
  case_gaps_truncated: boolean;
  segments_truncated: boolean;
  unmatched_truncated: boolean;
  algorithm_version: number;
}

export interface CoverageAuditResult {
  requirement_id: number;
  requirement_name: string;
  test_point_count: number;
  summary: CoverageAuditSummary;
  segments: CoverageAuditSegment[];
  point_gaps: CoveragePointGap[];
  case_gaps: CoverageCaseGap[];
}

export interface AuditTestPointInput {
  id: number;
  title: string;
  description?: string | null;
  requirement_point_id?: number | null;
  expected?: string | null;
  source_excerpt?: string | null;
  detail?: string | null;
}

export interface CoverageReconciliationOptions {
  /** AI 兜底注入点（测试用）；缺省走统一 jsonCompletion */
  complete?: typeof jsonCompletion;
  signal?: AbortSignal;
  /** 跳过缓存读取强制重跑（结果仍回写缓存） */
  force?: boolean;
  userKey?: number | null;
}

interface TestPointEvidence {
  id: number;
  title: string;
  fields: Array<{ norm: string; fp: ReturnType<typeof similarityFingerprint> }>;
}

interface PointEvidence {
  id: number;
  title: string;
  description: string;
  normTitle: string;
  normDescription: string;
  testPoints: TestPointEvidence[];
  caseCount: number;
}

interface DispositionRow {
  segment_hash: string;
  status: 'ignored' | 'linked';
  test_point_id: number | null;
  note: string | null;
}

/* ---------------- 证据索引 ---------------- */

function buildPointEvidence(points: AuditTestPointInput[], testPoints: AuditTestPointInput[], caseCountById: Map<number, number>): PointEvidence[] {
  const byPoint = new Map<number, AuditTestPointInput[]>();
  for (const point of testPoints) {
    const pointId = Number(point.requirement_point_id);
    if (!Number.isInteger(pointId) || pointId <= 0) continue;
    if (!byPoint.has(pointId)) byPoint.set(pointId, []);
    byPoint.get(pointId)!.push(point);
  }
  return points
    .map((point) => {
      const id = Number(point.id);
      const fields = byPoint.get(id) || [];
      return {
        id,
        title: String(point.title || ''),
        description: String(point.description || ''),
        normTitle: normalizeSimilarityText(point.title),
        normDescription: normalizeSimilarityText(String(point.description || '')),
        caseCount: caseCountById.get(id) || 0,
        testPoints: fields.map((field) => {
          const values = [field.title, field.expected, field.source_excerpt, field.detail]
            .map((value) => String(value || '').trim())
            .filter(Boolean);
          return {
            id: Number(field.id),
            title: String(field.title || ''),
            fields: values
              .map((value) => ({ norm: normalizeSimilarityText(value), fp: similarityFingerprint(value) }))
              .filter((entry) => entry.norm.length >= MIN_DICE_FIELD_CHARS),
          };
        }),
      };
    });
}

/** 原文条目归属：逐字包含优先；标题反向包含只在标题足够长时成立。 */
function findOwningPoints(normSegment: string, points: PointEvidence[]): PointEvidence[] {
  if (normSegment.length < 4) return [];
  return points.filter((point) => {
    if (point.normDescription.includes(normSegment)) return true;
    return point.normTitle.length >= MIN_CONTAIN_CHARS
      && (point.normTitle.includes(normSegment) || normSegment.includes(point.normTitle));
  });
}

/** 测试点直接证据：任一设计字段（标题/预期/摘录/详情）逐字包含或 Dice 达阈值。 */
function findDirectMatches(
  normSegment: string,
  segmentFp: ReturnType<typeof similarityFingerprint>,
  owners: PointEvidence[]
): TestPointEvidence[] {
  const matched: TestPointEvidence[] = [];
  const seen = new Set<number>();
  for (const owner of owners) {
    for (const testPoint of owner.testPoints) {
      if (seen.has(testPoint.id)) continue;
      const hit = testPoint.fields.some((field) => {
        if (field.norm.length >= MIN_CONTAIN_CHARS && (field.norm.includes(normSegment) || normSegment.includes(field.norm))) {
          return true;
        }
        return field.norm.length >= MIN_DICE_FIELD_CHARS && fingerprintSimilarity(segmentFp, field.fp) >= TEXT_MATCH_DICE;
      });
      if (hit) {
        seen.add(testPoint.id);
        matched.push(testPoint);
      }
    }
  }
  return matched;
}

/* ---------------- AI 兜底（只处理归不到需求点的残余） ---------------- */

function applyAiPointMappings(
  batch: CoverageAuditSegment[],
  mappingsByNo: Map<number, AiPointMapping>,
  points: PointEvidence[]
): number {
  let matchedByPoint = 0;
  for (const segment of batch) {
    const mapping = mappingsByNo.get(segment.no);
    if (!mapping) {
      segment.reason = 'AI 未判定，请人工确认';
      continue;
    }
    if (mapping.verdict === 'non_testable') {
      segment.status = 'non_testable';
      segment.reason = mapping.reason || '非测试内容';
      continue;
    }
    if (mapping.verdict === 'covered' && mapping.point_id) {
      const owner = points.find((point) => point.id === mapping.point_id);
      if (owner) {
        segment.requirement_point_ids = [owner.id];
        segment.requirement_point_titles = [owner.title];
        segment.test_point_count = owner.testPoints.length;
        segment.case_count = owner.caseCount;
        if (owner.testPoints.length) {
          segment.status = 'review';
          segment.evidence = 'point';
          segment.reason = mapping.reason || `AI 归属需求点「${owner.title}」，需人工确认规则级覆盖`;
          matchedByPoint += 1;
        } else {
          segment.status = 'gap';
          segment.reason = `AI 归属需求点「${owner.title}」，但该点还没有测试点`;
        }
        continue;
      }
    }
    segment.reason = mapping.reason || '有验证价值但没有被任何需求点提取';
  }
  return matchedByPoint;
}

function buildAuditPrompt(segments: CoverageAuditSegment[], points: PointEvidence[]): { system: string; prompt: string } {
  const system =
    '你是资深测试分析师，正在把需求原文条目归属到已有需求点。只输出合法 JSON。' +
    '对给出的每个原文条目判定：covered=能归属到某个需求点（point_id 填需求点编号）；' +
    'non_testable=非测试内容（标题、背景、画板说明、明确标注的待确认事项）；' +
    'uncovered=有验证价值的规则/状态/流程/数值，但没有被任何需求点提取。' +
    '只依据给出的信息判断，禁止脑补需求里没有的内容；reason 不超过 40 字。' +
    'segment_no 必须填条目前的编号 N。' +
    '硬性格式：顶层只能是 {"mappings":[...]}；每条 mapping 必须有 verdict；point_id 只能是清单里的编号。';
  const pointLines = points
    .map((point) => {
      const summary = point.description.replace(/\s+/g, ' ').trim().slice(0, 120);
      return `#${point.id} ${point.title}${summary ? `｜${summary}` : ''}`;
    })
    .join('\n');
  const segmentLines = segments.map((segment) => `${segment.no}. ${segment.text.slice(0, AI_SEGMENT_CHARS)}`).join('\n');
  const prompt = `【需求点清单】\n${pointLines || '（无）'}\n\n【待归属原文条目】\n${segmentLines}\n\n请逐条输出 mappings，segment_no 用条目前的编号。`;
  return { system, prompt };
}

/* ---------------- 缓存哈希 ---------------- */

export async function coverageAuditSourceHash(database: AsyncQueryable, requirementId: number): Promise<string> {
  const doc = await findRequirementDocForAuditHash(requirementId, database);
  const requirementPoints = await listRequirementPointsForAuditHash(requirementId, database);
  const testPoints = await listTestPointsForAuditHash(requirementId, database);
  const caseStats = await findCaseStatsForAuditHash(requirementId, database);
  const linkStats = await findLinkStatsForAuditHash(requirementId, database);
  const dispositions = await listCoverageDispositions(requirementId, database);
  return createHash('sha256').update(JSON.stringify({
    version: COVERAGE_AUDIT_VERSION,
    doc: doc ? { name: doc.name || '', version: doc.version || '', raw_content: doc.raw_content || '' } : null,
    requirementPoints,
    testPoints,
    caseStats,
    linkStats,
    dispositions,
  })).digest('hex');
}

/* ---------------- 主流程 ---------------- */

export async function runCoverageReconciliation(
  database: AsyncQueryable,
  projectId: number,
  requirementId: number,
  opts: CoverageReconciliationOptions = {}
): Promise<CoverageAuditResult & { cached: boolean }> {
  const doc = await findRequirementForAudit(requirementId, projectId, database);
  if (!doc) throw new Error('需求文档不存在或不属于当前项目');
  const requirementPoints = await listRequirementPointsForAudit(requirementId, database);
  const testPoints = await listTestPointsForAudit(requirementId, database);
  if (!testPoints.length) throw new Error('该文档还没有已保存的测试点：请先在工作台核对保存后再对账');

  const sourceHash = await coverageAuditSourceHash(database, requirementId);
  if (!opts.force) {
    const cached = await findCoverageAuditCache(requirementId, sourceHash, database);
    if (cached) {
      try {
        return {
          requirement_id: requirementId,
          requirement_name: doc.name,
          test_point_count: testPoints.length,
          summary: JSON.parse(cached.summary_json) as CoverageAuditSummary,
          segments: JSON.parse(cached.segments_json) as CoverageAuditSegment[],
          point_gaps: JSON.parse(cached.point_gaps_json || '[]') as CoveragePointGap[],
          case_gaps: JSON.parse(cached.case_gaps_json || '[]') as CoverageCaseGap[],
          cached: true,
        };
      } catch {
        // 缓存损坏按未命中处理，重跑覆盖
      }
    }
  }

  const caseCountById = new Map<number, number>();
  for (const row of await countCasesByRequirementPoint(requirementId, database)) {
    caseCountById.set(Number(row.point_id), Number(row.total));
  }
  const points = buildPointEvidence(requirementPoints, testPoints, caseCountById);

  const dispositions = await listCoverageDispositions(requirementId, database);
  const dispositionByHash = new Map(dispositions.map((row) => [row.segment_hash, row]));
  const testPointById = new Map(testPoints.map((point) => [Number(point.id), point]));

  const { segments: rawSegments, truncated } = segmentRequirementDocument(doc.raw_content || '');
  const auditSegments: CoverageAuditSegment[] = rawSegments.map((segment, index) => ({
    no: index + 1,
    text: segment.text,
    status: segment.nonTestableReason ? 'non_testable' : 'review',
    requirement_point_ids: [],
    requirement_point_titles: [],
    point_ids: [],
    point_titles: [],
    evidence: 'none',
    test_point_count: 0,
    case_count: 0,
    reason: segment.nonTestableReason || '',
    disposition: null,
  }));
  for (const segment of auditSegments) {
    const disposition = dispositionByHash.get(coverageSegmentHash(segment.text));
    if (disposition) segment.disposition = disposition.status;
  }

  let matchedByEvidence = 0;
  let matchedByPoint = 0;
  for (const segment of auditSegments) {
    if (segment.status === 'non_testable') continue;
    const normSegment = normalizeSimilarityText(cleanSegmentText(segment.text));
    const segmentFp = similarityFingerprint(cleanSegmentText(segment.text));
    // 同一句原文可能出现在多个需求点描述里：主归属取描述最长（最具体）的点，其余只用于展示
    const owners = findOwningPoints(normSegment, points)
      .sort((left, right) => right.normDescription.length - left.normDescription.length);
    segment.requirement_point_ids = owners.map((owner) => owner.id);
    segment.requirement_point_titles = owners.map((owner) => owner.title);
    const primary = owners[0];
    if (primary) {
      segment.test_point_count = primary.testPoints.length;
      segment.case_count = primary.caseCount;
    }
    const directMatches = findDirectMatches(normSegment, segmentFp, owners);
    if (directMatches.length) {
      segment.status = 'covered';
      segment.evidence = 'excerpt';
      segment.point_ids = directMatches.map((point) => point.id);
      segment.point_titles = directMatches.map((point) => point.title);
      segment.reason = '测试点的原文摘录/设计字段与条目文本证据匹配';
      matchedByEvidence += 1;
      continue;
    }
    if (owners.length) {
      const withTestPoints = owners.filter((owner) => owner.testPoints.length > 0);
      if (withTestPoints.length) {
        segment.status = 'review';
        segment.evidence = 'point';
        segment.reason = `条目归属需求点「${withTestPoints[0].title}」，该点已有 ${withTestPoints[0].testPoints.length} 个测试点，但没有测试点原文摘录直接引用这条规则，需人工确认`;
        matchedByPoint += 1;
      } else {
        segment.status = 'gap';
        segment.reason = `所属需求点「${owners[0].title}」还没有测试点`;
      }
      continue;
    }
    // 归不到任何需求点：先保持 gap，交给 AI 兜底；AI 也判不出来才作为原文未提取缺口。
    segment.status = 'gap';
    segment.reason = '原文没有被任何需求点提取';
  }

  // AI 兜底：只处理「归不到任何需求点」的残余条目；候选只有需求点，不再平铺 698 个测试点。
  let unmatchedTruncated = false;
  const unmatched = auditSegments.filter((segment) => segment.status === 'gap' && segment.reason === '原文没有被任何需求点提取');
  if (unmatched.length) {
    const knownPointIds = new Set(points.map((point) => point.id));
    const batches: CoverageAuditSegment[][] = [];
    for (let i = 0; i < unmatched.length; i += AI_BATCH_SIZE) batches.push(unmatched.slice(i, i + AI_BATCH_SIZE));
    unmatchedTruncated = batches.length > AI_MAX_BATCHES;
    for (const segment of batches.slice(AI_MAX_BATCHES).flat()) {
      segment.reason = '未进入 AI 归属（超出单次对账规模），请人工确认';
    }
    const complete = opts.complete ?? jsonCompletion;
    await mapWithConcurrency(batches.slice(0, AI_MAX_BATCHES), AI_CONCURRENCY, async (batch, batchIndex) => {
      if (opts.signal?.aborted) return;
      const { system, prompt } = buildAuditPrompt(batch, points);
      try {
        const result = await complete(prompt, {
          system,
          max_tokens: 4_000,
          signal: opts.signal,
          expectedKeys: ['mappings'],
        });
        const mappingsByNo = new Map<number, AiPointMapping>();
        for (const mapping of parseAiPointMappings(result, knownPointIds, auditSegments.length)) {
          mappingsByNo.set(mapping.segment_no, mapping);
        }
        if (!mappingsByNo.size) {
          for (const segment of batch) segment.reason = 'AI 归属未返回有效判定，请人工确认';
          return;
        }
        matchedByPoint += applyAiPointMappings(batch, mappingsByNo, points);
      } catch (error) {
        let salvaged: AiPointMapping[] = [];
        if (error instanceof AiError && error.raw) {
          const parsed = extractJsonFromText(error.raw);
          if (parsed) salvaged = parseAiPointMappings(parsed, knownPointIds, auditSegments.length);
        }
        if (salvaged.length) {
          const salvagedByNo = new Map(salvaged.map((mapping) => [mapping.segment_no, mapping]));
          matchedByPoint += applyAiPointMappings(batch, salvagedByNo, points);
          return;
        }
        const reasonText = error instanceof Error ? error.message : '归属失败';
        for (const segment of batch) segment.reason = `AI 归属失败：${reasonText}`;
        console.warn(`[coverage-audit] 第 ${batchIndex + 1} 批归属失败（保持待人工确认）：${reasonText}`);
      }
    });
  }

  // 人工处置最后覆盖自动判定：人工结论优先于算法。
  for (const segment of auditSegments) {
    const disposition = dispositionByHash.get(coverageSegmentHash(segment.text));
    if (!disposition) continue;
    if (disposition.status === 'ignored') {
      segment.status = 'non_testable';
      segment.evidence = 'disposition';
      segment.reason = disposition.note || '人工标记为非测试内容';
      segment.point_ids = [];
      segment.point_titles = [];
      continue;
    }
    const linkedPoint = disposition.test_point_id ? testPointById.get(Number(disposition.test_point_id)) : null;
    if (linkedPoint) {
      segment.status = 'covered';
      segment.evidence = 'disposition';
      segment.point_ids = [Number(linkedPoint.id)];
      segment.point_titles = [String(linkedPoint.title || `#${linkedPoint.id}`)];
      segment.reason = disposition.note || `人工关联测试点「${linkedPoint.title}」`;
    }
  }

  const pointStats = await listRequirementPointStats(requirementId, database);
  const pointGaps: CoveragePointGap[] = pointStats
    .filter((point) => Number(point.test_point_count) === 0 || Number(point.case_count) === 0)
    .map((point) => ({
      requirement_point_id: Number(point.id),
      title: String(point.title || ''),
      priority: String(point.priority || 'P2'),
      test_point_count: Number(point.test_point_count),
      case_count: Number(point.case_count),
      reason: Number(point.test_point_count) === 0 ? '需求点还没有测试点' : '需求点还没有点级用例',
    }));

  const caseGapTotal = await countTestCaseGaps(requirementId, database);
  const caseGapRows = await listTestCaseGaps(requirementId, CASE_GAP_LIMIT, database);
  const caseGaps: CoverageCaseGap[] = caseGapRows.map((row) => ({
    test_point_id: Number(row.id),
    title: String(row.title || ''),
    requirement_point_id: Number(row.requirement_point_id),
    requirement_point_title: String(row.requirement_point_title || ''),
    point_case_count: Number(row.point_case_count),
  }));

  const summary: CoverageAuditSummary = {
    total_segments: auditSegments.length,
    covered: auditSegments.filter((segment) => segment.status === 'covered').length,
    gaps: auditSegments.filter((segment) => segment.status === 'gap').length,
    review: auditSegments.filter((segment) => segment.status === 'review').length,
    non_testable: auditSegments.filter((segment) => segment.status === 'non_testable').length,
    matched_by_evidence: matchedByEvidence,
    matched_by_point: matchedByPoint,
    requirement_points_total: pointStats.length,
    requirement_points_without_test_points: pointStats.filter((point) => Number(point.test_point_count) === 0).length,
    requirement_points_without_cases: pointStats.filter((point) => Number(point.case_count) === 0).length,
    test_points_total: testPoints.length,
    test_points_with_cases: testPoints.length - caseGapTotal,
    test_points_without_cases: caseGapTotal,
    case_gaps_truncated: caseGapTotal > CASE_GAP_LIMIT,
    segments_truncated: truncated,
    unmatched_truncated: unmatchedTruncated,
    algorithm_version: COVERAGE_AUDIT_VERSION,
  };

  const result: CoverageAuditResult = {
    requirement_id: requirementId,
    requirement_name: doc.name,
    test_point_count: testPoints.length,
    summary,
    segments: auditSegments,
    point_gaps: pointGaps,
    case_gaps: caseGaps,
  };
  await upsertCoverageAudit({
    requirementId,
    projectId,
    sourceHash,
    summaryJson: JSON.stringify(summary),
    segmentsJson: JSON.stringify(auditSegments),
    pointGapsJson: JSON.stringify(pointGaps),
    caseGapsJson: JSON.stringify(caseGaps),
    createdByUserId: opts.userKey ?? null,
    updatedAt: now(),
  }, database);
  return { ...result, cached: false };
}

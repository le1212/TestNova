/**
 * 推送 → 回归用例的 AI 影响分析（v2 证据链版）。
 *
 * 解决 v1 的三个硬伤：
 * 1) 召回天花板：除了用例语义召回，增加「需求点语义召回 → 挂在该需求点下的用例」这条追溯链；
 * 2) 证据不足：LLM 必须输出「变更行为 → 需求点 → 用例预期」的完整证据链，链不完整的不作为必测；
 * 3) 噪音：候选分 must/optional 两级，核心回归基线默认关闭；近期被人工多次拒绝的用例自动降级。
 *
 * 只产出候选，接受/拒绝由人工确认；重跑分析保留已有人工结论。
 */
import type { AsyncDatabase } from '../../db/async.js';
import { searchRag } from '../../ai/rag.js';
import { jsonCompletion } from '../../ai/client.js';
import { listBaselineCases } from './baseline.js';
import { matchesGlob } from './glob.js';
import * as regressionRepo from '../../repositories/regression.js';
import {
  findPushForAnalysis,
  listPushCommits,
  listPushFiles,
  updatePushChangeIntent,
} from '../../repositories/gitlab.js';

export type RegressionReasonType = 'ai_impact' | 'requirement_chain' | 'core_baseline' | 'manual';
export type CandidateTier = 'must' | 'optional';

const REASON_SCORES: Record<RegressionReasonType, number> = {
  ai_impact: 1,
  requirement_chain: 0.9,
  core_baseline: 0.35,
  manual: 1,
};

/** 必测门槛：AI 判定受影响且影响度达到该值，并有完整证据链或需求点追溯。 */
const MUST_SCORE = 0.6;
/** 同一用例近 90 天被人工拒绝达到该次数后，即使 AI 判必测也降为建议（仍可见，不消失）。 */
const REJECT_SUPPRESS_COUNT = 3;
const REJECT_WINDOW_DAYS = 90;
const RAG_CASE_LIMIT = 30;
const RAG_POINT_LIMIT = 20;
const LLM_CANDIDATE_LIMIT = 40;
const DIGEST_MAX_CHARS = 12_000;
const DIFF_EXCERPT_MAX_CHARS = 700;
const FILES_WITH_DIFF = 20;

export interface RegressionReason {
  type: RegressionReasonType;
  reason: string;
  score: number;
}

export interface AnalyzePushResult {
  push_id: number;
  candidates: number;
  created: number;
  pending: number;
  must: number;
  optional: number;
  change_intent: string | null;
  by_type: Record<string, number>;
}

function clipReason(text: string): string {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  return value.length > 240 ? `${value.slice(0, 237)}...` : value;
}

/** 与库内其他时间字段一致的本地时间格式（候选的接受/拒绝窗口按本地时间统计）。 */
function nowLocal(): string {
  return new Date().toLocaleString('sv-SE').replace('T', ' ');
}

function clipText(value: unknown, max: number): string {
  const text = String(Array.isArray(value) ? value.join('\n') : value ?? '').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function primaryReason(reasons: RegressionReason[]): RegressionReason {
  return [...reasons].sort((left, right) => right.score - left.score)[0]
    || { type: 'manual', reason: '人工加入', score: REASON_SCORES.manual };
}

function parseSteps(value: unknown): string[] {
  try {
    const parsed = JSON.parse(String(value || '[]'));
    return Array.isArray(parsed) ? parsed.map((item) => String(item)) : [];
  } catch {
    return [];
  }
}

/** 用例正文（与 RAG 索引的 case 正文同构），供需求链召回但未命中语义检索的用例使用。 */
function formatCaseContent(row: any): string {
  return [
    `Test case: ${row.title}`,
    row.module_name ? `Module: ${row.module_name}` : '',
    row.priority ? `Priority: ${row.priority}` : '',
    row.precondition ? `Precondition: ${clipText(row.precondition, 300)}` : '',
    ...parseSteps(row.steps).slice(0, 20).map((step, index) => `Step ${index + 1}: ${clipText(step, 200)}`),
    row.expected ? `Expected: ${clipText(row.expected, 300)}` : '',
  ].filter(Boolean).join('\n');
}

/** 变更摘要：提交信息 + 文件路径 +（P1）精简 diff，控制在一次模型调用的可支付范围内。 */
function buildChangeDigest(push: any, commits: any[], files: any[]): string {
  const commitLines = commits
    .slice(0, 20)
    .map((commit) => `- ${clipText(commit.title || commit.message, 160)}`)
    .join('\n');

  const fileLines: string[] = [];
  let used = 0;
  for (const [index, file] of files.slice(0, 60).entries()) {
    let line = `- ${file.path}（${file.change_type}${file.additions || file.deletions ? `，+${file.additions}/-${file.deletions}` : ''}）`;
    if (index < FILES_WITH_DIFF && file.diff_excerpt) {
      const excerpt = clipText(file.diff_excerpt, DIFF_EXCERPT_MAX_CHARS);
      line += `\n  变更摘要${Number(file.diff_complete) ? '' : '（不完整）'}：\n${excerpt.split('\n').map((part) => `    ${part}`).join('\n')}`;
    }
    if (used + line.length > DIGEST_MAX_CHARS) break;
    fileLines.push(line);
    used += line.length;
  }

  const parts = [
    `分支：${push.ref || '未知'}`,
    `推送说明：${clipText(push.title, 300) || '（无）'}`,
    commits.length ? `提交记录：\n${commitLines}` : '提交记录：（无）',
    files.length ? `变更文件：\n${fileLines.join('\n')}` : '变更文件：（无明细）',
  ];
  const digest = parts.join('\n\n');
  return digest.length > DIGEST_MAX_CHARS ? `${digest.slice(0, DIGEST_MAX_CHARS)}\n…（已截断）` : digest;
}

/* ---------------- 需求点召回 ---------------- */

interface RecalledPoint {
  id: number;
  title: string;
}

/**
 * 人工维护的「需求点 → 代码路径/关键词」先验：命中推送变更的映射权重最高，
 * 这些点无条件进入召回（叠加在语义召回之上），召回不再是纯语义猜。
 */
async function recallPointsByMappings(database: AsyncDatabase, projectId: number, files: any[], commits: any[]): Promise<RecalledPoint[]> {
  const mappings = await regressionRepo.listRequirementPointMappings(projectId, database);
  if (!mappings.length) return [];
  const paths = files.map((file) => String(file.path || ''));
  const commitText = commits.map((commit) => `${commit.title || ''} ${commit.message || ''}`).join('\n').toLowerCase();
  const hits = new Map<number, RecalledPoint>();
  for (const mapping of mappings) {
    let matched = false;
    const glob = String(mapping.path_glob || '').trim();
    if (glob && paths.some((path) => matchesGlob(path, glob))) matched = true;
    const keyword = String(mapping.keyword || '').trim().toLowerCase();
    if (keyword && commitText.includes(keyword)) matched = true;
    if (matched && !hits.has(Number(mapping.requirement_point_id))) {
      hits.set(Number(mapping.requirement_point_id), { id: Number(mapping.requirement_point_id), title: String(mapping.title || '') });
    }
  }
  return [...hits.values()];
}

function extractTerms(query: string): string[] {
  const terms = new Set<string>();
  for (const word of query.toLowerCase().match(/[a-z0-9_]{3,}/g) || []) terms.add(word);
  for (const chunk of query.match(/[\u4e00-\u9fff]{2,}/g) || []) {
    for (let index = 0; index < chunk.length - 1; index++) terms.add(chunk.slice(index, index + 2));
  }
  return [...terms].slice(0, 80);
}

/**
 * 需求点召回：优先走向量/关键词混合检索；索引里没有需求点分块时，
 * 用本地二元词重叠兜底，保证追溯链不会因为索引缺失而整条失效。
 */
async function recallRequirementPoints(database: AsyncDatabase, projectId: number, query: string): Promise<RecalledPoint[]> {
  const hits = await searchRag(projectId, query, RAG_POINT_LIMIT, { sourceType: 'requirement_point' });
  if (hits.length) {
    return hits
      .filter((hit) => hit.sourceType === 'requirement_point')
      .map((hit) => ({ id: Number(hit.sourceId), title: String(hit.title || '') }))
      .filter((point) => Number.isInteger(point.id) && point.id > 0);
  }

  const rows = await regressionRepo.listRequirementPointRows(projectId, database);
  if (!rows.length) return [];
  const terms = extractTerms(query);
  if (!terms.length) return [];
  const scored = rows.map((row) => {
    const haystack = `${row.title} ${row.description || ''} ${row.requirement_name || ''}`.toLowerCase();
    const score = terms.reduce((total, term) => total + (haystack.includes(term) ? (term.length >= 3 ? 2 : 1) : 0), 0);
    return { row, score };
  }).filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score || Number(left.row.id) - Number(right.row.id))
    .slice(0, RAG_POINT_LIMIT);
  return scored.map((item) => ({ id: Number(item.row.id), title: String(item.row.title || '') }));
}

interface CandidateSeed {
  id: number;
  title: string;
  content: string;
  pointTitles: string[];
  /** 是否通过「召回需求点 → 该点下用例」的追溯链进入候选 */
  traceability: boolean;
  recallScore: number;
}

/** 汇总两路召回：需求链用例 + 用例语义命中，按追溯优先/检索分排序后去重。 */
async function mergeRecallCandidates(
  database: AsyncDatabase,
  projectId: number,
  points: RecalledPoint[],
  caseHits: Array<{ sourceId: number; title: string; content: string; score: number }>
): Promise<CandidateSeed[]> {
  const pointIds = points.map((point) => point.id);
  const pointTitleById = new Map(points.map((point) => [point.id, point.title]));
  const byCase = new Map<number, CandidateSeed>();

  if (pointIds.length) {
    const linked = await regressionRepo.listActiveCasesByRequirementPoints(projectId, pointIds, database);
    for (const row of linked) {
      const caseId = Number(row.id);
      const pointsForCase = [String(pointTitleById.get(Number(row.requirement_point_id)) || '')].filter(Boolean);
      byCase.set(caseId, {
        id: caseId,
        title: String(row.title || ''),
        content: formatCaseContent(row),
        pointTitles: pointsForCase,
        traceability: true,
        recallScore: 0.95,
      });
    }
  }

  for (const hit of caseHits) {
    const caseId = Number(hit.sourceId);
    if (!Number.isInteger(caseId) || caseId <= 0) continue;
    const current = byCase.get(caseId);
    if (current) {
      current.recallScore = Math.max(current.recallScore, Number(hit.score) || 0);
      if (!current.content) current.content = String(hit.content || '');
      continue;
    }
    byCase.set(caseId, {
      id: caseId,
      title: String(hit.title || ''),
      content: String(hit.content || ''),
      pointTitles: [],
      traceability: false,
      recallScore: Number(hit.score) || 0,
    });
  }

  // 语义召回的用例也可能挂着需求点：补充展示上下文；只有挂在「本次召回需求点」下才算追溯链
  const semanticIds = [...byCase.values()].filter((seed) => !seed.traceability && !seed.pointTitles.length).map((seed) => seed.id);
  if (semanticIds.length) {
    const rows = await regressionRepo.listCaseRequirementPoints(semanticIds, database);
    const recalledPointIds = new Set(pointIds);
    for (const row of rows) {
      const seed = byCase.get(Number(row.id));
      if (!seed) continue;
      if (row.point_title) seed.pointTitles = [String(row.point_title)];
      if (row.requirement_point_id != null && recalledPointIds.has(Number(row.requirement_point_id))) {
        seed.traceability = true;
        seed.recallScore = Math.max(seed.recallScore, 0.95);
      }
    }
  }

  return [...byCase.values()]
    .sort((left, right) => Number(right.traceability) - Number(left.traceability) || right.recallScore - left.recallScore || left.id - right.id)
    .slice(0, LLM_CANDIDATE_LIMIT);
}

/* ---------------- LLM 证据链精排 ---------------- */

interface AiVerdict {
  case_id: number;
  impacted: boolean;
  score: number;
  reason: string;
  chainComplete: boolean;
  chainText: string | null;
}

interface RankedResult {
  changeIntent: string | null;
  verdicts: AiVerdict[];
}

async function rankCandidatesByAi(changeDigest: string, candidates: CandidateSeed[]): Promise<RankedResult> {
  const caseLines = candidates
    .map((candidate, index) => {
      const context = [
        candidate.pointTitles.length ? `   关联需求点：${candidate.pointTitles.join('、')}` : '',
        `   召回来源：${candidate.traceability ? '需求点追溯链' : '用例语义检索'}`,
      ].filter(Boolean).join('\n');
      return `${index + 1}. [id=${candidate.id}] ${candidate.title}\n${context}\n${clipText(candidate.content, 600)}`;
    })
    .join('\n\n');

  const prompt = `你是资深测试架构师。下面是一次代码推送的变更内容（含精简 diff），以及候选用例（带关联需求点与召回来源）。

【本次代码变更】
${changeDigest}

【候选用例】
${caseLines}

请完成两件事：
1. 用 1~3 句话提炼本次变更的「业务行为变化」（不要写技术实现细节），放入 change_intent；
2. 逐条判断候选用例是否受影响，并给出完整证据链：
   behavior：本次变更的哪个业务行为发生了变化；
   requirement：该行为对应哪个需求/业务能力；
   case_effect：候选用例验证的哪个预期结果会被这个变化影响。
   如果无法同时说清 behavior、requirement、case_effect，impacted 必须为 false，不要用相似度硬凑。
   业务判断依据：变更实际改动的逻辑（看 diff 中的新增/删除行）与用例验证的行为是否相交，而不是文件路径或模块名是否字面相同。

只输出 JSON：{"change_intent":"...","verdicts":[{"case_id":数字,"impacted":true或false,"score":0到1的小数,"reason":"不超过60字的中文理由","chain":{"behavior":"...","requirement":"...","case_effect":"..."}}]}
要求：impacted=false 的条目也要给出简短 reason；score 表示回归紧迫度（1=必须回归，0.5 以下=边缘相关）；不要输出任何其他文字。`;

  const result = await jsonCompletion(prompt, {
    system: '你是专业的测试影响分析助手，只输出合法 JSON。',
    max_tokens: 9000,
    timeoutMs: 180_000,
    temperature: 0.2,
  });

  const rawIntent = result.change_intent;
  const changeIntent = rawIntent == null
    ? null
    : clipReason(Array.isArray(rawIntent) ? rawIntent.map((item) => String(item)).join('；') : String(rawIntent));

  const verdicts = Array.isArray(result.verdicts) ? result.verdicts : [];
  const knownIds = new Set(candidates.map((candidate) => Number(candidate.id)));
  const out: AiVerdict[] = [];
  for (const item of verdicts) {
    const caseId = Number((item as any)?.case_id);
    if (!knownIds.has(caseId)) continue;
    const score = Math.max(0, Math.min(1, Number((item as any)?.score) || 0));
    const chain = (item as any)?.chain;
    const behavior = String(chain?.behavior || '').trim();
    const requirement = String(chain?.requirement || '').trim();
    const caseEffect = String(chain?.case_effect || '').trim();
    const chainComplete = Boolean(behavior && requirement && caseEffect);
    out.push({
      case_id: caseId,
      impacted: Boolean((item as any)?.impacted) && score > 0.05,
      score,
      reason: clipReason(String((item as any)?.reason || 'AI 判定与本次变更相关')),
      chainComplete,
      chainText: chainComplete
        ? `变更「${clipText(behavior, 80)}」→ 需求点「${clipText(requirement, 60)}」→ 用例验证「${clipText(caseEffect, 80)}」`
        : null,
    });
  }
  return { changeIntent, verdicts: out };
}

/* ---------------- 主流程 ---------------- */

export function analyzePush(_database: AsyncDatabase, _pushId: number): never {
  throw new Error('AI 匹配为异步流程，请调用 analyzePushAsync');
}

/** 近期被人工多次拒绝的用例：降为建议，避免同一噪音反复出现在必测里。 */
async function rejectedCaseIds(database: AsyncDatabase, projectId: number): Promise<Set<number>> {
  const ids = await regressionRepo.listFrequentlyRejectedCaseIds(
    projectId,
    REJECT_WINDOW_DAYS,
    REJECT_SUPPRESS_COUNT,
    database,
  );
  return new Set(ids);
}

export async function analyzePushAsync(database: AsyncDatabase, pushId: number): Promise<AnalyzePushResult> {
  const push = await findPushForAnalysis(pushId, database) as any;
  if (!push) throw new Error('推送不存在');
  const projectId = Number(push.project_id);

  const commits = await listPushCommits(pushId, database) as any[];
  const files = await listPushFiles(pushId, database) as any[];

  const projectSetting = await regressionRepo.findProjectRegressionSettingsRow(projectId, database);
  // 基线默认关闭：变更回归以 AI 影响分析为主，核心回归通过独立批次显式执行
  const baselineEnabled = projectSetting ? Boolean(projectSetting.core_baseline_enabled) : false;
  const baselineMax = projectSetting ? Math.max(0, Math.min(200, Number(projectSetting.core_baseline_max) || 0)) : 30;

  const reasonsByCase = new Map<number, RegressionReason[]>();
  const tierByCase = new Map<number, CandidateTier>();
  const addReason = (caseId: number, reason: RegressionReason) => {
    if (!Number.isInteger(caseId) || caseId <= 0) return;
    const list = reasonsByCase.get(caseId) || [];
    if (!list.some((item) => item.type === reason.type && item.reason === reason.reason)) list.push(reason);
    reasonsByCase.set(caseId, list);
  };
  const markTier = (caseId: number, tier: CandidateTier) => {
    if (tier === 'must') tierByCase.set(caseId, 'must');
    else if (!tierByCase.has(caseId)) tierByCase.set(caseId, 'optional');
  };

  let changeIntent: string | null = null;
  if (commits.length || files.length) {
    const query = [
      String(push.title || ''),
      ...commits.slice(0, 10).map((commit) => String(commit.title || '')),
      ...files.slice(0, 40).map((file) => String(file.path || '')),
      ...files.slice(0, 10).map((file) => String(file.diff_excerpt || '').slice(0, 200)),
    ].join('\n').slice(0, 5000);

    const points = await recallRequirementPoints(database, projectId, query);
    // 路径/关键词映射命中的需求点无条件并入：人工先验优先于语义
    for (const mapped of await recallPointsByMappings(database, projectId, files, commits)) {
      if (!points.some((point) => point.id === mapped.id)) points.push(mapped);
    }
    const caseHits = (await searchRag(projectId, query, RAG_CASE_LIMIT, { sourceType: 'case' }))
      .filter((hit) => hit.sourceType === 'case');
    const seeds = await mergeRecallCandidates(database, projectId, points, caseHits);

    if (seeds.length) {
      const ranked = await rankCandidatesByAi(buildChangeDigest(push, commits, files), seeds);
      changeIntent = ranked.changeIntent;
      const seedById = new Map(seeds.map((seed) => [seed.id, seed]));
      const suppressed = await rejectedCaseIds(database, projectId);
      for (const verdict of ranked.verdicts) {
        if (!verdict.impacted) continue;
        const seed = seedById.get(verdict.case_id);
        if (!seed) continue;
        // 没有证据链且没有需求点追溯：不生成候选，避免纯相似度误报
        if (!verdict.chainComplete && !seed.traceability) continue;

        const aiReason = verdict.chainText
          ? verdict.chainText
          : `AI 判定：${verdict.reason}（证据链不完整）`;
        addReason(verdict.case_id, {
          type: 'ai_impact',
          reason: clipReason(aiReason),
          score: Math.max(0.3, verdict.score),
        });
        if (seed.traceability) {
          addReason(verdict.case_id, {
            type: 'requirement_chain',
            reason: clipReason(`关联需求点「${seed.pointTitles.join('、') || '已召回需求点'}」`),
            score: REASON_SCORES.requirement_chain,
          });
        }
        let tier: CandidateTier = verdict.score >= MUST_SCORE && (verdict.chainComplete || seed.traceability) ? 'must' : 'optional';
        if (suppressed.has(verdict.case_id)) {
          tier = 'optional';
          addReason(verdict.case_id, {
            type: 'ai_impact',
            reason: clipReason('该用例近 90 天被人工多次拒绝，已降为建议'),
            score: 0.2,
          });
        }
        markTier(verdict.case_id, tier);
      }
      await updatePushChangeIntent(pushId, changeIntent, database);
    } else {
      // 没有召回候选时也清掉上一次的变更意图，避免详情页展示与本次分析不一致的旧结论
      await updatePushChangeIntent(pushId, null, database);
    }
  }

  if (baselineEnabled && baselineMax > 0 && (commits.length > 0 || files.length > 0)) {
    for (const row of await listBaselineCases(database, projectId, baselineMax)) {
      addReason(row.id, { type: 'core_baseline', reason: clipReason(row.reason), score: REASON_SCORES.core_baseline });
      markTier(row.id, 'optional');
    }
  }

  const validCaseIds = new Set(await regressionRepo.listActiveCaseIds(projectId, [...reasonsByCase.keys()], database));
  for (const caseId of [...reasonsByCase.keys()]) {
    if (!validCaseIds.has(caseId)) {
      reasonsByCase.delete(caseId);
      tierByCase.delete(caseId);
    }
  }

  const existing = await regressionRepo.listCandidatesByPush(pushId, database);
  const existingByCase = new Map<number, any>(existing.map((row) => [Number(row.case_id), row]));
  const now = nowLocal();
  let created = 0;
  const byType: Record<string, number> = {};
  await database.tx(async (tx) => {
    for (const row of existing) {
      if (row.status !== 'pending') continue;
      if (reasonsByCase.has(Number(row.case_id))) continue;
      await regressionRepo.deletePendingCandidate(pushId, Number(row.case_id), tx);
    }
    for (const [caseId, reasons] of reasonsByCase.entries()) {
      const primary = primaryReason(reasons);
      const payload = JSON.stringify(reasons);
      const score = Math.max(...reasons.map((item) => item.score));
      const tier = tierByCase.get(caseId) || 'optional';
      byType[primary.type] = (byType[primary.type] || 0) + 1;
      const current = existingByCase.get(caseId);
      if (current) {
        await regressionRepo.updateCandidateAnalysis({
          candidateId: Number(current.id),
          reasonType: primary.type,
          reasonsJson: payload,
          score,
          tier,
          updatedAt: now,
        }, tx);
      } else {
        await regressionRepo.insertCandidate({
          projectId,
          repositoryId: Number(push.repository_id),
          pushId,
          caseId,
          reasonType: primary.type,
          reasonsJson: payload,
          score,
          tier,
          createdAt: now,
          updatedAt: now,
        }, tx);
        created++;
      }
    }
  });

  const pending = await regressionRepo.countPendingCandidates(pushId, database);
  const must = [...tierByCase.values()].filter((tier) => tier === 'must').length;
  return {
    push_id: pushId,
    candidates: reasonsByCase.size,
    created,
    pending: Number(pending),
    must,
    optional: reasonsByCase.size - must,
    change_intent: changeIntent,
    by_type: byType,
  };
}

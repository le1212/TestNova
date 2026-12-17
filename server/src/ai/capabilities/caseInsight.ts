/** AI 能力：用例测试建议（按用例内容指纹缓存，支持强制重新生成）。 */
import { analyzeCase, buildCaseInsightHash } from '../agent.js';
import { AiError, getAiConfig } from '../client.js';

import { findCaseByIdAsync } from '../../modules/execution/public.js';
import { CapabilityError } from './runner.js';
import type { AiCapabilityDefinition, CapabilityResult, ResolvedCapabilityContext } from './types.js';
import { findCaseInsight, touchCaseInsightUser, upsertCaseInsight } from '../../modules/ai/index.js';

interface CaseInsightResponse {
  insight: {
    summary: string;
    points: string[];
    suggestions: string[];
    risks: string[];
    requirement_basis: Array<{ source_type: string; source_id: number; title: string; excerpt: string }>;
  };
  cached: boolean;
  generated_at: string;
  generated_by: string | null;
  content_hash: string;
}

/** 同一用例同一内容指纹的并发请求合并为一次生成，避免双击/双开重复烧 token。 */
const insightRequests = new Map<string, Promise<CaseInsightResponse>>();

function parseCaseInsight(value: string): CaseInsightResponse['insight'] | null {
  try {
    const parsed = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object') return null;
    const basis = Array.isArray(parsed.requirement_basis) ? parsed.requirement_basis : [];
    return {
      summary: String(parsed.summary || '').trim(),
      points: Array.isArray(parsed.points) ? parsed.points.map(String) : [],
      suggestions: Array.isArray(parsed.suggestions) ? parsed.suggestions.map(String) : [],
      risks: Array.isArray(parsed.risks) ? parsed.risks.map(String) : [],
      requirement_basis: basis
        .filter((item: any) => item && typeof item === 'object')
        .map((item: any) => ({
          source_type: String(item.source_type || ''),
          source_id: Number(item.source_id || 0),
          title: String(item.title || ''),
          excerpt: String(item.excerpt || ''),
        })),
    };
  } catch {
    return null;
  }
}

async function markCaseInsightSeen(insightId: number, userId: number, ctx: ResolvedCapabilityContext): Promise<void> {
  await touchCaseInsightUser(insightId, userId, ctx.database);
}

async function getStoredCaseInsight(ctx: ResolvedCapabilityContext, caseId: number, contentHash: string, userId?: number): Promise<CaseInsightResponse | null> {
  const row = await findCaseInsight(caseId, contentHash, ctx.database);
  if (!row) return null;
  const insight = parseCaseInsight(row.result_json);
  if (!insight) return null;
  if (userId) await markCaseInsightSeen(Number(row.id), userId, ctx);
  return {
    insight,
    cached: true,
    generated_at: row.updated_at,
    generated_by: row.display_name || row.username || null,
    content_hash: row.content_hash,
  };
}

function createInsight(ctx: ResolvedCapabilityContext, caseId: number, contentHash: string): Promise<CaseInsightResponse> {
  const generatedBy = { id: ctx.userKey, name: ctx.userName || null };
  return (async (): Promise<CaseInsightResponse> => {
    const insight = await analyzeCase(caseId);
    // lastInsertRowid 是连接级「最近一次 INSERT」，upsert 走更新路径时指向别的表，必须按业务键回查
    const savedRow = await upsertCaseInsight({
      caseId,
      projectId: ctx.projectId,
      contentHash,
      resultJson: JSON.stringify(insight),
      model: getAiConfig().model,
      createdByUserId: generatedBy.id || null,
    }, ctx.database);
    if (!savedRow) throw new AiError('分析结果落库失败，请重试');
    return {
      insight,
      cached: false,
      generated_at: savedRow.updated_at,
      generated_by: generatedBy.name,
      content_hash: contentHash,
    };
  })();
}

async function runInsight(ctx: ResolvedCapabilityContext): Promise<CapabilityResult> {
  const caseId = Number(ctx.payload.case_id);
  const force = ctx.payload.force === true;
  const fingerprint = await buildCaseInsightHash(caseId);

  if (!force) {
    const stored = await getStoredCaseInsight(ctx, caseId, fingerprint.contentHash, ctx.userKey);
    if (stored) return { data: stored, cached: true };
  }

  const requestKey = `${caseId}:${fingerprint.contentHash}`;
  const hadInFlightRequest = insightRequests.has(requestKey);
  let task = insightRequests.get(requestKey);
  if (!task) {
    task = createInsight(ctx, caseId, fingerprint.contentHash).finally(() => insightRequests.delete(requestKey));
    insightRequests.set(requestKey, task);
  }
  const response = await task;
  const stored = await getStoredCaseInsight(ctx, caseId, fingerprint.contentHash, ctx.userKey);
  const data = stored ? { ...stored, cached: response.cached || hadInFlightRequest } : response;
  return { data, cached: Boolean(data.cached) };
}

export const caseInsightCapability: AiCapabilityDefinition = {
  id: 'case-insight',
  label: '用例测试建议',
  description: '基于用例内容与需求证据生成测试建议、风险点与改进建议，结果按内容指纹缓存。',
  inputSchema: {
    type: 'object',
    properties: {
      case_id: { type: 'integer', description: '用例 ID' },
      force: { type: 'boolean', description: '是否强制重新生成' },
    },
    required: ['case_id'],
  },
  resolveProjectId: async (input, database) => {
    const row = await findCaseByIdAsync(Number(input.case_id), database) as { project_id?: number } | undefined;
    if (!row) throw new CapabilityError(404, 'case_not_found', '用例不存在');
    return Number(row.project_id) || null;
  },
  read: async (ctx) => {
    const caseId = Number(ctx.payload.case_id);
    const fingerprint = await buildCaseInsightHash(caseId);
    const stored = await getStoredCaseInsight(ctx, caseId, fingerprint.contentHash, ctx.userKey);
    return { data: stored ? { ...stored, exists: true } : { exists: false }, cached: Boolean(stored) };
  },
  run: runInsight,
  timeoutMs: 120_000,
  auditAction: 'ai_case_insight',
};

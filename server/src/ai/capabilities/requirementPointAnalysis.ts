/** AI 能力：需求点深度分析（理解/验收/风险/场景/覆盖建议，按需求点缓存）。 */
import { AiError, jsonCompletion } from '../client.js';
import { formatRagContext, searchKnowledge } from '../knowledge.js';
import { scheduleRequirementPointAnalysisIndex, syncRequirementPointAnalysisKnowledge } from '../rag.js';
import {
  analysisLocks,
  analysisSourceHash,
  completedAnalysis,
  normalizeRequirementAnalysis,
  findPointOwnerAsync,
} from '../../modules/requirements/index.js';
import { findRequirementRowAsync } from '../../modules/requirements/public.js';

import { CapabilityError } from './runner.js';
import type { AiCapabilityDefinition, CapabilityResult, ResolvedCapabilityContext } from './types.js';
import { completeRequirementPointAnalysis, failRequirementPointAnalysis, findRequirementPointAnalysis, startRequirementPointAnalysis } from '../../modules/ai/index.js';

async function loadPoint(ctx: ResolvedCapabilityContext) {
  const requirementId = Number(ctx.payload.requirement_id);
  const pointId = Number(ctx.payload.point_id);
  const doc = await findRequirementRowAsync(requirementId, ctx.database);
  const owner = await findPointOwnerAsync(pointId, ctx.database);
  const point = owner && Number(owner.requirement_id) === requirementId ? owner : undefined;
  return { doc, point };
}

async function readAnalysis(ctx: ResolvedCapabilityContext): Promise<CapabilityResult> {
  const { point } = await loadPoint(ctx);
  if (!point) throw new CapabilityError(404, 'point_not_found', '需求点不存在');
  const existing = await findRequirementPointAnalysis(point.id, ctx.database);
  if (existing && existing.status === 'completed' && existing.schema_version >= 3) {
    return { data: { exists: true, analysis: completedAnalysis(existing) }, cached: true };
  }
  return { data: { exists: false } };
}

async function runAnalysis(ctx: ResolvedCapabilityContext): Promise<CapabilityResult> {
  const { doc, point } = await loadPoint(ctx);
  if (!doc || !point) throw new CapabilityError(404, 'point_not_found', '需求点不存在');
  if (analysisLocks.has(Number(point.id))) {
    throw new CapabilityError(409, 'analyzing', '该需求点正在分析，请稍候刷新结果');
  }
  const query = [doc.name, point.title, point.description, point.category].filter(Boolean).join('\n');
  const hits = (await searchKnowledge(Number(doc.project_id), query, 4, {
    sourceType: 'requirement_point',
    sourceId: Number(point.id),
  }).catch(() => [])).slice(0, 4);
  const sourceHash = analysisSourceHash(point);
  const existing = await findRequirementPointAnalysis(point.id, ctx.database);
  if (ctx.payload.force !== true && existing && existing.status === 'completed' && existing.schema_version >= 3) {
    return { data: { cached: true, analysis: completedAnalysis(existing) }, cached: true };
  }

  try {
    analysisLocks.add(Number(point.id));
    const code = `RPA-${String(doc.project_id).padStart(4, '0')}-${String(point.id).padStart(6, '0')}`;
    await startRequirementPointAnalysis({
      projectId: Number(doc.project_id),
      requirementId: Number(doc.id),
      pointId: Number(point.id),
      code,
      sourceHash,
    }, ctx.database);

    const prompt = [
      `【所属需求文档】${doc.name || ''}${doc.version ? `（${doc.version}）` : ''}`,
      `【需求点】${point.title}`,
      point.description ? `【需求点描述】${point.description}` : '',
      `【优先级】${point.priority || 'P2'}  【分类】${point.category || 'N/A'}  【状态】${point.status || 'open'}`,
      hits.length
        ? `【需求原文依据（项目知识库检索命中）】\n${formatRagContext(hits)}`
        : '【需求原文依据】知识库未检索到该需求点的原文片段，请基于需求点自身信息分析并在风险中说明。',
      '输出中文 JSON 对象，格式: {"understanding": ["需求理解，最多3条"], "acceptance_criteria": ["验收关注点，最多3条"], "risks": ["风险与歧义，最多3条"], "test_scenarios": ["建议测试场景，最多5条"], "coverage_suggestions": ["已有用例覆盖建议，最多2条"]}。',
      '要求：每条一句话且不超过40字，按重要性降序，宁少勿滥；只依据给定的需求点与需求原文，不要编造；没有内容的分区输出空数组。',
    ].filter(Boolean).join('\n\n');
    const result = await jsonCompletion(prompt, {
      system: '你是资深需求分析师。只分析给定的单个需求点，不得引入其他需求点；只输出合法 JSON。',
      max_tokens: 1500,
      signal: ctx.signal,
    });
    const content = normalizeRequirementAnalysis(result, Number(point.id), hits);
    const hasContent = content.understanding.length + content.acceptance_criteria.length + content.risks.length
      + content.test_scenarios.length + content.coverage_suggestions.length > 0;
    if (!hasContent) throw new AiError('AI 未返回有效分析内容，请重试');
    const saved = await completeRequirementPointAnalysis({
      pointId: Number(point.id),
      sourceHash,
      contentJson: JSON.stringify(content),
      createdByUserId: ctx.userKey || null,
    }, ctx.database);
    await syncRequirementPointAnalysisKnowledge(Number(doc.project_id), Number(point.id));
    scheduleRequirementPointAnalysisIndex(Number(doc.project_id));
    return {
      data: {
        cached: false,
        analysis: {
          ...content,
          code,
          type: 'requirement_point_analysis',
          category: 'ai_requirement_point',
          schema_version: 3,
          status: 'completed',
          updated_at: saved?.updated_at,
        },
      },
    };
  } catch (error) {
    await failRequirementPointAnalysis(
      Number(point.id),
      String(error instanceof Error ? error.message : error),
      ctx.database,
    );
    throw error;
  } finally {
    analysisLocks.delete(Number(point.id));
  }
}

export const requirementPointAnalysisCapability: AiCapabilityDefinition = {
  id: 'requirement-point-analysis',
  label: '需求点 AI 深度分析',
  description: '分析单个需求点的理解、验收关注点、风险、测试场景与覆盖建议，按需求点缓存。',
  inputSchema: {
    type: 'object',
    properties: {
      requirement_id: { type: 'integer', description: '需求文档 ID' },
      point_id: { type: 'integer', description: '需求点 ID' },
      force: { type: 'boolean', description: '忽略缓存重新分析' },
    },
    required: ['requirement_id', 'point_id'],
  },
  resolveProjectId: async (input, database) => {
    const row = await findPointOwnerAsync(Number(input.point_id), database);
    if (!row || Number(row.requirement_id) !== Number(input.requirement_id)) {
      throw new CapabilityError(404, 'point_not_found', '需求点不存在');
    }
    return Number(row.project_id) || null;
  },
  read: readAnalysis,
  run: runAnalysis,
  timeoutMs: 120_000,
  auditAction: 'ai_requirement_point_analysis',
};

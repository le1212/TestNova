/** AI 能力：测试点评审（覆盖完整性 + 质量建议，结论按需求落库）。 */
import { jsonCompletion } from '../client.js';
import { skillContext } from '../skills.js';
import { testPointDesignPromptText } from '../testPointDesign.js';
import { findRequirementRowAsync, listRequirementPointsForScopeAsync, testPointReviewSourceHash } from '../../modules/requirements/index.js';
import { now } from '../../db.js';

import { CapabilityError } from './runner.js';
import type { AiCapabilityDefinition, CapabilityResult, ResolvedCapabilityContext } from './types.js';
import { upsertTestPointReview } from '../../modules/ai/index.js';

function toArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => String(item).trim()).filter(Boolean).slice(0, 10) : [];
}

async function runReview(ctx: ResolvedCapabilityContext): Promise<CapabilityResult> {
  const requirementId = Number(ctx.payload.requirement_id);
  const points = ctx.payload.points;
  if (!Array.isArray(points) || !points.length) {
    throw new CapabilityError(400, 'points_required', '缺少待评审的测试点');
  }
  const doc = await findRequirementRowAsync(requirementId, ctx.database);
  if (!doc) throw new CapabilityError(404, 'requirement_not_found', '需求文档不存在');
  const requirementPoints = await listRequirementPointsForScopeAsync(requirementId, ctx.database);
  const reqCtx = `【需求文档】${doc.name}\n` + requirementPoints
    .map((point) => `- [${point.priority}] ${point.title}\n  ${point.description || ''}`)
    .join('\n');

  const listText = points
    .map((point: any, index: number) => `${index + 1}. ${testPointDesignPromptText({
      title: String(point.title || point.point || ''),
      category: String(point.category || '功能'),
      priority: point.priority ? String(point.priority) : undefined,
      technique: point.technique ? String(point.technique) : undefined,
      precondition: point.precondition ? String(point.precondition) : undefined,
      method: point.method ? String(point.method) : undefined,
      test_data: point.test_data ? String(point.test_data) : undefined,
      expected: point.expected ? String(point.expected) : undefined,
      source_excerpt: point.source_excerpt ? String(point.source_excerpt) : undefined,
    })}`)
    .join('\n\n');
  // 评审同样没有 read_skill_file 的机会，覆盖基线由服务端代读注入，评审口径与提取侧一致
  const skillText = await skillContext(ctx.projectId, `${reqCtx}\n${listText}`, [], { inlineFiles: true });
  const system =
    (skillText ? `${skillText}\n\n` : '') +
    '你是资深测试评审专家。严格按需求描述与注入的测试设计规范（若有）对照评审测试点清单，评估覆盖的完整性与质量。' +
    '输出 JSON 对象，格式: {"coverage_rate": "高|中|低", ' +
    '"strengths": ["做得好的方面，1-3条"], ' +
    '"gaps": ["遗漏或覆盖不足的具体测试点/场景"], ' +
    '"suggestions": ["改进建议，可落地"]}。' +
    '逐项检查：输入规则的等价类/边界值，条件组合的决策表或因果图，状态变化的合法与非法迁移，正常/异常/备选场景，错误推测，以及 UI 的元素、校验、交互状态、响应式、兼容和可用性。' +
    '非功能维度同样按“有据必提、无据禁出”双闸：只有需求有依据时才判定该方法缺失；每个 gap 必须给出对象、条件/数据和预期结果，不要空泛地列出“补充异常/兼容/性能”。';
  const result = await jsonCompletion(`${reqCtx}\n\n【待评审测试点】\n${listText}`, {
    system,
    max_tokens: 3000,
    signal: ctx.signal,
  });
  const review = {
    coverage_rate: String(result?.coverage_rate || '中'),
    strengths: toArray(result?.strengths),
    gaps: toArray(result?.gaps),
    suggestions: toArray(result?.suggestions),
  };
  // 评审结论落库：需求文档/需求点/测试点任一变化后判定为过期（stale 由 GET 接口实时计算）
  const sourceHash = await testPointReviewSourceHash(
    requirementId,
    points.map((point: any) => ({
      title: String(point.title || ''),
      category: String(point.category || ''),
      detail: String(point.detail || ''),
      requirement_point_id: point.requirement_point_id ?? null,
      priority: point.priority ? String(point.priority) : undefined,
      technique: point.technique ? String(point.technique) : undefined,
      precondition: point.precondition ? String(point.precondition) : undefined,
      method: point.method ? String(point.method) : undefined,
      test_data: point.test_data ? String(point.test_data) : undefined,
      expected: point.expected ? String(point.expected) : undefined,
      source_excerpt: point.source_excerpt ? String(point.source_excerpt) : undefined,
      source_ref: point.source_ref ? String(point.source_ref) : undefined,
    }))
  );
  await upsertTestPointReview({
    requirementId,
    contentJson: JSON.stringify(review),
    sourceHash,
    createdByUserId: ctx.userKey || null,
    updatedAt: now(),
  }, ctx.database);
  return { data: { review, saved: true } };
}

export const testPointReviewCapability: AiCapabilityDefinition = {
  id: 'test-point-review',
  label: '测试点 AI 评审',
  description: '对照需求与测试设计规范评审测试点覆盖完整性与质量，结论按需求保存。',
  inputSchema: {
    type: 'object',
    properties: {
      requirement_id: { type: 'integer', description: '需求文档 ID' },
      points: { type: 'array', items: { type: 'object' }, description: '待评审测试点列表' },
    },
    required: ['requirement_id', 'points'],
  },
  resolveProjectId: async (input, database) => {
    const row = await findRequirementRowAsync(Number(input.requirement_id), database);
    if (!row) throw new CapabilityError(404, 'requirement_not_found', '需求文档不存在');
    return Number(row.project_id) || null;
  },
  run: runReview,
  timeoutMs: 300_000,
  auditAction: 'ai_review_test_points',
};

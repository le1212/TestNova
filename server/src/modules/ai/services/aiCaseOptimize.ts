/** 用例 AI 智能补全与核验：检索证据 → 模型调用 → 结果归一与缓存。 */
import { createHash } from 'node:crypto';
import { jsonCompletion, AiError, getAiConfig } from '../../../ai/client.js';
import { searchKnowledge } from '../../../ai/knowledge.js';
import { logAudit } from '../../platform/public.js';
import { splitSteps } from '../../cases/index.js';
import { buildModuleCatalog } from './aiModuleCatalog.js';
import { findProjectById } from '../../projects/index.js';
import { findCaseAiOptimizationResult, upsertCaseAiOptimization } from '../repositories/aiOptimizations.js';

function hashJson(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

async function findRequirementContext(projectId: number, source: any) {
  const query = [source.title, source.precondition, source.steps, source.expected, source.type].filter(Boolean).join('\n');
  const pointId = Number(source.requirement_point_id);
  const scoped = Number.isInteger(pointId) && pointId > 0
    ? await searchKnowledge(projectId, query || `requirement point ${pointId}`, 8, { sourceType: 'requirement_point', sourceId: pointId })
    : await searchKnowledge(projectId, query, 12, { sourceType: 'requirement_point' });
  const hits = scoped.length ? scoped : await searchKnowledge(projectId, query, 12, { sourceType: 'requirement' });
  return hits.slice(0, 8).map((hit) => ({
    source_type: hit.source_type,
    source_id: hit.source_id,
    title: hit.title,
    excerpt: hit.content.slice(0, 1200),
    score: hit.score,
    match: hit.match,
  }));
}

export interface CaseOptimizeResult {
  status: number;
  body: Record<string, unknown>;
}

export async function optimizeCase(
  projectId: number,
  input: any,
  userId: number | null,
  actorName: string,
): Promise<CaseOptimizeResult> {
  if (!Number.isInteger(projectId) || projectId <= 0) {
    return { status: 400, body: { error: '\u7f3a\u5c11\u6709\u6548\u7684\u9879\u76ee\u53c2\u6570' } };
  }
  const project = await findProjectById(projectId);
  if (!project) {
    return { status: 404, body: { error: '\u9879\u76ee\u4e0d\u5b58\u5728' } };
  }
  const source = {
    title: String(input.title || '').trim(),
    precondition: String(input.precondition || '').trim(),
    steps: Array.isArray(input.steps) ? input.steps.map(String).join('\n') : String(input.steps || '').trim(),
    expected: String(input.expected || '').trim(),
    type: String(input.type || '').trim(),
    priority: String(input.priority || '').trim(),
    module: String(input.module || '').trim(),
    test_data: String(input.test_data || '').trim(),
    remark: String(input.remark || '').trim(),
    requirement_point_id: input.requirement_point_id ? Number(input.requirement_point_id) : null,
  };
  if (!source.title && !source.precondition && !source.steps && !source.expected) {
    return { status: 400, body: { error: '\u8bf7\u5148\u586b\u5199\u6807\u9898\u3001\u6b65\u9aa4\u3001\u524d\u7f6e\u6761\u4ef6\u6216\u9884\u671f\u7ed3\u679c' } };
  }
  const modules = await buildModuleCatalog(projectId);
  const requirements = await findRequirementContext(projectId, source);
  const inputHash = hashJson(source);
  const sourceHash = hashJson(requirements.map(({ source_type, source_id, excerpt }) => ({ source_type, source_id, excerpt })));
  const requestKey = hashJson({ projectId, caseId: input.case_id ? Number(input.case_id) : null, inputHash, sourceHash });
  const cached = await findCaseAiOptimizationResult(requestKey);
  if (cached) {
    return { status: 200, body: { suggestion: JSON.parse(cached.result_json), modules, cached: true, evidence_hash: sourceHash } };
  }
  const promptWithContext = `You are a senior QA engineer operating under strict evidence rules. Return JSON only. Testing must be rigorous, objective, reproducible, and traceable. Use only CURRENT INPUT and RETRIEVED EVIDENCE. Never invent business rules, limits, priority, tags, module, or requirement links. If evidence is insufficient, preserve the input or return null and explain the missing evidence. A requirement link is valid only when its supplied source_id is directly supported by evidence. Tags must contain at most 3 concise labels.\nCURRENT INPUT:\n${JSON.stringify(source)}\nMODULES (choose only supplied ids):\n${JSON.stringify(modules)}\nRETRIEVED EVIDENCE:\n${JSON.stringify(requirements)}\nReturn {title,priority,priority_reason,type,tags,module_id,module_path,requirement_point_id,requirement_match_reason,requirement_evidence,precondition,steps,expected,suggestions}. priority must be P0/P1/P2/P3; tags must be an array of 0-3 labels; requirement_point_id must be one of retrieved source_id values where source_type is requirement_point, otherwise null; requirement_evidence must contain only {source_type,source_id,title,excerpt}.`;
  try {
    const result = await jsonCompletion(promptWithContext, {
      system: '你是严谨、客观、可追溯的测试工程师。只能依据检索证据和用户输入输出合法 JSON，不得臆造事实；证据不足时必须保留原值或明确说明。',
      max_tokens: 1400,
    });
    const allowedPriorities = new Set(['P0', 'P1', 'P2', 'P3']);
    const moduleId = Number(result?.module_id);
    const requirementPointId = Number(result?.requirement_point_id);
    const normalized = {
      title: String(result?.title || '').trim(),
      priority: allowedPriorities.has(String(result?.priority)) ? String(result.priority) : undefined,
      priority_reason: String(result?.priority_reason || '').trim() || undefined,
      type: String(result?.type || '').trim() || undefined,
      module_id: Number.isInteger(moduleId) && modules.some((item) => item.id === moduleId) ? moduleId : null,
      module_path: String(result?.module_path || '').trim() || undefined,
      precondition: String(result?.precondition || '').trim() || undefined,
      steps: Array.isArray(result?.steps) ? splitSteps(result.steps) : undefined,
      expected: String(result?.expected || '').trim() || undefined,
      tags: Array.isArray(result?.tags) ? [...new Set(result.tags.map(String).map((item: string) => item.trim()).filter(Boolean))].slice(0, 3) : [],
      requirement_point_id: Number.isInteger(requirementPointId) && requirements.some((item) => item.source_type === 'requirement_point' && item.source_id === requirementPointId) ? requirementPointId : null,
      requirement_match_reason: String(result?.requirement_match_reason || '').trim() || undefined,
      requirement_evidence: Array.isArray(result?.requirement_evidence)
        ? result.requirement_evidence.map((item: any) => requirements.find((hit) => hit.source_type === String(item?.source_type || '') && hit.source_id === Number(item?.source_id))).filter(Boolean).slice(0, 6)
        : requirements.filter((hit) => hit.source_type === 'requirement_point' && hit.source_id === requirementPointId).slice(0, 3),
      suggestions: Array.isArray(result?.suggestions) ? result.suggestions.map(String).map((item: string) => item.trim()).filter(Boolean).slice(0, 8) : [],
    };
    await upsertCaseAiOptimization({
      requestKey,
      projectId,
      caseId: input.case_id ? Number(input.case_id) : null,
      inputHash,
      sourceHash,
      resultJson: JSON.stringify(normalized),
      model: getAiConfig().model,
      createdByUserId: userId,
    });
    logAudit(actorName, 'ai_optimize_case', `project:${projectId}`, '生成用例智能补全建议');
    return { status: 200, body: { suggestion: normalized, modules, cached: false, evidence_hash: sourceHash } };
  } catch (e: any) {
    if (e instanceof AiError) return { status: 502, body: { error: e.message } };
    return { status: 500, body: { error: `AI 调用失败: ${e.message}` } };
  }
}

export async function verifyCaseOptimization(
  projectId: number,
  claim: string,
  pointId: number,
  actorName: string,
): Promise<CaseOptimizeResult> {
  if (!projectId || !claim) {
    return { status: 400, body: { error: '缺少项目或待核验的说明' } };
  }
  const evidence = await searchKnowledge(projectId, claim, 6, Number.isInteger(pointId) && pointId > 0
    ? { sourceType: 'requirement_point', sourceId: pointId }
    : {});
  if (!evidence.length) {
    return { status: 200, body: { decision: 'uncertain', reason: '知识库中没有足以核验该说法的需求依据，未修改用例数据。', evidence: [] } };
  }
  try {
    const result = await jsonCompletion(`Verify the user's correction against retrieved evidence. Return JSON only. Do not infer facts beyond evidence. USER CLAIM:\n${claim}\nRETRIEVED EVIDENCE:\n${JSON.stringify(evidence.map((hit) => ({ source_type: hit.source_type, source_id: hit.source_id, title: hit.title, excerpt: hit.content.slice(0, 1200), score: hit.score })))}\nReturn {decision,reason,evidence,updated_fields}. decision must be accept, reject, or uncertain. updated_fields must be empty unless decision is accept.`, {
      system: '你是严谨、客观、可追溯的测试核验员。用户说法必须由检索证据支持才可接受；证据相反时必须明确反驳并引用理由；证据不足时返回 uncertain。只输出合法 JSON。',
      max_tokens: 900,
    });
    const decision = typeof result.decision === 'string' && ['accept', 'reject', 'uncertain'].includes(result.decision) ? result.decision : 'uncertain';
    const verified = evidence.slice(0, 4).map((hit) => ({ source_type: hit.source_type, source_id: hit.source_id, title: hit.title, excerpt: hit.content.slice(0, 500), score: hit.score }));
    logAudit(actorName, 'ai_verify_case_optimization', `project:${projectId}`, `核验用户对 AI 建议的反驳：${decision}`);
    const reason = typeof result.reason === 'string' ? result.reason.trim() : '';
    const updatedFields = result.updated_fields && typeof result.updated_fields === 'object' && !Array.isArray(result.updated_fields) ? result.updated_fields : {};
    return { status: 200, body: { decision, reason: reason || '未获得足够明确的核验结论。', evidence: verified, updated_fields: decision === 'accept' ? updatedFields : {} } };
  } catch (e: any) {
    if (e instanceof AiError) return { status: 502, body: { error: e.message } };
    return { status: 500, body: { error: `AI 核验失败: ${e.message}` } };
  }
}

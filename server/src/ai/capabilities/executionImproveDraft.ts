/** AI 能力：按执行记录证据起草用例改进稿（区分用例写法问题与产品缺陷）。 */
import { getAiConfig, jsonCompletion } from '../client.js';
import {
  buildExecutionImprovePrompt,
  collectExecutionEvidence,
  EXECUTION_EVIDENCE_SOURCE,
  ExecutionEvidenceError,
  parseExecutionImproveOutput,
} from '../../services/caseExecutionEvidence.js';
import { hasPermissionAsync } from '../../rbac.js';
import { asyncDb } from '../../db.js';
import { insertCaseAiSuggestion, findCaseByIdAsync } from '../../modules/execution/public.js';
import { CapabilityError } from './runner.js';
import type { AiCapabilityDefinition, CapabilityResult, ResolvedCapabilityContext } from './types.js';

const MAX_OUTPUT_TOKENS = 1800;

function evidenceStatus(error: ExecutionEvidenceError, fallback: number): number {
  if (error.code === 'record_not_found') return 404;
  if (error.code === 'too_long') return 409;
  return fallback;
}

async function runExecutionImproveDraft(ctx: ResolvedCapabilityContext): Promise<CapabilityResult> {
  const caseId = Number(ctx.payload.case_id);
  const recordId = Number(ctx.payload.record_id);
  let evidence;
  try {
    evidence = await collectExecutionEvidence(asyncDb, caseId, recordId);
  } catch (error: unknown) {
    if (error instanceof ExecutionEvidenceError) {
      throw new CapabilityError(evidenceStatus(error, 409), error.code, error.message);
    }
    throw error;
  }

  let prompt: string;
  try {
    prompt = buildExecutionImprovePrompt(evidence);
  } catch (error: unknown) {
    if (error instanceof ExecutionEvidenceError) {
      throw new CapabilityError(evidenceStatus(error, 409), error.code, error.message);
    }
    throw error;
  }

  const config = getAiConfig();
  let output: Record<string, unknown>;
  try {
    output = await jsonCompletion(prompt, {
      system: '你是资深测试工程师。严格区分「用例描述不精确」与「产品缺陷」：只有前者才允许改写用例，输出合法 JSON。',
      max_tokens: MAX_OUTPUT_TOKENS,
      expectedKeys: ['triage', 'findings'],
      signal: ctx.signal,
    }) as Record<string, unknown>;
  } catch (error: unknown) {
    console.error(`[case-execution-improve] 用例 ${caseId} 记录 ${recordId} 调用模型失败：`, error);
    throw new CapabilityError(502, 'ai_failed', 'AI 改进稿生成失败，请稍后重试');
  }

  const result = parseExecutionImproveOutput(
    output,
    evidence.records.map((item) => item.record_id),
    new Map(evidence.records.map((item) => [item.record_id, item.note])),
  );
  if (!result) throw new CapabilityError(502, 'empty_draft', 'AI 返回的内容与执行证据不匹配，请重试');

  // 只有可落地的改写才落草稿；疑似缺陷/证据不足只返回分类与理由，避免产生不可应用的草稿
  let suggestionId: number | null = null;
  let createdAt: string | null = null;
  if (result.triage === 'use_case_fix' && result.draft) {
    const evidenceJson = {
      selected_record_id: recordId,
      record_ids: evidence.records.map((item) => item.record_id),
      stale: evidence.stale,
      snapshot_matches_current: evidence.records.map((item) => ({
        record_id: item.record_id,
        matches: item.snapshot_matches_current,
      })),
      triage: result.triage,
      findings: result.findings,
      rationale: result.rationale,
      warnings: evidence.warnings,
    };
    const saved = await insertCaseAiSuggestion({
      caseId,
      projectId: ctx.projectId,
      inputSnapshot: JSON.stringify({ case: evidence.current, evidence: evidence.records, warnings: evidence.warnings }),
      outputJson: JSON.stringify(result.draft),
      model: config.model,
      createdByUserId: ctx.userKey || null,
      source: EXECUTION_EVIDENCE_SOURCE,
      evidenceJson: JSON.stringify(evidenceJson),
    }, ctx.database);
    suggestionId = saved.id;
    createdAt = saved.created_at;
  }

  return {
    data: {
      id: suggestionId,
      source: EXECUTION_EVIDENCE_SOURCE,
      decision_run_id: null,
      triage: result.triage,
      findings: result.findings,
      draft: result.draft ?? { precondition: '', steps: [], expected: '', notes: [] },
      dropped: result.dropped,
      placeholders: result.placeholders,
      rationale: result.rationale,
      evidence: evidence.records,
      warnings: evidence.warnings,
      model: config.model,
      created_at: createdAt,
    },
  };
}

export const executionImproveDraftCapability: AiCapabilityDefinition = {
  id: 'execution-improve-draft',
  label: '执行证据 AI 改进稿',
  description: '按执行记录证据判断用例写法问题或产品缺陷，只对前者起草字段级改写。',
  inputSchema: {
    type: 'object',
    properties: {
      case_id: { type: 'integer', description: '用例 ID' },
      record_id: { type: 'integer', description: '执行记录 ID' },
    },
    required: ['case_id', 'record_id'],
  },
  resolveProjectId: async (input, database) => {
    const row = await findCaseByIdAsync(Number(input.case_id), database) as { project_id?: number } | undefined;
    if (!row) throw new CapabilityError(404, 'case_not_found', '用例不存在');
    return Number(row.project_id) || null;
  },
  authorize: async (ctx) => {
    if (!await hasPermissionAsync(ctx.userKey, 'case.read', ctx.projectId, ctx.database)) {
      throw new CapabilityError(403, 'permission_denied', '缺少权限：case.read');
    }
  },
  run: runExecutionImproveDraft,
  timeoutMs: 120_000,
  auditAction: 'ai_case_execution_improve_draft',
};

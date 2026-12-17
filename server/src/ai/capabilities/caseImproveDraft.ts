/** AI 能力：按可执行性检查结论起草用例改进稿（只生成草稿，不直接写库）。 */
import { getAiConfig, jsonCompletion } from '../client.js';
import { CASE_EXECUTABILITY_SCENARIO, caseStepsText, isImprovableFinding } from '../decisionScenarios.js';
import { latestDecisionRun } from '../../modules/decisions/index.js';

import { findCaseByIdAsync } from '../../modules/execution/public.js';
import { hasPermissionAsync } from '../../rbac.js';
import { CapabilityError } from './runner.js';
import type { AiCapabilityDefinition, CapabilityResult, ResolvedCapabilityContext } from './types.js';
import { buildImprovePrompt, draftFromModel, insertCaseAiSuggestionWithDecisionRun, isRegisteredFindingCode } from '../../modules/ai/index.js';

const MAX_IMPROVE_INPUT_CHARS = 12_000;

interface CheckFinding {
  code: string;
  level: string;
  message: string;
  probability?: number | null;
  confidence?: number | null;
  original_level?: string | null;
}

async function runImproveDraft(ctx: ResolvedCapabilityContext): Promise<CapabilityResult> {
  const caseId = Number(ctx.payload.case_id);
  const row = await findCaseByIdAsync(caseId, ctx.database) as any;
  if (!row) throw new CapabilityError(404, 'case_not_found', '用例不存在');
  const run = await latestDecisionRun('case', caseId, CASE_EXECUTABILITY_SCENARIO.id);
  if (!run) throw new CapabilityError(409, 'check_required', '请先运行可执行性检查，再按建议生成改进稿');
  const findings = (Array.isArray(run.output.findings) ? run.output.findings : []) as CheckFinding[];
  const requestedCodes = Array.isArray(ctx.payload.codes)
    ? (ctx.payload.codes as unknown[]).map((code) => String(code))
    : null;
  const actionable = findings.filter((finding) => isImprovableFinding(finding) && (!requestedCodes || requestedCodes.includes(finding.code)));
  if (!actionable.length) {
    throw new CapabilityError(
      409,
      'no_actionable_findings',
      requestedCodes ? '所选检查结论不存在或无需改进，请重新检查后再试' : '最近一次检查未发现需要改进的问题，无需生成改进稿',
    );
  }
  const unregistered = actionable.filter((finding) => !isRegisteredFindingCode(finding.code));
  if (unregistered.length) {
    console.warn(`[case-improve] 用例 ${caseId} 的检查结论类型未登记，拒绝起草：${unregistered.map((finding) => finding.code).join(', ')}`);
    throw new CapabilityError(409, 'finding_unsupported', '该检查结论类型暂不支持起草改进稿，请重新检查后再试');
  }

  const current = {
    title: row.title,
    precondition: row.precondition || '',
    steps: caseStepsText(row.steps),
    expected: row.expected || '',
  };
  // 改进稿不做静默截断（截断会导致模型基于残缺内容改写、写回时丢内容），超长时明确回绝
  const inputChars = current.title.length + current.precondition.length + current.steps.length + current.expected.length;
  if (inputChars > MAX_IMPROVE_INPUT_CHARS) {
    throw new CapabilityError(409, 'case_too_long', `该用例内容过长（${inputChars} 字），请先精简前置条件或预期结果后再生成改进稿`);
  }

  const config = getAiConfig();
  const output = await jsonCompletion(buildImprovePrompt({ current, findings: actionable }), {
    system: '你是资深测试工程师，按检查结论改进用例：改动克制、有据可依，输出合法 JSON。',
    max_tokens: 1200,
    signal: ctx.signal,
  });
  const result = draftFromModel(output as Record<string, unknown>, actionable);
  if (!result) {
    // 只记录返回结构，不落模型原文：其中可能包含用户用例正文
    const shape = output && typeof output === 'object' ? Object.keys(output as Record<string, unknown>).join(',') : typeof output;
    console.error(`[case-improve] 用例 ${caseId} 的 AI 输出无可用字段（可能格式不符或字段全在结论范围外）；返回键：${shape}`);
    throw new CapabilityError(502, 'empty_draft', 'AI 返回的内容与本次结论不匹配，请重试');
  }
  if (result.dropped.length) {
    console.warn(`[case-improve] 用例 ${caseId} 的 AI 输出越界字段已按结论范围忽略：${result.dropped.join(', ')}`);
  }
  const saved = await insertCaseAiSuggestionWithDecisionRun({
    caseId,
    projectId: ctx.projectId,
    decisionRunId: run.id,
    inputSnapshot: JSON.stringify({ case: current, findings: actionable, dropped: result.dropped, placeholders: result.placeholders }),
    outputJson: JSON.stringify(result.draft),
    model: config.model,
    createdByUserId: ctx.userKey || null,
  }, ctx.database);
  return {
    data: {
      id: saved.id,
      decision_run_id: run.id,
      draft: result.draft,
      dropped: result.dropped,
      placeholders: result.placeholders,
      model: config.model,
      created_at: saved.created_at,
    },
  };
}

export const caseImproveDraftCapability: AiCapabilityDefinition = {
  id: 'case-improve-draft',
  label: '用例 AI 改进稿',
  description: '按可执行性检查结论起草前置条件/步骤/预期的改进稿，只生成草稿，需人工确认后写回。',
  inputSchema: {
    type: 'object',
    properties: {
      case_id: { type: 'integer', description: '用例 ID' },
      codes: { type: 'array', items: { type: 'string' }, description: '指定的检查结论代码（可选）' },
    },
    required: ['case_id'],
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
  run: runImproveDraft,
  timeoutMs: 120_000,
  auditAction: 'ai_case_improve_draft',
};

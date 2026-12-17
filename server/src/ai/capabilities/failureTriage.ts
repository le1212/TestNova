/** AI 能力：失败用例分流（逐条独立判定，部分失败不影响其余结果）。 */
import { hasPermissionAsync } from '../../rbac.js';
import { decide, getDecisionConfig } from '../decisionEngine.js';
import {
  FAILURE_TRIAGE_SCENARIO,
  buildFailureTriageState,
  failureTriageQuestions,
  interpretFailureTriage,
} from '../decisionScenarios.js';
import { recordDecisionRun } from '../../modules/decisions/index.js';

import { findRoundWithProject } from '../../modules/execution/public.js';
import { mapWithConcurrency } from '../concurrency.js';
import { CapabilityError } from './runner.js';
import type { AiCapabilityDefinition, CapabilityResult, ResolvedCapabilityContext } from './types.js';
import { listFailedExecutionRecordsForTriage } from '../../modules/ai/index.js';

/** 单轮分流上限：防止大轮次一次性发起过多外部调用；超出部分显式标注截断。 */
const TRIAGE_MAX_CASES = 50;
const TRIAGE_CONCURRENCY = 3;

/** cases.steps 兼容 JSON 数组与纯文本两种存法。 */
function parseSteps(value: unknown): unknown {
  if (typeof value !== 'string') return value ?? '';
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : value;
  } catch {
    return value;
  }
}

async function runTriage(ctx: ResolvedCapabilityContext): Promise<CapabilityResult> {
  const roundId = Number(ctx.payload.round_id);
  const cfg = getDecisionConfig();
  if (!cfg.enabled) {
    throw new CapabilityError(409, 'ai_not_configured', 'AI 评审未配置：请管理员在「系统设置 → AI 配置」中填写对话模型的服务地址与访问密钥');
  }
  const records = await listFailedExecutionRecordsForTriage(roundId, ctx.database);
  if (!records.length) throw new CapabilityError(400, 'no_failed_cases', '该轮次没有失败用例可分流');

  const truncated = records.length > TRIAGE_MAX_CASES;
  const scoped = records.slice(0, TRIAGE_MAX_CASES);
  const outcomes = await mapWithConcurrency(scoped, cfg.max_concurrency || TRIAGE_CONCURRENCY, async (record) => {
    const state = buildFailureTriageState({
      case_title: record.case_title,
      priority: record.priority ?? undefined,
      steps: parseSteps(record.steps),
      expected: record.expected,
      actual_result: record.actual_result,
      note: record.reason,
    });
    try {
      const result = await decide(state, failureTriageQuestions(), { config: cfg });
      const triage = interpretFailureTriage(result.answers, cfg.min_confidence);
      recordDecisionRun({
        scenario: FAILURE_TRIAGE_SCENARIO.id,
        scenarioVersion: FAILURE_TRIAGE_SCENARIO.version,
        projectId: ctx.projectId,
        entityType: 'execution',
        entityId: record.execution_id,
        stateSnapshot: state,
        sourceHash: '',
        output: { triage, answers: result.answers, case_title: record.case_title },
        model: result.model,
        latencyMs: result.latency_ms,
        inputTokens: result.usage.input_tokens,
        outputTokens: result.usage.output_tokens,
        createdByUserId: ctx.userKey,
      });
      return { ok: true as const, item: { execution_id: record.execution_id, case_title: record.case_title, priority: record.priority, ...triage } };
    } catch (error: unknown) {
      return { ok: false as const, item: { execution_id: record.execution_id, case_title: record.case_title, error: error instanceof Error ? error.message : '分流失败' } };
    }
  });

  const items = outcomes.filter((outcome) => outcome.ok).map((outcome) => (outcome as { ok: true; item: any }).item);
  const failures = outcomes.filter((outcome) => !outcome.ok).map((outcome) => (outcome as { ok: false; item: any }).item);
  return {
    data: {
      items,
      failures,
      truncated,
      total_failed: records.length,
      model: cfg.model,
      scenario_version: FAILURE_TRIAGE_SCENARIO.version,
    },
    meta: { triaged: items.length, failed: failures.length },
  };
}

export const failureTriageCapability: AiCapabilityDefinition = {
  id: 'failure-triage',
  label: '失败用例 AI 分流',
  description: '按失败原因把失败用例归类为产品 / 环境 / 数据 / 脚本 / 信息不足，只产出建议，不改执行记录。',
  inputSchema: {
    type: 'object',
    properties: { round_id: { type: 'integer', description: '执行轮次 ID' } },
    required: ['round_id'],
  },
  resolveProjectId: async (input, database) => {
    const row = await findRoundWithProject(Number(input.round_id), database);
    if (!row) throw new CapabilityError(404, 'round_not_found', '轮次不存在');
    return Number(row.project_id) || null;
  },
  authorize: async (ctx) => {
    if (!await hasPermissionAsync(ctx.userKey, 'execution.read', ctx.projectId, ctx.database)) {
      throw new CapabilityError(403, 'permission_denied', '缺少权限：execution.read');
    }
  },
  run: runTriage,
  timeoutMs: 300_000,
  auditAction: 'decision_failure_triage',
};

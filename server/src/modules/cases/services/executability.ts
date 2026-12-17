/** 用例可执行性检查用例（决策引擎）。 */
import { logAudit } from '../../platform/public.js';
import { latestDecisionRun, recordDecisionRun, decisionRunStaleReason } from '../../decisions/index.js';
import { getDecisionConfig, DecisionError, decide } from '../../../ai/decisionEngine.js';
import {
  CASE_EXECUTABILITY_SCENARIO, buildCaseExecutabilityState, caseExecutabilityQuestions,
  caseExecutabilitySourceHash, countFindings, interpretCaseExecutability,
} from '../../../ai/decisionScenarios.js';
import * as casesRepo from '../repositories/index.js';
import { assertPermission, fail, type CaseActor, CASE_NOT_FOUND } from './shared.js';

function qualityInput(row: any) {
  return {
    case_title: row.title,
    priority: row.priority,
    case_type: row.type,
    precondition: row.precondition,
    steps: row.steps,
    expected: row.expected,
  };
}

async function requireActiveCase(actor: CaseActor | undefined, caseId: number): Promise<any> {
  const row = await casesRepo.findActiveCaseById(caseId);
  if (!row) fail(404, CASE_NOT_FOUND);
  await assertPermission(actor, 'case.read', Number(row.project_id));
  return row;
}

export async function getCaseExecutability(actor: CaseActor | undefined, rawCaseId: string) {
  const caseId = Number(rawCaseId);
  const row = await requireActiveCase(actor, caseId);
  const run = await latestDecisionRun('case', caseId, CASE_EXECUTABILITY_SCENARIO.id);
  const config = getDecisionConfig();
  const staleReason = run
    ? decisionRunStaleReason(run, CASE_EXECUTABILITY_SCENARIO.version, caseExecutabilitySourceHash(qualityInput(row)))
    : null;
  return {
    run: run ? { ...run, findings: run.output.findings || [], answers: run.output.answers || {} } : null,
    stale: staleReason !== null,
    stale_reason: staleReason,
    available: config.enabled,
  };
}

export async function runCaseExecutability(actor: CaseActor | undefined, rawCaseId: string) {
  const caseId = Number(rawCaseId);
  const row = await requireActiveCase(actor, caseId);
  try {
    const config = getDecisionConfig();
    const input = qualityInput(row);
    const state = buildCaseExecutabilityState(input);
    const sourceHash = caseExecutabilitySourceHash(input);
    const result = await decide(state, caseExecutabilityQuestions());
    const findings = interpretCaseExecutability(result.answers, { minConfidence: config.min_confidence });
    const runId = await recordDecisionRun({
      scenario: CASE_EXECUTABILITY_SCENARIO.id,
      scenarioVersion: CASE_EXECUTABILITY_SCENARIO.version,
      projectId: Number(row.project_id),
      entityType: 'case',
      entityId: caseId,
      stateSnapshot: state,
      sourceHash,
      output: { findings, answers: result.answers },
      model: result.model,
      latencyMs: result.latency_ms,
      inputTokens: result.usage.input_tokens,
      outputTokens: result.usage.output_tokens,
      createdByUserId: actor?.id,
    });
    const counts = countFindings(findings);
    logAudit(actor?.display_name || actor?.username, 'decision_case_executability_check', `case:${caseId}`, `生成 ${findings.length} 项检查（${counts.suggestion} 项建议 / ${counts.review} 项待人工确认）`);
    const runRow = await casesRepo.findDecisionRunCreatedAt(runId);
    return {
      run_id: runId,
      scenario_version: CASE_EXECUTABILITY_SCENARIO.version,
      findings,
      model: result.model,
      latency_ms: result.latency_ms,
      usage: result.usage,
      created_at: runRow?.created_at,
    };
  } catch (error: unknown) {
    if (error instanceof DecisionError && error.code === 'not_configured') {
      fail(409, error.message);
    }
    fail(502, error instanceof Error ? error.message : '可执行性检查失败');
  }
}

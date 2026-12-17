/** 需求点可测性检查应用服务：守卫、决策模型调用与结果留痕。 */
import { ApiError } from '../../../errors.js';
import { canAccessProjectAsync } from '../../../rbac.js';
import { getDecisionConfig, decide } from '../../../ai/decisionEngine.js';
import {
  REQUIREMENT_POINT_QUALITY_SCENARIO,
  buildRequirementPointQualityState,
  countFindings,
  interpretRequirementPointQuality,
  requirementPointQualityQuestions,
  requirementPointQualitySourceHash,
} from '../../../ai/decisionScenarios.js';
import {
  decisionRunStaleReason,
  latestDecisionRun,
  recordDecisionRun,
} from '../../decisions/index.js';
import { logAudit } from '../../platform/public.js';
import { findRequirementPointQualityGuard } from '../repositories/pointQueries.js';

async function guardPoint(pointId: number, actorId: number | undefined) {
  const row = await findRequirementPointQualityGuard(pointId);
  if (!row || !actorId || !(await canAccessProjectAsync(actorId, row.project_id))) {
    throw new ApiError(404, '需求点不存在', { error: 'requirement_point_not_found', message: '需求点不存在' });
  }
  return row;
}

function qualityInput(point: { title: string; description: string | null; priority: string; category: string | null }) {
  return {
    point_title: point.title,
    description: point.description,
    priority: point.priority,
    category: point.category,
  };
}

export async function getRequirementPointQuality(actorId: number | undefined, pointId: number) {
  const point = await guardPoint(pointId, actorId);
  const run = await latestDecisionRun('requirement_point', pointId, REQUIREMENT_POINT_QUALITY_SCENARIO.id);
  const cfg = getDecisionConfig();
  // 服务端实时比对哈希与解释规则版本：内容变更或规则升级即过期，原因交给前端如实提示
  const staleReason = run
    ? decisionRunStaleReason(run, REQUIREMENT_POINT_QUALITY_SCENARIO.version, requirementPointQualitySourceHash(qualityInput(point)))
    : null;
  return {
    run: run ? { ...run, findings: run.output.findings || [], answers: run.output.answers || {} } : null,
    stale: staleReason !== null,
    stale_reason: staleReason,
    available: cfg.enabled,
  };
}

export async function runRequirementPointQualityCheck(
  actorId: number | undefined,
  pointId: number,
  user: { id?: number; display_name?: string; username?: string } | undefined,
) {
  const point = await guardPoint(pointId, actorId);
  const cfg = getDecisionConfig();
  const input = qualityInput(point);
  const state = buildRequirementPointQualityState(input);
  const sourceHash = requirementPointQualitySourceHash(input);
  const result = await decide(state, requirementPointQualityQuestions());
  const findings = interpretRequirementPointQuality(result.answers, { minConfidence: cfg.min_confidence });
  const runId = await recordDecisionRun({
    scenario: REQUIREMENT_POINT_QUALITY_SCENARIO.id,
    scenarioVersion: REQUIREMENT_POINT_QUALITY_SCENARIO.version,
    projectId: point.project_id,
    entityType: 'requirement_point',
    entityId: pointId,
    stateSnapshot: state,
    sourceHash,
    output: { findings, answers: result.answers },
    model: result.model,
    latencyMs: result.latency_ms,
    inputTokens: result.usage.input_tokens,
    outputTokens: result.usage.output_tokens,
    createdByUserId: user?.id,
  });
  const counts = countFindings(findings);
  logAudit(
    user?.display_name || user?.username,
    'decision_requirement_point_quality_check',
    `requirement_point:${pointId}`,
    `生成 ${findings.length} 项检查（${counts.suggestion} 项建议 / ${counts.review} 项待人工确认）`,
  );
  const saved = await latestDecisionRun('requirement_point', pointId, REQUIREMENT_POINT_QUALITY_SCENARIO.id);
  return {
    run_id: runId,
    scenario_version: REQUIREMENT_POINT_QUALITY_SCENARIO.version,
    findings,
    model: result.model,
    latency_ms: result.latency_ms,
    usage: result.usage,
    created_at: saved?.created_at,
  };
}

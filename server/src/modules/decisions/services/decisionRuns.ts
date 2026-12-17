/** 决策模型运行留痕：decision_runs 的写入与最近一次读取（含操作人）；SQL 在 repositories/decisionRuns.ts。 */
import * as decisionRepo from '../repositories/decisionRuns.js';

export type DecisionEntity = decisionRepo.DecisionEntity;
export type DecisionRunView = decisionRepo.DecisionRunView;

export interface DecisionRunRecordInput {
  scenario: string;
  scenarioVersion: string;
  projectId: number;
  entityType: DecisionEntity;
  entityId: number;
  stateSnapshot: string;
  sourceHash: string;
  output: Record<string, unknown>;
  model: string;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  createdByUserId: number | null | undefined;
}

export async function recordDecisionRun(input: DecisionRunRecordInput): Promise<number> {
  return decisionRepo.insertDecisionRun({
    scenario: input.scenario,
    scenarioVersion: input.scenarioVersion,
    projectId: input.projectId,
    entityType: input.entityType,
    entityId: input.entityId,
    stateSnapshot: input.stateSnapshot,
    sourceHash: input.sourceHash,
    outputJson: JSON.stringify(input.output),
    model: input.model,
    latencyMs: input.latencyMs,
    inputTokens: input.inputTokens,
    outputTokens: input.outputTokens,
    createdByUserId: input.createdByUserId ?? null,
  });
}

export async function latestDecisionRun(entityType: DecisionEntity, entityId: number, scenario: string): Promise<DecisionRunView | null> {
  return decisionRepo.findLatestDecisionRun(entityType, entityId, scenario);
}

/**
 * 结论是否已过期，并给出原因：判定规则升级与内容变更都算过期，但界面必须分别说明——
 * 规则升级时内容一个字都没变，提示「内容已有更新」是失真的反馈。
 * 统一收口在此处，避免各场景各写一份比对（历史缺陷正是漏了一处版本比对）。
 */
export function decisionRunStaleReason(
  run: Pick<DecisionRunView, 'scenario_version' | 'source_hash'>,
  currentVersion: string,
  currentSourceHash: string
): 'rules' | 'content' | null {
  if (run.scenario_version !== currentVersion) return 'rules';
  return run.source_hash !== currentSourceHash ? 'content' : null;
}

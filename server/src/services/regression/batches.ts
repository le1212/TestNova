/** 回归批次：把人工确认的用例固化为一个「变更驱动」执行轮次，复用现有执行/缺陷/准出链路。 */
import type { AsyncDatabase, AsyncQueryable } from '../../db/async.js';
import { insertRoundWithCases, parseRoundPlanFields, type RoundPlanFields } from '../../modules/execution/public.js';
import * as regressionRepo from '../../repositories/regression.js';
import { findVersionProjectId } from '../../modules/versions/index.js';
import { listValidPushIds } from '../../repositories/gitlab.js';
import type { AggregatedCandidate, RegressionBatchRow } from '../../repositories/regression.js';

const MAX_BATCH_CASES = 1000;
const MAX_BATCH_PUSHES = 500;

export interface CreateRegressionBatchInput {
  projectId: number;
  versionId: number;
  name?: string;
  goal?: string;
  caseIds: number[];
  pushIds?: number[];
  scopeEndpoints?: number[];
  exitCriteria?: string | null;
  createdByUserId: number;
  createdByName: string;
  /** 无推送来源时的默认归因（核心回归批次用 core_baseline，普通人工批次用 manual）。 */
  defaultReasonType?: string;
  defaultReasonText?: string;
}

export interface RegressionBatchResult {
  batch_id: number;
  round_id: number;
  case_count: number;
  push_count: number;
}

function uniquePositiveIds(values: unknown): number[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<number>();
  const out: number[] = [];
  for (const value of values) {
    const id = Number(value);
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function localDate(): string {
  return new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

/**
 * 创建回归批次与轮次（同一事务）：
 * - 用例必须属于项目、未删除且状态为 active；
 * - 推送必须属于项目；批次来源保留，便于回溯；
 * - 轮次 scope_source='regression'，不进入版本用例集同步逻辑；
 * - 纳入批次的待评审候选自动置为「已确认」（仅限所选推送范围内）。
 */
export async function createRegressionBatch(input: CreateRegressionBatchInput, database: AsyncDatabase): Promise<RegressionBatchResult> {
  const projectId = Number(input.projectId);
  const versionId = Number(input.versionId);
  if (!projectId || !versionId) throw new Error('缺少项目或版本');
  const caseIds = uniquePositiveIds(input.caseIds);
  const pushIds = uniquePositiveIds(input.pushIds);
  if (caseIds.length > MAX_BATCH_CASES) throw new Error(`单次回归最多选择 ${MAX_BATCH_CASES} 条用例`);
  if (pushIds.length > MAX_BATCH_PUSHES) throw new Error(`单次回归最多关联 ${MAX_BATCH_PUSHES} 条推送`);
  if (!caseIds.length) throw new Error('请至少选择一条回归用例');

  const version = await findVersionProjectId(versionId, database);
  if (!version) throw new Error('版本不存在');
  if (Number(version.project_id) !== projectId) throw new Error('版本不属于当前项目');

  const caseRows = await regressionRepo.listActiveCaseRowsByIds(projectId, caseIds, database);
  const byId = new Map<number, any>(caseRows.map((row) => [Number(row.id), row]));
  const missing = caseIds.filter((id) => !byId.has(id));
  if (missing.length) throw new Error(`有 ${missing.length} 条用例不存在、已删除或非生效状态，请刷新后重试`);
  const orderedCases = caseIds.map((id) => byId.get(id));

  if (pushIds.length) {
    const validPushes = await listValidPushIds(projectId, pushIds, database);
    const validSet = new Set(validPushes.map((id) => Number(id)));
    const invalid = pushIds.filter((id) => !validSet.has(id));
    if (invalid.length) throw new Error('部分推送不属于当前项目或已被清理，请刷新后重试');
  }

  // 轮次计划：只接受 stage/goal/时间盒/准出准则，阶段固定回归。
  const plan: Partial<RoundPlanFields> = parseRoundPlanFields({
    phase_type: 'regression',
    goal: input.goal?.trim() || `代码变更回归：${pushIds.length} 条推送，${caseIds.length} 条用例`,
    exit_criteria: input.exitCriteria ?? undefined,
  });
  plan.phase_type = 'regression';
  const roundName = String(input.name || '').trim() || `回归 ${localDate()}${pushIds.length ? ` · ${pushIds.length} 条推送` : ''}`;

  const reasonRows = await regressionRepo.listCandidateReasonRows(pushIds, caseIds, database);
  const reasonByCase = new Map<number, { type: string; reason: string }>();
  for (const row of reasonRows) {
    const caseId = Number(row.case_id);
    if (reasonByCase.has(caseId)) continue;
    let reason = '';
    try {
      const parsed = JSON.parse(String(row.reasons_json || '[]'));
      reason = Array.isArray(parsed) && parsed[0]?.reason ? String(parsed[0].reason) : '';
    } catch {
      reason = '';
    }
    reasonByCase.set(caseId, { type: String(row.reason_type || 'manual'), reason });
  }

  const outcome = await database.tx(async (tx): Promise<RegressionBatchResult> => {
    const round = await insertRoundWithCases(tx, {
      versionId,
      name: roundName,
      createdBy: input.createdByName,
      scopeEndpoints: input.scopeEndpoints || [],
      caseRows: orderedCases,
      plan,
      scopeSource: 'regression',
    });
    const batchId = await regressionRepo.insertRegressionBatch({
      projectId,
      versionId,
      roundId: round.id,
      name: roundName,
      pushCount: pushIds.length,
      caseCount: caseIds.length,
      createdByUserId: input.createdByUserId,
    }, tx);
    for (const pushId of pushIds) {
      await regressionRepo.insertBatchPushIgnore(batchId, pushId, tx);
    }
    for (const caseId of caseIds) {
      const reason = reasonByCase.get(caseId) || {
        type: input.defaultReasonType || 'manual',
        reason: input.defaultReasonText || '人工选择',
      };
      await regressionRepo.upsertBatchCase({
        batchId,
        caseId,
        reasonType: reason.type,
        reason: reason.reason.slice(0, 500),
      }, tx);
    }
    // 交互闭环：纳入批次的候选立即置为「已确认」，待评审计数同步归零，避免列表与实际范围脱节。
    if (pushIds.length) {
      await regressionRepo.markCandidatesAccepted(pushIds, caseIds, tx);
    }
    return { batch_id: batchId, round_id: round.id, case_count: caseIds.length, push_count: pushIds.length };
  });
  return outcome;
}

export type { AggregatedCandidate };

/**
 * 跨推送汇总候选（批量创建的读模型）：同一用例合并全部命中理由、取最高分、
 * 统计来源推送数；只含生效用例，被人工拒绝的候选不在此出现。
 */
export async function aggregateCandidatesByPushes(database: AsyncQueryable, projectId: number, pushIds: number[]): Promise<{ total: number; candidates: AggregatedCandidate[] }> {
  return regressionRepo.aggregateCandidatesByPushes(projectId, pushIds, database);
}

export type { RegressionBatchRow };

/** 批次列表：执行进度按轮次最新执行记录口径统计。 */
export async function listRegressionBatches(database: AsyncQueryable, projectId: number, limit = 100): Promise<RegressionBatchRow[]> {
  return regressionRepo.listRegressionBatchRows(projectId, Math.max(1, Math.min(200, limit)), database);
}

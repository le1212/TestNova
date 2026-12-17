/** 执行轮次服务：创建与「版本用例集变更后同步进行中轮次」，路由与 AI 工具共用。 */
import { DATABASE_DRIVER, asyncDb, now } from '../../../db.js';
import type { AsyncDatabase, AsyncQueryable } from '../../../db/async.js';
import { roundInstancesByCaseIds, roundInstancesForCase } from '../../cases/public.js';
import { OPEN_DEFECT_STATUSES } from '../../../defectStatuses.js';
import {
  countExecutedRoundCaseInstances,
  countRoundsByVersion,
  deleteRoundCaseExecutionById,
  deleteRoundCaseExecutionByEndpoint,
  deleteRoundCaseExecutions,
  deleteRoundCasesByCase,
  findMaxRoundCaseSort,
  findRoundCaseExecutionByEndpoint,
  findRoundScopeRow,
  findRunningVersionRound,
  findUnsplitExecutedInstance,
  getRoundRequirementPointCoverage,
  insertRound,
  insertRoundCaseBatch,
  insertRoundCaseExecutionBatch,
  insertRoundCaseExecutionIgnore,
  listOpenDefectCountsByRound,
  listRoundCaseExecutionEndpoints,
  listRoundCaseIds,
  listRunningRoundIdsByVersion,
  listVersionCasesForRound,
  lockVersionRowForRound,
  moveExecRecordEndpoint,
  moveRoundCaseExecutionEndpoint,
  updateRoundCaseExecutionFromOrphan,
} from '../repositories/rounds.js';
import { summarizeRound } from '../repositories/roundCore.js';

/** 并发创建撞上已有进行中轮次：携带已有轮次 id，REST 映射 409，前端可直接打开该轮次。 */
export class RoundRunningConflictError extends Error {
  constructor(public readonly roundId: number) {
    super('该版本已有进行中的执行轮次');
    this.name = 'RoundRunningConflictError';
  }
}

/** 轮次测试范围：'[]' 表示覆盖项目全部端。 */
export async function roundScope(roundId: number, database: AsyncQueryable = asyncDb): Promise<number[]> {
  const row = await findRoundScopeRow(roundId, database);
  try { return JSON.parse(row?.scope_endpoints || '[]') as number[]; } catch { return []; }
}

/** 轮次阶段类型：测试计划 P0 的阶段语义（冒烟/功能/回归/验收）。 */
export const ROUND_PHASE_TYPES = ['smoke', 'functional', 'regression', 'acceptance'] as const;
export const ROUND_PHASE_LABELS: Record<(typeof ROUND_PHASE_TYPES)[number], string> = {
  smoke: '冒烟',
  functional: '功能',
  regression: '回归',
  acceptance: '验收',
};

/** 轮次准出准则（P1 门禁）：列为 NULL 时按默认闸执行。字段为 null = 该维度不设闸。 */
export const DEFAULT_EXIT_CRITERIA = { min_exec_rate: 100, max_open_p0: 0, max_open_p1: 0 } as const;

export type RoundPlanFields = { phase_type: string | null; goal: string | null; start_at: string | null; end_at: string | null; exit_criteria: string | null };

const ROUND_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function normalizePhaseType(value: unknown): string | null {
  if (value == null || value === '') return null;
  if (!(ROUND_PHASE_TYPES as readonly string[]).includes(String(value))) throw new Error('轮次阶段类型非法');
  return String(value);
}

function normalizePlanDate(value: unknown): string | null {
  if (value == null || value === '') return null;
  const date = String(value).slice(0, 10);
  if (!ROUND_DATE_RE.test(date)) throw new Error('计划时间格式应为 YYYY-MM-DD');
  return date;
}

/**
 * 解析轮次计划字段（阶段/目标/时间盒/准出准则）：只取输入中出现的键，显式传空值表示清空。
 * 创建与更新共用；非法值抛错，由调用方转 400。
 */
export function parseRoundPlanFields(input: any): Partial<RoundPlanFields> {
  const patch: Partial<RoundPlanFields> = {};
  if (!input || typeof input !== 'object') return patch;
  if ('phase_type' in input) patch.phase_type = normalizePhaseType(input.phase_type);
  if ('goal' in input) patch.goal = input.goal == null ? null : (String(input.goal).trim().slice(0, 500) || null);
  if ('start_at' in input) patch.start_at = normalizePlanDate(input.start_at);
  if ('end_at' in input) patch.end_at = normalizePlanDate(input.end_at);
  if ('exit_criteria' in input) patch.exit_criteria = parseExitCriteriaValue(input.exit_criteria);
  if (patch.start_at && patch.end_at && patch.end_at < patch.start_at) throw new Error('计划结束时间不能早于开始时间');
  return patch;
}

/** 解析并规范化准出准则：空值 = 清空（回默认闸）；对象/JSON 字符串均可；非法抛错。存库为规范化 JSON。 */
export function parseExitCriteriaValue(value: unknown): string | null {
  if (value == null || value === '') return null;
  let raw: any = value;
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch { throw new Error('准出准则格式非法'); }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('准出准则格式非法');
  const limit = (v: unknown, max?: number): number | null => {
    if (v == null || v === '') return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || (max != null && n > max)) throw new Error('准出准则数值非法');
    return n;
  };
  return JSON.stringify({
    min_exec_rate: limit(raw.min_exec_rate, 100),
    max_open_p0: limit(raw.max_open_p0),
    max_open_p1: limit(raw.max_open_p1),
  });
}

type ExitCriteria = { min_exec_rate: number | null; max_open_p0: number | null; max_open_p1: number | null };

/** 轮次生效准出准则：列为 NULL（或解析失败）回退默认闸；显式存了对象则逐字段采用（null = 不设闸）。 */
function effectiveExitCriteria(round: { exit_criteria?: string | null }): ExitCriteria {
  if (!round.exit_criteria) return { ...DEFAULT_EXIT_CRITERIA };
  try {
    const parsed = JSON.parse(round.exit_criteria);
    return {
      min_exec_rate: parsed?.min_exec_rate ?? null,
      max_open_p0: parsed?.max_open_p0 ?? null,
      max_open_p1: parsed?.max_open_p1 ?? null,
    };
  } catch {
    return { ...DEFAULT_EXIT_CRITERIA };
  }
}

export type RoundExitEvaluation = {
  criteria: ExitCriteria;
  summary: { total: number; unexecuted: number; passed: number; failed: number; blocked: number; skipped: number };
  metrics: { exec_rate: number; open_p0: number; open_p1: number; point_total: number; point_executed: number };
  gaps: Array<{ key: string; label: string; actual: number; required: number | null }>;
};

/**
 * 评估轮次准出：执行率（按端实例口径）、开放 P0/P1 缺陷（经执行记录或轮内实例关联、
 * 排除软删）与需求点覆盖（轮内用例直挂的需求点，覆盖为信息性指标不计闸）。
 */
export async function evaluateRoundExitCriteria(database: AsyncQueryable, round: { id: number; exit_criteria?: string | null }): Promise<RoundExitEvaluation> {
  const criteria = effectiveExitCriteria(round);
  const summary = await summarizeRound(round.id, database);
  const total = Number(summary?.total || 0);
  const unexecuted = Number(summary?.unexecuted || 0);
  const execRate = total ? Math.round(((total - unexecuted) / total) * 100) : 0;
  const openRows = await listOpenDefectCountsByRound(round.id, OPEN_DEFECT_STATUSES, database);
  const openByPriority = new Map(openRows.map((row) => [String(row.priority), Number(row.n)]));
  const points = await getRoundRequirementPointCoverage(round.id, database);
  const metrics = {
    exec_rate: execRate,
    open_p0: openByPriority.get('P0') || 0,
    open_p1: openByPriority.get('P1') || 0,
    point_total: Number(points?.total || 0),
    point_executed: Number(points?.executed || 0),
  };
  const gaps: RoundExitEvaluation['gaps'] = [];
  if (criteria.min_exec_rate != null && execRate < criteria.min_exec_rate) {
    gaps.push({ key: 'min_exec_rate', label: '执行率', actual: execRate, required: criteria.min_exec_rate });
  }
  if (criteria.max_open_p0 != null && metrics.open_p0 > criteria.max_open_p0) {
    gaps.push({ key: 'max_open_p0', label: '开放 P0 缺陷', actual: metrics.open_p0, required: criteria.max_open_p0 });
  }
  if (criteria.max_open_p1 != null && metrics.open_p1 > criteria.max_open_p1) {
    gaps.push({ key: 'max_open_p1', label: '开放 P1 缺陷', actual: metrics.open_p1, required: criteria.max_open_p1 });
  }
  return { criteria, summary: {
    total,
    unexecuted,
    passed: Number(summary?.passed || 0),
    failed: Number(summary?.failed || 0),
    blocked: Number(summary?.blocked || 0),
    skipped: Number(summary?.skipped || 0),
  }, metrics, gaps };
}

/** 直插单个端实例状态行（用于进行中轮次补建缺失实例，不做范围回退）。 */
async function insertInstanceState(database: AsyncQueryable, roundId: number, caseId: number, endpointId: number | null): Promise<void> {
  await insertRoundCaseExecutionIgnore(roundId, caseId, endpointId, now(), database);
}

/** 轮内用例快照：冻结执行时点的内容，与用例后续编辑解耦。 */
function buildRoundSnapshot(caseRow: any): string {
  return JSON.stringify({
    external_id: caseRow.external_id,
    title: caseRow.title,
    module_id: caseRow.module_id,
    priority: caseRow.priority,
    type: caseRow.type,
    tags: JSON.parse(caseRow.tags || '[]'),
    precondition: caseRow.precondition,
    steps: JSON.parse(caseRow.steps || '[]'),
    expected: caseRow.expected,
    custom: JSON.parse(caseRow.custom || '{}'),
    author: caseRow.author,
  });
}

/** 把一批用例补入单个轮次：追加到末尾并按端初始化未执行状态（批量语句，不逐行往返）。 */
async function appendCasesToRound(database: AsyncQueryable, roundId: number, caseRows: any[], scope: number[]): Promise<void> {
  const nextSort = (await findMaxRoundCaseSort(roundId, database)) + 1;
  // 适用端一次查全量：逐用例查询在远程 MySQL 下是 N 次网络往返
  const instances = await roundInstancesByCaseIds(caseRows.map((row) => Number(row.id)), scope, database);
  const updatedAt = now();
  const caseRowsToInsert = caseRows.map((caseRow, index) => ({
    roundId,
    caseId: Number(caseRow.id),
    sort: nextSort + index,
    snapshot: buildRoundSnapshot(caseRow),
  }));
  const stateRowsToInsert = caseRows.flatMap((caseRow) => {
    const caseId = Number(caseRow.id);
    return (instances.get(caseId) || [null]).map((endpointId) => ({ roundId, caseId, endpointId, updatedAt }));
  });
  await insertRoundCaseBatch(caseRowsToInsert, database);
  await insertRoundCaseExecutionBatch(stateRowsToInsert, database);
}

export interface RoundInsertInput {
  versionId: number;
  name: string;
  createdBy: string;
  scopeEndpoints?: number[];
  caseRows: any[];
  plan?: Partial<RoundPlanFields>;
  scopeSource?: 'version' | 'regression' | 'manual';
}

/**
 * 事务内直插轮次与用例（调用方负责开启事务与权限校验）。
 * 回归批次用它把「轮次 + 批次 + 用例关联」放在同一事务里，避免半成品轮次。
 */
export async function insertRoundWithCases(database: AsyncQueryable, input: RoundInsertInput): Promise<{ id: number; case_count: number }> {
  if (!input.caseRows.length) throw new Error('用例范围为空，无法创建执行轮次');
  const count = await countRoundsByVersion(input.versionId, database);
  const scope = input.scopeEndpoints || [];
  const plan = input.plan || {};
  const roundId = await insertRound({
    versionId: input.versionId,
    name: input.name?.trim() || `第 ${count + 1} 轮`,
    createdBy: input.createdBy,
    scopeEndpoints: scope,
    phaseType: plan.phase_type ?? null,
    goal: plan.goal ?? null,
    startAt: plan.start_at ?? null,
    endAt: plan.end_at ?? null,
    exitCriteria: plan.exit_criteria ?? null,
    scopeSource: input.scopeSource || 'version',
  }, database);
  await appendCasesToRound(database, roundId, input.caseRows, scope);
  return { id: roundId, case_count: input.caseRows.length };
}

/**
 * 从版本用例集快照创建执行轮次。
 * 调用方需自行完成权限校验；用例集为空时抛错。
 * 传入 onlyCaseIds 时只纳入其中属于版本用例集的用例（按用例集原顺序），筛选后为空时抛错。
 *
 * 并发口径：本函数在事务内锁版本行并复核「已有进行中轮次」。调用方的预检查在事务外，
 * 一次创建若被服务端卡住（远程 MySQL + 宿主机抢占曾出现 300s+），用户重复点击会让多个
 * 请求同时通过预检查，最终并存多个 running 轮次（生产实测 6 个）。事务内复核把窗口
 * 收窄到锁内，第二个请求得到 RoundRunningConflictError（REST 映射 409）。
 */
export async function createRoundFromVersion(
  versionId: number,
  name: string,
  createdBy: string,
  scopeEndpoints: number[] = [],
  onlyCaseIds?: number[],
  plan: Partial<RoundPlanFields> = {},
  database: AsyncDatabase = asyncDb,
): Promise<{ id: number; case_count: number }> {
  let versionCases = await listVersionCasesForRound(versionId, database);
  if (!versionCases.length) {
    throw new Error('版本用例集为空，无法创建执行轮次');
  }
  if (onlyCaseIds) {
    const wanted = new Set(onlyCaseIds.map(Number));
    versionCases = versionCases.filter((caseRow) => wanted.has(Number(caseRow.id)));
    if (!versionCases.length) {
      throw new Error('筛选后的用例范围为空，无法创建执行轮次');
    }
  }
  const result = await database.tx(async (tx) => {
    if (DATABASE_DRIVER === 'mysql') await lockVersionRowForRound(versionId, tx);
    const running = await findRunningVersionRound(versionId, tx);
    if (running) throw new RoundRunningConflictError(Number(running.id));
    return insertRoundWithCases(tx, {
      versionId,
      name,
      createdBy,
      scopeEndpoints,
      caseRows: versionCases,
      plan,
      scopeSource: 'version',
    });
  });
  return { id: result.id, case_count: versionCases.length };
}

/**
 * 已执行用例的适用端变更后，「不分端」实例不再是有效实例：把该实例上的结果迁移到当前端实例
 * （取最小端 id），执行记录同步改挂到该端，避免结果遗留在任何视图都展示不到的孤儿实例上。
 */
export async function migrateUnsplitInstanceResult(database: AsyncDatabase, roundId: number, caseId: number, liveInstances: Array<number | null>): Promise<void> {
  if (liveInstances.includes(null)) return;
  const targets = liveInstances.filter((id): id is number => id !== null).sort((a, b) => a - b);
  if (!targets.length) return;
  const orphan = await findUnsplitExecutedInstance(roundId, caseId, database);
  if (!orphan) return;
  const target = targets[0];
  const existing = await findRoundCaseExecutionByEndpoint(roundId, caseId, target, database);
  await database.tx(async () => {
    if (existing && existing.result !== 'unexecuted') {
      // 目标端已有执行结果：保留现状，仅移除孤儿行，避免同一实例重复计入
      await deleteRoundCaseExecutionById(orphan.id, database);
      return;
    }
    if (existing) {
      await updateRoundCaseExecutionFromOrphan(existing.id, orphan, now(), database);
      await deleteRoundCaseExecutionById(orphan.id, database);
    } else {
      await moveRoundCaseExecutionEndpoint(orphan.id, target, now(), database);
    }
    await moveExecRecordEndpoint(roundId, caseId, target, database);
  });
}

/**
 * 进行中轮次随版本用例集增删同步：新增补入、移出未执行、已执行保留（回归批次冻结范围除外）。
 */
export async function syncRunningRoundsWithVersionCases(versionId: number, database: AsyncDatabase = asyncDb): Promise<{ rounds: number; added: number; removed: number }> {
  // 回归批次轮次是变更驱动的冻结范围，不随版本用例集增删；只同步版本范围内轮次。
  const runningRounds = await listRunningRoundIdsByVersion(versionId, database);
  if (!runningRounds.length) return { rounds: 0, added: 0, removed: 0 };
  const versionCases = await listVersionCasesForRound(versionId, database);
  const versionCaseIds = new Set(versionCases.map((c: any) => Number(c.id)));
  let added = 0;
  let removed = 0;
  await database.tx(async () => {
    for (const round of runningRounds) {
      const scope = await roundScope(round.id, database);
      const existingRows = await listRoundCaseIds(round.id, database);
      const existingIds = new Set(existingRows.map((row: any) => Number(row.case_id)));
      const fresh = versionCases.filter((c: any) => !existingIds.has(Number(c.id)));
      if (fresh.length) {
        await appendCasesToRound(database, round.id, fresh, scope);
        added += fresh.length;
      }
      for (const caseRow of versionCases) {
        const caseId = Number(caseRow.id);
        if (!existingIds.has(caseId)) continue;
        // 已执行的保留全部历史实例；适用端变更时把「不分端」实例结果迁移到当前端实例
        const executed = await countExecutedRoundCaseInstances(round.id, caseId, database);
        if (executed > 0) {
          await migrateUnsplitInstanceResult(database, round.id, caseId, await roundInstancesForCase(caseId, scope, database));
          continue;
        }
        const instanceRows = await listRoundCaseExecutionEndpoints(round.id, caseId, database);
        const have = new Set(instanceRows.map((row) => (row.endpoint_id === null ? null : Number(row.endpoint_id))));
        const wanted = new Set(await roundInstancesForCase(caseId, scope, database));
        for (const endpointId of have) {
          if (wanted.has(endpointId)) continue;
          await deleteRoundCaseExecutionByEndpoint(round.id, caseId, endpointId, database);
        }
        for (const endpointId of wanted) {
          if (have.has(endpointId)) continue;
          await insertInstanceState(database, round.id, caseId, endpointId);
        }
      }
      for (const caseId of existingIds) {
        if (versionCaseIds.has(caseId)) continue;
        // 移出用例集且从未执行：连同全部端实例移出轮次；已执行的保留结果与缺陷关联
        const executed = await countExecutedRoundCaseInstances(round.id, caseId, database);
        if (executed > 0) continue;
        await deleteRoundCasesByCase(round.id, caseId, database);
        await deleteRoundCaseExecutions(round.id, caseId, database);
        removed++;
      }
    }
  });
  return { rounds: runningRounds.length, added, removed };
}

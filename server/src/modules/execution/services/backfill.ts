/**
 * AI 执行回填草稿服务：纯推断提议 → 人工审核 → 经 recordExecution 落库。
 *
 * 草稿只是「提议」，不触碰执行数据；应用时与手动提交共用同一套校验与状态机（单一实现）。
 * 同一轮次同一执行实例的待审核草稿唯一（迁移 111 部分唯一索引），重复提议走更新。
 *
 * 分流口径（2026-12-08 用户拍板）：草稿只留给「没有实际执行动作、仅凭分析推断」的判定。
 * 已实际执行并有可核验证据的结论必须走 record_execution 直写——执行记录本身追加式 + 乐观锁，
 * 改判与重跑天然支持，不需要再叠一层人工审批。断言由 assertInferenceEvidence 硬校验，不靠模型自觉选工具。
 */
import { asyncDb, now } from '../../../db.js';
import { hasPermissionAsync } from '../../../rbac.js';
import { recordExecution, resolveExecutionEndpoint, ExecutionRecordError } from './recordWrite.js';
import type { AsyncDatabase, AsyncQueryable } from '../../../db/async.js';
import {
  findBackfillDraftById,
  findBackfillDraftRoundId,
  findPendingBackfillDraft,
  findRoundCaseRow,
  insertBackfillDraft,
  listBackfillDrafts as listBackfillDraftRows,
  markBackfillDraftApplied,
  rejectBackfillDraftRow,
  updateBackfillDraftValues,
} from '../repositories/write.js';
import { findRoundById } from '../repositories/index.js';
import { findVersionProjectId } from '../../versions/index.js';

export const BACKFILL_RESULTS = ['passed', 'failed', 'blocked', 'skipped'] as const;
export type BackfillResult = (typeof BACKFILL_RESULTS)[number];

/** 证据类型：实测产物（命令输出/接口响应/截图/日志摘录）才会被认定为「已实际执行」。 */
export const EXECUTION_EVIDENCE_TYPES = ['command_output', 'api_response', 'screenshot', 'log_excerpt'] as const;

export class BackfillDraftError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'BackfillDraftError';
  }
}

/**
 * evidence 归一为数组（判定与落库共用，避免两处各写一份归一化逻辑）。
 */
function normalizeEvidence(evidence: unknown): unknown[] {
  return Array.isArray(evidence) ? evidence : evidence ? [evidence] : [];
}

/** 是否含实测产物：type 命中实测类型且 content 是非空字符串。 */
function hasMeasuredEvidence(evidence: unknown): boolean {
  return normalizeEvidence(evidence).some((item) => {
    if (!item || typeof item !== 'object') return false;
    const type = String((item as { type?: unknown }).type || '');
    const content = (item as { content?: unknown }).content;
    return (EXECUTION_EVIDENCE_TYPES as readonly string[]).includes(type)
      && typeof content === 'string' && content.trim().length > 0;
  });
}

/**
 * 草稿准入：evidence 不得含可核验的实测产物。
 *
 * 判据是「有没有实测」而不是「是不是 AI」：带实测证据说明结论已在真实环境验证过，
 * 应直接 record_execution 落库（失败重跑或改判由版本机制承接）；无实测证据的纯推断
 * 才需要人工审核，否则会直接污染通过率、准出门禁与报告口径。
 */
function assertInferenceEvidence(evidence: unknown): void {
  if (hasMeasuredEvidence(evidence)) {
    throw new BackfillDraftError(
      409,
      'measured_result_must_record',
      '该判定带有实测证据，属于已执行结论：请改用 record_execution 直接写入执行记录（可重跑或改判），不要走待审核草稿',
    );
  }
}

async function assertRoundWritable(database: AsyncQueryable, roundId: number): Promise<any> {
  const round = await findRoundById(roundId, database);
  if (!round) {
    throw new BackfillDraftError(404, 'round_not_found', '轮次不存在');
  }
  const version = await findVersionProjectId(round.version_id, database);
  const projectId = Number(version?.project_id || 0);
  if (!projectId) {
    throw new BackfillDraftError(404, 'round_not_found', '轮次不存在');
  }
  return { round, projectId };
}

/**
 * 创建或更新待审核草稿（MCP propose_execution_backfill 落点）。
 * 校验：执行写权限、轮次进行中、用例在轮次范围内、端实例合法、结果枚举合法、
 * 无实测证据（带实测证据的结论必须直写，见 assertInferenceEvidence）。
 */
export async function createBackfillDraft(
  database: AsyncQueryable,
  input: {
    round_id: number;
    case_id: number;
    result: string;
    reason: string;
    endpoint_id?: number | null;
    evidence?: unknown;
    mcp_client?: string;
  },
  actor: { id?: number } | null,
): Promise<{ id: number; updated: boolean }> {
  if (!input.reason || !String(input.reason).trim()) {
    throw new BackfillDraftError(400, 'reason_required', '必须说明判定理由（reason），无理由的回填会被拒绝');
  }
  if (!BACKFILL_RESULTS.includes(input.result as BackfillResult)) {
    throw new BackfillDraftError(400, 'invalid_result', `判定结果必须是 ${BACKFILL_RESULTS.join('/')} 之一`);
  }
  assertInferenceEvidence(input.evidence);
  const { round, projectId } = await assertRoundWritable(database, Number(input.round_id));
  const userId = actor?.id || 0;
  if (!(await hasPermissionAsync(userId, 'execution.write', projectId, database))) {
    throw new BackfillDraftError(403, 'permission_denied', '缺少权限：execution.write');
  }
  if (round.status !== 'running') {
    throw new BackfillDraftError(409, 'round_closed', '轮次已关闭，不能再提议回填');
  }
  const roundCase = await findRoundCaseRow(round.id, Number(input.case_id), database);
  if (!roundCase) {
    throw new BackfillDraftError(400, 'case_not_in_round', '该用例不在当前执行轮次范围内');
  }
  // 执行实例解析与直写工具共用：显式指定优先；仅一个实例时自动采用；多实例未指定/越界一律拒绝，
  // 避免把判定落到错误实例上。
  const endpointId = await resolveExecutionEndpoint(database, Number(round.id), Number(input.case_id), input.endpoint_id);
  if (endpointId === null) {
    throw new BackfillDraftError(400, 'endpoint_not_allowed', '该端不在本用例的适用端范围内（用例分端执行时请指定 endpoint_id）');
  }
  const evidence = JSON.stringify(normalizeEvidence(input.evidence));
  const writeDraftValues = async (draftId: number) => updateBackfillDraftValues(draftId, {
    result: input.result,
    reason: String(input.reason).trim(),
    evidence,
    updatedAt: now(),
    createdByUserId: actor?.id || null,
    mcpClient: input.mcp_client || null,
  }, database);
  const existing = await findPendingBackfillDraft(round.id, Number(input.case_id), endpointId, database);
  if (existing) {
    await writeDraftValues(existing.id);
    return { id: Number(existing.id), updated: true };
  }
  try {
    const draftId = await insertBackfillDraft({
      projectId,
      roundId: round.id,
      caseId: Number(input.case_id),
      endpointId,
      result: input.result,
      reason: String(input.reason).trim(),
      evidence,
      mcpClient: input.mcp_client || null,
      createdByUserId: actor?.id || null,
    }, database);
    return { id: draftId, updated: false };
  } catch (error) {
    // 并发提议撞「同实例仅一条待审核」唯一索引：并发方已插入，改为更新其草稿。
    // MySQL 没有部分索引，基线里该索引丢了 WHERE 条件、报 ER_DUP_ENTRY；
    // SQLite 报 SQLITE_CONSTRAINT_UNIQUE。两种驱动都要收敛成更新而非 500。
    const code = (error as { code?: string }).code;
    if (code === 'SQLITE_CONSTRAINT_UNIQUE' || code === 'ER_DUP_ENTRY') {
      const row = await findPendingBackfillDraft(round.id, Number(input.case_id), endpointId, database);
      if (row) {
        await writeDraftValues(row.id);
        return { id: Number(row.id), updated: true };
      }
    }
    throw error;
  }
}

/** 草稿列表（执行页审核卡数据源）：带用例/端信息与当前执行状态，便于确认时对照。 */
export async function listBackfillDrafts(
  roundId: number,
  options: { status?: string } = {},
  database: AsyncQueryable = asyncDb,
): Promise<any[]> {
  const status = options.status === 'pending' || options.status === 'applied' || options.status === 'rejected'
    ? options.status
    : undefined;
  return listBackfillDraftRows(roundId, status, database);
}

/** 人工应用草稿：单事务内完成「校验 → 与手动提交同源落库 → 草稿置已应用」。
 *  任一步失败整体回滚（草稿保持待审核），不存在卡在中间态、需要人工修复的草稿。 */
export async function applyBackfillDraft(
  draftId: number,
  actor: { id?: number; display_name?: string; username?: string } | null,
  options: { expected_version_no?: number; note?: string } = {},
  database: AsyncDatabase = asyncDb,
): Promise<{ recordId: number; state: Record<string, unknown>; record: any }> {
  const initial = await findBackfillDraftRoundId(draftId, database);
  if (!initial) {
    throw new BackfillDraftError(404, 'draft_not_found', '回填草稿不存在');
  }
  const { projectId } = await assertRoundWritable(database, Number(initial.round_id));
  if (!(await hasPermissionAsync(actor?.id || 0, 'execution.write', projectId, database))) {
    throw new BackfillDraftError(403, 'permission_denied', '缺少权限：execution.write');
  }
  try {
    return await database.tx(async () => {
      // 事务内重读：状态在读取后被并发修改时以事务内的最新值为准
      const draft = await findBackfillDraftById(draftId, database);
      if (!draft || draft.status !== 'pending') {
        throw new BackfillDraftError(409, 'draft_decided', '该草稿已被处理，请刷新后查看最新状态');
      }
      const note = options.note !== undefined && String(options.note).trim() ? String(options.note).trim() : draft.reason;
      const outcome = await recordExecution(database, {
        round_id: Number(draft.round_id),
        case_id: Number(draft.case_id),
        endpoint_id: Number(draft.endpoint_id) || null,
        result: String(draft.proposed_result),
        note,
        // 阻塞/跳过的原因与失败的实际表现统一取 AI 判定理由（recordExecution 按 result 取所需字段）
        reason: String(draft.reason),
        expected_version_no: options.expected_version_no,
      }, actor, { inTransaction: true });
      await markBackfillDraftApplied(draftId, outcome.recordId, actor?.id || null, now(), database);
      return outcome;
    });
  } catch (error) {
    if (error instanceof ExecutionRecordError) {
      throw new BackfillDraftError(error.status, 'record_rejected', String(error.payload.error || '执行记录校验未通过'));
    }
    throw error;
  }
}

/** 批量应用当前轮次全部待审核草稿：逐条独立事务，失败项单独回报，不因一条失败回滚整批。 */
export async function applyPendingBackfillDrafts(
  roundId: number,
  actor: { id?: number; display_name?: string; username?: string } | null,
  database: AsyncDatabase = asyncDb,
): Promise<{ total: number; applied: number; failed: Array<{ id: number; message: string }> }> {
  const rows = (await listBackfillDraftRows(roundId, undefined, database))
    .filter((row: any) => row.status === 'pending');
  const failed: Array<{ id: number; message: string }> = [];
  let applied = 0;
  for (const row of rows) {
    try {
      // 与单条应用同口径：带上列表时的执行版本号，期间被执行改判过的草稿逐条失败而不是覆盖
      await applyBackfillDraft(Number(row.id), actor, { expected_version_no: row.current_version_no ?? undefined }, database);
      applied += 1;
    } catch (error) {
      failed.push({ id: Number(row.id), message: error instanceof Error ? error.message : String(error) });
    }
  }
  return { total: rows.length, applied, failed };
}

/** 批量拒绝当前轮次全部待审核草稿：只留痕，不写执行数据。 */
export async function rejectPendingBackfillDrafts(
  roundId: number,
  actor: { id?: number } | null,
  reason = '',
  database: AsyncQueryable = asyncDb,
): Promise<{ total: number; rejected: number; failed: Array<{ id: number; message: string }> }> {
  const rows = (await listBackfillDraftRows(roundId, undefined, database))
    .filter((row: any) => row.status === 'pending');
  const failed: Array<{ id: number; message: string }> = [];
  let rejected = 0;
  for (const row of rows) {
    try {
      await rejectBackfillDraft(Number(row.id), actor, reason, database);
      rejected += 1;
    } catch (error) {
      failed.push({ id: Number(row.id), message: error instanceof Error ? error.message : String(error) });
    }
  }
  return { total: rows.length, rejected, failed };
}

/** 人工拒绝草稿：仅置状态留痕，不动执行数据。 */
export async function rejectBackfillDraft(
  draftId: number,
  actor: { id?: number } | null,
  rejectReason = '',
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  const draft = await findBackfillDraftById(draftId, database);
  if (!draft) {
    throw new BackfillDraftError(404, 'draft_not_found', '回填草稿不存在');
  }
  if (draft.status !== 'pending') {
    throw new BackfillDraftError(409, 'draft_decided', '该草稿已被处理，请刷新后查看最新状态');
  }
  const { projectId } = await assertRoundWritable(database, Number(draft.round_id));
  if (!(await hasPermissionAsync(actor?.id || 0, 'execution.write', projectId, database))) {
    throw new BackfillDraftError(403, 'permission_denied', '缺少权限：execution.write');
  }
  const changes = await rejectBackfillDraftRow(draftId, actor?.id || null, rejectReason || null, now(), database);
  if (!Number(changes)) {
    throw new BackfillDraftError(409, 'draft_decided', '该草稿已被处理，请刷新后查看最新状态');
  }
}

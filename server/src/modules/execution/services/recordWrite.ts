/**
 * 执行记录写入服务：轮次结果提交的唯一落库路径。
 *
 * 从 REST POST /execution/records 抽取（AI 回填草稿「应用」也走这里），
 * 校验口径、round_case_execution 状态机、执行事件留痕与 REST 响应完全同源。
 * 数据库首参注入（服务可测模式约定），错误携带原始响应负载供路由原样回传。
 */
import { now } from '../../../db.js';
import { hasPermissionAsync } from '../../../rbac.js';
import { roundScope } from './rounds.js';
import { roundInstancesForCase } from '../../cases/public.js';
import type { AsyncDatabase, AsyncQueryable } from '../../../db/async.js';
import {
  bindExecutionAttachment,
  findCurrentExecutionRow,
  findExecRecordDetail,
  findModuleName,
  findRoundCaseRow,
  insertExecRecord,
  listBoundAttachments,
  updateExecRecordAttachments,
  upsertRoundCaseExecution,
} from '../repositories/write.js';
import { deleteExecutionDraft, findRoundById, insertExecutionEvent } from '../repositories/index.js';
import { findCaseRowById } from '../../cases/index.js';
import { findVersionProjectId } from '../../versions/index.js';

/** 校验失败：payload 即 REST 响应体（error 字段为用户可见文案，保持既有契约）。 */
export class ExecutionRecordError extends Error {
  constructor(
    public readonly status: number,
    public readonly payload: Record<string, unknown>,
  ) {
    super(String(payload.error || '执行记录写入失败'));
    this.name = 'ExecutionRecordError';
  }
}

export interface RecordExecutionInput {
  round_id: number;
  case_id: number;
  result: string;
  note?: string;
  duration_ms?: number;
  attachments?: unknown[];
  attachment_tokens?: string[];
  defect_url?: string | null;
  defect_id?: number | null;
  actual_result?: string;
  reason?: string;
  expected_version_no?: number;
  endpoint_id?: number | null;
}

/** 写入来源：人工提交与草稿应用省略（默认 manual），仅 MCP 实测直写传 'mcp'。 */
export interface RecordExecutionOptions {
  inTransaction?: boolean;
  execution_mode?: 'manual' | 'mcp';
}

/**
 * 执行来源归一（exec_records.execution_mode → round_case_execution.source 的唯一事实源）。
 * 未知/空值一律回落 manual：删除记录后回退剩余最新记录时与写入路径口径一致，不静默改写已知来源。
 */
export function resolveExecutionSource(mode: unknown): 'manual' | 'automation' | 'mcp' | 'agent' {
  const value = String(mode || '');
  return value === 'automation' || value === 'mcp' || value === 'agent' ? value : 'manual';
}

export async function mayExecuteCase(database: AsyncQueryable, round: any, caseId: number, user: { id?: number } | null): Promise<boolean> {
  if (!round || !user) return false;
  const version = await findVersionProjectId(round.version_id, database);
  return Boolean(version && (await hasPermissionAsync(user.id!, 'execution.write', version.project_id, database)));
}

export async function currentExecution(database: AsyncQueryable, roundId: number, caseId: number, endpointId: number | null = null): Promise<any> {
  return findCurrentExecutionRow(roundId, caseId, endpointId, database);
}

/**
 * 执行实例解析（草稿提议/直写共用，避免两处各写一份）：
 * 显式端优先；用例仅一个实例时自动采用（不分端以 0 表示）；多实例未指定或越界返回 null。
 */
export async function resolveExecutionEndpoint(
  database: AsyncQueryable,
  roundId: number,
  caseId: number,
  endpointId?: number | null,
): Promise<number | null> {
  const scope = await roundScope(Number(roundId), database);
  const allowed = (await roundInstancesForCase(Number(caseId), scope, database)).map((id) => id ?? 0);
  const hasExplicit = endpointId !== null && endpointId !== undefined && String(endpointId) !== '';
  const resolved = hasExplicit ? Number(endpointId) : allowed.length === 1 ? allowed[0] : null;
  return resolved !== null && allowed.includes(resolved) ? resolved : null;
}

/** 写入一条执行结果并推进轮次状态机；返回记录 ID、最新状态与回显记录（含解析后的附件/快照）。 */
export async function recordExecution(
  database: AsyncDatabase,
  input: RecordExecutionInput,
  actor: { id?: number; display_name?: string; username?: string } | null,
  options: RecordExecutionOptions = {},
): Promise<{ recordId: number; state: Record<string, unknown>; record: any }> {
  const { round_id, case_id, result } = input;
  const note = input.note;
  if (!round_id || !case_id || !['passed', 'failed', 'blocked', 'skipped'].includes(result)) {
    throw new ExecutionRecordError(400, { error: '参数不完整或结果非法' });
  }
  const round = await findRoundById(round_id, database);
  if (!round) {
    throw new ExecutionRecordError(404, { error: '轮次不存在' });
  }
  if (!mayExecuteCase(database, round, Number(case_id), actor)) {
    throw new ExecutionRecordError(403, { error: '该用例已分配给其他执行人员' });
  }
  if (round.status !== 'running') {
    throw new ExecutionRecordError(409, { error: '轮次已关闭，不能再记录执行结果' });
  }
  if (result === 'failed' && !String(input.actual_result || note || '').trim()) {
    throw new ExecutionRecordError(400, { error: '失败结果必须填写实际表现' });
  }
  if ((result === 'blocked' || result === 'skipped') && !String(input.reason || note || '').trim()) {
    throw new ExecutionRecordError(400, { error: `${result === 'blocked' ? '阻塞' : '跳过'}结果必须填写原因` });
  }
  const roundCase = await findRoundCaseRow(round_id, case_id, database);
  if (!roundCase) {
    throw new ExecutionRecordError(400, { error: '该用例不在当前执行轮次范围内' });
  }
  const endpointId = input.endpoint_id === null || input.endpoint_id === undefined || (input.endpoint_id as unknown) === '' ? null : Number(input.endpoint_id);
  const scope = await roundScope(Number(round_id), database);
  const allowedInstances = await roundInstancesForCase(Number(case_id), scope, database);
  if (!allowedInstances.some((instance) => instance === endpointId)) {
    throw new ExecutionRecordError(400, { error: '该端不在本用例的适用端范围内', allowed: allowedInstances });
  }
  const caseRow = await findCaseRowById(case_id, database);
  if (!caseRow) {
    throw new ExecutionRecordError(404, { error: '用例不存在' });
  }
  const versionId = round.version_id;
  const moduleName = (await findModuleName(caseRow.module_id, database))?.name || '';
  const liveSnapshot = {
    title: caseRow.title,
    module: moduleName,
    priority: caseRow.priority,
    precondition: caseRow.precondition,
    steps: JSON.parse(caseRow.steps || '[]'),
    expected: caseRow.expected,
  };
  const snapshot = Object.keys(JSON.parse(roundCase.snapshot || '{}')).length ? JSON.parse(roundCase.snapshot || '{}') : liveSnapshot;
  const previous = await currentExecution(database, Number(round_id), Number(case_id), endpointId);
  if (input.expected_version_no !== undefined && Number(input.expected_version_no) !== Number(previous?.version_no || 0)) {
    throw new ExecutionRecordError(409, { error: '当前用例状态已被其他人更新，请刷新后重试', current_state: previous });
  }
  const normalizedAttachments = Array.isArray(input.attachments) ? input.attachments : [];
  const tokens = Array.isArray(input.attachment_tokens) ? input.attachment_tokens.map(String).filter(Boolean) : [];
  const write = async () => {
    // 来源取自调用方 options 而非请求体：REST 提交路径拿不到该字段，无法伪装成 MCP 执行
    const executionMode = options.execution_mode === 'mcp' ? 'mcp' : 'manual';
    const recordId = await insertExecRecord({
      caseId: case_id,
      versionId: versionId || null,
      roundId: round_id,
      endpointId,
      executor: actor?.display_name || actor?.username || '',
      result,
      durationMs: Number(input.duration_ms || 0),
      note: note || '',
      defectUrl: input.defect_url || null,
      defectId: input.defect_id ? Number(input.defect_id) : null,
      snapshot: JSON.stringify(snapshot),
      attachments: JSON.stringify(normalizedAttachments),
      executionMode,
    }, database);
    const state = {
      round_id: Number(round_id),
      case_id: Number(case_id),
      endpoint_id: endpointId,
      result,
      source: executionMode,
      executor_user_id: actor?.id || null,
      actual_result: String(input.actual_result || note || ''),
      reason: String(input.reason || ''),
      defect_id: input.defect_id ? Number(input.defect_id) : null,
      latest_record_id: recordId,
      version_no: Number(previous?.version_no || 0) + 1,
      updated_at: now(),
    };
    await upsertRoundCaseExecution({
      roundId: round_id,
      caseId: case_id,
      endpointId,
      result: state.result,
      source: state.source,
      executorUserId: state.executor_user_id,
      actualResult: state.actual_result,
      reason: state.reason,
      defectId: state.defect_id,
      latestRecordId: state.latest_record_id,
      versionNo: state.version_no,
      updatedAt: state.updated_at,
    }, database);
    await insertExecutionEvent({
      roundId: round_id,
      caseId: case_id,
      endpointId,
      recordId,
      eventType: previous ? 'change' : 'submit',
      beforeJson: JSON.stringify(previous || {}),
      afterJson: JSON.stringify(state),
      actorUserId: actor?.id || null,
    }, database);
    if (tokens.length) {
      for (const token of tokens) {
        await bindExecutionAttachment(token, round_id, case_id, recordId, now(), actor?.id || null, database);
      }
      const boundAttachments = await listBoundAttachments(recordId, database);
      await updateExecRecordAttachments(recordId, JSON.stringify(boundAttachments), database);
    }
    await deleteExecutionDraft(round_id, case_id, actor?.id ?? null, database);
    return { recordId, state };
  };
  // 回填草稿的「应用」已在外层事务内：复用同一事务，避免嵌套 tx（AGENTS.md 2.4）
  const outcome = options.inTransaction ? await write() : await database.tx(write);
  const { recordId, state } = outcome;
  // 回传落库后的记录本体：调用方可直接渲染执行历史，无需再发一次详情查询。
  const record = await findExecRecordDetail(recordId, database);
  return {
    recordId,
    state,
    record: record ? { ...record, attachments: JSON.parse(record.attachments || '[]'), snapshot: JSON.parse(record.snapshot || '{}') } : null,
  };
}

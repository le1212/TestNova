/**
 * 执行主域应用服务：轮次创建/读取、轮内执行清单、草稿、结果提交/删除、汇总与事件留痕。
 * 承接原 routes/execution.ts 的业务逻辑；数据访问全部下沉到 repositories/execution.ts，
 * 事务只在服务层用 asyncDb.tx 开启。响应负载与原路由保持同形。
 */
import { asyncDb, now } from '../../../db.js';
import { ApiError } from '../../../errors.js';
import { hasPermissionAsync } from '../../../rbac.js';
import { logAudit } from '../../platform/public.js';
import {
  createRoundFromVersion,
  evaluateRoundExitCriteria,
  parseRoundPlanFields,
  RoundRunningConflictError,
  roundScope,
} from './rounds.js';
import { canManageRound, updateRound } from './roundWrite.js';
import {
  currentExecution,
  mayExecuteCase,
  recordExecution,
  resolveExecutionSource,
  type RecordExecutionInput,
} from './recordWrite.js';
import { endpointNamesByIds, roundInstancesByCaseIds } from '../../cases/public.js';
import * as execution from '../repositories/index.js';

export type ExecutionActor = {
  id?: number;
  username?: string;
  display_name?: string;
} | null | undefined;

/** 业务失败：status/payload 即原路由写出的状态码与响应体。 */
function fail(status: number, payload: Record<string, unknown>): never {
  throw new ApiError(status, String(payload.error || '执行操作失败'), payload);
}

function parseJson(value: unknown, fallback: any): any {
  try { return value ? JSON.parse(String(value)) : fallback; } catch { return fallback; }
}

export async function mayManageRound(round: any, actor: ExecutionActor): Promise<boolean> {
  return canManageRound(asyncDb, round, actor ?? null);
}

export async function mayReadRound(round: any, actor: ExecutionActor): Promise<boolean> {
  if (!round || !actor) return false;
  const version = await execution.findVersionByIdSync(Number(round.version_id));
  return Boolean(version && (await hasPermissionAsync(actor.id!, 'execution.read', version.project_id)));
}

export async function canAccessRoundCase(round: any, caseId: number, actor: ExecutionActor): Promise<boolean> {
  return (await mayManageRound(round, actor)) || (await mayExecuteCase(asyncDb, round, caseId, actor ?? null));
}

/** 创建执行轮次：权限、进行中冲突与计划字段校验前置；用例集来自版本快照。 */
export async function createRound(
  actor: ExecutionActor,
  body: Record<string, any> | undefined,
): Promise<{ id: number; case_count: number }> {
  const versionId = body?.version_id;
  if (!versionId) fail(400, { error: '缺少版本 ID' });
  const version = await execution.findVersionByIdSync(Number(versionId));
  if (!version) fail(404, { error: '版本不存在' });
  if (!actor || !(await hasPermissionAsync(actor.id!, 'execution.write', version.project_id))) {
    fail(403, { error: '只有版本创建者或管理员可以创建执行轮次' });
  }
  const running = await execution.findRunningVersionRound(Number(versionId));
  if (running) fail(409, { error: '该版本已有进行中的执行轮次', id: running.id });

  const scopeEndpoints = Array.isArray(body?.scope_endpoints) ? body.scope_endpoints.map(Number).filter(Boolean) : [];
  // case_ids 显式传入时按子集创建（创建弹窗按筛选冻结范围）；未传 = 版本用例集全量
  const onlyCaseIds = Array.isArray(body?.case_ids) ? body.case_ids.map(Number).filter(Number.isFinite) : undefined;
  try {
    const plan = parseRoundPlanFields(body);
    return await createRoundFromVersion(
      Number(versionId),
      String(body?.name ?? '').trim(),
      actor.display_name || actor.username || '',
      scopeEndpoints,
      onlyCaseIds,
      plan,
    );
  } catch (error: any) {
    // 事务内复核到的并发冲突（预检查之后的重复提交）：返回 409 与已有轮次 id，而不是 400
    if (error instanceof RoundRunningConflictError) {
      return fail(409, { error: error.message, id: error.roundId });
    }
    return fail(400, { error: error?.message || '创建执行轮次失败' });
  }
}

/**
 * 轮次详情：轮内用例 × 适用端展开为执行实例，执行记录按用例可见范围过滤，
 * 附件只对可执行成员下发（权限按轮次判定一次）。
 */
export async function getRoundDetail(actor: ExecutionActor, roundId: number): Promise<Record<string, unknown>> {
  const round = await execution.findRoundById(roundId);
  if (!round) fail(404, { error: '轮次不存在' });
  if (!(await mayReadRound(round, actor))) {
    fail(403, { error: 'permission_denied', permission: 'execution.read' });
  }
  const version = await execution.findVersionByIdSync(Number(round!.version_id));
  const cases = await execution.listRoundCases(Number(round!.id));
  const records = await execution.listRoundRecordSummaries(Number(round!.id));
  const visibleCases = cases;
  const visibleCaseIds = new Set(visibleCases.map((caseRow: any) => Number(caseRow.id)));
  const visibleRecords = records.filter((record: any) => visibleCaseIds.has(Number(record.case_id)));
  // 按端实例展开执行清单：实例 = 用例 × (适用端 ∩ 轮次范围)；未标注适用端的用例不分端。
  // 批量展开一次查询覆盖全部用例，消除逐用例 2 次查询的 N+1（4000 实例≈8000 次同步查）。
  const scope = await roundScope(round!.id);
  const instancesByCase = await roundInstancesByCaseIds(visibleCases.map((caseRow: any) => Number(caseRow.id)), scope);
  const allEndpointIds = visibleCases.flatMap((caseRow: any) => instancesByCase.get(Number(caseRow.id)) || []);
  const nameMap = await endpointNamesByIds(allEndpointIds);
  const stateRows = await execution.listRoundCaseExecutionStates(Number(round!.id));
  const stateMap = new Map(stateRows.map((state: any) => [`${Number(state.case_id)}:${state.endpoint_id === null ? 0 : Number(state.endpoint_id)}`, state]));
  const stateFor = (caseId: number, endpointId: number | null) => stateMap.get(`${caseId}:${endpointId === null ? 0 : endpointId}`)
    || { round_id: round!.id, case_id: caseId, endpoint_id: endpointId, result: 'unexecuted', source: null, version_no: 0 };
  const buildInstance = (caseRow: any, endpointId: number | null) => {
    const snapshot = JSON.parse(caseRow.round_snapshot || '{}');
    // round_snapshot 是快照原文，解析结果已平铺到实例上；执行状态由 states 单独下发，避免整表重复两遍。
    const { round_snapshot: _snapshot, ...base } = caseRow;
    return {
      ...base,
      ...snapshot,
      tags: snapshot.tags || JSON.parse(caseRow.tags || '[]'),
      steps: snapshot.steps || JSON.parse(caseRow.steps || '[]'),
      custom: snapshot.custom || JSON.parse(caseRow.custom || '{}'),
      endpoint_id: endpointId,
      endpoint_name: endpointId === null ? null : nameMap.get(endpointId) || null,
    };
  };
  const instances: any[] = [];
  const states: any[] = [];
  for (const caseRow of visibleCases) {
    for (const endpointId of instancesByCase.get(Number(caseRow.id)) || []) {
      instances.push(buildInstance(caseRow, endpointId));
      states.push(stateFor(Number(caseRow.id), endpointId));
    }
  }
  // 附件只对可执行成员下发；权限按轮次判定一次，不随记录条数重复查库。
  const canExecute = await mayExecuteCase(asyncDb, round, 0, actor ?? null);
  return {
    round,
    version,
    cases: instances,
    // has_attachments：服务端已按 JSON 空值（'' / '[]'）判定，避免 LENGTH 的字符/字节方言差异
    records: visibleRecords.map((r: any) => ({ ...r, attachments: canExecute && Number(r.has_attachments) > 0 ? [1] : [], snapshot: undefined, has_attachments: undefined })),
    states,
  };
}

/** 轮次计划字段与关闭（准出门禁）更新。 */
export async function updateRoundPlan(
  actor: ExecutionActor,
  roundId: number,
  patch: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return updateRound(asyncDb, roundId, patch, actor ?? {});
}

export async function getDraft(actor: ExecutionActor, roundId: number, caseId: number): Promise<any> {
  const round = await execution.findRoundById(roundId);
  if (!round || !(await canAccessRoundCase(round, caseId, actor))) {
    fail(403, { error: '无权查看该用例草稿' });
  }
  const draft = await execution.findExecutionDraft(Number(round!.id), caseId, actor?.id ?? null);
  if (draft) draft.attachments = parseJson(draft.attachments, []);
  return draft || null;
}

export async function saveDraft(
  actor: ExecutionActor,
  roundId: number,
  caseId: number,
  body: Record<string, any> | undefined,
): Promise<any> {
  const round = await execution.findRoundById(roundId);
  if (!round || !(await canAccessRoundCase(round, caseId, actor))) {
    fail(403, { error: '无权保存该用例草稿' });
  }
  if (round!.status !== 'running') fail(409, { error: '已关闭的轮次不能保存草稿' });
  const note = String(body?.note || '');
  const defectUrl = String(body?.defect_url || '');
  const actualResult = String(body?.actual_result || '');
  const attachments = Array.isArray(body?.attachments) ? body.attachments : [];
  const defectId = Number(body?.defect_id) || null;
  const userId = actor?.id ?? null;
  await execution.upsertExecutionDraft({
    roundId: Number(round!.id),
    caseId,
    userId,
    note,
    defectUrl,
    actualResult,
    attachments: JSON.stringify(attachments),
    defectId,
    updatedAt: now(),
  });
  const saved = await execution.findExecutionDraft(Number(round!.id), caseId, userId);
  if (!saved) throw new Error('草稿保存后未找到记录');
  saved.attachments = parseJson(saved.attachments, []);
  return saved;
}

export async function removeDraft(actor: ExecutionActor, roundId: number, caseId: number): Promise<{ ok: true }> {
  const round = await execution.findRoundById(roundId);
  if (!round || !(await canAccessRoundCase(round, caseId, actor))) {
    fail(403, { error: '无权删除该用例草稿' });
  }
  await execution.deleteExecutionDraft(Number(round!.id), caseId, actor?.id ?? null);
  return { ok: true };
}

export async function getRoundSummary(actor: ExecutionActor, roundId: number): Promise<Record<string, unknown>> {
  const round = await execution.findRoundById(roundId);
  if (!round || !(await mayReadRound(round, actor))) {
    fail(403, { error: '无权查看轮次摘要' });
  }
  return {
    round,
    summary: await execution.summarizeRound(Number(round!.id)),
    exit: await evaluateRoundExitCriteria(asyncDb, round!),
  };
}

/** 轮次内某用例（可选端）的最新执行记录与当前状态。 */
export async function getLatestCaseRecord(
  actor: ExecutionActor,
  roundId: number,
  caseId: number,
  rawEndpointId: unknown,
): Promise<any> {
  const round = await execution.findRoundById(roundId);
  if (!round || !(await canAccessRoundCase(round, caseId, actor))) {
    fail(403, { error: '无权查看该用例的执行记录' });
  }
  const endpointId = rawEndpointId === undefined || rawEndpointId === '' ? null : Number(rawEndpointId);
  const row = await execution.findLatestRoundCaseRecord(Number(round!.id), caseId, endpointId);
  if (!row) return null;
  row.attachments = JSON.parse(row.attachments || '[]');
  row.snapshot = JSON.parse(row.snapshot || '{}');
  return { ...row, current_state: await currentExecution(asyncDb, Number(round!.id), caseId, endpointId) };
}

/**
 * 用例跨轮次执行历史。
 * 不走 GET /cases/:id：用例详情会附带需求原文的知识库检索，执行页只需要历史，
 * 每次切换用例都付一次检索成本会直接拖慢点击响应。
 */
export async function getCaseHistory(
  actor: ExecutionActor,
  caseId: number,
  rawEndpointId: unknown,
): Promise<any[]> {
  if (!Number.isInteger(caseId) || caseId <= 0) fail(400, { error: '用例 ID 非法' });
  const caseRow = await execution.findCaseProjectRef(caseId);
  if (!caseRow) fail(404, { error: '用例不存在' });
  if (!actor || !(await hasPermissionAsync(actor.id!, 'case.read', caseRow!.project_id))) {
    fail(403, { error: 'permission_denied', permission: 'case.read' });
  }
  const raw = rawEndpointId === undefined || rawEndpointId === '' ? null : Number(rawEndpointId);
  const endpointId = raw !== null && Number.isFinite(raw) ? raw : null;
  const rows = await execution.listCaseExecutionHistory(caseId, endpointId);
  return rows.map((row) => ({ ...row, attachments: JSON.parse(row.attachments || '[]') }));
}

/**
 * 删除执行记录：校验轮次状态与操作人权限，同事务回写实例状态并留删除事件；
 * 附件绑定软删后返回给路由按引用计数决定是否物理删文件。
 */
export async function deleteRecord(
  actor: ExecutionActor,
  recordId: number,
): Promise<{ case_id: number; round_id: number; attachments: Array<{ stored_name?: string }> }> {
  const row = await execution.findExecutionRecordById(recordId);
  if (!row) fail(404, { error: '执行记录不存在' });
  const round = await execution.findRoundById(Number(row!.round_id));
  if (!(await mayExecuteCase(asyncDb, round, Number(row!.case_id), actor ?? null)) && !(await mayManageRound(round, actor))) {
    fail(403, { error: '无权删除其他执行人员的记录' });
  }
  if (round?.status !== 'running') fail(409, { error: '已关闭的轮次不能删除执行记录' });

  const attachments: Array<{ stored_name?: string }> = parseJson(row!.attachments, []);
  const recordEndpointId = row!.endpoint_id === null || row!.endpoint_id === undefined ? null : Number(row!.endpoint_id);
  const previousState = await currentExecution(asyncDb, Number(row!.round_id), Number(row!.case_id), recordEndpointId);

  await asyncDb.tx(async (tx) => {
    await execution.deleteExecutionRecord(recordId, tx);
    const replacement = await execution.findLatestRoundCaseRecord(Number(row!.round_id), Number(row!.case_id), recordEndpointId, tx);
    const nextResult = replacement?.result || 'unexecuted';
    await execution.updateRoundCaseExecutionAfterRecordDelete({
      roundId: Number(row!.round_id),
      caseId: Number(row!.case_id),
      endpointId: recordEndpointId,
      result: nextResult,
      // 回退到剩余最新记录的真实来源（automation/mcp/agent），不把 MCP 直写洗成 manual
      source: resolveExecutionSource(replacement?.execution_mode),
      latestRecordId: replacement?.id || null,
      defectId: replacement?.defect_id || null,
      updatedAt: now(),
    }, tx);
    await execution.insertExecutionEvent({
      roundId: Number(row!.round_id),
      caseId: Number(row!.case_id),
      endpointId: recordEndpointId,
      recordId: replacement?.id || null,
      eventType: 'delete',
      beforeJson: JSON.stringify(previousState || row),
      afterJson: JSON.stringify({ result: nextResult, latest_record_id: replacement?.id || null }),
      actorUserId: actor?.id || null,
    }, tx);
    for (const attachment of attachments) {
      const stored = String(attachment.stored_name || '');
      if (!stored) continue;
      // 记录先标记删除，再按引用计数决定是否物理删除——缺陷附件仍引用同一文件时保留。
      await execution.markExecutionAttachmentDeleted(recordId, stored, now(), tx);
    }
  });
  logAudit(
    actor?.display_name || actor?.username,
    'record_delete',
    `record:${recordId}`,
    `删除执行记录（含 ${attachments.length} 个附件文件）`,
  );
  return { case_id: Number(row!.case_id), round_id: Number(row!.round_id), attachments };
}

/** 提交执行结果：落库内核在 executionRecordWrite，手动提交与 AI 回填共用同一状态机。 */
export async function submitRecord(
  actor: ExecutionActor,
  input: RecordExecutionInput,
): Promise<{ id: number; current_state: Record<string, unknown>; record: any }> {
  const outcome = await recordExecution(asyncDb, input, actor ?? null);
  return { id: outcome.recordId, current_state: outcome.state, record: outcome.record };
}

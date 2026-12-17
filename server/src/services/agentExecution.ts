/**
 * AI 工具记录执行结果用例：快照 + 执行记录（agent 来源）+ 轮内状态 + 事件 + 草稿清理，单事务完成。
 * 事务边界在这里（§2.4）：仓储只做单表写入并接收 tx；权限/轮次状态校验在 AI 工具适配层前置。
 */
import { asyncDb, now } from '../db.js';
import { deleteExecutionDraft, findAnyRoundCaseExecution, findModuleName, insertExecRecord, insertExecutionEvent, upsertRoundCaseExecution } from '../modules/execution/index.js';

export interface AgentExecutionInput {
  roundId: number;
  caseId: number;
  versionId: number | null;
  caseRow: Record<string, any>;
  roundSnapshot: string | null;
  result: string;
  note: string;
  actualResult: string;
  reason: string;
  durationMs: number;
  defectId: number | null;
  executor: string;
  userKey: number | null;
}

export async function recordAgentExecution(
  input: AgentExecutionInput,
): Promise<{ recordId: number; versionNo: number }> {
  const previous = await findAnyRoundCaseExecution(input.roundId, input.caseId);
  const versionNo = Number(previous?.version_no || 0) + 1;
  const liveSnapshot = {
    title: input.caseRow.title,
    module: (await findModuleName(input.caseRow.module_id))?.name || '',
    priority: input.caseRow.priority,
    precondition: input.caseRow.precondition,
    steps: JSON.parse(input.caseRow.steps || '[]'),
    expected: input.caseRow.expected,
  };
  const snapshot = (() => {
    try {
      const parsed = JSON.parse(input.roundSnapshot || '{}');
      return Object.keys(parsed).length ? parsed : liveSnapshot;
    } catch {
      return liveSnapshot;
    }
  })();

  const recordId = await asyncDb.tx(async (tx) => {
    const id = await insertExecRecord({
      caseId: input.caseId,
      versionId: input.versionId,
      roundId: input.roundId,
      endpointId: null,
      executor: input.executor,
      result: input.result,
      durationMs: input.durationMs,
      note: input.note,
      defectUrl: null,
      defectId: input.defectId,
      snapshot: JSON.stringify(snapshot),
      attachments: '[]',
      executionMode: 'agent',
    }, tx);
    const state = {
      result: input.result,
      source: 'agent',
      executor_user_id: input.userKey,
      actual_result: input.actualResult,
      reason: input.reason,
      defect_id: input.defectId,
      latest_record_id: id,
      version_no: versionNo,
    };
    await upsertRoundCaseExecution({
      roundId: input.roundId,
      caseId: input.caseId,
      endpointId: null,
      result: state.result,
      source: state.source,
      executorUserId: state.executor_user_id,
      actualResult: state.actual_result,
      reason: state.reason,
      defectId: state.defect_id,
      latestRecordId: state.latest_record_id,
      versionNo: state.version_no,
      updatedAt: now(),
    }, tx);
    await insertExecutionEvent({
      roundId: input.roundId,
      caseId: input.caseId,
      endpointId: null,
      recordId: id,
      eventType: previous ? 'change' : 'submit',
      beforeJson: JSON.stringify(previous || {}),
      afterJson: JSON.stringify(state),
      actorUserId: input.userKey,
    }, tx);
    await deleteExecutionDraft(input.roundId, input.caseId, input.userKey ?? -1, tx);
    return id;
  });
  return { recordId, versionNo };
}

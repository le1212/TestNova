/**
 * 执行主域数据访问：轮次、轮内用例清单、执行记录、草稿、汇总、删除与事件留痕。
 * 只含 SQL 与行映射，不含 HTTP 语义与业务规则；函数末参统一接收 AsyncQueryable，
 * 便于服务层在 asyncDb.tx 事务内复用同一连接。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import type { RoundRow } from './roundCore.js';
export { findRoundById, summarizeRound } from './roundCore.js';
export type { RoundRow } from './roundCore.js';

export interface VersionRow {
  id: number;
  project_id: number;
  [key: string]: unknown;
}

export interface ExecutionDraftRow {
  id: number;
  round_id: number;
  case_id: number;
  user_id: number;
  note: string;
  defect_url: string;
  actual_result: string;
  attachments: string;
  defect_id: number | null;
  updated_at: string;
  [key: string]: unknown;
}

export interface ExecutionRecordRow {
  id: number;
  case_id: number;
  version_id: number | null;
  round_id: number;
  endpoint_id: number | null;
  result: string;
  execution_mode?: string | null;
  defect_id?: number | null;
  attachments?: string | null;
  snapshot?: string | null;
  [key: string]: unknown;
}

export async function findVersionByIdSync(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<VersionRow | undefined> {
  return database.get<VersionRow>(`SELECT * FROM versions WHERE id = ?`, [versionId]);
}

export { findRunningVersionRound } from './rounds.js';

/** 轮内用例清单：用例字段 + 三级模块名 + 版本用例负责人 + 轮次快照。 */
export async function listRoundCases(
  roundId: number,
  database: AsyncQueryable = asyncDb,
): Promise<any[]> {
  return database.all(`SELECT c.*, m1.name AS module_name,
        COALESCE(m3.name, m2.name, m1.name) AS module1_name,
        CASE WHEN m3.name IS NOT NULL THEN m2.name
             WHEN m2.name IS NOT NULL THEN m1.name
             ELSE NULL END AS module2_name,
        CASE WHEN m3.name IS NOT NULL THEN m1.name ELSE NULL END AS module3_name,
        vca.assignee_user_id,
        au.display_name AS assignee_name,
        rc.id AS rc_id, rc.snapshot AS round_snapshot
       FROM round_cases rc
       JOIN cases c ON c.id = rc.case_id
       LEFT JOIN modules m1 ON m1.id = c.module_id
       LEFT JOIN modules m2 ON m2.id = m1.parent_id
       LEFT JOIN modules m3 ON m3.id = m2.parent_id
       JOIN rounds rr ON rr.id = rc.round_id
       LEFT JOIN version_case_assignments vca ON vca.version_id = rr.version_id AND vca.case_id = rc.case_id
       LEFT JOIN users au ON au.id = vca.assignee_user_id
       WHERE rc.round_id = ? ORDER BY rc.sort, rc.id`, [roundId]);
}

/** 轮次执行记录摘要：不返回 attachments 正文，只给「是否非空」标志供前端判空。 */
export async function listRoundRecordSummaries(
  roundId: number,
  database: AsyncQueryable = asyncDb,
): Promise<any[]> {
  return database.all(
    `SELECT id, case_id, version_id, round_id, endpoint_id, executor, result, duration_ms, note, defect_url, defect_id, execution_mode, automation_run_id, executed_at, CASE WHEN COALESCE(TRIM(attachments), '') IN ('', '[]') THEN 0 ELSE 1 END AS has_attachments FROM exec_records WHERE round_id = ?`,
    [roundId],
  );
}

export async function listRoundCaseExecutionStates(
  roundId: number,
  database: AsyncQueryable = asyncDb,
): Promise<any[]> {
  return database.all(`SELECT * FROM round_case_execution WHERE round_id = ?`, [roundId]);
}

export async function findExecutionDraft(
  roundId: number,
  caseId: number,
  userId: number | null,
  database: AsyncQueryable = asyncDb,
): Promise<ExecutionDraftRow | undefined> {
  return database.get<ExecutionDraftRow>(
    `SELECT * FROM execution_drafts WHERE round_id = ? AND case_id = ? AND user_id = ?`,
    [roundId, caseId, userId],
  );
}

export async function upsertExecutionDraft(
  input: {
    roundId: number;
    caseId: number;
    userId: number | null;
    note: string;
    defectUrl: string;
    actualResult: string;
    attachments: string;
    defectId: number | null;
    updatedAt: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`
    INSERT INTO execution_drafts (round_id, case_id, user_id, note, defect_url, actual_result, attachments, defect_id, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(round_id, case_id, user_id) DO UPDATE SET note=excluded.note, defect_url=excluded.defect_url, actual_result=excluded.actual_result, attachments=excluded.attachments, defect_id=excluded.defect_id, updated_at=excluded.updated_at
  `, [input.roundId, input.caseId, input.userId, input.note, input.defectUrl, input.actualResult, input.attachments, input.defectId, input.updatedAt]);
}

export async function deleteExecutionDraft(
  roundId: number,
  caseId: number,
  userId: number | null,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `DELETE FROM execution_drafts WHERE round_id = ? AND case_id = ? AND user_id = ?`,
    [roundId, caseId, userId],
  );
}

/** 轮次执行汇总（按轮内用例口径；未执行按 unexecuted 计入）。 */

/** 指定轮次/用例/端实例的最新执行记录。 */
export async function findLatestRoundCaseRecord(
  roundId: number,
  caseId: number,
  endpointId: number | null,
  database: AsyncQueryable = asyncDb,
): Promise<ExecutionRecordRow | undefined> {
  return database.get<ExecutionRecordRow>(
    `SELECT * FROM exec_records WHERE round_id = ? AND case_id = ? AND COALESCE(endpoint_id, 0) = COALESCE(?, 0) ORDER BY id DESC LIMIT 1`,
    [roundId, caseId, endpointId],
  );
}

export async function findCaseProjectRef(
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number; project_id: number } | undefined> {
  return database.get<{ id: number; project_id: number }>(
    `SELECT id, project_id FROM cases WHERE id = ? AND deleted_at IS NULL`,
    [caseId],
  );
}

/** 用例跨轮次执行历史（执行页按用例取，不触发用例详情的知识库检索）。 */
export async function listCaseExecutionHistory(
  caseId: number,
  endpointId: number | null,
  database: AsyncQueryable = asyncDb,
): Promise<any[]> {
  const params: Array<number> = [caseId];
  const endpointCondition = endpointId === null ? '' : 'AND COALESCE(er.endpoint_id, 0) = ?';
  if (endpointId !== null) params.push(endpointId);
  return database.all(`SELECT er.id, er.case_id, er.version_id, er.round_id, er.endpoint_id, er.executor, er.result,
      er.duration_ms, er.note, er.defect_url, er.defect_id, er.execution_mode, er.executed_at,
      er.attachments, v.name AS version_name, r.name AS round_name,
      d.defect_no, d.status AS defect_status
     FROM exec_records er
     LEFT JOIN versions v ON v.id = er.version_id
     LEFT JOIN rounds r ON r.id = er.round_id
     LEFT JOIN defects d ON d.id = er.defect_id
     WHERE er.case_id = ? ${endpointCondition}
     ORDER BY er.executed_at DESC, er.id DESC LIMIT 50`, params);
}

export async function findExecutionRecordById(
  recordId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ExecutionRecordRow | undefined> {
  return database.get<ExecutionRecordRow>(`SELECT * FROM exec_records WHERE id = ?`, [recordId]);
}

export async function deleteExecutionRecord(
  recordId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`DELETE FROM exec_records WHERE id = ?`, [recordId]);
}

/** 删除记录后按剩余最新记录回写轮内实例状态（无记录回退 unexecuted）。 */
export async function updateRoundCaseExecutionAfterRecordDelete(
  input: {
    roundId: number;
    caseId: number;
    endpointId: number | null;
    result: string;
    source: string;
    latestRecordId: number | null;
    defectId: number | null;
    updatedAt: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE round_case_execution SET result = ?, source = ?, latest_record_id = ?, defect_id = ?, version_no = version_no + 1, updated_at = ? WHERE round_id = ? AND case_id = ? AND COALESCE(endpoint_id, 0) = COALESCE(?, 0)`,
    [input.result, input.source, input.latestRecordId, input.defectId, input.updatedAt, input.roundId, input.caseId, input.endpointId],
  );
}

export async function insertExecutionEvent(
  input: {
    roundId: number;
    caseId: number;
    endpointId: number | null;
    recordId: number | null;
    eventType: string;
    beforeJson: string;
    afterJson: string;
    actorUserId: number | null;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT INTO execution_events (round_id, case_id, endpoint_id, record_id, event_type, before_json, after_json, actor_user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [input.roundId, input.caseId, input.endpointId, input.recordId, input.eventType, input.beforeJson, input.afterJson, input.actorUserId],
  );
}

/** 记录删除时软删其附件绑定（按引用计数决定是否物理删文件由上层处理）。 */
export async function markExecutionAttachmentDeleted(
  recordId: number,
  storageKey: string,
  deletedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE execution_attachments SET deleted_at = ? WHERE record_id = ? AND storage_key = ? AND deleted_at IS NULL`,
    [deletedAt, recordId, storageKey],
  );
}

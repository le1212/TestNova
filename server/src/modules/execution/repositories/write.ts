/**
 * 执行写入域数据访问：执行记录状态机、附件事务绑定、AI 回填草稿与执行期用例维护的 SQL 与行映射。
 *
 * 异步函数末参可注入 AsyncQueryable，便于服务层在 asyncDb.tx 事务内复用同一连接。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export interface ExecRecordInsertInput {
  caseId: number;
  versionId: number | null;
  roundId: number;
  endpointId: number | null;
  executor: string;
  result: string;
  durationMs: number;
  note: string;
  defectUrl: string | null;
  defectId: number | null;
  snapshot: string;
  attachments: string;
  /** 记录来源：人工提交 'manual'，MCP 实测直写 'mcp'，AI 工具写入 'agent'。 */
  executionMode?: 'manual' | 'agent' | 'mcp';
}

export interface RoundCaseExecutionUpsertInput {
  roundId: number;
  caseId: number;
  endpointId: number | null;
  result: string;
  source: string;
  executorUserId: number | null;
  actualResult: string;
  reason: string;
  defectId: number | null;
  latestRecordId: number;
  versionNo: number;
  updatedAt: string;
}

export interface BackfillDraftInput {
  projectId: number;
  roundId: number;
  caseId: number;
  endpointId: number;
  result: string;
  reason: string;
  evidence: string;
  mcpClient: string | null;
  createdByUserId: number | null;
}

export interface BackfillDraftValuesInput {
  result: string;
  reason: string;
  evidence: string;
  updatedAt: string;
  createdByUserId: number | null;
  mcpClient: string | null;
}

export interface MaintenanceLogInput {
  roundId: number;
  caseId: number;
  userId: number | null;
  userName: string;
  beforeJson: string;
  afterJson: string;
  snapshotSynced: boolean;
  snapshotWritten: boolean;
  suggestionId: number | null;
}

export interface MaintenanceLogRow {
  id: number;
  before_json: string;
  after_json: string;
  user_name: string;
  created_at: string;
  snapshot_synced: number;
  suggestion_id: number | null;
}

export async function findRoundCaseRow(
  roundId: number,
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number; snapshot: string | null } | undefined> {
  return database.get<{ id: number; snapshot: string | null }>(
    `SELECT id, snapshot FROM round_cases WHERE round_id = ? AND case_id = ?`,
    [roundId, caseId],
  );
}

export async function findModuleName(
  moduleId: number | null,
  database: AsyncQueryable = asyncDb,
): Promise<{ name: string } | undefined> {
  if (moduleId === null) return undefined;
  return database.get<{ name: string }>(`SELECT name FROM modules WHERE id = ?`, [moduleId]);
}

/** 当前执行实例状态行（未登记端与 NULL 等价）。 */
export async function findCurrentExecutionRow(
  roundId: number,
  caseId: number,
  endpointId: number | null,
  database: AsyncQueryable = asyncDb,
): Promise<any> {
  return database.get(
    `SELECT * FROM round_case_execution WHERE round_id = ? AND case_id = ? AND COALESCE(endpoint_id, 0) = COALESCE(?, 0)`,
    [roundId, caseId, endpointId],
  );
}

export async function insertExecRecord(
  input: ExecRecordInsertInput,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO exec_records (case_id, version_id, round_id, endpoint_id, executor, result, duration_ms, note, defect_url, defect_id, snapshot, attachments, execution_mode)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.caseId,
      input.versionId,
      input.roundId,
      input.endpointId,
      input.executor,
      input.result,
      input.durationMs,
      input.note,
      input.defectUrl,
      input.defectId,
      input.snapshot,
      input.attachments,
      input.executionMode ?? 'manual',
    ],
  );
  return Number(result.lastInsertRowid);
}

/** 轮次内用例的最新执行状态行（不区分端；AI 工具记录结果时的历史口径）。 */
export async function findAnyRoundCaseExecution(
  roundId: number,
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Record<string, any> | undefined> {
  return database.get<Record<string, any>>(
    `SELECT * FROM round_case_execution WHERE round_id = ? AND case_id = ?`,
    [roundId, caseId],
  );
}

export async function upsertRoundCaseExecution(
  input: RoundCaseExecutionUpsertInput,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `
    INSERT INTO round_case_execution (round_id, case_id, endpoint_id, result, source, executor_user_id, actual_result, reason, defect_id, latest_record_id, version_no, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(round_id, case_id, COALESCE(endpoint_id, 0)) DO UPDATE SET result=excluded.result, source=excluded.source, executor_user_id=excluded.executor_user_id, actual_result=excluded.actual_result, reason=excluded.reason, defect_id=excluded.defect_id, latest_record_id=excluded.latest_record_id, version_no=round_case_execution.version_no + 1, updated_at=excluded.updated_at
  `,
    [
      input.roundId,
      input.caseId,
      input.endpointId,
      input.result,
      input.source,
      input.executorUserId,
      input.actualResult,
      input.reason,
      input.defectId,
      input.latestRecordId,
      input.versionNo,
      input.updatedAt,
    ],
  );
}

export async function bindExecutionAttachment(
  token: string,
  roundId: number,
  caseId: number,
  recordId: number,
  boundAt: string,
  userId: number | null,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE execution_attachments SET round_id = ?, case_id = ?, record_id = ?, bound_at = ? WHERE temp_token = ? AND created_by_user_id = ? AND deleted_at IS NULL`,
    [roundId, caseId, recordId, boundAt, token, userId],
  );
}

export async function listBoundAttachments(
  recordId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ stored_name: string; filename: string; mime: string; size: number }>> {
  return database.all<{ stored_name: string; filename: string; mime: string; size: number }>(
    `SELECT storage_key AS stored_name, filename, mime, size FROM execution_attachments WHERE record_id = ? AND deleted_at IS NULL ORDER BY id`,
    [recordId],
  );
}

export async function updateExecRecordAttachments(
  recordId: number,
  attachments: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`UPDATE exec_records SET attachments = ? WHERE id = ?`, [attachments, recordId]);
}

export async function findExecRecordDetail(
  recordId: number,
  database: AsyncQueryable = asyncDb,
): Promise<any> {
  return database.get(
    `SELECT er.*, v.name AS version_name, r.name AS round_name, d.defect_no, d.status AS defect_status
     FROM exec_records er
     LEFT JOIN versions v ON v.id = er.version_id
     LEFT JOIN rounds r ON r.id = er.round_id
     LEFT JOIN defects d ON d.id = er.defect_id
     WHERE er.id = ?`,
    [recordId],
  );
}

export async function findPendingBackfillDraft(
  roundId: number,
  caseId: number,
  endpointId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number } | undefined> {
  return database.get<{ id: number }>(
    `SELECT id FROM execution_backfill_drafts WHERE round_id = ? AND case_id = ? AND endpoint_id = ? AND status = 'pending'`,
    [roundId, caseId, endpointId],
  );
}

export async function updateBackfillDraftValues(
  draftId: number,
  input: BackfillDraftValuesInput,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE execution_backfill_drafts SET proposed_result = ?, reason = ?, evidence = ?, updated_at = ?, created_by_user_id = COALESCE(?, created_by_user_id), mcp_client = COALESCE(?, mcp_client) WHERE id = ?`,
    [input.result, input.reason, input.evidence, input.updatedAt, input.createdByUserId, input.mcpClient, draftId],
  );
}

export async function insertBackfillDraft(
  input: BackfillDraftInput,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO execution_backfill_drafts (project_id, round_id, case_id, endpoint_id, proposed_result, reason, evidence, mcp_client, created_by_user_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.projectId,
      input.roundId,
      input.caseId,
      input.endpointId,
      input.result,
      input.reason,
      input.evidence,
      input.mcpClient,
      input.createdByUserId,
    ],
  );
  return Number(result.lastInsertRowid);
}

export async function listBackfillDrafts(
  roundId: number,
  status: 'pending' | 'applied' | 'rejected' | undefined,
  database: AsyncQueryable = asyncDb,
): Promise<any[]> {
  const conditions = ['d.round_id = ?'];
  const params: Array<string | number> = [roundId];
  conditions.push(status ? 'd.status = ?' : `d.status IN ('pending', 'applied', 'rejected')`);
  if (status) params.push(status);
  return database.all(
    `SELECT d.id, d.round_id, d.case_id, d.endpoint_id, d.proposed_result, d.reason, d.evidence, d.status,
       d.mcp_client, d.created_at, d.updated_at, d.decided_at, d.reject_reason,
       c.title AS case_title, c.external_id, c.priority,
       COALESCE(e.name, CASE WHEN d.endpoint_id = 0 THEN '不分端' ELSE NULL END, '已停用端') AS endpoint_name,
       rce.result AS current_result, rce.version_no AS current_version_no
     FROM execution_backfill_drafts d
     JOIN cases c ON c.id = d.case_id
     LEFT JOIN project_endpoints e ON e.id = d.endpoint_id
     LEFT JOIN round_case_execution rce ON rce.round_id = d.round_id AND rce.case_id = d.case_id AND COALESCE(rce.endpoint_id, 0) = d.endpoint_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY CASE d.status WHEN 'pending' THEN 0 ELSE 1 END, d.updated_at DESC, d.id DESC`,
    params,
  );
}

export async function findBackfillDraftRoundId(
  draftId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ round_id: number } | undefined> {
  return database.get<{ round_id: number }>(
    `SELECT round_id FROM execution_backfill_drafts WHERE id = ?`,
    [draftId],
  );
}

export async function findBackfillDraftById(
  draftId: number,
  database: AsyncQueryable = asyncDb,
): Promise<any> {
  return database.get(`SELECT * FROM execution_backfill_drafts WHERE id = ?`, [draftId]);
}

export async function markBackfillDraftApplied(
  draftId: number,
  recordId: number,
  userId: number | null,
  decidedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE execution_backfill_drafts SET status = 'applied', applied_record_id = ?, decided_by_user_id = ?, decided_at = ?, updated_at = ? WHERE id = ?`,
    [recordId, userId, decidedAt, decidedAt, draftId],
  );
}

export async function rejectBackfillDraftRow(
  draftId: number,
  userId: number | null,
  rejectReason: string | null,
  decidedAt: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE execution_backfill_drafts SET status = 'rejected', decided_by_user_id = ?, decided_at = ?, reject_reason = ?, updated_at = ? WHERE id = ? AND status = 'pending'`,
    [userId, decidedAt, rejectReason, decidedAt, draftId],
  );
  return result.changes;
}

/* ---------- 执行页维护/指令上下文 ---------- */

export async function findRoundStatus(
  roundId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number; status: string } | undefined> {
  return database.get<{ id: number; status: string }>(
    `SELECT id, status FROM rounds WHERE id = ?`,
    [roundId],
  );
}

export async function findInstructionRound(
  roundId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number; created_at: string } | undefined> {
  return database.get<{ id: number; created_at: string }>(
    `SELECT id, created_at FROM rounds WHERE id = ?`,
    [roundId],
  );
}

export async function findRoundCaseSnapshot(
  roundId: number,
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ snapshot: string | null } | undefined> {
  return database.get<{ snapshot: string | null }>(
    `SELECT snapshot FROM round_cases WHERE round_id = ? AND case_id = ?`,
    [roundId, caseId],
  );
}

export async function countExecutedInstances(
  roundId: number,
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const row = await database.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM round_case_execution
     WHERE round_id = ? AND case_id = ? AND COALESCE(result, 'unexecuted') <> 'unexecuted'`,
    [roundId, caseId],
  );
  return Number(row?.n || 0);
}

export async function countExecRecords(
  roundId: number,
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const row = await database.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM exec_records WHERE round_id = ? AND case_id = ?`,
    [roundId, caseId],
  );
  return Number(row?.n || 0);
}

export async function findSuggestionStatus(
  suggestionId: number,
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number; status: string } | undefined> {
  return database.get<{ id: number; status: string }>(
    `SELECT id, status FROM case_ai_suggestions WHERE id = ? AND case_id = ?`,
    [suggestionId, caseId],
  );
}

export async function findCaseUpdatedAt(
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ updated_at?: string } | undefined> {
  return database.get<{ updated_at?: string }>(`SELECT updated_at FROM cases WHERE id = ?`, [caseId]);
}

const CASE_CONTENT_UPDATE_SQL = `UPDATE cases SET title = ?, precondition = ?, steps = ?, expected = ?, updated_at = datetime('now','localtime') WHERE id = ?`;

export async function updateCaseContent(
  caseId: number,
  content: { title: string; precondition: string; steps: string; expected: string },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(CASE_CONTENT_UPDATE_SQL, [content.title, content.precondition, content.steps, content.expected, caseId]);
}

export async function updateRoundCaseSnapshot(
  roundId: number,
  caseId: number,
  snapshot: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE round_cases SET snapshot = ? WHERE round_id = ? AND case_id = ?`,
    [snapshot, roundId, caseId],
  );
}

export async function applySuggestion(
  suggestionId: number,
  caseId: number,
  appliedByUserId: number | null,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `UPDATE case_ai_suggestions SET status = 'applied', applied_by_user_id = ?, applied_at = datetime('now','localtime')
     WHERE id = ? AND case_id = ? AND status = 'draft'`,
    [appliedByUserId, suggestionId, caseId],
  );
  return Number(result.changes);
}

export async function insertMaintenanceLog(
  input: MaintenanceLogInput,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO execution_case_maintenance_logs
       (round_id, case_id, user_id, user_name, before_json, after_json, snapshot_synced, snapshot_written, suggestion_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.roundId,
      input.caseId,
      input.userId,
      input.userName,
      input.beforeJson,
      input.afterJson,
      input.snapshotSynced ? 1 : 0,
      input.snapshotWritten ? 1 : 0,
      input.suggestionId,
    ],
  );
  return Number(result.lastInsertRowid);
}

export async function findLatestMaintenanceLog(
  roundId: number,
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<MaintenanceLogRow | undefined> {
  return database.get<MaintenanceLogRow>(
    `SELECT id, before_json, after_json, user_name, created_at, snapshot_synced, suggestion_id
     FROM execution_case_maintenance_logs
     WHERE round_id = ? AND case_id = ? AND undone_at IS NULL
     ORDER BY id DESC LIMIT 1`,
    [roundId, caseId],
  );
}

export async function markMaintenanceUndone(
  logId: number,
  userId: number | null,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE execution_case_maintenance_logs SET undone_at = datetime('now','localtime'), undone_by_user_id = ? WHERE id = ?`,
    [userId, logId],
  );
}

export async function findRequirementPointContext(
  pointId: number,
  database: AsyncQueryable = asyncDb,
): Promise<any> {
  return database.get(
    `SELECT p.id, p.title, p.description, p.updated_at,
      r.name AS document_name, r.version AS document_version, r.updated_at AS document_updated_at
     FROM requirement_points p LEFT JOIN requirements r ON r.id = p.requirement_id
     WHERE p.id = ?`,
    [pointId],
  );
}

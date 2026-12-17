/** 执行证据改稿的数据访问：用例快照、执行记录、事件结果与轮次快照。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export interface ExecutionEvidenceCaseRow {
  id: number;
  project_id: number;
  title: string;
  precondition: string | null;
  steps: string | null;
  expected: string | null;
}

export interface ExecutionRecordRow {
  id: number;
  case_id: number;
  round_id: number | null;
  version_id: number | null;
  endpoint_id: number | null;
  executor: string | null;
  result: string;
  note: string | null;
  defect_id: number | null;
  execution_mode: string | null;
  executed_at: string;
  version_name: string | null;
  round_name: string | null;
  endpoint_name: string | null;
  defect_no: string | null;
  defect_status: string | null;
}

export interface ExecutionOutcomeRow {
  record_id: number | null;
  after_json: string | null;
}

export interface RoundSnapshotRow {
  round_id: number;
  snapshot: string | null;
}

const RECORD_SELECT = `SELECT er.id, er.case_id, er.round_id, er.version_id, er.endpoint_id, er.executor,
  er.result, er.note, er.defect_id, er.execution_mode, er.executed_at,
  v.name AS version_name, r.name AS round_name, e.name AS endpoint_name,
  d.defect_no, d.status AS defect_status
 FROM exec_records er
 LEFT JOIN versions v ON v.id = er.version_id
 LEFT JOIN rounds r ON r.id = er.round_id
 LEFT JOIN project_endpoints e ON e.id = er.endpoint_id
 LEFT JOIN defects d ON d.id = er.defect_id`;

function placeholders(values: readonly unknown[]): string {
  return values.map(() => '?').join(',');
}

export async function findExecutionEvidenceCase(
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ExecutionEvidenceCaseRow | undefined> {
  return database.get<ExecutionEvidenceCaseRow>(
    `SELECT id, project_id, title, precondition, steps, expected FROM cases WHERE id = ? AND deleted_at IS NULL`,
    [caseId],
  );
}

export async function findExecutionRecord(
  recordId: number,
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ExecutionRecordRow | undefined> {
  return database.get<ExecutionRecordRow>(
    `${RECORD_SELECT} WHERE er.id = ? AND er.case_id = ?`,
    [recordId, caseId],
  );
}

export async function listExecutionRecordHistory(
  caseId: number,
  recordId: number,
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<ExecutionRecordRow[]> {
  return database.all<ExecutionRecordRow>(
    `${RECORD_SELECT} WHERE er.case_id = ? AND er.id <= ? ORDER BY er.id DESC LIMIT ${Number(limit)}`,
    [caseId, recordId],
  );
}

/** 实际表现/阻塞原因只在 execution_events.after_json 里；按 record 取最新一条事件。 */
export async function listExecutionOutcomes(
  recordIds: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<ExecutionOutcomeRow[]> {
  if (!recordIds.length) return [];
  return database.all<ExecutionOutcomeRow>(
    `SELECT record_id, after_json FROM execution_events
     WHERE record_id IN (${placeholders(recordIds)})
     ORDER BY id DESC`,
    [...recordIds],
  );
}

export async function listRoundSnapshots(
  caseId: number,
  roundIds: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<RoundSnapshotRow[]> {
  if (!roundIds.length) return [];
  return database.all<RoundSnapshotRow>(
    `SELECT round_id, snapshot FROM round_cases WHERE case_id = ? AND round_id IN (${placeholders(roundIds)})`,
    [caseId, ...roundIds],
  );
}

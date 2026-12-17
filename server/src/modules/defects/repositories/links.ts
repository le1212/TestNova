/** 缺陷仓储 · 关联写入/执行记录/节点流转/批量读写/关注者读。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import { placeholders } from './sql.js';
import type { DefectRow, DefectTransitionValues } from './types.js';

export async function insertDefectCase(defectId: number, caseId: number, relationType: string, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = await database.run(
    `INSERT OR IGNORE INTO defect_cases (defect_id, case_id, relation_type) VALUES (?, ?, ?)`,
    [defectId, caseId, relationType],
  );
  return Number(result.changes);
}

export async function insertDefectExecRecord(defectId: number, execRecordId: number, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = await database.run(
    `INSERT OR IGNORE INTO defect_exec_records (defect_id, exec_record_id) VALUES (?, ?)`,
    [defectId, execRecordId],
  );
  return Number(result.changes);
}

export async function linkExecRecordToDefect(defectId: number, execRecordId: number, defectUrl: string, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(`UPDATE exec_records SET defect_id = ?, defect_url = ? WHERE id = ?`, [defectId, defectUrl, execRecordId]);
}

export async function insertDefectVersion(defectId: number, versionId: number, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = await database.run(`INSERT OR IGNORE INTO defect_versions (defect_id, version_id) VALUES (?, ?)`, [defectId, versionId]);
  return Number(result.changes);
}

export async function insertDefectRequirement(
  defectId: number,
  requirementId: number | null,
  requirementPointId: number | null,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT OR IGNORE INTO defect_requirements (defect_id, requirement_id, requirement_point_id) VALUES (?, ?, ?)`,
    [defectId, requirementId, requirementPointId],
  );
}

export async function insertDefectNodeAssignment(input: {
  defectId: number;
  fromStatus: string | null;
  toStatus: string;
  assignedByUserId: number | null;
  assignedToUserId: number | null;
  inputJson: string;
  enteredAt?: string;
}, database: AsyncQueryable = asyncDb): Promise<void> {
  if (input.enteredAt) {
    await database.run(
      `INSERT INTO defect_node_assignments (defect_id, from_status, to_status, assigned_by_user_id, assigned_to_user_id, input_json, entered_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [input.defectId, input.fromStatus, input.toStatus, input.assignedByUserId, input.assignedToUserId, input.inputJson, input.enteredAt],
    );
    return;
  }
  await database.run(
    `INSERT INTO defect_node_assignments (defect_id, from_status, to_status, assigned_by_user_id, assigned_to_user_id, input_json) VALUES (?, ?, ?, ?, ?, ?)`,
    [input.defectId, input.fromStatus, input.toStatus, input.assignedByUserId, input.assignedToUserId, input.inputJson],
  );
}

export async function findOpenNodeAssignment(defectId: number, database: AsyncQueryable = asyncDb): Promise<{ id?: number } | undefined> {
  return database.get<{ id?: number }>(
    `SELECT id FROM defect_node_assignments WHERE defect_id = ? AND completed_at IS NULL ORDER BY id DESC LIMIT 1`,
    [defectId],
  );
}

export async function completeNodeAssignment(id: number, completedAt: string, completionJson: string, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(
    `UPDATE defect_node_assignments SET completed_at = ?, completion_json = ? WHERE id = ?`,
    [completedAt, completionJson, id],
  );
}

export async function updateDefectTransition(values: DefectTransitionValues, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = await database.run(
    `UPDATE defects SET title = ?, description = ?, severity = ?, priority = ?, status = ?, defect_type = ?, environment = ?, assignee_user_id = ?, verifier_user_id = ?, resolution = ?, resolution_type = ?, found_in_version_id = ?, fixed_in_version_id = ?, target_fix_date = ?, duplicate_of_defect_id = ?, labels = ?, snapshot = ?, custom_fields = ?, resolver_user_id = ?, resolved_at = ?, verification_note = ?, verified_at = ?, first_response_at = ?, in_progress_at = ?, verification_cycle = ?, reopened_at = ?, reopen_reason = ?, sla_paused_seconds = ?, sla_paused_at = ?, updated_at = ? WHERE id = ?`,
    [
      values.title,
      values.description,
      values.severity,
      values.priority,
      values.status,
      values.defectType,
      values.environment,
      values.assigneeUserId,
      values.verifierUserId,
      values.resolution,
      values.resolutionType,
      values.foundInVersionId,
      values.fixedInVersionId,
      values.targetFixDate,
      values.duplicateOfDefectId,
      values.labels,
      values.snapshot,
      values.customFields,
      values.resolverUserId,
      values.resolvedAt,
      values.verificationNote,
      values.verifiedAt,
      values.firstResponseAt,
      values.inProgressAt,
      values.verificationCycle,
      values.reopenedAt,
      values.reopenReason,
      values.slaPausedSeconds,
      values.slaPausedAt,
      values.updatedAt,
      values.id,
    ],
  );
  return result.changes;
}

export async function mergeDefectLinks(sourceId: number, targetId: number, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(
    `INSERT OR IGNORE INTO defect_cases (defect_id, case_id, relation_type) SELECT ?, case_id, relation_type FROM defect_cases WHERE defect_id = ?`,
    [targetId, sourceId],
  );
  await database.run(
    `INSERT OR IGNORE INTO defect_exec_records (defect_id, exec_record_id) SELECT ?, exec_record_id FROM defect_exec_records WHERE defect_id = ?`,
    [targetId, sourceId],
  );
  await database.run(
    `INSERT OR IGNORE INTO defect_versions (defect_id, version_id) SELECT ?, version_id FROM defect_versions WHERE defect_id = ?`,
    [targetId, sourceId],
  );
  await database.run(
    `INSERT OR IGNORE INTO defect_requirements (defect_id, requirement_id, requirement_point_id) SELECT ?, requirement_id, requirement_point_id FROM defect_requirements WHERE defect_id = ?`,
    [targetId, sourceId],
  );
}

export async function countProjectVersions(projectId: number, database: AsyncQueryable = asyncDb): Promise<number> {
  const row = await database.get<{ count?: number }>(`SELECT COUNT(*) AS count FROM versions WHERE project_id = ?`, [projectId]);
  return Number(row?.count || 0);
}

/* ---------------- 执行记录转缺陷 ---------------- */

export async function findExecRecordWithCase(recordId: number, database: AsyncQueryable = asyncDb): Promise<DefectRow | undefined> {
  return database.get<DefectRow>(
    `SELECT er.*, c.project_id, c.title AS case_title, c.external_id, c.requirement_point_id, c.precondition, c.steps AS case_steps, c.expected, c.custom,
      v.name AS version_name, r.name AS round_name
    FROM exec_records er JOIN cases c ON c.id = er.case_id
    LEFT JOIN versions v ON v.id = er.version_id LEFT JOIN rounds r ON r.id = er.round_id
    WHERE er.id = ?`,
    [recordId],
  );
}

export async function linkExecRecordFromExecution(defectId: number, execRecordId: number, defectUrl: string, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(`UPDATE exec_records SET defect_id = ?, defect_url = ? WHERE id = ?`, [defectId, defectUrl, execRecordId]);
}

export async function updateRoundCaseExecutionDefect(
  roundId: number,
  caseId: number,
  recordId: number,
  defectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE round_case_execution SET defect_id = ?, updated_at = datetime('now','localtime') WHERE round_id = ? AND case_id = ? AND latest_record_id = ?`,
    [defectId, roundId, caseId, recordId],
  );
}

export async function insertExecutionEvent(input: {
  roundId: number;
  caseId: number;
  recordId: number;
  eventType: string;
  beforeJson: string;
  afterJson: string;
  actorUserId: number | null;
}, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(
    `INSERT INTO execution_events (round_id, case_id, record_id, event_type, before_json, after_json, actor_user_id) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [input.roundId, input.caseId, input.recordId, input.eventType, input.beforeJson, input.afterJson, input.actorUserId],
  );
}

export async function listDefectLinkOptions(projectId: number, database: AsyncQueryable = asyncDb): Promise<{
  cases: DefectRow[];
  executions: DefectRow[];
  versions: DefectRow[];
  requirements: DefectRow[];
}> {
  const cases = await database.all<DefectRow>(
    `SELECT id, external_id, title FROM cases WHERE project_id = ? AND deleted_at IS NULL ORDER BY id DESC LIMIT 200`,
    [projectId],
  );
  const executions = await database.all<DefectRow>(
    `SELECT er.id, er.case_id, er.result, er.executed_at, c.title AS case_title, e.name AS endpoint_name
     FROM exec_records er JOIN cases c ON c.id = er.case_id
     LEFT JOIN project_endpoints e ON e.id = er.endpoint_id
     WHERE c.project_id = ? ORDER BY er.id DESC LIMIT 200`,
    [projectId],
  );
  const versions = await database.all<DefectRow>(
    `SELECT id, name, code FROM versions WHERE project_id = ? ORDER BY id DESC`,
    [projectId],
  );
  const requirements = await database.all<DefectRow>(
    `SELECT id, name FROM requirements WHERE project_id = ? ORDER BY id DESC LIMIT 200`,
    [projectId],
  );
  return { cases, executions, versions, requirements };
}

/* ---------------- 批量与订阅 ---------------- */

export async function listDefectsByIds(ids: number[], database: AsyncQueryable = asyncDb): Promise<DefectRow[]> {
  if (!ids.length) return [];
  return database.all<DefectRow>(
    `SELECT * FROM defects WHERE id IN (${placeholders(ids)}) AND deleted_at IS NULL`,
    ids,
  );
}

export async function listDefectBatchStates(ids: number[], database: AsyncQueryable = asyncDb): Promise<DefectRow[]> {
  if (!ids.length) return [];
  return database.all<DefectRow>(
    `SELECT id, project_id, assignee_user_id FROM defects WHERE id IN (${placeholders(ids)}) AND deleted_at IS NULL`,
    ids,
  );
}

export async function updateDefectBatchFields(input: {
  id: number;
  assigneeUserId: number | null;
  verifierUserId: number | null;
  targetFixDate: string | null;
  priority: string;
  labels: string;
  updatedAt: string;
}, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(
    `UPDATE defects SET assignee_user_id = ?, verifier_user_id = ?, target_fix_date = ?, priority = ?, labels = ?, updated_at = ? WHERE id = ?`,
    [input.assigneeUserId, input.verifierUserId, input.targetFixDate, input.priority, input.labels, input.updatedAt, input.id],
  );
}

export async function listDefectWatchers(defectId: number, database: AsyncQueryable = asyncDb): Promise<DefectRow[]> {
  return database.all<DefectRow>(
    `SELECT u.id, u.username, u.display_name, dw.created_at
     FROM defect_watchers dw JOIN users u ON u.id = dw.user_id
     WHERE dw.defect_id = ? ORDER BY dw.created_at`,
    [defectId],
  );
}

export async function listDefectWatcherIds(defectId: number, excludeUserId: number, database: AsyncQueryable = asyncDb): Promise<number[]> {
  const rows = await database.all<{ user_id: number }>(
    `SELECT user_id FROM defect_watchers WHERE defect_id = ? AND user_id != ?`,
    [defectId, excludeUserId],
  );
  return rows.map((row) => Number(row.user_id));
}

export async function insertWatcherIfEligible(defectId: number, userId: number, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(
    `INSERT OR IGNORE INTO defect_watchers (defect_id, user_id) SELECT ?, id FROM users WHERE id = ? AND role IN ('admin','member')`,
    [defectId, userId],
  );
}


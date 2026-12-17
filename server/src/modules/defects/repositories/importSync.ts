/** 缺陷仓储 · 导入管线数据访问：上下文预载、批次/缺陷写入与撤销判定。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import { listProjectModuleBriefRows } from '../../modtree/public.js';
import type { DefectRow } from './types.js';
import { UPDATE_DEFECT_NUMBER_SQL } from './sql.js';

export interface DefectImportContextData {
  defectByExternal: Map<string, number>;
  userByName: Map<string, number>;
  versionIds: Map<string, { found: number | null; fixed: number | null }>;
  moduleByKey: Map<string, number>;
}

export async function loadDefectImportContext(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<DefectImportContextData> {
  const defectByExternal = new Map<string, number>();
  const defects = await database.all<{ id: number; external_no: string | null }>(
    `SELECT id, external_no FROM defects WHERE project_id = ? AND deleted_at IS NULL AND external_no IS NOT NULL AND external_no <> ''`,
    [projectId],
  );
  for (const row of defects) {
    const key = String(row.external_no ?? '').trim();
    if (key && !defectByExternal.has(key)) defectByExternal.set(key, Number(row.id));
  }
  const userByName = new Map<string, number>();
  const users = await database.all<{ id: number; username: string | null; display_name: string | null }>(
    `SELECT id, username, display_name FROM users WHERE role IN ('admin','member') ORDER BY id`,
  );
  for (const row of users) {
    for (const name of [row.display_name, row.username]) {
      const key = String(name ?? '').trim().toLowerCase();
      if (key && !userByName.has(key)) userByName.set(key, Number(row.id));
    }
  }
  const versionIds = new Map<string, { found: number | null; fixed: number | null }>();
  const versions = await database.all<{ id: number; name: string | null }>(
    `SELECT id, name FROM versions WHERE project_id = ? ORDER BY id`,
    [projectId],
  );
  for (const row of versions) {
    const key = String(row.name ?? '').trim().toLowerCase();
    const hit = versionIds.get(key) || { found: null, fixed: null };
    if (hit.found === null) hit.found = Number(row.id);
    hit.fixed = Number(row.id);
    versionIds.set(key, hit);
  }
  const moduleByKey = new Map<string, number>();
  for (const row of await listProjectModuleBriefRows(projectId, database)) {
    moduleByKey.set(`${row.parent_id ?? ''}|${String(row.name).trim()}`, Number(row.id));
  }
  return { defectByExternal, userByName, versionIds, moduleByKey };
}

export async function findDefectProjectCode(projectId: number, database: AsyncQueryable = asyncDb): Promise<string | undefined> {
  const row = await database.get<{ code?: string }>(`SELECT code FROM projects WHERE id = ?`, [projectId]);
  return row?.code;
}

export async function insertDefectImportBatch(
  input: {
    projectId: number;
    sessionId: string | null;
    filename: string;
    total: number;
    mapping: string;
    createdBy: number | null;
    createdByName: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const batch = await database.run(
    `INSERT INTO import_batches (project_id, session_id, filename, total, mapping, created_by, created_by_name, kind) VALUES (?, ?, ?, ?, ?, ?, ?, 'defect')`,
    [input.projectId, input.sessionId, input.filename, input.total, input.mapping, input.createdBy, input.createdByName],
  );
  return Number(batch.lastInsertRowid);
}

export async function insertImportedDefect(
  input: {
    projectId: number;
    defectNo: string;
    externalNo: string | null;
    title: string;
    description: string;
    severity: string;
    priority: string;
    defectType: string;
    environment: string | null;
    reporterUserId: number | null;
    assigneeUserId: number | null;
    snapshot: string;
    foundInVersionId: number | null;
    targetFixDate: string | null;
    labels: string;
    importBatchId: number;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const insertedRow = await database.run(
    `INSERT INTO defects (project_id, defect_no, external_no, title, description, severity, priority, status, defect_type, environment,
      reporter_user_id, assignee_user_id, source, snapshot, found_in_version_id, target_fix_date, labels, import_batch_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'import', ?, ?, ?, ?, ?, datetime('now','localtime'), datetime('now','localtime'))`,
    [
      input.projectId,
      input.defectNo,
      input.externalNo,
      input.title,
      input.description,
      input.severity,
      input.priority,
      'new',
      input.defectType,
      input.environment,
      input.reporterUserId,
      input.assigneeUserId,
      input.snapshot,
      input.foundInVersionId,
      input.targetFixDate,
      input.labels,
      input.importBatchId,
    ],
  );
  return Number(insertedRow.lastInsertRowid);
}

export async function updateImportedDefectNumber(id: number, defectNo: string, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(UPDATE_DEFECT_NUMBER_SQL, [defectNo, id]);
}

export async function findDefectImportSnapshot(id: number, database: AsyncQueryable = asyncDb): Promise<DefectRow | undefined> {
  return database.get<DefectRow>(
    `SELECT external_no, title, description, severity, priority, defect_type, environment, assignee_user_id, snapshot, found_in_version_id, fixed_in_version_id, target_fix_date, labels, updated_at FROM defects WHERE id = ?`,
    [id],
  );
}

export async function updateImportedDefect(
  input: {
    id: number;
    externalNo: string | null;
    title: string;
    description: string;
    severity: string;
    priority: string;
    defectType: string;
    environment: string | null;
    assigneeUserId: number | null;
    snapshot: string;
    foundInVersionId: number | null;
    fixedInVersionId: number | null;
    targetFixDate: string | null;
    labels: string;
    importBatchId: number;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE defects SET external_no = ?, title = ?, description = ?, severity = ?, priority = ?, defect_type = ?, environment = ?,
      assignee_user_id = ?, snapshot = ?, found_in_version_id = ?, fixed_in_version_id = ?, target_fix_date = ?, labels = ?,
      import_batch_id = ?, updated_at = datetime('now','localtime')
     WHERE id = ?`,
    [
      input.externalNo,
      input.title,
      input.description,
      input.severity,
      input.priority,
      input.defectType,
      input.environment,
      input.assigneeUserId,
      input.snapshot,
      input.foundInVersionId,
      input.fixedInVersionId,
      input.targetFixDate,
      input.labels,
      input.importBatchId,
      input.id,
    ],
  );
}

export async function insertImportedDefectNode(
  input: { defectId: number; toStatus: string; assignedByUserId: number | null; assignedToUserId: number | null; inputJson: string },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT INTO defect_node_assignments (defect_id, from_status, to_status, assigned_by_user_id, assigned_to_user_id, input_json, completed_at)
     VALUES (?, 'new', ?, ?, ?, ?, datetime('now','localtime'))`,
    [input.defectId, input.toStatus, input.assignedByUserId, input.assignedToUserId, input.inputJson],
  );
}

export async function applyImportedDefectStatus(
  input: { defectId: number; status: string; resolutionType: string | null },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE defects SET status = ?,
      resolution_type = CASE WHEN ? = 'resolved' THEN ? ELSE resolution_type END,
      resolved_at = CASE WHEN ? IN ('resolved','closed') THEN datetime('now','localtime') ELSE resolved_at END,
      resolution = CASE WHEN ? = 'resolved' THEN ? ELSE resolution END WHERE id = ?`,
    [
      input.status,
      input.status,
      input.resolutionType,
      input.status,
      input.status,
      input.resolutionType,
      input.defectId,
    ],
  );
}

export async function findDefectImportBatch(batchId: number, database: AsyncQueryable = asyncDb): Promise<DefectRow | undefined> {
  return database.get<DefectRow>(`SELECT id, undo_data, kind FROM import_batches WHERE id = ?`, [batchId]);
}

export async function findDefectInImportBatch(id: number, batchId: number, database: AsyncQueryable = asyncDb): Promise<boolean> {
  return Boolean(await database.get(`SELECT 1 FROM defects WHERE id = ? AND import_batch_id = ?`, [id, batchId]));
}

export async function findDefectImportCurrentStamp(id: number, batchId: number, database: AsyncQueryable = asyncDb): Promise<DefectRow | undefined> {
  return database.get<DefectRow>(`SELECT updated_at FROM defects WHERE id = ? AND import_batch_id = ?`, [id, batchId]);
}

export async function defectHasComments(defectId: number, database: AsyncQueryable = asyncDb): Promise<boolean> {
  return Boolean(await database.get(`SELECT 1 FROM defect_comments WHERE defect_id = ? LIMIT 1`, [defectId]));
}

export async function defectHasNonImportEvents(defectId: number, database: AsyncQueryable = asyncDb): Promise<boolean> {
  return Boolean(await database.get(`SELECT 1 FROM defect_events WHERE defect_id = ? AND action != 'import' LIMIT 1`, [defectId]));
}

export async function defectHasAttachments(defectId: number, database: AsyncQueryable = asyncDb): Promise<boolean> {
  return Boolean(await database.get(`SELECT 1 FROM defect_attachments WHERE defect_id = ? LIMIT 1`, [defectId]));
}

export async function deleteDefect(id: number, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(`DELETE FROM defects WHERE id = ?`, [id]);
}

export async function clearDefectImportBatchFlag(id: number, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(`UPDATE defects SET import_batch_id = NULL WHERE id = ?`, [id]);
}

export async function restoreImportedDefect(input: {
  id: number;
  externalNo: string | null;
  title: string;
  description: string;
  severity: string;
  priority: string;
  defectType: string;
  environment: string | null;
  assigneeUserId: number | null;
  snapshot: string;
  foundInVersionId: number | null;
  fixedInVersionId: number | null;
  targetFixDate: string | null;
  labels: string;
  updatedAt: string;
}, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(
    `UPDATE defects SET external_no = ?, title = ?, description = ?, severity = ?, priority = ?, defect_type = ?, environment = ?,
      assignee_user_id = ?, snapshot = ?, found_in_version_id = ?, fixed_in_version_id = ?, target_fix_date = ?, labels = ?, updated_at = ?, import_batch_id = NULL WHERE id = ?`,
    [
      input.externalNo,
      input.title,
      input.description,
      input.severity,
      input.priority,
      input.defectType,
      input.environment,
      input.assigneeUserId,
      input.snapshot,
      input.foundInVersionId,
      input.fixedInVersionId,
      input.targetFixDate,
      input.labels,
      input.updatedAt,
      input.id,
    ],
  );
}

export async function moduleUsedByDefect(moduleId: number, database: AsyncQueryable = asyncDb): Promise<boolean> {
  return Boolean(await database.get(
    `SELECT 1 FROM defects WHERE deleted_at IS NULL AND json_extract(snapshot, '$.module_id') = ? LIMIT 1`,
    [moduleId],
  ));
}

/** 缺陷仓储 · 主体/建单/编号/附件/关联对象存在性。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import type { DefectRow } from './types.js';
import { UPDATE_DEFECT_NUMBER_SQL } from './sql.js';

/* ---------------- 缺陷主体 ---------------- */

export async function findDefectById(id: number, database: AsyncQueryable = asyncDb): Promise<DefectRow | undefined> {
  return database.get<DefectRow>(`SELECT * FROM defects WHERE id = ? AND deleted_at IS NULL`, [id]);
}

export async function findDefectInProject(id: number, projectId: number, database: AsyncQueryable = asyncDb): Promise<DefectRow | undefined> {
  return database.get<DefectRow>(
    `SELECT * FROM defects WHERE id = ? AND project_id = ? AND deleted_at IS NULL`,
    [id, projectId],
  );
}

export async function findDefectProjectId(id: number, database: AsyncQueryable = asyncDb): Promise<number | null> {
  const row = await database.get<{ project_id: number }>(
    `SELECT project_id FROM defects WHERE id = ? AND deleted_at IS NULL`,
    [id],
  );
  return row?.project_id || null;
}

export async function findDefectDeleteState(id: number, database: AsyncQueryable = asyncDb): Promise<DefectRow | undefined> {
  return database.get<DefectRow>(`SELECT id, defect_no, title, deleted_at FROM defects WHERE id = ?`, [id]);
}

export async function findDefectAssignment(id: number, database: AsyncQueryable = asyncDb): Promise<DefectRow | undefined> {
  return database.get<DefectRow>(
    `SELECT project_id, assignee_user_id, verifier_user_id FROM defects WHERE id = ? AND deleted_at IS NULL`,
    [id],
  );
}

export async function findDefectManageRow(id: number, database: AsyncQueryable = asyncDb): Promise<DefectRow | undefined> {
  return database.get<DefectRow>(
    `SELECT id, project_id, reporter_user_id FROM defects WHERE id = ? AND deleted_at IS NULL`,
    [id],
  );
}

export async function findProjectCode(projectId: number, database: AsyncQueryable = asyncDb): Promise<string | null> {
  const row = await database.get<{ code?: string }>(`SELECT code FROM projects WHERE id = ?`, [projectId]);
  return row?.code || null;
}

export async function insertDefect(input: {
  projectId: number;
  defectNo: string;
  title: string;
  description: string;
  severity: string;
  priority: string;
  defectType: string;
  environment: string | null;
  reporterUserId: number | null;
  assigneeUserId: number | null;
  verifierUserId: number | null;
  source: string;
  snapshot: string;
  foundInVersionId: number | null;
  targetFixDate: string | null;
  labels: string;
  customFields: string;
}, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = await database.run(
    `INSERT INTO defects (project_id, defect_no, title, description, severity, priority, status, defect_type, environment,
      reporter_user_id, assignee_user_id, verifier_user_id, source, snapshot, found_in_version_id, target_fix_date, labels, custom_fields)
    VALUES (?, ?, ?, ?, ?, ?, 'new', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.projectId,
      input.defectNo,
      input.title,
      input.description,
      input.severity,
      input.priority,
      input.defectType,
      input.environment,
      input.reporterUserId,
      input.assigneeUserId,
      input.verifierUserId,
      input.source,
      input.snapshot,
      input.foundInVersionId,
      input.targetFixDate,
      input.labels,
      input.customFields,
    ],
  );
  return result.lastInsertRowid;
}

export async function updateDefectNumber(id: number, defectNo: string, updatedAt: string, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(`UPDATE defects SET defect_no = ?, updated_at = ? WHERE id = ?`, [defectNo, updatedAt, id]);
}


/** 仅改系统编号（禅道回写/导入共用）；updated_at 由调用方按语义决定是否刷新。 */
export async function setDefectNumber(id: number, defectNo: string, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(UPDATE_DEFECT_NUMBER_SQL, [defectNo, id]);
}

export async function insertDefectAttachmentIgnore(input: {
  defectId: number;
  storageKey: string;
  filename: string;
  mime: string | null;
  size: number | null;
  uploadedByUserId: number | null;
  createdAt: string;
}, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(
    `INSERT OR IGNORE INTO defect_attachments (defect_id, storage_key, filename, mime, size, uploaded_by_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [input.defectId, input.storageKey, input.filename, input.mime, input.size, input.uploadedByUserId, input.createdAt],
  );
}

export async function insertDefectAttachment(input: {
  defectId: number;
  storageKey: string;
  filename: string;
  mime: string | null;
  size: number | null;
  uploadedByUserId: number | null;
  createdAt: string;
}, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = await database.run(
    `INSERT INTO defect_attachments (defect_id, storage_key, filename, mime, size, uploaded_by_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [input.defectId, input.storageKey, input.filename, input.mime, input.size, input.uploadedByUserId, input.createdAt],
  );
  return result.lastInsertRowid;
}

export async function findDefectAttachment(attachmentId: number, defectId: number, database: AsyncQueryable = asyncDb): Promise<DefectRow | undefined> {
  return database.get<DefectRow>(
    `SELECT id, storage_key, filename FROM defect_attachments WHERE id = ? AND defect_id = ?`,
    [attachmentId, defectId],
  );
}

export async function deleteDefectAttachment(id: number, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = await database.run(`DELETE FROM defect_attachments WHERE id = ?`, [id]);
  return result.changes;
}

export async function caseExistsInProject(caseId: number, projectId: number, database: AsyncQueryable = asyncDb): Promise<boolean> {
  const row = await database.get<{ id: number }>(`SELECT 1 AS id FROM cases WHERE id = ? AND project_id = ?`, [caseId, projectId]);
  return Boolean(row);
}

export async function execRecordExistsInProject(execId: number, projectId: number, database: AsyncQueryable = asyncDb): Promise<boolean> {
  const row = await database.get<{ id: number }>(
    `SELECT 1 AS id FROM exec_records er JOIN cases c ON c.id = er.case_id WHERE er.id = ? AND c.project_id = ?`,
    [execId, projectId],
  );
  return Boolean(row);
}

export async function versionExistsInProject(versionId: number, projectId: number, database: AsyncQueryable = asyncDb): Promise<boolean> {
  const row = await database.get<{ id: number }>(`SELECT 1 AS id FROM versions WHERE id = ? AND project_id = ?`, [versionId, projectId]);
  return Boolean(row);
}

export async function requirementExistsInProject(requirementId: number, projectId: number, database: AsyncQueryable = asyncDb): Promise<boolean> {
  const row = await database.get<{ id: number }>(`SELECT 1 AS id FROM requirements WHERE id = ? AND project_id = ?`, [requirementId, projectId]);
  return Boolean(row);
}

export async function requirementPointExistsInProject(pointId: number, projectId: number, database: AsyncQueryable = asyncDb): Promise<boolean> {
  const row = await database.get<{ id: number }>(
    `SELECT 1 AS id FROM requirement_points rp JOIN requirements r ON r.id = rp.requirement_id WHERE rp.id = ? AND r.project_id = ?`,
    [pointId, projectId],
  );
  return Boolean(row);
}


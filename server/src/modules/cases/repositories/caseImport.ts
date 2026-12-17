/**
 * 用例导入数据访问：校验上下文预载、批次写入与撤销。
 * 全部函数使用 AsyncQueryable；事务由调用方经 asyncDb.tx 开启并传入 tx。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export interface ImportCaseIndexRow {
  id: number;
  external_id: string | null;
  title: string;
  module_id: number | null;
}

export interface ImportEndpointRow {
  id: number;
  name: string;
}

export interface ImportRequirementPointRow {
  id: number;
  code: string | null;
  title: string;
}

export interface ImportCaseSnapshotRow {
  title: string;
  priority: string;
  type: string | null;
  tags: string | null;
  precondition: string | null;
  steps: string | null;
  expected: string | null;
  custom: string | null;
  status: string;
  module_id: number | null;
  requirement_point_id: number | null;
  updated_at: string;
}

export interface ImportCaseWriteInput {
  external_id: string | null;
  project_id: number;
  module_id: number | null;
  requirement_point_id: number | null;
  title: string;
  priority: string;
  type: string | null;
  tags: string;
  precondition: string;
  steps: string;
  expected: string;
  author: string;
  status: string;
  custom: string;
  import_batch_id: number;
}

export interface ImportCaseUpdateInput extends ImportCaseWriteInput {
  id: number;
  updated_at: string;
}

/* ---------- 校验上下文预载 ---------- */

export async function listImportCaseRows(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ImportCaseIndexRow[]> {
  return database.all<ImportCaseIndexRow>(
    `SELECT id, external_id, title, module_id FROM cases WHERE project_id = ?`,
    [projectId],
  );
}

export async function listImportEndpointRows(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ImportEndpointRow[]> {
  return database.all<ImportEndpointRow>(
    `SELECT id, name FROM project_endpoints WHERE project_id = ?`,
    [projectId],
  );
}

export async function listImportRequirementPointRows(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ImportRequirementPointRow[]> {
  return database.all<ImportRequirementPointRow>(
    `SELECT rp.id, rp.code, rp.title FROM requirement_points rp JOIN requirements r ON r.id = rp.requirement_id WHERE r.project_id = ? ORDER BY rp.id`,
    [projectId],
  );
}

/* ---------- 批次写入 ---------- */

export async function insertImportBatch(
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
  const result = await database.run(
    `INSERT INTO import_batches (project_id, session_id, filename, total, mapping, created_by, created_by_name) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [input.projectId, input.sessionId, input.filename, input.total, input.mapping, input.createdBy, input.createdByName],
  );
  return Number(result.lastInsertRowid);
}

export async function findCaseSnapshotForImport(
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<ImportCaseSnapshotRow | undefined> {
  return database.get<ImportCaseSnapshotRow>(
    `SELECT title, priority, type, tags, precondition, steps, expected, custom, status, module_id, requirement_point_id, updated_at FROM cases WHERE id = ?`,
    [caseId],
  );
}

export async function updateCaseFromImport(
  input: ImportCaseUpdateInput,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE cases SET title = ?, priority = ?, type = ?, tags = ?, precondition = ?, steps = ?, expected = ?, custom = ?,
      status = ?, module_id = ?, requirement_point_id = ?, updated_at = ?, import_batch_id = ? WHERE id = ?`,
    [
      input.title,
      input.priority,
      input.type,
      input.tags,
      input.precondition,
      input.steps,
      input.expected,
      input.custom,
      input.status,
      input.module_id,
      input.requirement_point_id,
      input.updated_at,
      input.import_batch_id,
      input.id,
    ],
  );
}

export async function insertCaseFromImport(
  input: ImportCaseWriteInput,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO cases (external_id, project_id, module_id, requirement_point_id, title, priority, type, tags, precondition, steps, expected, author, status, custom, import_batch_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.external_id,
      input.project_id,
      input.module_id,
      input.requirement_point_id,
      input.title,
      input.priority,
      input.type,
      input.tags,
      input.precondition,
      input.steps,
      input.expected,
      input.author,
      input.status,
      input.custom,
      input.import_batch_id,
    ],
  );
  return Number(result.lastInsertRowid);
}

export async function updateImportBatchResult(
  input: {
    batchId: number;
    inserted: number;
    updated: number;
    skipped: number;
    failed: number;
    undoData: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(UPDATE_IMPORT_BATCH_RESULT_SQL, [
    input.inserted,
    input.updated,
    input.skipped,
    input.failed,
    input.undoData,
    input.batchId,
  ]);
}

const UPDATE_IMPORT_BATCH_RESULT_SQL =
  `UPDATE import_batches SET inserted = ?, updated = ?, skipped = ?, failed = ?, undo_data = ? WHERE id = ?`;

/* ---------- 批次撤销 ---------- */

export async function findImportBatch(
  batchId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number; undo_data: string | null } | undefined> {
  return database.get<{ id: number; undo_data: string | null }>(
    `SELECT id, undo_data FROM import_batches WHERE id = ?`,
    [batchId],
  );
}

export async function caseExistsInImportBatch(
  caseId: number,
  batchId: number,
  database: AsyncQueryable = asyncDb,
): Promise<boolean> {
  return Boolean(await database.get(
    `SELECT 1 FROM cases WHERE id = ? AND import_batch_id = ?`,
    [caseId, batchId],
  ));
}

export async function findCaseUpdatedAtInImportBatch(
  caseId: number,
  batchId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ updated_at: string } | undefined> {
  return database.get<{ updated_at: string }>(
    `SELECT updated_at FROM cases WHERE id = ? AND import_batch_id = ?`,
    [caseId, batchId],
  );
}

export async function caseHasExecRecords(caseId: number, database: AsyncQueryable = asyncDb): Promise<boolean> {
  return Boolean(await database.get(`SELECT 1 FROM exec_records WHERE case_id = ? LIMIT 1`, [caseId]));
}

export async function caseHasDefectLinks(caseId: number, database: AsyncQueryable = asyncDb): Promise<boolean> {
  return Boolean(await database.get(`SELECT 1 FROM defect_cases WHERE case_id = ? LIMIT 1`, [caseId]));
}

export async function deleteCase(caseId: number, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(`DELETE FROM cases WHERE id = ?`, [caseId]);
}

export async function clearCaseImportBatch(caseId: number, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(`UPDATE cases SET import_batch_id = NULL WHERE id = ?`, [caseId]);
}

export async function restoreCaseFromImport(
  input: {
    id: number;
    title: string;
    priority: string;
    type: string | null;
    tags: string | null;
    precondition: string | null;
    steps: string | null;
    expected: string | null;
    custom: string | null;
    status: string;
    module_id: number | null;
    requirement_point_id: number | null;
    updated_at: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE cases SET title = ?, priority = ?, type = ?, tags = ?, precondition = ?, steps = ?, expected = ?, custom = ?,
      status = ?, module_id = ?, requirement_point_id = ?, updated_at = ?, import_batch_id = NULL WHERE id = ?`,
    [
      input.title,
      input.priority,
      input.type,
      input.tags,
      input.precondition,
      input.steps,
      input.expected,
      input.custom,
      input.status,
      input.module_id,
      input.requirement_point_id,
      input.updated_at,
      input.id,
    ],
  );
}

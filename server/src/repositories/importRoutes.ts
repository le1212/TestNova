/** 导入域数据访问：导入会话/批次、导出查询与测试状态导入。 */
import { asyncDb } from '../db.js';
import type { AsyncQueryable } from '../db/async.js';
import { wallClockNow } from '../db/time.js';

export interface ImportSessionRow {
  id: string;
  project_id: number;
  created_by: number | null;
  filename: string;
  format: string;
  total_rows: number;
  raw_rows: string;
  suggested_mapping: string;
  sheet_info: string | null;
  kind: string;
  expires_at: string;
  [key: string]: unknown;
}

export interface ImportBatchRow {
  id: number;
  project_id: number;
  session_id: string | null;
  filename: string;
  total: number;
  inserted: number;
  updated: number;
  skipped: number;
  failed: number;
  kind: string;
  created_by: number | null;
  [key: string]: unknown;
}

export async function findImportSessionById(
  id: string,
  database: AsyncQueryable = asyncDb,
): Promise<ImportSessionRow | undefined> {
  return database.get<ImportSessionRow>(
    `SELECT * FROM import_sessions WHERE id = ? AND expires_at > datetime('now','localtime')`,
    [id],
  );
}

export async function deleteExpiredImportSessions(
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`DELETE FROM import_sessions WHERE expires_at <= datetime('now','localtime')`);
}

export async function insertImportSession(
  input: {
    id: string;
    projectId: number;
    createdBy: number | null;
    filename: string;
    format: string;
    totalRows: number;
    rawRows: string;
    suggestedMapping: string;
    sheetInfo: string;
    kind: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT INTO import_sessions (id, project_id, created_by, filename, format, total_rows, raw_rows, suggested_mapping, sheet_info, kind, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.id,
      input.projectId,
      input.createdBy,
      input.filename,
      input.format,
      input.totalRows,
      input.rawRows,
      input.suggestedMapping,
      input.sheetInfo,
      input.kind,
      wallClockNow(24 * 3_600_000),
    ],
  );
}

export async function findImportBatchById(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<ImportBatchRow | undefined> {
  return database.get<ImportBatchRow>(`SELECT * FROM import_batches WHERE id = ?`, [id]);
}

export async function listDefectImportBatches(
  projectId: number,
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<Record<string, unknown>>> {
  return database.all(
    `SELECT id, filename, total, inserted, updated, skipped, failed, created_by_name, created_at, kind
     FROM import_batches WHERE project_id = ? AND kind = 'defect' ORDER BY id DESC LIMIT ?`,
    [projectId, limit],
  );
}

export async function findLatestRoundIdForVersion(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number | null> {
  const row = await database.get<{ id: number }>(
    `SELECT id FROM rounds WHERE version_id = ? ORDER BY id DESC LIMIT 1`,
    [versionId],
  );
  return row ? Number(row.id) : null;
}

export async function listLatestExecRecordsForRound(
  roundId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<Record<string, unknown>>> {
  return database.all(
    `SELECT er.case_id, er.result, er.note, er.executor, er.executed_at, e.name AS endpoint_name
     FROM exec_records er LEFT JOIN project_endpoints e ON e.id = er.endpoint_id
     WHERE er.round_id = ? GROUP BY er.case_id HAVING MAX(er.id)`,
    [roundId],
  );
}

export async function listImportCaseEndpointNames(
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ case_id: number; names: string }>> {
  return database.all(
    `SELECT ce.case_id, GROUP_CONCAT(e.name, '、') AS names FROM case_endpoints ce JOIN project_endpoints e ON e.id = ce.endpoint_id GROUP BY ce.case_id`,
  );
}

export async function findVersionForImport(
  versionId: number,
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Record<string, unknown> | undefined> {
  return database.get<Record<string, unknown>>(
    `SELECT * FROM versions WHERE id = ? AND project_id = ?`,
    [versionId, projectId],
  );
}

export async function countVersionRounds(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const row = await database.get<{ total: number }>(`SELECT COUNT(*) AS total FROM rounds WHERE version_id = ?`, [versionId]);
  return Number(row?.total || 0);
}

export async function insertClosedRound(
  input: { versionId: number; name: string; createdBy: string },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO rounds (version_id, name, created_by, status) VALUES (?, ?, ?, 'closed')`,
    [input.versionId, input.name, input.createdBy],
  );
  return Number(result.lastInsertRowid);
}

export async function listCasesWithImportedStatus(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<Record<string, unknown>>> {
  return database.all(
    `SELECT * FROM cases WHERE project_id = ? AND custom LIKE '%test_status%'`,
    [projectId],
  );
}

export async function findModuleNameById(
  moduleId: number,
  database: AsyncQueryable = asyncDb,
): Promise<string | null> {
  const row = await database.get<{ name: string }>(`SELECT name FROM modules WHERE id = ?`, [moduleId]);
  return row?.name ?? null;
}

export async function insertImportedExecRecord(
  input: {
    caseId: number;
    versionId: number;
    roundId: number;
    result: string;
    note: string;
    snapshot: string;
    executedAt: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT INTO exec_records (case_id, version_id, round_id, executor, result, duration_ms, note, defect_url, snapshot, attachments, executed_at)
     VALUES (?, ?, ?, '导入', ?, 0, ?, ?, ?, '[]', ?)`,
    [input.caseId, input.versionId, input.roundId, input.result, input.note, null, input.snapshot, input.executedAt],
  );
}

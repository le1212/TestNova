/**
 * 执行域辅助查询：轮次/版本/用例存在性、执行记录归属、AI 建议、附件引用。
 * 这些函数被执行子路由的同步守卫/上传钩子直接调用，故保留 *Sync 过渡签名；
 * 新代码应使用上方 async 版本或对应 service。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import { ACTIVE_CASE_BY_ID_SQL } from '../../cases/public.js';

export async function findVersionByIdAsync(
  versionId: number,
  database: AsyncQueryable = asyncDb,
): Promise<any> {
  return database.get(`SELECT * FROM versions WHERE id = ?`, [versionId]);
}

export async function findCaseByIdAsync(
  caseId: number,
  database: AsyncQueryable = asyncDb,
): Promise<any> {
  return database.get(ACTIVE_CASE_BY_ID_SQL, [caseId]);
}

export async function findExecutionRecordInRound(
  recordId: number,
  caseId: number,
  roundId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number } | undefined> {
  return database.get<{ id: number }>(
    `SELECT id FROM exec_records WHERE id = ? AND case_id = ? AND round_id = ?`,
    [recordId, caseId, roundId],
  );
}

export async function findRoundWithProject(
  roundId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number; project_id: number; version_id: number } | undefined> {
  return database.get<{ id: number; project_id: number; version_id: number }>(
    `SELECT r.id, r.version_id, v.project_id FROM rounds r JOIN versions v ON v.id = r.version_id WHERE r.id = ?`,
    [roundId],
  );
}

export interface CaseAiSuggestionInput {
  caseId: number;
  projectId: number;
  inputSnapshot: string;
  outputJson: string;
  model: string;
  createdByUserId: number | null;
  source: string;
  evidenceJson: string;
}

const ATTACHMENT_REFERENCE_COUNT_SQL =
  `SELECT (SELECT COUNT(*) FROM defect_attachments WHERE storage_key = ?)
          + (SELECT COUNT(*) FROM execution_attachments WHERE storage_key = ? AND deleted_at IS NULL)
          + (SELECT COUNT(*) FROM requirement_annotation_attachments WHERE storage_key = ?) AS refs`;

export async function countAttachmentReferences(storageKey: string, database: AsyncQueryable = asyncDb): Promise<number> {
  const row = await database.get<{ refs?: number }>(ATTACHMENT_REFERENCE_COUNT_SQL, [storageKey, storageKey, storageKey]);
  return Number(row?.refs || 0);
}

export async function insertExecutionAttachment(
  input: {
    tempToken: string;
    storageKey: string;
    filename: string;
    mime: string;
    size: number;
    createdByUserId: number | null;
    createdAt: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT INTO execution_attachments (temp_token, storage_key, filename, mime, size, created_by_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      input.tempToken,
      input.storageKey,
      input.filename,
      input.mime,
      input.size,
      input.createdByUserId,
      input.createdAt,
    ],
  );
}


export async function insertCaseAiSuggestion(
  input: {
    caseId: number;
    projectId: number;
    inputSnapshot: string;
    outputJson: string;
    model: string;
    createdByUserId: number | null;
    source: string;
    evidenceJson: string | null;
  },
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number; created_at: string | null }> {
  const inserted = await database.run(
    `INSERT INTO case_ai_suggestions
       (case_id, project_id, decision_run_id, input_snapshot, output_json, model, status, created_by_user_id, source, evidence_json)
     VALUES (?, ?, NULL, ?, ?, ?, 'draft', ?, ?, ?)`,
    [input.caseId, input.projectId, input.inputSnapshot, input.outputJson, input.model, input.createdByUserId, input.source, input.evidenceJson],
  );
  const id = Number(inserted.lastInsertRowid);
  const row = await database.get<{ created_at: string }>(
    `SELECT created_at FROM case_ai_suggestions WHERE id = ?`,
    [id],
  );
  return { id, created_at: row?.created_at ?? null };
}

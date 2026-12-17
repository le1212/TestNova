/** AI 对话附件数据访问：上传记录、对话图片水合、会话复制、孤儿清理。只含 SQL 与行映射。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import { cutoffFromSqliteModifier } from '../../../db/time.js';

export interface AiAttachmentRow {
  id: number;
  owner_user_id: number;
  project_id: number | null;
  task_id: number | null;
  storage_key: string;
  original_name: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  created_at: string;
}

export interface AiAttachmentKeyRow {
  id: number;
  storage_key: string;
}

/** 对话图片水合：只返回属于指定用户、且 ID 在给定集合内的附件。 */
export interface AiAttachmentHydrationRow {
  id: number;
  storage_key: string;
  mime: string;
  original_name: string;
  size: number;
}

export async function findAiAttachmentsOwnedByIds(
  ownerUserId: number,
  ids: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<AiAttachmentHydrationRow[]> {
  if (!ids.length) return [];
  const placeholders = ids.map(() => '?').join(',');
  return database.all<AiAttachmentHydrationRow>(
    `SELECT id, storage_key, mime, original_name, size FROM ai_attachments WHERE owner_user_id = ? AND id IN (${placeholders})`,
    [ownerUserId, ...ids],
  );
}

export interface AiAttachmentInsertInput {
  ownerUserId: number;
  projectId: number | null;
  taskId?: number | null;
  storageKey: string;
  originalName: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  createdAt: string;
}

export async function findAiAttachmentById(
  id: number,
  database: AsyncQueryable = asyncDb,
): Promise<AiAttachmentRow | undefined> {
  return database.get<AiAttachmentRow>(`SELECT * FROM ai_attachments WHERE id = ?`, [id]);
}

export async function insertAiAttachment(
  input: AiAttachmentInsertInput,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO ai_attachments (owner_user_id, project_id, task_id, storage_key, original_name, mime, size, width, height, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.ownerUserId,
      input.projectId,
      input.taskId ?? null,
      input.storageKey,
      input.originalName,
      input.mime,
      input.size,
      input.width,
      input.height,
      input.createdAt,
    ],
  );
  return Number(result.lastInsertRowid);
}

export async function listAiAttachmentKeysByTask(
  taskId: number,
  database: AsyncQueryable = asyncDb,
): Promise<AiAttachmentKeyRow[]> {
  return database.all<AiAttachmentKeyRow>(`SELECT id, storage_key FROM ai_attachments WHERE task_id = ?`, [taskId]);
}

export async function listAiAttachmentRowsByTask(
  taskId: number,
  database: AsyncQueryable = asyncDb,
): Promise<AiAttachmentRow[]> {
  return database.all<AiAttachmentRow>(
    `SELECT id, owner_user_id, project_id, storage_key, original_name, mime, size, width, height
     FROM ai_attachments WHERE task_id = ?`,
    [taskId],
  );
}

export async function countAiAttachmentsByStorageKey(
  storageKey: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const row = await database.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM ai_attachments WHERE storage_key = ? LIMIT 1`,
    [storageKey],
  );
  return Number(row?.n || 0);
}

export async function deleteAiAttachmentsByIds(
  ids: readonly number[],
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  if (!ids.length) return 0;
  const placeholders = ids.map(() => '?').join(',');
  const result = await database.run(
    `DELETE FROM ai_attachments WHERE id IN (${placeholders})`,
    [...ids],
  );
  return Number(result.changes);
}

export async function listOrphanAiAttachments(
  cutoff: string,
  database: AsyncQueryable = asyncDb,
): Promise<AiAttachmentKeyRow[]> {
  return database.all<AiAttachmentKeyRow>(
    `SELECT id, storage_key FROM ai_attachments
     WHERE task_id IS NULL AND created_at <= ?`,
    [cutoffFromSqliteModifier(cutoff)],
  );
}

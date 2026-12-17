/**
 * 需求批注数据访问：批注、批注留言、留言图片与 @提及成员查询。
 * 只包含 SQL 与行映射；权限与通知编排在 services/requirementsAnnotations.ts。
 */
import { asyncDb } from '../../../db.js';
import { cutoffFromSqliteModifier } from '../../../db/time.js';
import type { AsyncQueryable } from '../../../db/async.js';

export interface AnnotationRow {
  id: number;
  requirement_id: number;
  section_id: string;
  section_title: string;
  quote: string;
  prefix: string;
  suffix: string;
  start_offset: number;
  end_offset: number;
  color: string;
  note: string;
  status: string;
  user_id: number | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  [key: string]: unknown;
}

export interface AnnotationWithProjectRow extends AnnotationRow {
  project_id: number;
}

export interface AnnotationCommentRow {
  id: number;
  annotation_id: number;
  user_id: number | null;
  author: string;
  content: string;
  reply_to_id: number | null;
  mentions: string;
  created_at: string;
  reply_to_author?: string | null;
  [key: string]: unknown;
}

export interface AnnotationAttachmentRow {
  id: number;
  annotation_id: number | null;
  comment_id: number | null;
  storage_key: string;
  original_name: string;
  mime: string;
  size: number;
  user_id: number | null;
  created_at: string;
}

export interface AnnotationAttachmentMediaRow {
  id: number;
  annotation_id?: number | null;
  comment_id?: number | null;
  storage_key: string;
  original_name: string;
  mime: string;
  size: number;
  created_at: string;
  [key: string]: unknown;
}

const ANNOTATION_SELECT = `SELECT a.*, (SELECT COUNT(*) FROM requirement_annotation_comments c WHERE c.annotation_id = a.id) AS comment_count
  FROM requirement_annotations a WHERE a.requirement_id = ? ORDER BY a.section_id, a.start_offset, a.id`;

const ANNOTATION_COMMENT_SELECT = `SELECT c.*, p.author AS reply_to_author
  FROM requirement_annotation_comments c
  LEFT JOIN requirement_annotation_comments p ON p.id = c.reply_to_id`;

export async function listRequirementAnnotations(
  requirementId: number,
  database: AsyncQueryable = asyncDb,
): Promise<AnnotationRow[]> {
  return database.all<AnnotationRow>(ANNOTATION_SELECT, [requirementId]);
}

export async function insertRequirementAnnotation(
  input: {
    requirementId: number;
    sectionId: string;
    sectionTitle: string;
    quote: string;
    prefix: string;
    suffix: string;
    startOffset: number;
    endOffset: number;
    color: string;
    note: string;
    userId: number | null;
    createdBy: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO requirement_annotations
      (requirement_id, section_id, section_title, quote, prefix, suffix, start_offset, end_offset, color, note, user_id, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.requirementId,
      input.sectionId,
      input.sectionTitle,
      input.quote,
      input.prefix,
      input.suffix,
      input.startOffset,
      input.endOffset,
      input.color,
      input.note,
      input.userId,
      input.createdBy,
    ],
  );
  return Number(result.lastInsertRowid);
}

export async function findRequirementAnnotation(
  annotationId: number,
  database: AsyncQueryable = asyncDb,
): Promise<AnnotationRow | undefined> {
  return database.get<AnnotationRow>(`SELECT * FROM requirement_annotations WHERE id = ?`, [annotationId]);
}

export async function findRequirementAnnotationWithProject(
  annotationId: number,
  database: AsyncQueryable = asyncDb,
): Promise<AnnotationWithProjectRow | undefined> {
  return database.get<AnnotationWithProjectRow>(
    `SELECT a.*, r.project_id FROM requirement_annotations a
     JOIN requirements r ON r.id = a.requirement_id WHERE a.id = ?`,
    [annotationId],
  );
}

export async function updateRequirementAnnotation(
  annotationId: number,
  patch: { note?: string; color?: string; status?: 'open' | 'resolved'; updatedAt: string },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  const sets = ['updated_at = ?'];
  const params: unknown[] = [patch.updatedAt];
  if (patch.note !== undefined) {
    sets.push('note = ?');
    params.push(patch.note);
  }
  if (patch.color !== undefined) {
    sets.push('color = ?');
    params.push(patch.color);
  }
  if (patch.status !== undefined) {
    sets.push('status = ?');
    params.push(patch.status);
  }
  params.push(annotationId);
  await database.run(`UPDATE requirement_annotations SET ${sets.join(', ')} WHERE id = ?`, params as any[]);
}

/** 级联删除前收集批注及其留言下的全部附件文件键。 */
export async function listAnnotationAttachmentKeys(
  annotationId: number,
  database: AsyncQueryable = asyncDb,
): Promise<string[]> {
  const rows = await database.all<{ storage_key: string }>(
    `SELECT storage_key FROM requirement_annotation_attachments
     WHERE annotation_id = ? OR comment_id IN (SELECT id FROM requirement_annotation_comments WHERE annotation_id = ?)`,
    [annotationId, annotationId],
  );
  return rows.map((row) => row.storage_key);
}

export async function deleteRequirementAnnotation(
  annotationId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`DELETE FROM requirement_annotations WHERE id = ?`, [annotationId]);
}

export async function listAnnotationComments(
  annotationId: number,
  database: AsyncQueryable = asyncDb,
): Promise<AnnotationCommentRow[]> {
  return database.all<AnnotationCommentRow>(
    `${ANNOTATION_COMMENT_SELECT} WHERE c.annotation_id = ? ORDER BY c.id ASC`,
    [annotationId],
  );
}

export async function findAnnotationCommentParent(
  commentId: number,
  annotationId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ id: number; user_id: number | null } | undefined> {
  return database.get<{ id: number; user_id: number | null }>(
    `SELECT id, user_id FROM requirement_annotation_comments WHERE id = ? AND annotation_id = ?`,
    [commentId, annotationId],
  );
}

export async function insertAnnotationComment(
  input: {
    annotationId: number;
    userId: number | null;
    author: string;
    content: string;
    replyToId: number | null;
    mentionsJson: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO requirement_annotation_comments (annotation_id, user_id, author, content, reply_to_id, mentions)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      input.annotationId,
      input.userId,
      input.author,
      input.content,
      input.replyToId,
      input.mentionsJson,
    ],
  );
  return Number(result.lastInsertRowid);
}

export async function findAnnotationComment(
  commentId: number,
  database: AsyncQueryable = asyncDb,
): Promise<AnnotationCommentRow | undefined> {
  return database.get<AnnotationCommentRow>(`${ANNOTATION_COMMENT_SELECT} WHERE c.id = ?`, [commentId]);
}

export async function listAnnotationAttachmentsByOwner(
  column: 'annotation_id' | 'comment_id',
  ownerIds: number[],
  database: AsyncQueryable = asyncDb,
): Promise<AnnotationAttachmentMediaRow[]> {
  if (!ownerIds.length) return [];
  const placeholders = ownerIds.map(() => '?').join(',');
  return database.all<AnnotationAttachmentMediaRow>(
    `SELECT id, ${column}, storage_key, original_name, mime, size, created_at
     FROM requirement_annotation_attachments WHERE ${column} IN (${placeholders}) ORDER BY id`,
    [...ownerIds],
  );
}

export async function insertAnnotationAttachment(
  input: {
    storageKey: string;
    originalName: string;
    mime: string;
    size: number;
    userId: number | null;
    createdAt: string;
  },
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `INSERT INTO requirement_annotation_attachments (storage_key, original_name, mime, size, user_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      input.storageKey,
      input.originalName,
      input.mime,
      input.size,
      input.userId,
      input.createdAt,
    ],
  );
  return Number(result.lastInsertRowid);
}

export async function findAnnotationAttachment(
  attachmentId: number,
  database: AsyncQueryable = asyncDb,
): Promise<AnnotationAttachmentRow | undefined> {
  return database.get<AnnotationAttachmentRow>(
    `SELECT * FROM requirement_annotation_attachments WHERE id = ?`,
    [attachmentId],
  );
}

export async function deleteAnnotationAttachment(
  attachmentId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`DELETE FROM requirement_annotation_attachments WHERE id = ?`, [attachmentId]);
}

export async function listOrphanAnnotationAttachments(
  ttlHours: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ id: number; storage_key: string }>> {
  return database.all<{ id: number; storage_key: string }>(
    `SELECT id, storage_key FROM requirement_annotation_attachments
     WHERE annotation_id IS NULL AND comment_id IS NULL AND created_at <= ?`,
    [cutoffFromSqliteModifier(`-${ttlHours} hours`)],
  );
}

export async function deleteAnnotationAttachmentsByIds(
  ids: number[],
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  if (!ids.length) return;
  await database.run(
    `DELETE FROM requirement_annotation_attachments WHERE id IN (${ids.map(() => '?').join(',')})`,
    [...ids],
  );
}

/** 把「先上传后保存」的孤儿图片回填到批注/留言；只认上传者自己的记录。 */
export async function claimAnnotationAttachments(
  column: 'annotation_id' | 'comment_id',
  ids: number[],
  ownerId: number | null,
  parentId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  if (!ids.length) return;
  await database.run(
    `UPDATE requirement_annotation_attachments SET ${column} = ?
     WHERE id IN (${ids.map(() => '?').join(',')}) AND annotation_id IS NULL AND comment_id IS NULL AND user_id = ?`,
    [parentId, ...ids, ownerId],
  );
}

/** 从留言文本解析 @提及：精确匹配项目成员的用户名或显示名。 */
export async function listMentionedMemberIds(
  projectId: number,
  tokens: string[],
  database: AsyncQueryable = asyncDb,
): Promise<number[]> {
  if (!tokens.length) return [];
  const placeholders = tokens.map(() => '?').join(',');
  const rows = await database.all<{ id: number }>(
    `SELECT u.id FROM project_members pm JOIN users u ON u.id = pm.user_id
     WHERE pm.project_id = ? AND u.status = 'active' AND (u.username IN (${placeholders}) OR u.display_name IN (${placeholders}))`,
    [projectId, ...tokens, ...tokens],
  );
  return rows.map((row) => row.id);
}

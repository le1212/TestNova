/**
 * 需求批注应用服务：批注/留言的创建与权限、图片归属回填、讨论通知。
 * 数据访问在 repositories/requirementAnnotations.ts；文件物理删除由路由层用返回的 storage_key 执行。
 */
import { ApiError } from '../../../errors.js';
import { now } from '../../../db.js';
import { isSystemAdminAsync } from '../../../rbac.js';
import { requireAnnotationPermission, requireRequirementPermission } from './access.js';
import { createNotification, notifyFailureHandler } from '../../notifications/public.js';
import {
  claimAnnotationAttachments,
  deleteAnnotationAttachment,
  deleteAnnotationAttachmentsByIds,
  deleteRequirementAnnotation as deleteRequirementAnnotationRow,
  findAnnotationAttachment,
  findAnnotationCommentParent,
  findAnnotationComment,
  findRequirementAnnotation,
  insertAnnotationComment,
  insertAnnotationAttachment,
  insertRequirementAnnotation,
  listAnnotationAttachmentsByOwner,
  listAnnotationAttachmentKeys,
  listAnnotationComments,
  listMentionedMemberIds,
  listOrphanAnnotationAttachments,
  listRequirementAnnotations,
  updateRequirementAnnotation as updateRequirementAnnotationRow,
  type AnnotationCommentRow,
  type AnnotationRow,
} from '../repositories/annotations.js';
import { findRequirementRowAsync } from '../repositories/requirements.js';
import type { RequirementActor } from './write.js';

const COLORS = ['yellow', 'green', 'blue', 'pink'];
/** 一条批注/留言允许携带的图片数。 */
const MAX_ATTACHMENTS_PER_MESSAGE = 9;
/** 未回填归属的孤儿上传保留窗口。 */
const ORPHAN_TTL_HOURS = 24;

const CLIENT_MENTION_RE = /@([\w\u4e00-\u9fa5-]+)/g;

function toMediaRow(row: any) {
  return { id: row.id, name: row.original_name, stored_name: row.storage_key, mime: row.mime, size: row.size, created_at: row.created_at };
}

async function hydrateAttachments(rows: any[], column: 'annotation_id' | 'comment_id'): Promise<any[]> {
  if (!rows.length) return rows;
  const ids = rows.map((row) => row.id);
  const list = await listAnnotationAttachmentsByOwner(column, ids);
  const grouped = new Map<number, any[]>();
  for (const item of list) {
    const bucket = grouped.get(Number(item[column])) || [];
    bucket.push(toMediaRow(item));
    grouped.set(Number(item[column]), bucket);
  }
  return rows.map((row) => ({ ...row, attachments: grouped.get(row.id) || [] }));
}

function normalizeAttachmentIds(ids: unknown): number[] {
  return Array.isArray(ids)
    ? ids.map(Number).filter((id) => Number.isInteger(id) && id > 0).slice(0, MAX_ATTACHMENTS_PER_MESSAGE)
    : [];
}

async function claimAttachments(ids: unknown, column: 'annotation_id' | 'comment_id', ownerId: number | null, parentId: number): Promise<void> {
  const list = normalizeAttachmentIds(ids);
  if (!list.length) return;
  await claimAnnotationAttachments(column, list, ownerId, parentId);
}

function parseAnnotation(body: any): { value?: {
  sectionId: string; sectionTitle: string; quote: string; prefix: string; suffix: string;
  start: number; end: number; color: string; note: string;
}; error?: string } {
  const sectionId = String(body?.section_id || '').trim();
  const quote = String(body?.quote || '').trim();
  const start = Number(body?.start_offset);
  const end = Number(body?.end_offset);
  if (!sectionId || !quote) return { error: '缺少锚点章节或选中文本' };
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) return { error: '锚点区间不合法' };
  return {
    value: {
      sectionId,
      sectionTitle: String(body?.section_title || '').slice(0, 300),
      quote: quote.slice(0, 2000),
      prefix: String(body?.prefix || '').slice(0, 200),
      suffix: String(body?.suffix || '').slice(0, 200),
      start,
      end,
      color: COLORS.includes(body?.color) ? body.color : 'yellow',
      note: String(body?.note || '').slice(0, 2000),
    },
  };
}

function canManage(annotation: AnnotationRow, user: RequirementActor & { role?: string } | undefined): boolean {
  if (!annotation || !user) return false;
  if (user.role && ['admin'].includes(user.role)) return true;
  return Boolean(annotation.user_id) && annotation.user_id === user.id;
}

/** 机会式清理：返回已删除记录的文件键，由调用方判断引用计数后物理删除。 */
export async function cleanupOrphanAnnotationAttachments(): Promise<string[]> {
  const rows = await listOrphanAnnotationAttachments(ORPHAN_TTL_HOURS);
  if (!rows.length) return [];
  await deleteAnnotationAttachmentsByIds(rows.map((row) => row.id));
  return rows.map((row) => row.storage_key);
}

export async function listRequirementAnnotationsForUser(actorId: number, requirementId: number): Promise<any[]> {
  await requireRequirementPermission(actorId, requirementId, 'story.read');
  return hydrateAttachments(await listRequirementAnnotations(requirementId), 'annotation_id');
}

export async function createRequirementAnnotation(
  requirementId: number,
  body: any,
  user: RequirementActor & { role?: string } | undefined,
): Promise<any> {
  await requireRequirementPermission(user?.id, requirementId, 'annotation.write');
  const parsed = parseAnnotation(body);
  if (parsed.error) throw new ApiError(400, parsed.error, { error: parsed.error });
  const value = parsed.value!;
  const id = await insertRequirementAnnotation({
    requirementId,
    sectionId: value.sectionId,
    sectionTitle: value.sectionTitle,
    quote: value.quote,
    prefix: value.prefix,
    suffix: value.suffix,
    startOffset: value.start,
    endOffset: value.end,
    color: value.color,
    note: value.note,
    userId: user?.id ?? null,
    createdBy: user?.display_name || user?.username || '',
  });
  await claimAttachments(body?.attachments, 'annotation_id', user?.id ?? null, id);
  const row = await findRequirementAnnotation(id);
  return (await hydrateAttachments([row], 'annotation_id'))[0];
}

export async function updateRequirementAnnotation(
  annotationId: number,
  body: any,
  user: RequirementActor & { role?: string } | undefined,
): Promise<void> {
  const annotation = await requireAnnotationPermission(user?.id, annotationId, 'annotation.write');
  if (!canManage(annotation, user)) {
    throw new ApiError(403, '只有批注作者或管理员可以修改', { error: '只有批注作者或管理员可以修改' });
  }
  const patch: { note?: string; color?: string; status?: 'open' | 'resolved'; updatedAt: string } = { updatedAt: now() };
  if ('note' in (body || {})) patch.note = String(body.note || '').slice(0, 2000);
  if ('color' in (body || {})) patch.color = COLORS.includes(body.color) ? body.color : annotation.color;
  if ('status' in (body || {})) patch.status = body.status === 'resolved' ? 'resolved' : 'open';
  await updateRequirementAnnotationRow(annotationId, patch);
}

/** 删除批注并返回待清理的附件文件键（级联会先删附件记录）。 */
export async function deleteRequirementAnnotation(
  annotationId: number,
  user: RequirementActor & { role?: string } | undefined,
): Promise<string[]> {
  const annotation = await requireAnnotationPermission(user?.id, annotationId, 'annotation.write');
  if (!canManage(annotation, user)) {
    throw new ApiError(403, '只有批注作者或管理员可以删除', { error: '只有批注作者或管理员可以删除' });
  }
  const keys = await listAnnotationAttachmentKeys(annotationId);
  await deleteRequirementAnnotationRow(annotationId);
  return keys;
}

export async function listAnnotationDiscussion(actorId: number, annotationId: number): Promise<AnnotationCommentRow[]> {
  await requireAnnotationPermission(actorId, annotationId, 'story.read');
  return listAnnotationComments(annotationId);
}

async function notifyAnnotationDiscussion(params: {
  projectId: number; requirementId: number; annotationId: number;
  sectionTitle: string; authorName: string; authorId: number | null;
  excerpt: string; mentionedIds: number[]; replyToUserId: number | null;
}): Promise<void> {
  const { projectId, requirementId, annotationId, sectionTitle, authorName, authorId, excerpt, mentionedIds, replyToUserId } = params;
  const targets = new Map<number, string>();
  for (const id of mentionedIds) {
    if (id !== authorId) targets.set(id, '批注讨论中 @ 了你');
  }
  if (replyToUserId && replyToUserId !== authorId && !targets.has(replyToUserId)) {
    targets.set(replyToUserId, '批注讨论有新回复');
  }
  if (!targets.size) return;
  for (const [userId, title] of targets) {
    await createNotification({
      userId,
      projectId,
      requirementId,
      annotationId,
      type: 'annotation',
      title,
      content: `${authorName} · ${sectionTitle}：${excerpt}`.slice(0, 200),
    });
  }
}

export async function createAnnotationComment(
  annotationId: number,
  body: any,
  user: RequirementActor & { role?: string } | undefined,
): Promise<any> {
  const annotation = await requireAnnotationPermission(user?.id, annotationId, 'annotation.write');
  const content = String(body?.content || '').trim();
  const hasAttachments = Array.isArray(body?.attachments) && body.attachments.length > 0;
  if (!content && !hasAttachments) {
    throw new ApiError(400, '留言内容不能为空', { error: '留言内容不能为空' });
  }
  // 回复引用：只接受同一批注下的留言 id
  const replyToId = Number(body?.reply_to_id);
  let validReplyToId: number | null = null;
  let replyToUserId: number | null = null;
  if (Number.isInteger(replyToId) && replyToId > 0) {
    const parent = await findAnnotationCommentParent(replyToId, annotationId);
    if (parent) {
      validReplyToId = parent.id;
      replyToUserId = parent.user_id ?? null;
    }
  }
  const project = await findRequirementRowAsync(annotation.requirement_id);
  const authorName = user?.display_name || user?.username || '';
  const mentionTokens = content ? [...new Set([...content.matchAll(CLIENT_MENTION_RE)].map((match) => match[1]))] : [];
  const mentionedIds = mentionTokens.length
    ? await listMentionedMemberIds(Number(project?.project_id), mentionTokens)
    : [];
  const commentId = await insertAnnotationComment({
    annotationId,
    userId: user?.id ?? null,
    author: authorName,
    content: content.slice(0, 2000),
    replyToId: validReplyToId,
    mentionsJson: JSON.stringify([...new Set(mentionedIds)]),
  });
  const row = (await findAnnotationComment(commentId))!;
  await claimAttachments(body?.attachments, 'comment_id', user?.id ?? null, commentId);
  void notifyAnnotationDiscussion({
    projectId: Number(project?.project_id),
    requirementId: Number(annotation.requirement_id),
    annotationId: Number(annotation.id),
    sectionTitle: annotation.section_title || '批注',
    authorName,
    authorId: user?.id ?? null,
    excerpt: (content || '[图片]').slice(0, 120),
    mentionedIds,
    replyToUserId,
  }).catch(notifyFailureHandler('批注讨论通知'));
  return (await hydrateAttachments([row], 'comment_id'))[0];
}

export interface UploadedAnnotationImage {
  filename: string;
  originalname: string;
  mimetype?: string;
  size: number;
}

/** 暂存图片：先落孤儿记录，保存批注/留言时由 claim 回填归属。 */
export async function registerAnnotationAttachment(
  file: UploadedAnnotationImage,
  user: { id?: number } | undefined,
  decodedName: string,
): Promise<{ body: Record<string, unknown>; orphanKeys: string[] }> {
  const originalName = decodedName.slice(0, 200);
  const id = await insertAnnotationAttachment({
    storageKey: file.filename,
    originalName,
    mime: file.mimetype || 'image/png',
    size: file.size,
    userId: user?.id ?? null,
    createdAt: now(),
  });
  const orphanKeys = await cleanupOrphanAnnotationAttachments();
  return {
    body: { id, name: originalName, stored_name: file.filename, mime: file.mimetype, size: file.size },
    orphanKeys,
  };
}

/** 删除暂存图片：不存在视为已清理；仅上传者或管理员可删，已归属的走删除批注。 */
export async function removeAnnotationAttachment(
  attachmentId: number,
  user: { id?: number; role?: string } | undefined,
): Promise<{ storageKey: string } | null> {
  const row = await findAnnotationAttachment(attachmentId);
  if (!row) return null;
  if (Number(row.user_id) !== Number(user?.id) && !(await isSystemAdminAsync(user?.id ?? 0))) {
    throw new ApiError(403, '无权删除该图片', { error: '无权删除该图片' });
  }
  if (row.annotation_id || row.comment_id) {
    throw new ApiError(409, '该图片已随批注保存，删除对应批注即可清理', { error: '该图片已随批注保存，删除对应批注即可清理' });
  }
  await deleteAnnotationAttachment(row.id);
  return { storageKey: row.storage_key };
}

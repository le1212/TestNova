/**
 * 缺陷评论服务：新增评论（@提及通知、关注者通知、事件留痕）与详情回显，REST 与 MCP 同源。
 * 底层通知/事件助手沿用缺陷域既有实现（与其它缺陷写路径同一通知口径）。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncDatabase } from '../../../db/async.js';
import { attachmentExists } from '../../../http/attachmentUpload.js';
import * as defectCommentsRepo from '../repositories/comments.js';
import * as defectsRepo from '../repositories/index.js';
import { getDefectDetail } from './detail.js';
import { notifyUser, notifyWatchers, recordEvent, sanitizeMarkdown } from './shared.js';

export class DefectCommentError extends Error {
  constructor(
    public readonly status: number,
    public readonly payload: Record<string, unknown>,
  ) {
    super(String(payload.error || '评论失败'));
    this.name = 'DefectCommentError';
  }
}

/** 单条评论最多附件数（与前端上传入口一致）；MCP 适配层在落盘前也要按它拒绝超限。 */
export const COMMENT_ATTACHMENT_LIMIT = 10;

/**
 * 附件白名单化：只接受服务端附件目录里真实存在的 stored_name，并只落库可寻址字段。
 * 历史 MCP 客户端曾把调用方本地绝对路径（只有 name/path）写进评论，前端按 stored_name 取图必然 404；
 * 在写入侧拒绝这类引用，把「附件必须先上传」变成契约而不是约定。
 */
function normalizeCommentAttachments(input: unknown): Array<Record<string, unknown>> {
  const list = Array.isArray(input) ? input.slice(0, COMMENT_ATTACHMENT_LIMIT) : [];
  return list.map((raw) => {
    const item = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    const storedName = String(item.stored_name || '').trim();
    if (!attachmentExists(storedName)) {
      throw new DefectCommentError(400, { error: '附件未上传完成或已失效，请重新上传后再发送' });
    }
    const name = String(item.name || storedName);
    const size = Number(item.size);
    const mime = String(item.mime || '');
    return {
      ...(item.uid ? { uid: String(item.uid) } : {}),
      name,
      stored_name: storedName,
      ...(Number.isFinite(size) && size > 0 ? { size } : {}),
      ...(mime ? { mime } : {}),
    };
  });
}

export async function addDefectComment(
  defectId: number,
  input: { content?: unknown; attachments?: unknown },
  actor: { id?: number; username?: string; display_name?: string },
  database: AsyncDatabase = asyncDb,
): Promise<any> {
  const content = String(input.content || '').trim();
  // 归属校验随注入库走异步读，使测试注入库与写入同源（语义同 projectIdFromDefect）
  const defectProjectId = await defectsRepo.findDefectProjectId(defectId, database);
  if (defectProjectId === null) {
    throw new DefectCommentError(404, { error: '缺陷不存在' });
  }
  const projectId = Number(defectProjectId);
  if (!content) {
    throw new DefectCommentError(400, { error: '评论内容不能为空' });
  }
  const attachments = normalizeCommentAttachments(input.attachments);
  const safeContent = sanitizeMarkdown(content);
  // 评论与动态留痕同一事务：避免评论已落库但活动流缺失（用户看到失败后重试会写出重复评论）；
  // recordEvent 透传同一 database，AsyncLocalStorage 保证事务内直接复用连接。
  await database.tx(async (tx) => {
    await defectCommentsRepo.insertDefectComment({
      defectId,
      userId: actor.id || null,
      content: safeContent,
      attachments: JSON.stringify(attachments),
    }, tx);
    await recordEvent(defectId, actor.id, 'comment_added', null, { content }, tx);
  });
  // 同一条评论里重复 @ 同一账号只通知一次
  const mentions = [...new Set([...safeContent.matchAll(/@([\w\-\u4e00-\u9fff]+)/g)].map((match) => match[1]))];
  for (const mention of mentions) {
    const user = await defectCommentsRepo.findUserByMention(mention, database);
    if (user && user.id !== actor.id) await notifyUser(user.id, projectId, defectId, 'mention', '你在缺陷评论中被提及', safeContent.slice(0, 160), database);
  }
  await notifyWatchers(defectId, projectId, actor.id, 'comment', '关注的缺陷有新评论', safeContent.slice(0, 160), database);
  // 读模型仍是同步 db（路由层迁移范围），注入库仅用于写入链路与测试断言
  return await getDefectDetail(defectId);
}

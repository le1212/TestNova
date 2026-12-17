/**
 * AI 对话图片附件路由：上传（sharp 压缩）、鉴权读取、未发送前的删除。
 * 文件处理与数据访问在 services/aiAttachments.ts；本文件只保留 HTTP 适配。
 */
import { createReadStream, existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import Router from '@koa/router';
import type { AppContext } from '../../../http/context.js';
import multer from '@koa/multer';
import { CHAT_IMAGE_MAX_MB, CHAT_IMAGE_MIME_RE, isSafeStorageKey } from '../../../ai/images.js';
import { isSystemAdminUser } from '../../../auth.js';
import { decodeUploadName } from '../../../http/attachmentUpload.js';
import { reply } from '../../../http/reply.js';
import { ApiError } from '../../../errors.js';
import { guardUpload } from '../../../http/upload.js';
import {
  AI_ATTACH_DIR,
  createAiAttachmentFromUpload,
  deleteStandaloneAiAttachment,
  discardAiUpload,
  getAiAttachment,
  getAiAttachmentFile,
} from '../services/aiAttachments.js';

const MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
};

const aiImageUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, AI_ATTACH_DIR),
    filename: (_req, file, cb) => {
      const ext = MIME_EXT[String(file.mimetype || '').toLowerCase()] || 'png';
      cb(null, `${Date.now()}_${randomUUID().slice(0, 8)}.${ext}`);
    },
  }),
  limits: { fileSize: CHAT_IMAGE_MAX_MB * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (!CHAT_IMAGE_MIME_RE.test(String(file.mimetype || ''))) {
      cb(new ApiError(400, `仅支持 PNG / JPG / WEBP / GIF / BMP 图片（收到 ${file.mimetype || '未知类型'}）`), false);
      return;
    }
    cb(null, true);
  },
});

/** 上传拒收错误：超限转成明确的 400 文案，其余异常交给全局处理器。 */
const aiImageUploadGuard = guardUpload(aiImageUpload.single('file'), (error) => {
  const detail = error.code === 'LIMIT_FILE_SIZE' ? `图片超过 ${CHAT_IMAGE_MAX_MB}MB 限制，请压缩后重试` : error.message;
  return new ApiError(400, `图片上传失败：${detail}`);
});

export function registerAiAttachmentRoutes(router: Router): void {
  router.post('/attachments', aiImageUploadGuard, async (ctx: AppContext) => {
    if (!ctx.request.file) {
      reply(ctx, 400, { error: '缺少图片文件' });
      return;
    }
    const storageKey = ctx.request.file.filename;
    const originalName = decodeUploadName(ctx.request.file.originalname || 'image');
    const mime = String(ctx.request.file.mimetype || 'image/png').toLowerCase();
    if (!CHAT_IMAGE_MIME_RE.test(mime)) {
      discardAiUpload(storageKey);
      reply(ctx, 400, { error: '仅支持 PNG / JPG / WEBP / GIF / BMP 图片' });
      return;
    }
    const projectId = Number(ctx.request.body?.project_id);
    try {
      ctx.body = await createAiAttachmentFromUpload({
        storageKey,
        originalName,
        mime,
        projectId: Number.isInteger(projectId) && projectId > 0 ? projectId : null,
        ownerUserId: ctx.state.user!.id,
      });
    } catch (e: any) {
      reply(ctx, 500, { error: `图片处理失败：${e?.message || String(e)}` });
    }
  });

  router.get('/attachments/:id', async (ctx: AppContext) => {
    const id = Number(ctx.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      reply(ctx, 400, { error: '缺少有效的图片 ID' });
      return;
    }
    const row = await getAiAttachment(id);
    if (!row || !isSafeStorageKey(row.storage_key)) {
      reply(ctx, 404, { error: '图片不存在' });
      return;
    }
    const isAdmin = isSystemAdminUser(ctx.state.user);
    if (Number(row.owner_user_id) !== Number(ctx.state.user?.id) && !isAdmin) {
      reply(ctx, 403, { error: '无权访问该图片' });
      return;
    }
    const file = join(AI_ATTACH_DIR, row.storage_key);
    if (!existsSync(file)) {
      reply(ctx, 404, { error: '图片文件已丢失' });
      return;
    }
    const attachment = await getAiAttachmentFile(id);
    if (!attachment) {
      reply(ctx, 404, { error: '图片文件已丢失' });
      return;
    }
    ctx.set('Content-Type', row.mime || 'image/png');
    ctx.set('Cache-Control', 'private, max-age=31536000, immutable');
    ctx.set('Content-Length', String(attachment.size));
    ctx.body = createReadStream(attachment.file);
  });

  router.delete('/attachments/:id', async (ctx: AppContext) => {
    const id = Number(ctx.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      reply(ctx, 400, { error: '缺少有效的图片 ID' });
      return;
    }
    const row = await getAiAttachment(id);
    if (!row) {
      // 已删除视为成功，前端移除缩略图即可，不再提示错误
      ctx.body = { ok: true };
      return;
    }
    const isAdmin = isSystemAdminUser(ctx.state.user);
    if (Number(row.owner_user_id) !== Number(ctx.state.user?.id) && !isAdmin) {
      reply(ctx, 403, { error: '无权删除该图片' });
      return;
    }
    if (row.task_id) {
      reply(ctx, 409, { error: '该图片已随消息保存，删除对应会话即可清理' });
      return;
    }
    await deleteStandaloneAiAttachment(row);
    ctx.body = { ok: true };
  });
}

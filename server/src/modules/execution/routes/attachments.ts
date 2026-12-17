/** Execution attachment storage and download routes. */
import { existsSync, mkdirSync, createReadStream, readdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import Router from '@koa/router';
import type { AppContext } from '../../../http/context.js';
import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import sharp from 'sharp';
import { ATTACH_DIR, now } from '../../../db.js';
import { insertExecutionAttachment } from '../services/access.js';
import { THUMB_DIR } from '../services/attachmentFiles.js';
import { requireRole } from '../../../auth.js';
import { isAddressableAttachmentName, decodeUploadName, attachmentUploadGuard } from '../../../http/attachmentUpload.js';
import { reply, replyEmpty } from '../../../http/reply.js';

const JWT_SECRET = process.env.JWT_SECRET || 'tcm-local-secret';
/** 图片缩略图（webp 320px 以内等比）落盘目录，与附件目录同级；动图/矢量/生成失败一律回退原图。 */
const THUMBABLE = /\.(png|jpe?g|webp|bmp|avif|tiff?)$/i;

export function registerExecutionAttachmentRoutes(router: Router): void {
  router.get('/attachments/stats', (ctx: AppContext) => {
    const files = readdirSync(ATTACH_DIR);
    let size = 0;
    for (const file of files) {
      try { size += statSync(join(ATTACH_DIR, file)).size; } catch { /* file removed during scan */ }
    }
    ctx.body = { count: files.length, size };
  });

  router.get('/attachments/:name', (ctx: AppContext) => {
    const name = ctx.params.name;
    // 黑名单口径与上传落盘清洗保持同一份实现（attachmentUpload.isAddressableAttachmentName），
    // 历史文件名可能含中文/乱码字符，不能走 ASCII 白名单，只拦路径穿越与控制字符。
    if (!isAddressableAttachmentName(name)) {
      reply(ctx, 400, { error: '非法文件名' });
      return;
    }
    const file = join(ATTACH_DIR, name);
    if (!existsSync(file)) {
      reply(ctx, 404, { error: '附件不存在' });
      return;
    }
    const header = ctx.get('authorization');
    const token = header.startsWith('Bearer ') ? header.slice(7) : String(ctx.query.token || '') || null;
    if (!token) { reply(ctx, 401, { error: '未登录' }); return; }
    try { jwt.verify(token, JWT_SECRET); } catch { reply(ctx, 401, { error: '未登录或登录已过期' }); return; }
    const isImage = /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name);
    if (isImage) {
      const extension = name.split('.').pop()?.toLowerCase();
      ctx.set('Content-Type', `image/${extension === 'svg' ? 'svg+xml' : extension}`);
    } else if (/\.(mp4|m4v)$/i.test(name)) {
      ctx.set('Content-Type', 'video/mp4');
    } else if (/\.webm$/i.test(name)) {
      ctx.set('Content-Type', 'video/webm');
    } else if (/\.mov$/i.test(name)) {
      ctx.set('Content-Type', 'video/quicktime');
    }
    ctx.set('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(name.replace(/^\d+_[a-f0-9]+_/, ''))}`);
    // stored_name 不可变（时间戳_uuid_原名），附件可长缓存；带鉴权仅入浏览器私有缓存，ETag 兜底 304。
    const stats = statSync(file);
    const etag = `"${stats.size}-${stats.mtimeMs}"`;
    ctx.set('Cache-Control', 'private, max-age=31536000, immutable');
    ctx.set('ETag', etag);
    if (ctx.get('if-none-match') === etag) {
      replyEmpty(ctx, 304);
      return;
    }
    // 视频进度条依赖 Range 分段请求，这里统一支持 206 响应。
    const range = /^bytes=(\d*)-(\d*)$/.exec(ctx.get('range').trim());
    if (range) {
      const size = stats.size;
      const start = range[1] ? Number.parseInt(range[1], 10) : range[2] ? Math.max(0, size - Number.parseInt(range[2], 10)) : 0;
      let end = range[2] && range[1] ? Number.parseInt(range[2], 10) : size - 1;
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
        ctx.set('Content-Range', `bytes */${size}`);
        replyEmpty(ctx, 416);
        return;
      }
      end = Math.min(end, size - 1);
      ctx.status = 206;
      ctx.set('Content-Range', `bytes ${start}-${end}/${size}`);
      ctx.set('Accept-Ranges', 'bytes');
      ctx.set('Content-Length', String(end - start + 1));
      ctx.body = createReadStream(file, { start, end });
      return;
    }
    ctx.set('Accept-Ranges', 'bytes');
    ctx.set('Content-Length', String(stats.size));
    ctx.body = createReadStream(file);
  });

  // 图片缩略图：webp 320px 以内等比，落盘缓存（缩略文件名 = 原名 + .webp）；动图/矢量/生成失败一律回退原图。
  const thumbToken = (ctx: AppContext) => {
    const header = ctx.get('authorization');
    return header.startsWith('Bearer ') ? header.slice(7) : String(ctx.query.token || '') || null;
  };
  router.get('/attachments/:name/thumb', async (ctx: AppContext) => {
    const name = ctx.params.name;
    if (!name || name === '.' || name === '..' || /[\\/:*?"<>|\0-\x1f\x7f]/.test(name)) {
      reply(ctx, 400, { error: '非法文件名' });
      return;
    }
    const file = join(ATTACH_DIR, name);
    if (!existsSync(file)) {
      reply(ctx, 404, { error: '附件不存在' });
      return;
    }
    const token = thumbToken(ctx);
    if (!token) { reply(ctx, 401, { error: '未登录' }); return; }
    try { jwt.verify(token, JWT_SECRET); } catch { reply(ctx, 401, { error: '未登录或登录已过期' }); return; }
    const originalUrl = `/api/execution/attachments/${encodeURIComponent(name)}?token=${encodeURIComponent(token)}`;
    if (!THUMBABLE.test(name)) {
      ctx.redirect(originalUrl);
      return;
    }
    if (!existsSync(THUMB_DIR)) mkdirSync(THUMB_DIR, { recursive: true });
    const thumb = join(THUMB_DIR, `${name}.webp`);
    try {
      const stats = statSync(file);
      if (!existsSync(thumb) || statSync(thumb).mtimeMs < stats.mtimeMs) {
        const tmp = join(THUMB_DIR, `.${Date.now()}_${randomUUID().slice(0, 8)}.tmp`);
        await sharp(file).rotate().resize({ width: 320, height: 320, fit: 'inside', withoutEnlargement: true }).webp({ quality: 80 }).toFile(tmp);
        renameSync(tmp, thumb);
      }
    } catch {
      ctx.redirect(originalUrl);
      return;
    }
    const thumbStats = statSync(thumb);
    const etag = `"t${thumbStats.size}-${thumbStats.mtimeMs}"`;
    ctx.set('Content-Type', 'image/webp');
    ctx.set('Cache-Control', 'private, max-age=31536000, immutable');
    ctx.set('ETag', etag);
    if (ctx.get('if-none-match') === etag) {
      replyEmpty(ctx, 304);
      return;
    }
    ctx.set('Content-Length', String(thumbStats.size));
    ctx.body = createReadStream(thumb);
  });

  router.post('/attachments', requireRole(['admin', 'member']), attachmentUploadGuard, async (ctx: AppContext) => {
    if (!ctx.request.file) {
      reply(ctx, 400, { error: '上传失败' });
      return;
    }
    const tempToken = randomUUID();
    const original = decodeUploadName(ctx.request.file.originalname);
    await insertExecutionAttachment({
      tempToken,
      storageKey: ctx.request.file.filename,
      filename: original,
      mime: ctx.request.file.mimetype || 'application/octet-stream',
      size: ctx.request.file.size,
      createdByUserId: ctx.state.user?.id || null,
      createdAt: now(),
    });
    ctx.body = { filename: original, stored_name: ctx.request.file.filename, size: ctx.request.file.size, mime: ctx.request.file.mimetype, temp_token: tempToken };
  });
}

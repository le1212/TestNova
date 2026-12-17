/** 附件上传基建：落盘命名约定、上传中间件、MCP 内联附件落盘与拒收错误映射（执行/缺陷/原型/批注共用）。 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import multer from '@koa/multer';
import { ATTACH_DIR } from '../db.js';
import { ApiError } from '../errors.js';
import { guardUpload } from './upload.js';

/** multer 1.x 按 latin1 解码 UTF-8 文件名，中文会变乱码，这里先还原。 */
export const decodeUploadName = (name: string) => Buffer.from(name, 'latin1').toString('utf8');
/** 附件上限：证据录屏视频普遍较大（与前端 UPLOAD_MAX_MB 一致） */
const MAX_ATTACHMENT_MB = 200;

/**
 * 落盘文件名清洗：替换文件系统 / URL 非法字符（调用方已负责 latin1 还原）。
 * 反斜杠必须一并清洗：Windows 上 `path.join(dir, 'a\\..\\..\\x')` 会归一化逃出目录，
 * MCP 内联附件的 name 完全由调用方控制，不清洗即任意路径写文件。
 */
export const safeAttachmentName = (name: string) => name.replace(/[\\/:*?"<>|\0-\x1f\x7f]/g, '_');

/**
 * 附件名是否可寻址：必须是附件目录下的裸文件名（不含路径分隔符/控制字符）。
 * 下载路由与评论附件白名单共用这一条规则，避免各处各写一份正则。
 */
export function isAddressableAttachmentName(name: unknown): boolean {
  const text = String(name || '').trim();
  return Boolean(text) && text !== '.' && text !== '..' && !/[\\/\0]/.test(text);
}

/**
 * 附件引用是否可寻址：stored_name 必须是附件目录下的裸文件名且文件真实存在。
 * 附件存储位置/命名规则只在本模块掌握，业务 service 通过本函数校验，不直接拼路径。
 */
export function attachmentExists(storedName: unknown): boolean {
  if (!isAddressableAttachmentName(storedName)) return false;
  return existsSync(join(ATTACH_DIR, String(storedName).trim()));
}

/**
 * 清理本次内联落盘但最终未入库的文件（校验/事务失败时回滚用）。
 * 只接受裸文件名；清理失败不掩盖原始错误。
 */
export function discardAttachmentFiles(storedNames: readonly string[]): void {
  for (const storedName of storedNames) {
    if (!isAddressableAttachmentName(storedName)) continue;
    try {
      rmSync(resolveInsideAttachDir(String(storedName).trim()), { force: true });
    } catch {
      // 回滚清理属于尽力而为：文件残留不影响业务结果，绝不能覆盖原始错误
    }
  }
}

/**
 * 兜底防线：即使清洗规则未来被改窄，落盘路径也必须落在附件目录内。
 * Windows 上 path.join 会把 `a\..\..\x` 归一化逃出目录，这里用 resolve 结果做前缀校验。
 */
function resolveInsideAttachDir(storedName: string): string {
  const dir = resolve(ATTACH_DIR);
  const target = resolve(dir, storedName);
  if (!target.startsWith(dir + sep)) throw new InlineAttachmentError('附件文件名非法');
  return target;
}

/** 落盘引擎：批注图片等小型上传复用同一目录与「时间戳_uuid_原名」命名。 */
export const attachmentStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    if (!existsSync(ATTACH_DIR)) mkdirSync(ATTACH_DIR, { recursive: true });
    cb(null, ATTACH_DIR);
  },
  filename: (_req, file, cb) => {
    const safe = safeAttachmentName(decodeUploadName(file.originalname));
    cb(null, `${Date.now()}_${randomUUID().slice(0, 8)}_${safe}`);
  },
});

/** 内联附件上限：JSON 体总量 50MB、base64 放大 4/3，20MB 原文件留足余量；大文件请走 multipart 上传。 */
const MAX_INLINE_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const EXT_BY_MIME: Record<string, string> = {
  'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp',
  'video/mp4': '.mp4', 'video/webm': '.webm', 'application/pdf': '.pdf',
};

export class InlineAttachmentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InlineAttachmentError';
  }
}

/** MCP / AI 客户端没有 multipart 通道，允许把文件内容以 base64（或 data URL）内联，由服务端按同一命名约定落盘。 */
export function persistInlineAttachment(input: { name?: unknown; mime?: unknown; content_base64?: unknown }): {
  name: string; stored_name: string; size: number; mime: string;
} {
  const encoded = String(input.content_base64 || '').trim().replace(/^data:[^;,]*;base64,/i, '');
  if (!encoded) throw new InlineAttachmentError('内联附件内容为空');
  // 先按长度预检再解码，避免为超限内容分配大缓冲。
  if (encoded.length > Math.ceil(MAX_INLINE_ATTACHMENT_BYTES * 4 / 3) + 8) {
    throw new InlineAttachmentError(`内联附件超过 ${MAX_INLINE_ATTACHMENT_BYTES / 1024 / 1024}MB 限制，请改用上传接口`);
  }
  const buffer = Buffer.from(encoded, 'base64');
  if (!buffer.length) throw new InlineAttachmentError('内联附件内容无法解码');
  if (buffer.length > MAX_INLINE_ATTACHMENT_BYTES) {
    throw new InlineAttachmentError(`内联附件超过 ${MAX_INLINE_ATTACHMENT_BYTES / 1024 / 1024}MB 限制，请改用上传接口`);
  }
  const mime = String(input.mime || '').trim().toLowerCase() || 'application/octet-stream';
  const original = String(input.name || '').trim();
  const hasExtension = /\.[A-Za-z0-9]{1,8}$/.test(original);
  const fallbackExtension = EXT_BY_MIME[mime] || '';
  const baseName = safeAttachmentName(original || `attachment${fallbackExtension}`);
  const name = hasExtension || !fallbackExtension ? baseName : `${baseName}${fallbackExtension}`;
  const storedName = `${Date.now()}_${randomUUID().slice(0, 8)}_${name}`;
  if (!existsSync(ATTACH_DIR)) mkdirSync(ATTACH_DIR, { recursive: true });
  // wx：绝不复用同名文件，避免覆盖既有证据；路径必须落在附件目录内（防路径穿越）。
  writeFileSync(resolveInsideAttachDir(storedName), buffer, { flag: 'wx' });
  return { name, stored_name: storedName, size: buffer.length, mime };
}

export const attachmentUpload = multer({
  storage: attachmentStorage,
  limits: { fileSize: MAX_ATTACHMENT_MB * 1024 * 1024 },
});

/** 上传拒收错误：超限转成明确的 400 文案，其余异常交给全局处理器。 */
export const attachmentUploadGuard = guardUpload(attachmentUpload.single('file'), (error) => {
  const detail = error.code === 'LIMIT_FILE_SIZE' ? `附件超过 ${MAX_ATTACHMENT_MB}MB 限制，请压缩后重试` : error.message;
  return new ApiError(400, `附件上传失败：${detail}`);
});

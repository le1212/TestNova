/**
 * AI 对话图片附件用例：上传压缩落库、按归属读取、删除与孤儿清理、会话复制。
 * 文件系统操作与数据库记录成对收口；storage_key 共享时按引用计数清理磁盘文件。
 */
import { existsSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { AI_ATTACH_DIR, asyncDb, now } from '../../../db.js';
import { CHAT_IMAGE_MIME_RE, forgetChatImage, isSafeStorageKey } from '../../../ai/images.js';
import {
  countAiAttachmentsByStorageKey,
  deleteAiAttachmentsByIds,
  findAiAttachmentById,
  insertAiAttachment,
  listAiAttachmentKeysByTask,
  listAiAttachmentRowsByTask,
  listOrphanAiAttachments,
  type AiAttachmentKeyRow,
  type AiAttachmentRow,
} from '../repositories/aiAttachments.js';
import type { AsyncQueryable } from '../../../db/async.js';

/** 视觉模型对超长边图片会自行缩放：入库前统一压到 1568px 内，避免 base64 轮次成本失控。 */
const MAX_IMAGE_DIMENSION = 1568;
/** 超过该体积即使尺寸达标也重新编码压缩（截图/照片常见）。 */
const REENCODE_THRESHOLD_BYTES = 1_500_000;
/** 落盘目标体积：超出的图片再降一档分辨率，控制 base64 回传与每轮预填充。 */
const MAX_STORED_BYTES = 1_200_000;
/** PNG 体积不超过 JPEG 的该倍数时优先取 PNG：多花一点带宽换无损清晰度（截图文案可读）。 */
const PNG_FIDELITY_TOLERANCE = 1.3;
/** 二次降档的最长边。 */
const RETRY_IMAGE_DIMENSION = 1024;
/**
 * 每像素字节数超过该值说明 PNG 对这张图基本无效（照片类内容），直接走 JPEG：
 * 省下必然不会被采用的 PNG 编码开销（照片实测 PNG 比 JPEG 大 20 倍以上），缩短上传等待。
 */
const PNG_WORTHLESS_BYTES_PER_PIXEL = 1;
/** 未落库的临时上传保留窗口。 */
const ORPHAN_TTL_HOURS = 24;

const MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
};

export interface AiAttachmentMetadata {
  id: number;
  name: string;
  mime: string;
  size: number;
  width?: number;
  height?: number;
}

export interface AiAttachmentFile {
  row: AiAttachmentRow;
  file: string;
  size: number;
}

function mimeForFormat(format: 'png' | 'jpeg' | 'webp'): string {
  return format === 'jpeg' ? 'image/jpeg' : `image/${format}`;
}

function formatOptions(format: 'png' | 'jpeg' | 'webp') {
  if (format === 'jpeg') return { quality: 85, mozjpeg: true };
  if (format === 'webp') return { quality: 85 };
  // level 9 相对 6 只省个位数百分比，却慢一个数量级；上传等待优先
  return { compressionLevel: 6 };
}

function unlinkAiFile(storageKey: string): void {
  if (!isSafeStorageKey(storageKey)) return;
  try {
    unlinkSync(join(AI_ATTACH_DIR, storageKey));
  } catch { /* 已删除 */ }
}

/** 压缩换了格式（PNG→JPEG）时同步后缀，避免磁盘上是「名为 png 的 jpeg」。 */
function alignStorageExtension(storageKey: string, mime: string): string {
  const ext = MIME_EXT[mime];
  if (!ext || storageKey.endsWith(`.${ext}`)) return storageKey;
  const renamed = `${storageKey.replace(/\.[^.]+$/, '')}.${ext}`;
  try {
    renameSync(join(AI_ATTACH_DIR, storageKey), join(AI_ATTACH_DIR, renamed));
    return renamed;
  } catch {
    // 改名失败不影响功能：读取一律以库里的 mime 为准
    return storageKey;
  }
}

/**
 * 按候选格式分别编码并挑出落盘用的那一份。
 * 候选由调用方按图片特征挑选（见 candidateFormats）；PNG 与 JPEG 体积接近时取无损 PNG，
 * 差距明显时才为体积牺牲清晰度。
 */
async function chooseEncoding(
  filePath: string,
  resizeTo: number | null,
  formats: Array<'png' | 'jpeg' | 'webp'>
): Promise<{ buffer: Buffer; mime: string }> {
  const build = () => {
    let pipeline = sharp(filePath).rotate();
    if (resizeTo) pipeline = pipeline.resize({ width: resizeTo, height: resizeTo, fit: 'inside', withoutEnlargement: true });
    return pipeline;
  };
  const results = await Promise.all(formats.map((format) => {
    const pipeline = format === 'jpeg' ? build().flatten({ background: '#ffffff' }) : build();
    return pipeline.toFormat(format, formatOptions(format)).toBuffer().then((buffer) => ({ buffer, mime: mimeForFormat(format) }));
  }));
  const png = results.find((item) => item.mime === 'image/png');
  const jpeg = results.find((item) => item.mime === 'image/jpeg');
  if (png && jpeg) return png.buffer.length <= jpeg.buffer.length * PNG_FIDELITY_TOLERANCE ? png : jpeg;
  return results.reduce((best, item) => (item.buffer.length < best.buffer.length ? item : best));
}

/** 依据图片特征挑选值得尝试的编码格式（见 PNG_WORTHLESS_BYTES_PER_PIXEL 说明）。 */
function candidateFormats(mime: string, width: number, height: number, size: number): Array<'png' | 'jpeg' | 'webp'> {
  if (mime === 'image/jpeg') return ['jpeg'];
  // WebP 对照片同样高效且保留透明度，不需要 JPEG 兜底
  if (mime === 'image/webp') return ['webp'];
  const bytesPerPixel = size / Math.max(1, width * height);
  return bytesPerPixel > PNG_WORTHLESS_BYTES_PER_PIXEL ? ['jpeg'] : ['png', 'jpeg'];
}

/** 图片压缩/尺寸规范化；处理失败或压缩无收益时保留原文件（返回原始尺寸与体积）。 */
async function optimizeImageFile(filePath: string, mime: string): Promise<{ mime: string; size: number; width?: number; height?: number }> {
  const originalSize = statSync(filePath).size;
  try {
    const meta = await sharp(filePath).metadata();
    const width = meta.width || 0;
    const height = meta.height || 0;
    // 动图保留原文件，避免重编码后只剩第一帧
    if ((meta.pages || 1) > 1) return { mime, size: originalSize, width: width || undefined, height: height || undefined };
    const needsResize = Math.max(width, height) > MAX_IMAGE_DIMENSION;
    // 尺寸达标且体积可控：原样保留，不做无收益的重编码
    if (!needsResize && originalSize <= REENCODE_THRESHOLD_BYTES) {
      return { mime, size: originalSize, width: width || undefined, height: height || undefined };
    }
    const formats = candidateFormats(mime, width, height, originalSize);
    let best = await chooseEncoding(filePath, needsResize ? MAX_IMAGE_DIMENSION : null, formats);
    if (best.buffer.length > MAX_STORED_BYTES && Math.max(width, height) > RETRY_IMAGE_DIMENSION) {
      const smaller = await chooseEncoding(filePath, RETRY_IMAGE_DIMENSION, formats);
      if (smaller.buffer.length < best.buffer.length) best = smaller;
    }
    // 尺寸未超限时，压缩结果不比原图小就保留原图
    if (!needsResize && best.buffer.length >= originalSize) {
      return { mime, size: originalSize, width: width || undefined, height: height || undefined };
    }
    writeFileSync(filePath, best.buffer);
    const out = await sharp(best.buffer).metadata();
    return { mime: best.mime, size: best.buffer.length, width: out.width, height: out.height };
  } catch {
    return { mime, size: originalSize };
  }
}

/** 删除附件记录：数据库行、内存缓存与磁盘文件一起清理；共享 storage_key 最后一条引用消失后才删文件。 */
async function removeAttachmentRows(rows: AiAttachmentKeyRow[], database: AsyncQueryable = asyncDb): Promise<number> {
  if (!rows.length) return 0;
  await deleteAiAttachmentsByIds(rows.map((row) => row.id), database);
  for (const row of rows) forgetChatImage(Number(row.id));
  for (const storageKey of new Set(rows.map((row) => row.storage_key))) {
    const stillReferenced = await countAiAttachmentsByStorageKey(storageKey, database);
    if (!stillReferenced) unlinkAiFile(storageKey);
  }
  return rows.length;
}

/** 丢弃 multer 已落盘但未入库的上传（类型拒收/处理失败）。 */
export function discardAiUpload(storageKey: string): void {
  unlinkAiFile(storageKey);
}

/** 上传文件（multer 已落盘）→ 压缩规范化 → 记录入库 → 机会式清理孤儿。 */
export async function createAiAttachmentFromUpload(input: {
  storageKey: string;
  originalName: string;
  mime: string;
  projectId: number | null;
  ownerUserId: number;
}): Promise<AiAttachmentMetadata> {
  let storageKey = input.storageKey;
  try {
    const optimized = await optimizeImageFile(join(AI_ATTACH_DIR, storageKey), input.mime);
    storageKey = alignStorageExtension(storageKey, optimized.mime);
    const id = await insertAiAttachment({
      ownerUserId: input.ownerUserId,
      projectId: Number.isInteger(input.projectId) && Number(input.projectId) > 0 ? input.projectId : null,
      storageKey,
      originalName: input.originalName.slice(0, 200),
      mime: optimized.mime,
      size: optimized.size,
      width: optimized.width ?? null,
      height: optimized.height ?? null,
      createdAt: now(),
    });
    await cleanupOrphanAiAttachments();
    return {
      id,
      name: input.originalName,
      mime: optimized.mime,
      size: optimized.size,
      width: optimized.width,
      height: optimized.height,
    };
  } catch (error) {
    unlinkAiFile(storageKey);
    throw error;
  }
}

export async function getAiAttachment(id: number): Promise<AiAttachmentRow | undefined> {
  return findAiAttachmentById(id);
}

/** 读取附件文件描述；路径非法或文件缺失返回 null（由路由按 404 处理）。 */
export async function getAiAttachmentFile(id: number): Promise<AiAttachmentFile | null> {
  const row = await findAiAttachmentById(id);
  if (!row || !isSafeStorageKey(row.storage_key)) return null;
  const file = join(AI_ATTACH_DIR, row.storage_key);
  if (!existsSync(file)) return null;
  return { row, file, size: statSync(file).size };
}

/** 删除未落会话的图片（文件 + 记录）；已存在行才处理。 */
export async function deleteStandaloneAiAttachment(row: AiAttachmentRow): Promise<void> {
  await removeAttachmentRows([{ id: row.id, storage_key: row.storage_key }]);
}

/** 机会式清理：删除超过保留窗口仍未关联到会话的临时上传（文件 + 记录）。 */
export async function cleanupOrphanAiAttachments(): Promise<number> {
  const rows = await listOrphanAiAttachments(`-${ORPHAN_TTL_HOURS} hours`);
  return removeAttachmentRows(rows);
}

/** 删除会话时清理其图片（文件 + 记录）；返回清理数量。 */
export async function deleteAiAttachmentsForTask(taskId: number, database?: AsyncQueryable): Promise<number> {
  const rows = await listAiAttachmentKeysByTask(taskId, database);
  return removeAttachmentRows(rows, database);
}

/** 会话分支：复制附件记录并复用 storage_key，返回旧 ID → 新 ID 映射。 */
export async function cloneAiAttachmentsForTask(
  sourceTaskId: number,
  targetTaskId: number,
  database?: AsyncQueryable,
): Promise<Map<number, number>> {
  const rows = await listAiAttachmentRowsByTask(sourceTaskId, database);
  const mapping = new Map<number, number>();
  for (const row of rows) {
    if (!isSafeStorageKey(row.storage_key)) continue;
    const id = await insertAiAttachment({
      ownerUserId: row.owner_user_id,
      projectId: row.project_id,
      taskId: targetTaskId,
      storageKey: row.storage_key,
      originalName: row.original_name,
      mime: row.mime,
      size: row.size,
      width: row.width,
      height: row.height,
      createdAt: now(),
    }, database);
    mapping.set(Number(row.id), id);
  }
  return mapping;
}

export { CHAT_IMAGE_MIME_RE };

export { AI_ATTACH_DIR };

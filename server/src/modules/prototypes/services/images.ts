/** 原型图片处理：缩略图、宽高读取与画板名清理。 */
import { mkdirSync, renameSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';

/** 缩略图最长边：画板树里 320px 足够辨识（与附件缩略图口径一致）。 */
export const THUMB_MAX_EDGE = 320;

/** 画板名兜底与清理：去扩展名、压空白，避免空名/超长名进入树。 */
export function sanitizeBoardName(raw: string, fallback: string): string {
  const name = raw.replace(/\.[a-z0-9]+$/i, '').replace(/\s+/g, ' ').trim().slice(0, 120);
  return name || fallback;
}

/** 生成 webp 缩略图（原子写盘），失败返回空串并回退原图，不阻断导入。 */
export async function makeThumb(sourceAbs: string, targetAbs: string): Promise<string> {
  try {
    mkdirSync(dirname(targetAbs), { recursive: true });
    const tmp = `${targetAbs}.${randomUUID().slice(0, 8)}.tmp`;
    await sharp(sourceAbs).rotate().resize({ width: THUMB_MAX_EDGE, height: THUMB_MAX_EDGE, fit: 'inside', withoutEnlargement: true }).webp({ quality: 80 }).toFile(tmp);
    rmSync(targetAbs, { force: true });
    renameSync(tmp, targetAbs);
    return targetAbs;
  } catch {
    return '';
  }
}

/** 读取图片宽高；解析失败按 0 处理，不阻断导入（查看器按图片自然尺寸渲染）。 */
export async function readImageSize(abs: string): Promise<{ width: number; height: number }> {
  try {
    const meta = await sharp(abs).metadata();
    return { width: meta.width || 0, height: meta.height || 0 };
  } catch {
    return { width: 0, height: 0 };
  }
}

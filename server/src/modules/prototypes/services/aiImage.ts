/**
 * 画板图 → AI 视觉输入 data URL。
 * 原图（常见 1940px+）直喂视觉模型成本高且无收益：按需生成最长边 1280 的 JPEG 缓存，
 * 缓存放画板存储目录 ai-cache/ 下（版本更替整目录换血时缓存随旧画板一起消失，不会张冠李戴）。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { PROTOTYPE_DIR } from '../../../db.js';
import { resolveBoardFile } from './index.js';

const AI_IMAGE_MAX_EDGE = 1280;

export async function boardAiImageDataUrl(storagePath: string, imagePath: string, boardId: number): Promise<string | null> {
  const source = resolveBoardFile(storagePath, imagePath);
  if (!source) return null;
  const cacheDir = join(PROTOTYPE_DIR, storagePath, 'ai-cache');
  const cacheFile = join(cacheDir, `board-${boardId}.jpg`);
  try {
    if (!existsSync(cacheFile)) {
      mkdirSync(cacheDir, { recursive: true });
      const tmp = `${cacheFile}.${process.pid}.tmp`;
      await sharp(source).rotate().resize({ width: AI_IMAGE_MAX_EDGE, height: AI_IMAGE_MAX_EDGE, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 82 }).toFile(tmp);
      // 原子改名（同盘 rename）；目标已存在说明并发请求先到先得，删掉自己的临时文件即可
      try {
        renameSync(tmp, cacheFile);
      } catch {
        unlinkSync(tmp);
      }
    }
    return `data:image/jpeg;base64,${readFileSync(cacheFile).toString('base64')}`;
  } catch {
    return null;
  }
}

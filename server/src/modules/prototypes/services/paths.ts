/** 原型存储路径与文件响应工具。 */
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { extname, join, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { PROTOTYPE_DIR } from '../../../db.js';

export const TMP_DIR = join(PROTOTYPE_DIR, '.tmp');

export function ensureDirs(): void {
  mkdirSync(TMP_DIR, { recursive: true });
}

export function newStoragePath(): string {
  return `p-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
}

export const toPosix = (p: string) => p.replace(/\\/g, '/');

export function resolveBoardFile(storagePath: string, relativePath: string): string | null {
  if (!storagePath || !relativePath) return null;
  if (/^[a-zA-Z]:/.test(relativePath) || relativePath.includes('..') || /[:*?"<>|\0]/.test(relativePath)) return null;
  const base = join(PROTOTYPE_DIR, storagePath);
  const abs = join(base, relativePath);
  if (!abs.startsWith(base + sep)) return null;
  if (!existsSync(abs) || !statSync(abs).isFile()) return null;
  return abs;
}

const CONTENT_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
};

export function contentTypeOf(filePath: string): string {
  return CONTENT_TYPES[extname(filePath).toLowerCase()] || 'application/octet-stream';
}

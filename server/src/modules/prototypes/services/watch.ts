/**
 * 监视模式解析：从父级目录按子目录名关键词解析出最新出包目录。
 * 独立成纯函数模块（零数据库依赖），与 zip.ts/xdpacks.ts 同层，便于单测。
 */
import { createHash } from 'node:crypto';
import { readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { ZipSafetyError } from './zip.js';

/**
 * 设计侧出包目录名带时间戳（…【标注】xx-20260917 11.25_1791600127657），固定精确路径一出新包即失效。
 * 监视模式：父目录 + 关键词（通常是系统名），命中者中取修改时间最新的一个；
 * mtime 相同时按名称降序兜底，保证结果确定。只认目录，跳过符号链接与同步期间被移除的条目。
 */
export function resolveWatchedDirectory(parentPath: string, keyword: string): string {
  const kw = keyword.trim().toLowerCase();
  if (!kw) throw new ZipSafetyError('子目录关键词不能为空');
  let stat;
  try {
    stat = statSync(parentPath);
  } catch {
    // 父目录被移走/断网（UNC 不可达）时给出可读错误，而不是裸 ENOENT——自动同步失败通知直接展示这段话
    throw new ZipSafetyError(`监视目录不存在或不可访问：${parentPath}`);
  }
  if (!stat.isDirectory()) throw new ZipSafetyError('监视路径不是目录');
  const matches: Array<{ name: string; abs: string; mtimeMs: number }> = [];
  for (const name of readdirSync(parentPath)) {
    if (!name.toLowerCase().includes(kw)) continue;
    const abs = join(parentPath, name);
    let info;
    try {
      info = statSync(abs);
    } catch {
      continue; // 同步期间被移除的条目直接跳过
    }
    if (!info.isDirectory() || info.isSymbolicLink()) continue;
    matches.push({ name, abs, mtimeMs: info.mtimeMs });
  }
  if (!matches.length) {
    throw new ZipSafetyError(`父目录中没有名称包含「${keyword.trim()}」的子目录，请确认出包目录与关键词`);
  }
  matches.sort((a, b) => (b.mtimeMs - a.mtimeMs) || (a.name < b.name ? 1 : -1));
  return matches[0].abs;
}

/**
 * 目录内容指纹：递归汇总「相对路径 + 大小 + mtime」的哈希。
 * 自动同步用它在拉包前判定包是否有变化——没变化就不做版本更替，避免定时器刷出大量空版本。
 * 目录不存在/不可读返回 null（调用方按「无法判定 = 需要同步」处理）。
 */
export function computeDirectoryFingerprint(dirPath: string): string | null {
  let hash: ReturnType<typeof createHash>;
  try {
    hash = createHash('sha256');
    walk(dirPath);
  } catch {
    return null;
  }
  return hash.digest('hex');

  function walk(dir: string): void {
    const entries = readdirSync(dir, { withFileTypes: true });
    // 按名称排序保证遍历顺序确定（readdirSync 顺序不保证跨平台稳定）
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const abs = join(dir, entry.name);
      if (entry.isSymbolicLink()) continue; // 符号链接不进指纹，与解析器口径一致
      if (entry.isDirectory()) {
        walk(abs);
        continue;
      }
      if (!entry.isFile()) continue;
      const info = statSync(abs);
      const rel = relative(dirPath, abs).split(sep).join('/');
      hash.update(`${rel}:${info.size}:${Math.floor(info.mtimeMs)}\n`);
    }
  }
}

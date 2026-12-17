/**
 * 原型包安全解压：yauzl 流式解压，逐条目校验路径与总量。
 * 设计标注包来自外部共享目录，属于不可信输入：zip-slip（../ 穿越）、绝对路径、
 * 符号链接、解压炸弹（条目数/解压后总量/声明与实际不符）与白名单外后缀一律拒绝。
 */
import { createWriteStream, mkdirSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join, normalize, posix, sep } from 'node:path';
import type { Readable } from 'node:stream';
import yauzl from 'yauzl';

/** 与 multer 上限一致：设计标注包（约 25MB）远够用，200MB 覆盖大型项目整包。 */
export const MAX_ZIP_BYTES = 200 * 1024 * 1024;
/** 解压后条目数上限：39 画板包约 80 个文件，5000 覆盖任意合理整包。 */
export const MAX_ZIP_ENTRIES = 5000;
/** 解压后总字节上限：400MB，防解压炸弹。 */
export const MAX_UNCOMPRESSED_BYTES = 400 * 1024 * 1024;
/** 原型包内允许落盘的后缀：XDpacks 查看器需要的静态资源 + 常见图片。 */
export const PACKAGE_FILE_EXTENSIONS = /\.(png|jpe?g|webp|gif|svg|ico|bmp|js|mjs|json|html?|css|woff2?|ttf|otf|txt)$/i;
/** 散图导入只接受位图/矢量图片。 */
export const IMAGE_FILE_EXTENSIONS = /\.(png|jpe?g|webp|gif|svg|bmp)$/i;

export class ZipSafetyError extends Error {}

/** 归一化 zip 条目路径（统一 posix 分隔）并拒绝穿越/绝对路径/盘符；返回 null 表示不安全。 */
export function safeZipEntryName(entryName: string): string | null {
  if (!entryName || entryName.includes('\0')) return null;
  const unified = entryName.replace(/\\/g, '/');
  if (/^([a-zA-Z]:)?\//.test(unified)) return null;
  const normalized = posix.normalize(unified);
  if (normalized === '..' || normalized.startsWith('../') || normalized.split('/').includes('..')) return null;
  return normalized;
}

function openZip(zipPath: string): Promise<yauzl.ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true, autoClose: false }, (err, zipfile) => (err ? reject(err) : resolve(zipfile)));
  });
}

function collectEntries(zipfile: yauzl.ZipFile): Promise<yauzl.Entry[]> {
  return new Promise((resolve, reject) => {
    const entries: yauzl.Entry[] = [];
    const onEntry = (entry: yauzl.Entry) => {
      entries.push(entry);
      zipfile.readEntry();
    };
    const onEnd = () => {
      zipfile.off('entry', onEntry);
      zipfile.off('error', onError);
      resolve(entries);
    };
    const onError = (err: Error) => {
      zipfile.off('entry', onEntry);
      zipfile.off('end', onEnd);
      reject(err);
    };
    zipfile.on('entry', onEntry);
    zipfile.once('end', onEnd);
    zipfile.once('error', onError);
    zipfile.readEntry();
  });
}

function openEntryStream(zipfile: yauzl.ZipFile, entry: yauzl.Entry): Promise<Readable> {
  return new Promise((resolve, reject) => {
    zipfile.openReadStream(entry, (err, stream) => (err || !stream ? reject(err || new Error('无法读取压缩条目')) : resolve(stream)));
  });
}

function pipeToFile(stream: Readable, target: string, declaredSize: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const output = createWriteStream(target);
    let written = 0;
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      output.destroy();
      stream.destroy?.();
      reject(error);
    };
    stream.on('data', (chunk: Buffer) => {
      written += chunk.length;
      // 实际写出超过声明大小即为解压炸弹特征：正常资源不会说谎，超限立刻断流止损。
      if (written > declaredSize + 1024) fail(new ZipSafetyError(`压缩条目实际大小超过声明（疑似解压炸弹）：${basename(target)}`));
    });
    stream.on('error', fail);
    output.on('error', fail);
    output.on('finish', () => {
      if (settled) return;
      settled = true;
      resolve();
    });
    stream.pipe(output);
  });
}

export interface ZipExtractResult {
  /** 落盘文件数（不含目录条目） */
  fileCount: number;
  uncompressedTotal: number;
}

/**
 * 解压 zip 到目标目录。任一条目不安全即整体抛错（ZipSafetyError），
 * 由调用方清理临时目录，绝不把半包内容落进正式存储。
 */
export async function extractZipSafely(zipPath: string, targetDir: string, allowedExtensions: RegExp): Promise<ZipExtractResult> {
  const zipfile = await openZip(zipPath);
  let uncompressedTotal = 0;
  let fileCount = 0;
  try {
    if (zipfile.entryCount > MAX_ZIP_ENTRIES) {
      throw new ZipSafetyError(`压缩包含 ${zipfile.entryCount} 个条目，超过 ${MAX_ZIP_ENTRIES} 上限`);
    }
    const entries = await collectEntries(zipfile);
    for (const entry of entries) {
      if (entry.fileName.endsWith('/')) continue;
      const safeName = safeZipEntryName(entry.fileName);
      if (!safeName) throw new ZipSafetyError(`压缩包含不安全路径：${entry.fileName}`);
      if (!allowedExtensions.test(safeName)) throw new ZipSafetyError(`压缩包含不允许的文件类型：${entry.fileName}`);
      uncompressedTotal += entry.uncompressedSize;
      if (uncompressedTotal > MAX_UNCOMPRESSED_BYTES) throw new ZipSafetyError('解压后总大小超过 400MB 上限（疑似解压炸弹）');
      const target = join(targetDir, safeName);
      if (!normalize(target).startsWith(normalize(targetDir) + sep)) {
        throw new ZipSafetyError(`条目越出目标目录：${entry.fileName}`);
      }
      mkdirSync(dirname(target), { recursive: true });
      const stream = await openEntryStream(zipfile, entry);
      await pipeToFile(stream, target, entry.uncompressedSize);
      fileCount += 1;
    }
  } finally {
    zipfile.close();
  }
  return { fileCount, uncompressedTotal };
}

/** 递归列出目录下所有文件（相对路径，统一 / 分隔）；拒绝符号链接，只收白名单后缀。 */
export function listDirectoryFiles(rootDir: string, allowedExtensions: RegExp): string[] {
  const results: string[] = [];
  const stack: string[] = [''];
  while (stack.length) {
    const rel = stack.pop() as string;
    const abs = join(rootDir, rel);
    for (const name of readdirSync(abs)) {
      const childRel = rel ? `${rel}/${name}` : name;
      const childAbs = join(rootDir, childRel);
      const stat = statSync(childAbs);
      if (stat.isSymbolicLink()) throw new ZipSafetyError(`目录包含符号链接，已拒绝导入：${childRel}`);
      if (stat.isDirectory()) stack.push(childRel);
      else if (stat.isFile() && allowedExtensions.test(name)) results.push(childRel);
    }
  }
  return results.sort();
}

/**
 * 原型模块导入编排：XDpacks 包 / 散图 / 在线链接 / 本地或共享目录四类来源统一入库。
 * 文件落盘 data/prototypes/<storage_path>/，数据库只存相对路径；
 * 全部导入先写临时目录（data/prototypes/.tmp/），校验与缩略图完成后原子改名进正式目录，
 * 失败即整体清理——正式存储里不会出现半包内容。
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { join, dirname, basename, relative } from 'node:path';
import { randomUUID } from 'node:crypto';
import { PROTOTYPE_DIR, asyncDb, now } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import * as prototypesRepo from '../repositories/prototypes.js';
import { ZipSafetyError, extractZipSafely, listDirectoryFiles, PACKAGE_FILE_EXTENSIONS, IMAGE_FILE_EXTENSIONS } from './zip.js';
import { parseXdpacksPackage, XdpacksParseError } from './xdpacks.js';
import { computeDirectoryFingerprint, resolveWatchedDirectory } from './watch.js';
import { fetchFigmaBoardsToDir, getFigmaPat, parseFigmaFileKey } from './figma.js';
import { makeThumb, readImageSize, sanitizeBoardName } from './images.js';
import { TMP_DIR, contentTypeOf, ensureDirs, newStoragePath, resolveBoardFile, toPosix } from './paths.js';

export { contentTypeOf, resolveBoardFile } from './paths.js';

export { ZipSafetyError, XdpacksParseError, resolveWatchedDirectory };


export type PrototypeSourceType = 'xdpacks' | 'images' | 'link' | 'source';

export interface PreparedBoard {
  name: string;
  guid: string;
  width: number;
  height: number;
  /** 相对 storage_path 的图片路径（posix 分隔） */
  imagePath: string;
  /** 相对 storage_path 的缩略图路径；空 = 无缩略图，前端回退原图 */
  thumbPath: string;
}

export interface PreparedPackage {
  kind: 'xdpacks' | 'images';
  /** XDpacks 包内声明的设计名（images 来源为空） */
  packageName: string;
  boards: PreparedBoard[];
  skippedBoards: number;
}

export interface ImportResult {
  prototype_id: number;
  name: string;
  source_type: PrototypeSourceType;
  board_count: number;
  skipped_boards: number;
}



/** 在解压结果里定位 data.js（必须位于 assets/ 目录内，最浅优先），返回其绝对路径；找不到返回 null。 */
function findXdpacksDataFile(rootDir: string): string | null {
  const candidates: Array<{ path: string; depth: number }> = [];
  const walk = (dir: string, depth: number) => {
    for (const name of readdirSync(dir)) {
      const abs = join(dir, name);
      const stat = statSync(abs);
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        walk(abs, depth + 1);
      } else if (name === 'data.js' && basename(dir) === 'assets') {
        candidates.push({ path: abs, depth });
      }
    }
  };
  walk(rootDir, 0);
  if (!candidates.length) return null;
  candidates.sort((a, b) => a.depth - b.depth);
  return candidates[0].path;
}

interface BoardImageCandidate {
  imageAbs: string;
  /** 现成缩略图（XDpacks 的 -icon 小图）；空 = 需要现场生成 */
  thumbAbs: string;
}

/** 为画板挑选切图：优先主图 assets/<guid>.png，回退图标 assets/<guid>-icon.png。 */
function pickXdpacksBoardImage(packageRoot: string, guid: string): BoardImageCandidate | null {
  const main = join(packageRoot, 'assets', `${guid}.png`);
  const icon = join(packageRoot, 'assets', `${guid}-icon.png`);
  const hasMain = existsSync(main);
  const hasIcon = existsSync(icon);
  if (hasMain) {
    return { imageAbs: main, thumbAbs: hasIcon ? icon : '' };
  }
  if (hasIcon) {
    return { imageAbs: icon, thumbAbs: icon };
  }
  return null;
}

/**
 * 从解压后的临时目录准备画板清单：XDpacks 包按 artboard 组织，否则按散图组织。
 * 只分析不落库；返回结果配合 rename 进正式目录后由调用方写库。
 *
 * 注意路径基准：包可能嵌套在来源目录的子目录里（目录同步解析父级、或来源目录本身套了一层包），
 * image_path/thumb_path 一律以「相对 tmpDir 根」的实际落盘位置为准——硬拼 `assets/...`
 * 会产生库记录与磁盘文件错位（历史缺陷：整包在子目录时全部画板图 404）。导出仅为测试。
 */
export async function prepareFromExtracted(tmpDir: string): Promise<PreparedPackage> {
  const relOf = (abs: string) => toPosix(relative(tmpDir, abs));
  const dataFile = findXdpacksDataFile(tmpDir);
  if (dataFile) {
    const packageRoot = dirname(dirname(dataFile));
    const pack = parseXdpacksPackage(readFileSync(dataFile, 'utf8'));
    const boards: PreparedBoard[] = [];
    let skipped = 0;
    for (let index = 0; index < pack.artboards.length; index += 1) {
      const artboard = pack.artboards[index];
      const candidate = pickXdpacksBoardImage(packageRoot, artboard.guid);
      if (!candidate) {
        skipped += 1;
        continue;
      }
      let thumbRel = '';
      if (candidate.thumbAbs) {
        thumbRel = relOf(candidate.thumbAbs);
      } else {
        const generated = await makeThumb(candidate.imageAbs, join(packageRoot, 'thumbs', `${artboard.guid}.webp`));
        thumbRel = generated ? relOf(generated) : '';
      }
      boards.push({
        name: sanitizeBoardName(artboard.name, `画板 ${index + 1}`),
        guid: artboard.guid,
        width: artboard.width,
        height: artboard.height,
        imagePath: relOf(candidate.imageAbs),
        thumbPath: thumbRel,
      });
    }
    if (!boards.length) throw new XdpacksParseError('XDpacks 包内没有任何画板切图（assets/<guid>.png 缺失）');
    return { kind: 'xdpacks', packageName: pack.name, boards, skippedBoards: skipped };
  }
  const images = listDirectoryFiles(tmpDir, IMAGE_FILE_EXTENSIONS);
  if (!images.length) throw new ZipSafetyError('压缩包里既不是 XDpacks 标注包，也没有可导入的图片');
  const boards: PreparedBoard[] = [];
  for (let index = 0; index < images.length; index += 1) {
    const rel = images[index];
    const abs = join(tmpDir, rel);
    const name = sanitizeBoardName(basename(rel), `图片 ${index + 1}`);
    const targetRel = toPosix(join('boards', `${String(index).padStart(4, '0')}_${basename(rel)}`));
    const targetAbs = join(tmpDir, targetRel);
    mkdirSync(dirname(targetAbs), { recursive: true });
    renameSync(abs, targetAbs);
    const { width, height } = await readImageSize(targetAbs);
    const generated = await makeThumb(targetAbs, join(tmpDir, 'thumbs', `${String(index).padStart(4, '0')}.webp`));
    boards.push({
      name,
      guid: '',
      width,
      height,
      imagePath: targetRel,
      thumbPath: generated ? toPosix(join('thumbs', basename(generated))) : '',
    });
  }
  return { kind: 'images', packageName: '', boards, skippedBoards: 0 };
}

async function insertBoards(prototypeId: number, boards: PreparedBoard[], database: AsyncQueryable = asyncDb): Promise<void> {
  for (const [index, board] of boards.entries()) {
    await prototypesRepo.insertPrototypeBoard({
      prototypeId,
      name: board.name,
      externalGuid: board.guid,
      width: board.width,
      height: board.height,
      imagePath: board.imagePath,
      thumbPath: board.thumbPath,
      sortOrder: index,
    }, database);
  }
}

export async function touchPrototype(prototypeId: number): Promise<void> {
  await prototypesRepo.touchPrototypeUpdatedAt(prototypeId, now());
}

interface ImportCommit {
  projectId: number;
  userId: number | null;
  /** 画板文件所在临时目录，提交时原子改名进正式存储 */
  tmpDir: string;
  sourceType: PrototypeSourceType;
  name: string;
  versionLabel?: string;
  boards: PreparedBoard[];
  skippedBoards: number;
  /** 目录导入时记录同步来源路径，供一键同步复用；zip/散图为空 */
  syncSourcePath?: string;
  /** 监视模式：父级目录 + 子目录关键词，同步时动态解析最新命中包 */
  syncParentPath?: string;
  syncKeyword?: string;
  /** Figma 连接器：file key + 可选节点 id，非空时同步走 Figma API */
  figmaFileKey?: string;
  figmaNodeId?: string;
}

/** 画板目录原子改名进正式存储并落库；落库失败回滚改名，正式存储不出现没有库记录的目录。 */
async function commitPrototypeImport(commit: ImportCommit): Promise<ImportResult> {
  const storagePath = newStoragePath();
  const finalDir = join(PROTOTYPE_DIR, storagePath);
  if (existsSync(finalDir)) rmSync(finalDir, { recursive: true, force: true });
  renameSync(commit.tmpDir, finalDir);
  try {
    const prototypeId = await prototypesRepo.insertImportedPrototype({
      projectId: commit.projectId,
      userId: commit.userId,
      name: commit.name,
      sourceType: commit.sourceType,
      linkUrl: '',
      storagePath,
      versionLabel: commit.versionLabel || '',
      note: '',
      syncSourcePath: commit.syncSourcePath || '',
      syncParentPath: commit.syncParentPath || '',
      syncKeyword: commit.syncKeyword || '',
      figmaFileKey: commit.figmaFileKey || '',
      figmaNodeId: commit.figmaNodeId || '',
    });
    await insertBoards(prototypeId, commit.boards);
    await touchPrototype(prototypeId);
    return { prototype_id: prototypeId, name: commit.name, source_type: commit.sourceType, board_count: commit.boards.length, skipped_boards: commit.skippedBoards };
  } catch (error) {
    rmSync(finalDir, { recursive: true, force: true });
    throw error;
  }
}

/** 画板集来源：zip 文件或本地/共享目录，两者走同一校验与归一化管道。 */
export type PackageSource = { kind: 'zip'; zipPath: string } | { kind: 'dir'; dirPath: string };

/**
 * 把任意来源的画板集搬运进临时目录并完成校验/缩略图/归一化。
 * 返回的 tmpDir 由调用方负责清理（commitPrototypeImport 会把它改名进正式存储）。
 */
async function stagePackageSource(source: PackageSource): Promise<{ tmpDir: string; prepared: PreparedPackage }> {
  ensureDirs();
  const tmpDir = join(TMP_DIR, randomUUID());
  mkdirSync(tmpDir, { recursive: true });
  try {
    if (source.kind === 'zip') {
      await extractZipSafely(source.zipPath, tmpDir, PACKAGE_FILE_EXTENSIONS);
    } else {
      const stat = statSync(source.dirPath);
      if (!stat.isDirectory()) throw new ZipSafetyError('指定路径不是目录');
      const files = listDirectoryFiles(source.dirPath, PACKAGE_FILE_EXTENSIONS);
      if (!files.length) throw new ZipSafetyError('目录内没有白名单允许的文件（XDpacks 包或图片）');
      for (const rel of files) {
        const target = join(tmpDir, rel);
        mkdirSync(dirname(target), { recursive: true });
        cpSync(join(source.dirPath, rel), target);
      }
    }
    const prepared = await prepareFromExtracted(tmpDir);
    return { tmpDir, prepared };
  } catch (error) {
    rmSync(tmpDir, { recursive: true, force: true });
    throw error;
  }
}

export interface ImportZipInput {
  projectId: number;
  userId: number | null;
  /** multer 已落盘的 zip 文件绝对路径 */
  zipPath: string;
  originalName: string;
  nameOverride?: string;
  versionLabel?: string;
}

/** 导入 zip（XDpacks 标注包或纯图片包）。成功返回导入结果；失败清理临时目录后抛错。 */
export async function importPrototypeFromZip(input: ImportZipInput): Promise<ImportResult> {
  const { tmpDir, prepared } = await stagePackageSource({ kind: 'zip', zipPath: input.zipPath });
  try {
    const name = (input.nameOverride || prepared.packageName || input.originalName.replace(/\.zip$/i, '')).trim() || '未命名原型';
    return commitPrototypeImport({
      projectId: input.projectId,
      userId: input.userId,
      tmpDir,
      sourceType: prepared.kind,
      name,
      versionLabel: input.versionLabel,
      boards: prepared.boards,
      skippedBoards: prepared.skippedBoards,
    });
  } finally {
    if (existsSync(tmpDir)) rmSync(tmpDir, { recursive: true, force: true });
  }
}

export interface ImportImagesInput {
  projectId: number;
  userId: number | null;
  name: string;
  versionLabel?: string;
  /** multer 已落盘的图片绝对路径与原始文件名 */
  files: Array<{ path: string; originalName: string }>;
}

/** 导入散图：每张图一个画板，名取文件名。至少一张，否则报错。 */
export async function importPrototypeFromImages(input: ImportImagesInput): Promise<ImportResult> {
  const usable = input.files.filter((file) => IMAGE_FILE_EXTENSIONS.test(file.originalName));
  if (!usable.length) throw new ZipSafetyError('没有可导入的图片文件（支持 png/jpg/webp/gif/svg/bmp）');
  ensureDirs();
  const tmpDir = join(TMP_DIR, randomUUID());
  mkdirSync(tmpDir, { recursive: true });
  try {
    const staged: Array<{ stagedAbs: string; originalName: string }> = [];
    usable.forEach((file, index) => {
      const safeName = basename(file.originalName).replace(/[\\/:*?"<>|]/g, '_');
      const stagedAbs = join(tmpDir, 'boards', `${String(index).padStart(4, '0')}_${safeName}`);
      mkdirSync(dirname(stagedAbs), { recursive: true });
      cpSync(file.path, stagedAbs);
      staged.push({ stagedAbs, originalName: safeName });
    });
    const boards: PreparedBoard[] = [];
    for (let index = 0; index < staged.length; index += 1) {
      const item = staged[index];
      const { width, height } = await readImageSize(item.stagedAbs);
      const thumbAbs = await makeThumb(item.stagedAbs, join(tmpDir, 'thumbs', `${String(index).padStart(4, '0')}.webp`));
      boards.push({
        name: sanitizeBoardName(item.originalName, `图片 ${index + 1}`),
        guid: '',
        width,
        height,
        imagePath: toPosix(join('boards', basename(item.stagedAbs))),
        thumbPath: thumbAbs ? toPosix(join('thumbs', basename(thumbAbs))) : '',
      });
    }
    return commitPrototypeImport({
      projectId: input.projectId,
      userId: input.userId,
      tmpDir,
      sourceType: 'images',
      name: input.name.trim() || '未命名原型',
      versionLabel: input.versionLabel,
      boards,
      skippedBoards: 0,
    });
  } finally {
    if (existsSync(tmpDir)) rmSync(tmpDir, { recursive: true, force: true });
  }
}

export interface ImportDirectoryInput {
  projectId: number;
  userId: number | null;
  /** 本地或共享（UNC）目录绝对路径；带 syncKeyword 时视为父级监视目录 */
  dirPath: string;
  nameOverride?: string;
  versionLabel?: string;
  /** 子目录关键词（不区分大小写包含匹配）：每次同步自动选关键词命中的最新子目录 */
  syncKeyword?: string;
}

/**
 * 管理员通道：直接从本地/共享目录导入。目录结构与 zip 相同（XDpacks 包或图片集），
 * 校验规则与 zip 一致（白名单后缀、拒绝符号链接、必须有可识别画板）。
 * 带 syncKeyword 时 dirPath 视为父级监视目录：本次导入取关键词命中的最新子目录，
 * 并把「父目录 + 关键词 + 实际解析路径」一并落库，之后一键同步自动跟新包。
 */
export async function importPrototypeFromDirectory(input: ImportDirectoryInput): Promise<ImportResult> {
  const keyword = input.syncKeyword?.trim() || '';
  const resolvedDir = keyword ? resolveWatchedDirectory(input.dirPath, keyword) : input.dirPath;
  const { tmpDir, prepared } = await stagePackageSource({ kind: 'dir', dirPath: resolvedDir });
  try {
    const fallbackName = prepared.packageName || basename(resolvedDir.replace(/[\\/]+$/, '')) || '未命名原型';
    return commitPrototypeImport({
      projectId: input.projectId,
      userId: input.userId,
      tmpDir,
      sourceType: prepared.kind,
      name: (input.nameOverride || fallbackName).trim() || '未命名原型',
      versionLabel: input.versionLabel,
      boards: prepared.boards,
      skippedBoards: prepared.skippedBoards,
      syncSourcePath: resolvedDir,
      syncParentPath: keyword ? input.dirPath : '',
      syncKeyword: keyword,
    });
  } finally {
    if (existsSync(tmpDir)) rmSync(tmpDir, { recursive: true, force: true });
  }
}

export interface ImportFigmaInput {
  projectId: number;
  userId: number | null;
  /** Figma 文件 URL 或裸 file key */
  fileInput: string;
  /** 可选节点 id（node-id 形式或冒号形式均可），指定后只导入该节点的子画板 */
  nodeId?: string;
  nameOverride?: string;
  versionLabel?: string;
}

/**
 * Figma 连接器导入：拉取画板导出图进临时目录后走统一归一化管道（与 zip/目录零差异）。
 * 画板集来源记为 images 类型；figma_file_key/node_id 落库供一键同步复用。
 */
export async function importPrototypeFromFigma(input: ImportFigmaInput): Promise<ImportResult> {
  const pat = getFigmaPat();
  if (!pat) throw new ZipSafetyError('尚未配置 Figma 访问令牌：请管理员在「设置 → AI 配置 → Figma 集成」中填写');
  const fileKey = parseFigmaFileKey(input.fileInput);
  if (!fileKey) throw new ZipSafetyError('无法识别 Figma 文件：请粘贴文件链接（figma.com/file/…）或文件 key');
  ensureDirs();
  const tmpDir = join(TMP_DIR, randomUUID());
  mkdirSync(tmpDir, { recursive: true });
  try {
    await fetchFigmaBoardsToDir({ fileKey, nodeId: input.nodeId, pat, tmpDir });
    const prepared = await prepareFromExtracted(tmpDir);
    return commitPrototypeImport({
      projectId: input.projectId,
      userId: input.userId,
      tmpDir,
      sourceType: prepared.kind,
      name: (input.nameOverride || prepared.packageName || 'Figma 原型').trim() || '未命名原型',
      versionLabel: input.versionLabel,
      boards: prepared.boards,
      skippedBoards: prepared.skippedBoards,
      figmaFileKey: fileKey,
      figmaNodeId: input.nodeId || '',
    });
  } finally {
    if (existsSync(tmpDir)) rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Figma 一键同步：从 Figma API 重新导出画板并走版本更替管道（绑定按名迁移，行为与目录同步一致）。
 */
export async function syncPrototypeFromFigma(input: { prototypeId: number; userId: number | null }): Promise<ReimportResult> {
  const prototype = await prototypesRepo.findPrototypeFigmaSource(input.prototypeId);
  if (!prototype?.figma_file_key) throw new Error('该原型不是 Figma 原型');
  const pat = getFigmaPat();
  if (!pat) throw new ZipSafetyError('尚未配置 Figma 访问令牌：请管理员在「设置 → AI 配置 → Figma 集成」中填写');
  ensureDirs();
  const tmpDir = join(TMP_DIR, randomUUID());
  mkdirSync(tmpDir, { recursive: true });
  try {
    await fetchFigmaBoardsToDir({ fileKey: prototype.figma_file_key, nodeId: prototype.figma_node_id || undefined, pat, tmpDir });
    return await reimportPrototypeVersion({
      prototypeId: input.prototypeId,
      userId: input.userId,
      source: { kind: 'dir', dirPath: tmpDir },
      // version_label 不传 = 保持原值；figma 列不变（undefined = 不更新）
    });
  } finally {
    if (existsSync(tmpDir)) rmSync(tmpDir, { recursive: true, force: true });
  }
}

export interface ReimportResult extends ImportResult {
  /** 按画板名成功迁移的绑定数 */
  migrated_links: number;
  /** 名称在新版本中找不到的绑定（board_id 置空 + drifted=1，等待人工确认） */
  drifted_links: Array<{ id: number; requirement_id: number; board_name: string }>;
}

/**
 * 版本更替：用新画板集（zip 或目录）替换既有原型的画板集。
 * 绑定按「画板名」迁移：同名 → 指向新画板并清除漂移标记；不同名 → board_id 置空并标记 drifted，
 * 绝不静默删除绑定。文件先换（旧目录改名保底），数据库事务成功后才物理删除旧文件。
 * syncSourcePath 传入时同步更新同步来源（目录通道更新后即获得一键同步能力）。
 */
export async function reimportPrototypeVersion(input: { prototypeId: number; userId: number | null; source: PackageSource; versionLabel?: string; syncSourcePath?: string; syncParentPath?: string; syncKeyword?: string }): Promise<ReimportResult> {
  const prototype = await prototypesRepo.findPrototypeWorkRow(input.prototypeId);
  if (!prototype) throw new Error('原型不存在');
  if (prototype.source_type === 'link' || prototype.source_type === 'source') {
    throw new Error('在线链接与源文件归档没有画板，不支持版本更替');
  }
  const { tmpDir, prepared } = await stagePackageSource(input.source);
  try {
    const storageDir = join(PROTOTYPE_DIR, prototype.storage_path);
    const backupDir = `${storageDir}.old-${Date.now()}`;
    renameSync(storageDir, backupDir);
    let result: ReimportResult;
    try {
      renameSync(tmpDir, storageDir);
      result = await asyncDb.tx(async (tx): Promise<ReimportResult> => {
        await prototypesRepo.deletePrototypeBoards(input.prototypeId, tx);
        await insertBoards(input.prototypeId, prepared.boards, tx);
        const newIdsByName = new Map<string, number>();
        for (const row of await prototypesRepo.listPrototypeBoardIdsByName(input.prototypeId, tx)) {
          newIdsByName.set(row.name, row.id);
        }
        let migrated = 0;
        const drifted: ReimportResult['drifted_links'] = [];
        const bindings = await prototypesRepo.listPrototypeBoardBindings(input.prototypeId, tx);
        for (const binding of bindings) {
          const newBoardId = newIdsByName.get(binding.board_name);
          if (newBoardId) {
            await prototypesRepo.updatePrototypeBoardLink(binding.id, newBoardId, false, tx);
            migrated += 1;
          } else {
            await prototypesRepo.updatePrototypeBoardLink(binding.id, null, true, tx);
            drifted.push({ id: binding.id, requirement_id: binding.requirement_id, board_name: binding.board_name });
          }
        }
        // 仅显式传入时才改同步来源：zip 通道更新不能清掉目录原型的 sync_source_path
        await prototypesRepo.updatePrototypeVersionAndSync({
          prototypeId: input.prototypeId,
          versionLabel: input.versionLabel ?? prototype.version_label,
          updatedAt: now(),
          syncSourcePath: input.syncSourcePath,
          syncParentPath: input.syncParentPath,
          syncKeyword: input.syncKeyword,
        }, tx);
        return {
          prototype_id: input.prototypeId,
          name: prototype.name,
          source_type: prototype.source_type as PrototypeSourceType,
          board_count: prepared.boards.length,
          skipped_boards: prepared.skippedBoards,
          migrated_links: migrated,
          drifted_links: drifted,
        };
      });
    } catch (error) {
      // 数据库失败：文件回滚到旧版本，保证「看到的内容」与库一致。
      rmSync(storageDir, { recursive: true, force: true });
      renameSync(backupDir, storageDir);
      throw error;
    }
    rmSync(backupDir, { recursive: true, force: true });
    return result;
  } finally {
    if (existsSync(tmpDir)) rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * 一键同步：从同步来源重新拉取画板集并走版本更替管道。
 * 两种来源模式：
 * - 监视模式（sync_parent_path + sync_keyword）：动态解析关键词命中的最新子目录——
 *   设计侧出新包（新时间戳目录）后无需任何配置变更，同步自动跟上；
 * - 精确模式（sync_source_path）：固定路径，路径还在就能同步。
 * 解析出的实际包路径回写 sync_source_path 供卡片展示；成败都写 sync_status 三件套——失败必须可见。
 */
export async function syncPrototypeFromDirectory(input: { prototypeId: number; userId: number | null }): Promise<ReimportResult & { resolved_dir?: string }> {
  const prototype = await prototypesRepo.findPrototypeWorkRow(input.prototypeId);
  if (!prototype) throw new Error('原型不存在');
  if (prototype.source_type === 'link' || prototype.source_type === 'source') {
    throw new Error('在线链接与源文件归档没有画板，不支持同步');
  }
  // Figma 原型走独立通道（重新导出画板图），不占用目录同步的三个字段
  if (prototype.figma_file_key) {
    return syncPrototypeFromFigma({ prototypeId: input.prototypeId, userId: input.userId });
  }
  if (!prototype.sync_source_path && !prototype.sync_parent_path) {
    throw new Error('该原型没有同步来源：仅「目录导入」或「目录通道版本更新」的原型支持一键同步，zip 上传请用版本更新');
  }
  try {
    // 监视模式：解析本次实际要拉的包；解析失败同样落 sync_error（父目录被移走、关键词改名等）
    const resolvedDir = prototype.sync_parent_path
      ? resolveWatchedDirectory(prototype.sync_parent_path, prototype.sync_keyword)
      : prototype.sync_source_path;
    const result = await reimportPrototypeVersion({
      prototypeId: input.prototypeId,
      userId: input.userId,
      source: { kind: 'dir', dirPath: resolvedDir },
      // 监视模式每次都刷新实际包路径；parent/keyword 不变（undefined = 不更新）
      syncSourcePath: resolvedDir,
    });
    // 记录包源内容指纹：自动同步据此跳过无变化的包，避免定时器刷空版本；算不出指纹留空（下次重拉）
    const fingerprint = computeDirectoryFingerprint(resolvedDir) || '';
    await prototypesRepo.updatePrototypeSyncOk({
      prototypeId: input.prototypeId,
      syncedAt: now(),
      fingerprint,
    });
    return { ...result, resolved_dir: resolvedDir };
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
    await prototypesRepo.updatePrototypeSyncError(input.prototypeId, message);
    throw error;
  }
}

/** 删除原型：级联删画板与绑定（FK），并清理落盘目录。 */
export async function deletePrototype(prototypeId: number): Promise<void> {
  const prototype = await prototypesRepo.findPrototypeWorkRow(prototypeId);
  if (!prototype) throw new Error('原型不存在');
  await prototypesRepo.deletePrototypeById(prototypeId);
  if (prototype.storage_path) {
    rmSync(join(PROTOTYPE_DIR, prototype.storage_path), { recursive: true, force: true });
  }
}

/** 解析画板文件绝对路径并做路径安全校验；文件不存在返回 null。 */

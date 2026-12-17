/** 原型域应用服务：registry。 */
import { requireProjectId, requirePrototype, loadPrototype, assertProjectAccess, actorName, fail, rethrowPrototypeError, type PrototypeActor, type PrototypeUploadInput } from './shared.js';
import { now } from '../../../db.js';
import { logAudit } from '../../platform/public.js';
import { autoBindPrototypeEndpoint, setPrototypeEndpoint } from './endpointBinding.js';
import { normalizeSectionGroups, type ProtoSectionGroup } from '../../../ai/protoVision.js';
import { deletePrototype as deletePrototypeRecord, importPrototypeFromDirectory, importPrototypeFromFigma, importPrototypeFromImages, importPrototypeFromZip, reimportPrototypeVersion, syncPrototypeFromDirectory, touchPrototype } from './index.js';
import { boardAiImageDataUrl } from './aiImage.js';
import * as prototypesRepo from '../repositories/prototypes.js';
/** 画板文件定位与 MIME 判定复用既有原型存储实现（路由只做文件流输出）。 */
export { contentTypeOf, resolveBoardFile } from './index.js';


export async function listPrototypes(
  actor: PrototypeActor,
  rawProjectId: unknown,
): Promise<prototypesRepo.PrototypeListRow[]> {
  const projectId = await requireProjectId(actor, rawProjectId);
  return prototypesRepo.listPrototypes(projectId);
}

export async function getPrototype(
  actor: PrototypeActor,
  prototypeId: number,
): Promise<prototypesRepo.PrototypeListRow & { boards: prototypesRepo.PrototypeBoardRow[] }> {
  const prototype = await requirePrototype(actor, prototypeId);
  const boards = await prototypesRepo.listPrototypeBoards(prototype.id);
  return { ...prototype, boards };
}

export async function createLinkPrototype(
  actor: PrototypeActor,
  rawProjectId: unknown,
  body: Record<string, unknown> | undefined,
): Promise<prototypesRepo.PrototypeListRow> {
  const projectId = await requireProjectId(actor, rawProjectId);
  const name = String(body?.name || '').trim();
  const linkUrl = String(body?.link_url || '').trim();
  if (!name) fail(400, '请填写原型名称');
  if (!/^https?:\/\/.+/i.test(linkUrl)) fail(400, '链接必须以 http(s):// 开头');
  const prototypeId = await prototypesRepo.insertLinkPrototype({
    projectId,
    name,
    linkUrl,
    note: String(body?.note || '').trim(),
    userId: actor.id || null,
  });
  try {
    await touchPrototype(prototypeId);
    await autoBindPrototypeEndpoint(projectId, prototypeId);
  } catch (error) {
    rethrowPrototypeError(error);
  }
  return loadPrototype(prototypeId);
}

export async function updatePrototype(
  actor: PrototypeActor,
  prototypeId: number,
  body: Record<string, unknown> | undefined,
): Promise<prototypesRepo.PrototypeListRow & { endpoint_propagation: unknown }> {
  const prototype = await requirePrototype(actor, prototypeId);
  let changed = false;
  const fields: { name?: string; note?: string; versionLabel?: string } = {};
  if (typeof body?.name === 'string' && body.name.trim()) {
    fields.name = body.name.trim();
    changed = true;
  }
  if (typeof body?.note === 'string') {
    fields.note = body.note.trim();
    changed = true;
  }
  if (typeof body?.version_label === 'string') {
    fields.versionLabel = body.version_label.trim();
    changed = true;
  }
  if (changed) {
    await prototypesRepo.updatePrototype(prototype.id, { ...fields, updatedAt: now() });
  }
  let endpointPropagation = null;
  if (Object.prototype.hasOwnProperty.call(body || {}, 'endpoint_id')) {
    const raw = body?.endpoint_id;
    const endpointId = raw == null || raw === '' ? null : Number(raw);
    if (endpointId != null && (!Number.isInteger(endpointId) || endpointId <= 0)) {
      fail(400, '适用端 ID 不合法');
    }
    endpointPropagation = await setPrototypeEndpoint(prototype.project_id, prototype.id, endpointId);
    logAudit(
      actorName(actor),
      'prototype_endpoint_set',
      `prototype:${prototype.id}`,
      `适用端 → ${endpointPropagation.endpoint?.name || '未标端'}（同步文档 ${endpointPropagation.documents_updated} 份、需求点 ${endpointPropagation.points_updated} 个）`,
    );
  }
  const updated = await loadPrototype(prototype.id);
  return { ...updated, endpoint_propagation: endpointPropagation };
}

export async function deletePrototype(actor: PrototypeActor, prototypeId: number): Promise<{ ok: true }> {
  const prototype = await requirePrototype(actor, prototypeId);
  try {
    await deletePrototypeRecord(prototype.id);
  } catch (error) {
    rethrowPrototypeError(error);
  }
  return { ok: true };
}

/* ---------- 导入 / 版本更替 / 同步 ---------- */

export async function uploadPrototype(
  actor: PrototypeActor,
  rawProjectId: unknown,
  input: PrototypeUploadInput,
): Promise<unknown> {
  const projectId = await requireProjectId(actor, rawProjectId);
  if (input.zipFile && input.imageFiles.length) fail(400, 'zip 包与散图不能同时上传，请分开导入');
  if (!input.zipFile && !input.imageFiles.length) fail(400, '请上传 zip 包或选择图片');
  if (!input.zipFile && input.imageFiles.length && !input.name) fail(400, '散图导入请填写原型名称');
  try {
    const result = input.zipFile
      ? await importPrototypeFromZip({
        projectId,
        userId: actor.id || null,
        zipPath: input.zipFile.path,
        originalName: input.zipFile.originalName,
        nameOverride: input.name || undefined,
        versionLabel: input.versionLabel || undefined,
      })
      : await importPrototypeFromImages({
        projectId,
        userId: actor.id || null,
        name: input.name,
        versionLabel: input.versionLabel || undefined,
        files: input.imageFiles.map((file) => ({ path: file.path, originalName: file.originalName })),
      });
    await autoBindPrototypeEndpoint(projectId, result.prototype_id);
    return result;
  } catch (error) {
    rethrowPrototypeError(error);
  }
}

export async function importFigma(
  actor: PrototypeActor,
  rawProjectId: unknown,
  body: Record<string, unknown> | undefined,
): Promise<unknown> {
  const projectId = await requireProjectId(actor, rawProjectId);
  const fileInput = String(body?.file_input || '').trim();
  if (!fileInput) fail(400, '请填写 Figma 文件链接或 key');
  try {
    const result = await importPrototypeFromFigma({
      projectId,
      userId: actor.id || null,
      fileInput,
      nodeId: String(body?.node_id || '').trim().replace(':', '-') || undefined,
      nameOverride: String(body?.name || '').trim() || undefined,
      versionLabel: String(body?.version_label || '').trim() || undefined,
    });
    logAudit(
      actorName(actor),
      'prototype_import_figma',
      `prototype:${result.prototype_id}`,
      `Figma 导入「${result.name}」（${result.board_count} 画板）`,
    );
    await autoBindPrototypeEndpoint(projectId, result.prototype_id);
    return result;
  } catch (error) {
    rethrowPrototypeError(error);
  }
}

export async function importDirectory(
  actor: PrototypeActor,
  rawProjectId: unknown,
  body: Record<string, unknown> | undefined,
): Promise<unknown> {
  const projectId = await requireProjectId(actor, rawProjectId);
  const dirPath = String(body?.dir_path || '').trim();
  if (!dirPath) fail(400, '请填写要导入的目录路径');
  // sync_keyword 非空 = 监视模式：dirPath 是父级目录，本次导入取关键词命中的最新子目录
  const syncKeyword = String(body?.sync_keyword || '').trim();
  try {
    const result = await importPrototypeFromDirectory({
      projectId,
      userId: actor.id || null,
      dirPath,
      nameOverride: String(body?.name || '').trim() || undefined,
      versionLabel: String(body?.version_label || '').trim() || undefined,
      syncKeyword: syncKeyword || undefined,
    });
    await autoBindPrototypeEndpoint(projectId, result.prototype_id);
    return result;
  } catch (error) {
    rethrowPrototypeError(error);
  }
}

export async function reimportVersionFromZip(
  actor: PrototypeActor,
  prototypeId: number,
  input: { filePath: string | null; versionLabel: string },
): Promise<unknown> {
  const prototype = await requirePrototype(actor, prototypeId);
  if (!input.filePath) fail(400, '请上传新版本的 zip 包');
  try {
    return await reimportPrototypeVersion({
      prototypeId: prototype.id,
      userId: actor.id || null,
      source: { kind: 'zip', zipPath: input.filePath },
      versionLabel: input.versionLabel,
    });
  } catch (error) {
    rethrowPrototypeError(error);
  }
}

export async function reimportVersionFromDirectory(
  actor: PrototypeActor,
  prototypeId: number,
  body: Record<string, unknown> | undefined,
): Promise<unknown> {
  const prototype = await requirePrototype(actor, prototypeId);
  const dirPath = String(body?.dir_path || '').trim();
  if (!dirPath) fail(400, '请填写新版本所在目录路径');
  const syncKeyword = String(body?.sync_keyword || '').trim();
  try {
    return await reimportPrototypeVersion({
      prototypeId: prototype.id,
      userId: actor.id || null,
      source: { kind: 'dir', dirPath },
      versionLabel: String(body?.version_label || '').trim(),
      syncSourcePath: dirPath,
      syncParentPath: syncKeyword ? dirPath : '',
      syncKeyword,
    });
  } catch (error) {
    rethrowPrototypeError(error);
  }
}

export async function syncPrototype(actor: PrototypeActor, prototypeId: number): Promise<unknown> {
  const prototype = await requirePrototype(actor, prototypeId);
  // 前置校验给出 400 语义；服务层仍有同名守卫兜底
  if (prototype.source_type === 'link' || prototype.source_type === 'source') {
    fail(400, '在线链接与源文件归档没有画板，不支持同步');
  }
  if (!prototype.sync_source_path && !prototype.sync_parent_path && !prototype.figma_file_key) {
    fail(400, '该原型没有同步来源：目录/监视/Figma 原型支持一键同步，zip 上传请用版本更新');
  }
  try {
    return await syncPrototypeFromDirectory({ prototypeId: prototype.id, userId: actor.id || null });
  } catch (error) {
    rethrowPrototypeError(error);
  }
}

/* ---------- 画板图片鉴权信息 ---------- */

export async function getBoardForImage(
  actor: PrototypeActor,
  prototypeId: number,
  boardId: number,
): Promise<prototypesRepo.BoardServeRow> {
  const board = await prototypesRepo.findBoardForServe(prototypeId, boardId);
  if (!board) fail(404, '画板不存在');
  await assertProjectAccess(actor, board.project_id);
  return board;
}

/* ---------- 视觉分组构建 ---------- */

/**
 * 分组构建：客户端按阅读器同一套解析送来「章节 + 候选画板」，服务端补齐图片 data URL。
 * 服务端不做章节解析（解析器只有前端一套，防止第三套实现漂移），只做归属校验与取图：
 * 画板必须属于一个已绑定到该需求文档的原型；取图失败的画板剔除。
 */
export async function buildVisionGroups(
  requirementId: number,
  rawGroups: unknown,
): Promise<{
  groups: ProtoSectionGroup[];
  droppedBoards: Array<{ name: string; reason: string }>;
  droppedGroups: string[];
  prototypeIds: Set<number>;
}> {
  const linkedPrototypeIds = new Set(await prototypesRepo.listLinkedPrototypeIds(requirementId));
  const groups: ProtoSectionGroup[] = [];
  const droppedBoards: Array<{ name: string; reason: string }> = [];
  const droppedGroups: string[] = [];
  const prototypeIds = new Set<number>();
  for (const group of normalizeSectionGroups(rawGroups)) {
    const boards: ProtoSectionGroup['boards'] = [];
    const imageDataUrls: string[] = [];
    for (const board of group.boards) {
      const row = await prototypesRepo.findVisionBoard(board.id);
      if (!row || !linkedPrototypeIds.has(row.prototype_id)) {
        droppedBoards.push({ name: board.name, reason: '画板不存在或未绑定到该需求文档' });
        continue;
      }
      const dataUrl = await boardAiImageDataUrl(row.storage_path, row.image_path, row.id);
      if (!dataUrl) {
        droppedBoards.push({ name: `${row.prototype_name} / ${row.name}`, reason: '画板图片不可读取' });
        continue;
      }
      boards.push({ id: row.id, name: board.name });
      imageDataUrls.push(dataUrl);
      prototypeIds.add(row.prototype_id);
    }
    if (boards.length) groups.push({ ...group, boards, imageDataUrls });
    else droppedGroups.push(group.section_title || '文档级绑定');
  }
  return { groups, droppedBoards, droppedGroups, prototypeIds };
}

/** 视觉能力前置校验：未开启图片理解时直接拒绝，不做纯文本静默降级 */

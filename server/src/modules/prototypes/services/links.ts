/** 原型域应用服务：links。 */
import { assertProjectAccess, fail, type PrototypeActor } from './shared.js';
import { canAccessProjectAsync } from '../../../rbac.js';
import * as prototypesRepo from '../repositories/prototypes.js';
/** 画板文件定位与 MIME 判定复用既有原型存储实现（路由只做文件流输出）。 */
export { contentTypeOf, resolveBoardFile } from './index.js';


export async function listLinks(
  actor: PrototypeActor,
  query: { requirementId: unknown; boardId: unknown; projectId: unknown },
): Promise<prototypesRepo.RequirementBoardLinkRow[]> {
  const requirementId = Number(query.requirementId || 0);
  const boardId = Number(query.boardId || 0);
  const projectId = Number(query.projectId || 0);
  if (!requirementId && !boardId && !projectId) fail(400, '请提供 requirement_id、board_id 或 project_id');
  const rows = await prototypesRepo.listLinks({ requirementId, boardId, projectId });
  // 越权拦截：逐行校验项目可见性（同一需求的绑定必然同项目，成本可忽略）。
  const visible: prototypesRepo.RequirementBoardLinkRow[] = [];
  for (const row of rows) {
    if (await canAccessProjectAsync(actor.id, row.project_id)) visible.push(row);
  }
  return visible;
}

export async function createLink(
  actor: PrototypeActor,
  body: Record<string, unknown> | undefined,
): Promise<prototypesRepo.RequirementBoardLinkRow> {
  const boardId = Number(body?.board_id);
  const requirementId = Number(body?.requirement_id);
  if (!boardId || !requirementId) fail(400, '缺少画板或需求文档 ID');
  const board = await prototypesRepo.findBoardBasic(boardId);
  if (!board) fail(404, '画板不存在');
  const requirement = await prototypesRepo.findRequirementDoc(requirementId);
  if (!requirement) fail(404, '需求文档不存在');
  if (board.project_id !== requirement.project_id) fail(400, '画板与需求文档不属于同一项目');
  await assertProjectAccess(actor, board.project_id);
  const sectionId = String(body?.section_id || '').trim();
  const sectionTitle = String(body?.section_title || '').trim();
  if (sectionId && !/^s-\d+$/.test(sectionId)) fail(400, '章节标识格式不正确');
  const existing = await prototypesRepo.findExistingBoardLink(requirementId, boardId, sectionId);
  if (existing) {
    const row = await prototypesRepo.findLinkById(existing.id);
    if (!row) fail(404, '绑定不存在');
    return row;
  }
  const linkId = await prototypesRepo.insertBoardLink({
    requirementId,
    prototypeId: board.prototype_id,
    boardId,
    boardName: board.name,
    sectionId,
    sectionTitle,
    userId: actor.id || null,
  });
  const row = await prototypesRepo.findLinkById(linkId);
  if (!row) fail(404, '绑定不存在');
  return row;
}

export async function requireLinkForActor(
  actor: PrototypeActor,
  linkId: number,
): Promise<prototypesRepo.LinkProjectRow> {
  const link = await prototypesRepo.findLinkProject(linkId);
  if (!link) fail(404, '绑定不存在');
  await assertProjectAccess(actor, link.project_id);
  return link;
}

export async function updateLink(
  actor: PrototypeActor,
  linkId: number,
  body: Record<string, unknown> | undefined,
): Promise<prototypesRepo.RequirementBoardLinkRow> {
  const link = await requireLinkForActor(actor, linkId);
  const input: { sectionId?: string; sectionTitle?: string; clearDrift?: boolean } = {};
  if (typeof body?.section_id === 'string') input.sectionId = body.section_id.trim();
  if (typeof body?.section_title === 'string') input.sectionTitle = body.section_title.trim();
  if (body?.clear_drift === true) input.clearDrift = true;
  await prototypesRepo.updateLink(link.id, input);
  const row = await prototypesRepo.findLinkById(link.id);
  if (!row) fail(404, '绑定不存在');
  return row;
}

export async function deleteLink(actor: PrototypeActor, linkId: number): Promise<{ ok: true }> {
  const link = await requireLinkForActor(actor, linkId);
  await prototypesRepo.deleteLink(link.id);
  return { ok: true };
}

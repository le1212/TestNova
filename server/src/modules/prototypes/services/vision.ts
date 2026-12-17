/** 原型域应用服务：vision。 */
import { buildVisionGroups } from './registry.js';
import { assertProjectAccess, actorName, fail, type PrototypeActor } from './shared.js';
import { logAudit } from '../../platform/public.js';
import { createProtoExtractionTask } from '../../tasks/index.js';
import { normalizeBoardIds } from './docTargets.js';
import { MAX_BOARDS_PER_DOC_TASK, type ProtoBoardInput } from '../../../ai/protoDoc.js';
import { resolvePrototypeEndpoint } from './endpointBinding.js';
import type { EndpointRef } from '../../requirements/public.js';
import { visionNotReadyMessage, visionReady } from '../../../ai/protoVision.js';
import { boardAiImageDataUrl } from './aiImage.js';
import * as prototypesRepo from '../repositories/prototypes.js';
/** 画板文件定位与 MIME 判定复用既有原型存储实现（路由只做文件流输出）。 */
export { contentTypeOf, resolveBoardFile } from './index.js';


export function requireVisionReady(): void {
  if (!visionReady()) fail(400, visionNotReadyMessage());
}

/** 视觉分组链路的分级失败提示：没绑定 vs 绑定了但图片全不可读，指引不同，禁止误导用户去重复绑定。 */
export function visionGroupsUnavailableMessage(
  action: string,
  droppedGroups: string[],
  droppedBoards: Array<{ name: string; reason: string }>,
): string {
  if (!droppedBoards.length && droppedGroups.length) {
    return `没有可${action}的画板分组：送来的分组均未通过归属校验（${droppedGroups.slice(0, 3).join('、')}${droppedGroups.length > 3 ? ' 等' : ''}），请确认画板已绑定到该需求文档`;
  }
  const detail = droppedBoards.slice(0, 3).map((b) => `${b.name}（${b.reason}）`).join('、');
  return `绑定画板的图片均不可读取，无法${action}：${detail}${droppedBoards.length > 3 ? ' 等' : ''}。请用「版本更新」重新导入原型后重试`;
}

export async function loadRequirementForActor(
  actor: PrototypeActor,
  requirementId: number,
): Promise<prototypesRepo.RequirementDocRow> {
  const doc = await prototypesRepo.findRequirementDoc(requirementId);
  if (!doc) fail(404, '需求文档不存在');
  await assertProjectAccess(actor, doc.project_id);
  return doc;
}

/** 测试点提取（异步任务）：从绑定画板 + 章节原文联合提取，结果带 board 溯源，工作台人工确认后落库。 */
export async function extractPoints(
  actor: PrototypeActor,
  body: Record<string, unknown> | undefined,
): Promise<{ task_id: number; group_count: number }> {
  const requirementId = Number(body?.requirement_id);
  if (!requirementId) fail(400, '缺少需求文档 ID');
  const doc = await loadRequirementForActor(actor, requirementId);
  requireVisionReady();
  const built = await buildVisionGroups(requirementId, body?.groups);
  if (!built.groups.length) fail(400, visionGroupsUnavailableMessage('提取测试点', built.droppedGroups, built.droppedBoards));
  // 提取面必须是单一原型：混装文档的章节可能来自不同端，同一次提取会产出来源不一致的测试点
  if (built.prototypeIds.size !== 1) {
    fail(400, '本次绑定的画板来自多个原型，无法确定测试点归属端：请先在「端归属治理」清理混装文档，或按原型分别提取');
  }
  const prototypeId = [...built.prototypeIds][0];
  const resolution = await resolvePrototypeEndpoint(doc.project_id, prototypeId);
  if (!resolution?.endpoint) {
    fail(
      400,
      `原型「${resolution?.prototype.name || '未知'}」尚未设置适用端：请到「原型库」为该原型选择适用端后再提取测试点`,
    );
  }
  const row = await createProtoExtractionTask(doc.project_id, requirementId, actor.id ?? null, built.groups, resolution.endpoint);
  logAudit(
    actorName(actor),
    'ai_extract_proto_points',
    `req:${requirementId}`,
    `后台任务 #${row.id}：从 ${built.groups.length} 个绑定组提取测试点（${resolution.endpoint.name}）`,
  );
  return { task_id: row.id, group_count: built.groups.length };
}

/* ---------- 基于原型画板撰写需求文档草稿 ---------- */

/** 任务入参校验 + 画板取图：所选画板必须属于当前项目、同一原型且图片可读；返回按用户顺序排列的视觉输入 */
export async function resolveDocDraftBoards(
  projectId: number,
  rawIds: unknown,
): Promise<{ boards: ProtoBoardInput[]; prototypeId: number | null; prototypeName: string; endpoint: EndpointRef }> {
  const ids = normalizeBoardIds(rawIds);
  if (!ids.length) fail(400, '请选择用于生成需求草稿的画板');
  if (ids.length > MAX_BOARDS_PER_DOC_TASK) fail(400, `一次最多选择 ${MAX_BOARDS_PER_DOC_TASK} 个画板`);
  const rows = await prototypesRepo.listDraftBoards(projectId, ids);
  // 一次草稿只能来自一个原型：跨原型画板混在一起做视觉生成，章节会无法按原型归属，
  // 落库时也无从判断文档归属（事故根因），必须在入口拒绝并引导分批生成。
  const prototypeIds = [...new Set(rows.map((row) => row.prototype_id))];
  if (prototypeIds.length > 1) {
    fail(400, '一次草稿只能选择一个原型的画板：请按原型分别生成，避免不同模块的需求混进同一份文档');
  }
  const prototypeId = prototypeIds[0] ?? null;
  if (!prototypeId) fail(400, '所选画板不属于任何原型，请刷新后重试');
  const resolution = await resolvePrototypeEndpoint(projectId, prototypeId);
  if (!resolution?.endpoint) {
    fail(
      400,
      `原型「${resolution?.prototype.name || rows[0]?.prototype_name || '未知'}」尚未设置适用端：请到「原型库」为该原型选择适用端后再生成需求草稿`,
    );
  }
  const byId = new Map(rows.map((row) => [row.id, row]));
  const boards: ProtoBoardInput[] = [];
  for (const id of ids) {
    const row = byId.get(id);
    if (!row) continue; // 画板不属于当前项目或已删除：静默跳过，数量校验以实际可用为准
    const dataUrl = await boardAiImageDataUrl(row.storage_path, row.image_path, row.id);
    if (!dataUrl) continue;
    boards.push({ id: row.id, name: row.name, imageDataUrl: dataUrl });
  }
  return {
    boards,
    prototypeId,
    prototypeName: rows[0]?.prototype_name || '原型',
    endpoint: resolution.endpoint,
  };
}

/** 草稿章节入参归一化（plan 预检与 confirm 落库共用）：标题去井号并限长，分类按模块名规则清洗，动作只认白名单。 */

/** 原型域应用服务：draftPlan。 */
import { requireVisionReady, resolveDocDraftBoards } from './vision.js';
import { requireProjectId, actorName, fail, type PrototypeActor } from './shared.js';
import { logAudit } from '../../platform/public.js';
import { createProtoDocTask, extractionTaskView, getLatestProtoDocTask } from '../../tasks/index.js';
import { boardIdsOfDraftTask, normalizeBoardIds, prototypeGuard, type PrototypeGuard } from './docTargets.js';
import { fallbackProtoCategory, sanitizeProtoCategory, sanitizeProtoPriority } from '../../../ai/protoDoc.js';
import { parseRequirementSections, sanitizeSectionTitle } from '../../requirements/index.js';
import { planDraftMerge, type DraftSectionOperation } from './docMerge.js';
import { endpointById, resolvePrototypeEndpoint } from './endpointBinding.js';
import type { EndpointRef } from '../../requirements/public.js';
import * as prototypesRepo from '../repositories/prototypes.js';
/** 画板文件定位与 MIME 判定复用既有原型存储实现（路由只做文件流输出）。 */
export { contentTypeOf, resolveBoardFile } from './index.js';


export function normalizeDraftSections(rawSections: unknown): DraftSectionOperation[] {
  const list = Array.isArray(rawSections) ? rawSections : [];
  return list.map((raw: any) => {
    const action = raw?.action === 'update' || raw?.action === 'add' || raw?.action === 'skip' ? raw.action : undefined;
    const title = sanitizeSectionTitle(raw?.title);
    return {
      title,
      content: String(raw?.content || ''),
      category: sanitizeProtoCategory(raw?.category, title) || fallbackProtoCategory(title),
      priority: sanitizeProtoPriority(raw?.priority),
      board_ids: normalizeBoardIds(raw?.board_ids),
      action: action as DraftSectionOperation['action'],
      target_section_id: raw?.target_section_id ? String(raw.target_section_id) : null,
      target_section_title: raw?.target_section_title ? sanitizeSectionTitle(raw.target_section_title) : null,
    };
  });
}

/**
 * 本次落库的原型守卫：任务画板范围（服务端任务 scope 优先，其次客户端 source_board_ids）
 * + 逐章 board_ids 的并集，与目标文档已绑定原型比对。plan 用于预览提示，confirm 据此硬性拦截跨原型写入。
 */
export async function draftPrototypeGuard(
  projectId: number,
  userId: number | null,
  targetRequirementId: number | null,
  taskId: unknown,
  sourceBoardIds: unknown,
  sections: DraftSectionOperation[],
): Promise<PrototypeGuard> {
  const boardIds = [
    ...(await boardIdsOfDraftTask(taskId, projectId, userId)),
    ...normalizeBoardIds(sourceBoardIds),
    ...sections.flatMap((section) => section.board_ids),
  ];
  return prototypeGuard(projectId, targetRequirementId, boardIds);
}

export function prototypeRefsLabel(refs: PrototypeGuard['draft_prototypes']): string {
  return refs.map((item) => item.name).join('、') || '未知原型';
}

/** 读取草稿落库目标文档：必须存在且属于当前项目（plan 与 confirm 同一入口校验）。 */
export async function loadDraftTarget(
  targetId: number,
  projectId: number,
): Promise<prototypesRepo.RequirementTargetRow> {
  const target = await prototypesRepo.findRequirementTarget(targetId);
  if (!target) fail(404, '要追加的需求文档不存在');
  if (target.project_id !== projectId) fail(400, '目标文档不属于当前项目');
  return target;
}

export type DraftEndpointConflict = 'missing_prototype_endpoint' | 'target_endpoint_mismatch' | null;

export interface DraftEndpointResolution {
  endpoint: EndpointRef | null;
  conflict: DraftEndpointConflict;
  /** 缺失端时用于提示的原型名 */
  prototype_name: string | null;
  target_endpoint: EndpointRef | null;
}

/**
 * 草稿落库的端归属解析：草稿原型（唯一）的显式端是权威来源；目标文档已标端时要求一致。
 * 无画板溯源的草稿只能继承目标文档端；两者都没有就拒绝落库——没有端的文档必然让 AI 猜端。
 */
export async function resolveDraftEndpoint(
  projectId: number,
  guard: PrototypeGuard,
  targetEndpointId: number | null,
): Promise<DraftEndpointResolution> {
  const targetEndpoint = await endpointById(projectId, targetEndpointId);
  if (guard.draft_prototypes.length === 1) {
    const prototype = guard.draft_prototypes[0];
    const resolution = await resolvePrototypeEndpoint(projectId, prototype.id);
    const endpoint = resolution?.endpoint || null;
    if (!endpoint) {
      return {
        endpoint: null,
        conflict: 'missing_prototype_endpoint',
        prototype_name: resolution?.prototype.name || prototype.name,
        target_endpoint: targetEndpoint,
      };
    }
    if (targetEndpoint && targetEndpoint.id !== endpoint.id) {
      return {
        endpoint,
        conflict: 'target_endpoint_mismatch',
        prototype_name: resolution?.prototype.name || prototype.name,
        target_endpoint: targetEndpoint,
      };
    }
    return {
      endpoint,
      conflict: null,
      prototype_name: resolution?.prototype.name || prototype.name,
      target_endpoint: targetEndpoint,
    };
  }
  if (targetEndpoint) return { endpoint: targetEndpoint, conflict: null, prototype_name: null, target_endpoint: targetEndpoint };
  return { endpoint: null, conflict: 'missing_prototype_endpoint', prototype_name: null, target_endpoint: null };
}

/** 需求草稿生成（异步任务）：所选画板分批视觉生成章节草稿，人工预览编辑后经确认接口落库。 */
export async function draftRequirement(
  actor: PrototypeActor,
  rawProjectId: unknown,
  body: Record<string, unknown> | undefined,
): Promise<{ task_id: number; board_count: number }> {
  const projectId = await requireProjectId(actor, rawProjectId);
  requireVisionReady();
  const { boards, prototypeId, prototypeName, endpoint } = await resolveDocDraftBoards(projectId, body?.board_ids);
  if (!boards.length) fail(400, '所选画板的图片都不可读取，无法生成草稿');
  const name = String(body?.name || '').trim() || `${prototypeName} 需求`;
  const row = await createProtoDocTask(projectId, actor.id ?? null, {
    name: name.slice(0, 120),
    prototypeId,
    prototypeName,
    boards,
    endpoint,
  });
  logAudit(
    actorName(actor),
    'ai_draft_requirement',
    `project:${projectId}`,
    `后台任务 #${row.id}：从 ${boards.length} 个画板生成需求草稿「${name.slice(0, 120)}」（${endpoint.name}）`,
  );
  return { task_id: row.id, board_count: boards.length };
}

/** 最近一次草稿任务（弹窗重开恢复进度/结果；限定当前项目与当前用户） */
export async function latestDraftTask(
  actor: PrototypeActor,
  rawProjectId: unknown,
): Promise<{ task: unknown }> {
  const projectId = await requireProjectId(actor, rawProjectId);
  const row = await getLatestProtoDocTask(actor.id, projectId);
  return { task: row ? extractionTaskView(row) : null };
}

/**
 * 草稿落库预检：把「与目标文档的去重匹配结果」一次性交给前端，预览据此默认「更新 / 新增 / 跳过」。
 * 前端不再自己解析原文比对标题——匹配规则（标题归一化、内容 Dice、草稿内合并）只有这一份实现，
 * 避免预览与落库口径漂移；confirm 会按最新原文重新计算，预检结果过期也不会写错。
 */
export async function planDraftRequirement(
  actor: PrototypeActor,
  rawProjectId: unknown,
  body: Record<string, unknown> | undefined,
): Promise<Record<string, unknown>> {
  const projectId = await requireProjectId(actor, rawProjectId);
  const rawSections = body?.sections;
  if (!Array.isArray(rawSections) || !rawSections.length) fail(400, '草稿没有章节，无法校验');
  if (rawSections.length > 200) fail(400, '章节数超过 200 上限，请拆分为多份文档');
  const sections = normalizeDraftSections(rawSections);
  const targetId = Number(body?.target_requirement_id) || null;
  const target = targetId ? await loadDraftTarget(targetId, projectId) : null;
  const existingRaw = String(target?.raw_content || '');
  const plan = planDraftMerge(existingRaw, sections);
  const guard = await draftPrototypeGuard(
    projectId,
    actor.id ?? null,
    target?.id ?? null,
    body?.task_id,
    body?.source_board_ids,
    sections,
  );
  const endpointResolution = await resolveDraftEndpoint(projectId, guard, target?.endpoint_id ?? null);
  return {
    target: target ? { id: target.id, name: target.name } : null,
    existing_sections: parseRequirementSections(existingRaw).sections.map((section) => ({
      id: section.id,
      title: section.title,
      level: section.level,
    })),
    endpoint: endpointResolution.endpoint,
    endpoint_conflict: endpointResolution.conflict,
    draft_prototype_name: endpointResolution.prototype_name,
    target_endpoint: endpointResolution.target_endpoint,
    ...guard,
    ...plan,
  };
}

/**
 * 草稿确认落库：逐章按「更新 / 新增 / 跳过」写入，替代此前「重名只能改名再追加」的规则。
 * AI 从不直接写业务表，这里是人工确认后的唯一入口；全程单事务，失败整体回滚。
 */

/**
 * 混装文档审计与确定性清理。
 *
 * 事故形态：一份需求文档同时绑定了多个原型（典型：后台原型 + 小程序原型），外来原型的草稿
 * 按同名章节更新了原文档正文，随后 AI 从被覆盖的正文里提取测试点、生成用例，管理端需求被
 * 写成小程序操作。入口守卫（docTargets + 端守门）只防新增写入，存量的混装必须能审计并清理。
 *
 * 清理口径（确定性、无模型成本）：
 * - 只删「只绑定外来原型」的章节：它们不属于保留原型，删除后不会丢保留原型的内容；
 * - 同时绑定保留原型的章节不删正文（可能是被外来原型覆盖过的原章节），只移除外来绑定，
 *   并列入 needs_regeneration，由用户用保留原型画板重新生成该节；
 * - 有同名需求点的外来章节拒绝自动删除（避免连带孤儿用例），要求人工先处理该需求点。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncDatabase, AsyncQueryable } from '../../../db/async.js';
import { logAudit } from '../../platform/public.js';
import { scheduleProjectIndex } from '../../../ai/rag.js';
import {
  locateSectionIds,
  normalizeSectionTitle,
  parseRequirementSections,
} from './sections.js';
import { applyRequirementOutline } from './outline.js';
import { fillRequirementPointEndpointsAsync } from './pointEndpoints.js';
import { findProjectRequirementRaw } from '../repositories/requirements.js';
import { listRequirementPointTitles } from '../repositories/points.js';
import { requireProjectPermission } from './access.js';
import {
  countAnnotationsForSections,
  countDistinctBoardIdsForPrototype,
  deleteAnnotationsBySection,
  deleteBoardLinksBySection,
  deleteForeignBoardLinks,
  findRequirementRawContent,
  listProjectBoardCountsByPrototype,
  listProjectRequirementDocs,
  listRequirementPrototypeLinkRows,
  remapSectionReferences,
  updateRequirementRawAndEndpoint,
  type RequirementPrototypeLinkRow,
} from '../../prototypes/public.js';

export interface PrototypeSectionRef {
  section_id: string;
  title: string;
}

export interface PrototypeSummary {
  id: number;
  name: string;
  endpoint_id: number | null;
  endpoint_name: string | null;
  section_count: number;
  board_count: number;
  sections: PrototypeSectionRef[];
}

export interface RequirementPrototypeAudit {
  requirement_id: number;
  name: string;
  endpoint_id: number | null;
  endpoint_name: string | null;
  prototypes: PrototypeSummary[];
  /** 绑定多个原型的文档：必须走清理 */
  mixed: boolean;
  /** 同一章节绑定了多个原型（正文可能被后写入的原型覆盖） */
  shared_sections: Array<PrototypeSectionRef & { prototype_names: string[] }>;
}

export interface MixedDocRepairPlan {
  requirement_id: number;
  name: string;
  keep_prototype: PrototypeSummary;
  endpoint: { id: number; name: string } | null;
  /** 只属于外来原型、将被删除正文的章节 */
  remove_sections: PrototypeSectionRef[];
  /** 同时绑定保留原型：保留正文、只删外来绑定，但正文可能已被覆盖 */
  needs_regeneration: PrototypeSectionRef[];
  /** 将被删除的外来绑定数（含 shared 章节上的外来绑定） */
  remove_links: number;
  /** 将被删除的批注数（只统计被删章节） */
  remove_annotations: number;
  /** 同名需求点拦截：有值时不可自动删除，需人工先处理 */
  blocked_points: Array<{ point_id: number; title: string; section_title: string }>;
  can_apply: boolean;
  reason: string | null;
}

type LinkRow = RequirementPrototypeLinkRow;

async function loadAuditRows(database: AsyncQueryable, projectId: number, requirementId?: number): Promise<LinkRow[]> {
  return listRequirementPrototypeLinkRows(projectId, requirementId, database);
}

/** 项目内混装文档审计：按文档聚合成「每个原型占了多少章节/画板」与共享章节。 */
export async function auditRequirementPrototypes(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<RequirementPrototypeAudit[]> {
  const docs = await listProjectRequirementDocs(projectId, database);
  const rows = await loadAuditRows(database, projectId);
  const boards = await listProjectBoardCountsByPrototype(projectId, database);
  const boardCount = new Map(boards.map((row) => [`${row.requirement_id}:${row.prototype_id}`, Number(row.board_count)]));
  const rowsByDoc = new Map<number, LinkRow[]>();
  for (const row of rows) {
    const list = rowsByDoc.get(Number(row.requirement_id)) || [];
    list.push(row);
    rowsByDoc.set(Number(row.requirement_id), list);
  }

  return docs.map((doc) => {
    const ownRows = rowsByDoc.get(Number(doc.requirement_id)) || [];
    const byPrototype = new Map<number, PrototypeSummary>();
    const sectionPrototypes = new Map<string, { title: string; names: Set<string>; prototypes: Set<number> }>();
    for (const row of ownRows) {
      const summary = byPrototype.get(row.prototype_id) || {
        id: row.prototype_id,
        name: row.prototype_name,
        endpoint_id: row.endpoint_id == null ? null : Number(row.endpoint_id),
        endpoint_name: row.endpoint_name,
        section_count: 0,
        board_count: boardCount.get(`${doc.requirement_id}:${row.prototype_id}`) || 0,
        sections: [],
      };
      if (!summary.sections.some((section) => section.section_id === row.section_id)) {
        summary.sections.push({ section_id: row.section_id, title: row.section_title });
        summary.section_count += 1;
      }
      byPrototype.set(row.prototype_id, summary);
      const bucket = sectionPrototypes.get(row.section_id) || { title: row.section_title, names: new Set<string>(), prototypes: new Set<number>() };
      bucket.names.add(row.prototype_name);
      bucket.prototypes.add(row.prototype_id);
      sectionPrototypes.set(row.section_id, bucket);
    }
    const prototypes = [...byPrototype.values()];
    const sharedSections = [...sectionPrototypes.entries()]
      .filter(([, value]) => value.prototypes.size > 1)
      .map(([sectionId, value]) => ({ section_id: sectionId, title: value.title, prototype_names: [...value.names] }));
    return {
      requirement_id: Number(doc.requirement_id),
      name: doc.name,
      endpoint_id: doc.endpoint_id == null ? null : Number(doc.endpoint_id),
      endpoint_name: doc.endpoint_name,
      prototypes,
      mixed: prototypes.length > 1,
      shared_sections: sharedSections,
    };
  });
}

/** 单文档的绑定明细（审计与修复共用）。 */
function loadDocumentLinks(database: AsyncQueryable, projectId: number, requirementId: number): Promise<LinkRow[]> {
  return loadAuditRows(database, projectId, requirementId);
}

/** 混装清理预检：不写库，返回将删除/保留的章节与拦截原因。 */
export async function planMixedDocRepair(
  projectId: number,
  requirementId: number,
  keepPrototypeId: number,
  database: AsyncQueryable = asyncDb,
): Promise<MixedDocRepairPlan> {
  const doc = await findProjectRequirementRaw(requirementId, projectId, database);
  if (!doc) throw new Error('需求文档不存在或不属于当前项目');
  const links = await loadDocumentLinks(database, projectId, requirementId);
  const keepLinks = links.filter((row) => row.prototype_id === keepPrototypeId);
  if (!keepLinks.length) throw new Error('保留原型没有绑定到该文档，无法清理');
  const keepPrototype = keepLinks[0];
  const endpoint = keepPrototype.endpoint_id
    ? { id: Number(keepPrototype.endpoint_id), name: keepPrototype.endpoint_name || '' }
    : null;

  const keepSectionIds = new Set(keepLinks.map((row) => row.section_id));
  const keepSectionRefs = [...new Map(keepLinks.map((row) => [row.section_id, { section_id: row.section_id, title: row.section_title }])).values()];
  const foreignSectionIds = new Set(links.filter((row) => row.prototype_id !== keepPrototypeId).map((row) => row.section_id));
  // 只删除原文里真实存在的章节；漂移绑定指向的旧章节不存在，只需删绑定
  const rawSectionIds = new Set(parseRequirementSections(String(doc.raw_content || '')).sections.map((section) => section.id));
  const removeIds = [...foreignSectionIds].filter((sectionId) => !keepSectionIds.has(sectionId) && rawSectionIds.has(sectionId));
  const sharedIds = [...foreignSectionIds].filter((sectionId) => keepSectionIds.has(sectionId));
  const titleOf = new Map(links.map((row) => [row.section_id, row.section_title]));
  const removeSections = removeIds.map((sectionId) => ({ section_id: sectionId, title: titleOf.get(sectionId) || '' }));
  const needsRegeneration = sharedIds.map((sectionId) => ({ section_id: sectionId, title: titleOf.get(sectionId) || '' }));

  // 同名需求点拦截：删除章节会留下无原文依据的需求点与用例，必须人工先处理
  const pointRows = await listRequirementPointTitles(requirementId, database);
  const blockedPoints: MixedDocRepairPlan['blocked_points'] = [];
  for (const section of removeSections) {
    const key = normalizeSectionTitle(section.title);
    const point = pointRows.find((row) => normalizeSectionTitle(row.title) === key);
    if (point) blockedPoints.push({ point_id: point.id, title: point.title, section_title: section.title });
  }
  const removeAnnotations = await countAnnotationsForSections(requirementId, removeIds, database);
  const keepBoardCount = await countDistinctBoardIdsForPrototype(requirementId, keepPrototypeId, database);
  const foreignLinkCount = links.filter((row) => row.prototype_id !== keepPrototypeId).length;
  const canApply = Boolean(endpoint) && !blockedPoints.length && (removeSections.length > 0 || foreignLinkCount > 0);
  const reason = !endpoint
    ? '保留原型尚未设置适用端：请先在原型库为它选择适用端'
    : blockedPoints.length
      ? `待删除章节存在同名需求点（${blockedPoints.map((item) => item.title).join('、')}），请先处理这些需求点`
      : !removeSections.length && !foreignLinkCount
        ? '没有可清理的外来章节或绑定'
        : null;

  return {
    requirement_id: requirementId,
    name: doc.name,
    keep_prototype: {
      id: keepPrototype.prototype_id,
      name: keepPrototype.prototype_name,
      endpoint_id: keepPrototype.endpoint_id,
      endpoint_name: keepPrototype.endpoint_name,
      section_count: keepSectionRefs.length,
      board_count: keepBoardCount,
      sections: keepSectionRefs,
    },
    endpoint,
    remove_sections: removeSections,
    needs_regeneration: needsRegeneration,
    remove_links: foreignLinkCount,
    remove_annotations: removeAnnotations,
    blocked_points: blockedPoints,
    can_apply: canApply,
    reason,
  };
}

export interface MixedDocRepairResult {
  removed_sections: number;
  removed_links: number;
  removed_annotations: number;
  remapped_sections: number;
  points_filled: number;
  endpoint: { id: number; name: string } | null;
  needs_regeneration: PrototypeSectionRef[];
}

/** 执行清理：删外来章节 + 外来绑定，把文档端改成保留原型的端，并补齐点级端。 */
export async function applyMixedDocRepair(
  projectId: number,
  requirementId: number,
  keepPrototypeId: number,
  database: AsyncDatabase = asyncDb,
): Promise<MixedDocRepairResult> {
  const plan = await planMixedDocRepair(projectId, requirementId, keepPrototypeId, database);
  if (!plan.can_apply || !plan.endpoint) throw new Error(plan.reason || '当前文档无法自动清理');
  const doc = await findRequirementRawContent(requirementId, database);
  const raw = String(doc.raw_content || '');
  const { sections } = parseRequirementSections(raw);
  const removeSet = new Set(plan.remove_sections.map((section) => section.section_id));
  const remaining = sections.filter((section) => !removeSet.has(section.id));
  const removeLines = new Set<number>();
  for (const section of sections) {
    if (!removeSet.has(section.id)) continue;
    for (let line = section.headingLine; line < section.bodyEndLine; line += 1) removeLines.add(line);
  }
  const keptLines = raw.split('\n').map((line) => line.replace(/\r$/, '')).filter((_, index) => !removeLines.has(index));
  const outline = applyRequirementOutline(keptLines.join('\n'));
  const newIds = locateSectionIds(outline.text, remaining.map((section) => ({ title: section.title, level: section.level })));
  const remap = new Map<string, string>();
  remaining.forEach((section, index) => {
    const next = newIds[index];
    if (next && next !== section.id) remap.set(section.id, next);
  });

  let removedLinks = 0;
  let removedAnnotations = 0;
  let remapped = 0;
  await database.tx(async (tx) => {
    // 先删被移除章节上的绑定与批注（章节正文已不存在，保留会形成悬挂引用）
    for (const sectionId of removeSet) {
      removedLinks += await deleteBoardLinksBySection(requirementId, sectionId, tx);
      removedAnnotations += await deleteAnnotationsBySection(requirementId, sectionId, tx);
    }
    // 外来原型在共享章节上的绑定同样删除；保留原型的绑定保留
    removedLinks += await deleteForeignBoardLinks(requirementId, keepPrototypeId, tx);
    // 章节序号重映射（两阶段，避免 UNIQUE 瞬时冲突）
    if (remap.size) {
      const token = `repair${Date.now().toString(36)}-`;
      await remapSectionReferences(
        requirementId,
        [...remap.entries()].map(([from, to]) => ({ from, to })),
        token,
        tx,
      );
      remapped = remap.size;
    }
    await updateRequirementRawAndEndpoint({
      requirementId,
      rawContent: outline.text,
      endpointId: plan.endpoint!.id,
    }, tx);
  });
  const pointsFilled = await fillRequirementPointEndpointsAsync(requirementId, database);
  return {
    removed_sections: plan.remove_sections.length,
    removed_links: removedLinks,
    removed_annotations: removedAnnotations,
    remapped_sections: remapped,
    points_filled: pointsFilled,
    endpoint: plan.endpoint,
    needs_regeneration: plan.needs_regeneration,
  };
}


/* ---------- 路由用包装：默认数据库 + 审计 ---------- */

export async function auditRequirementPrototypesForProject(actorId: number, projectId: number): Promise<RequirementPrototypeAudit[]> {
  await requireProjectPermission(actorId, projectId, 'story.read');
  return auditRequirementPrototypes(projectId);
}

export async function previewRequirementPrototypeRepair(
  actorId: number,
  projectId: number,
  requirementId: number,
  keepPrototypeId: number,
): Promise<MixedDocRepairPlan> {
  await requireProjectPermission(actorId, projectId, 'story.read');
  return planMixedDocRepair(projectId, requirementId, keepPrototypeId);
}

/** 混装清理执行：删除范围与预检完全一致，成功后刷新索引并写审计。 */
export async function repairRequirementPrototype(
  actorId: number,
  projectId: number,
  requirementId: number,
  keepPrototypeId: number,
  user: { display_name?: string; username?: string } | undefined,
): Promise<MixedDocRepairResult> {
  await requireProjectPermission(actorId, projectId, 'story.write');
  const result = await applyMixedDocRepair(projectId, requirementId, keepPrototypeId);
  scheduleProjectIndex(projectId);
  logAudit(
    user?.display_name || user?.username,
    'req_prototype_repair',
    `req:${requirementId}`,
    `混装清理：删除 ${result.removed_sections} 个外来章节 / ${result.removed_links} 条绑定，端归属 → ${result.endpoint?.name || '未标端'}`,
  );
  return result;
}

/**
 * 需求写入服务：需求文档与需求点的创建/更新（REST 与 MCP 同源）。
 *
 * 从 routes/requirements/documents.ts 与 points.ts 抽取；语义保持不变：
 * 原文整理与上限、文档端与绑定原型的冲突保护、需求点端补齐、需求点归属校验、分析失效与索引刷新。
 * 需求点更新采用「显式字段合并」：只覆盖请求中出现的字段，AI 工具不会把未感知的字段清空。
 */
import { now } from '../../../db.js';
import type { AsyncDatabase, AsyncQueryable } from '../../../db/async.js';
import { logAudit } from '../../platform/public.js';
import { scheduleProjectIndex } from '../../../ai/rag.js';
import { applyRequirementOutline, type RequirementOutline } from './outline.js';
import { normalizeCategory, projectEndpointsAsync } from './pointNormalize.js';
import { markRequirementAnalysisStale } from './staleness.js';
import { requireProjectPermission } from './access.js';
import {
  findProjectEndpointName,
  findRequirementRowAsync,
  insertRequirementDocumentFull,
  listRequirementBoundPrototypeEndpoints,
  updateRequirementDocument as updateRequirementDocumentRow,
} from '../repositories/requirements.js';
import {
  fillMissingPointEndpointsByRequirement,
  findPointOwnerAsync,
  insertRequirementPointFull,
  nextRequirementPointSort,
  updateRequirementPointFull,
} from '../repositories/points.js';
import { findBusinessDomainById } from '../../modtree/public.js';
import { findProjectEndpointRef } from '../../prototypes/public.js';

/** 原文上限：阅读器要全量渲染章节树并支持全文检索，超过该量级浏览器端体验不可控。 */
export const MAX_RAW_CONTENT_CHARS = 500_000;

/** 原文入参：仅接受字符串（非字符串按未提供处理），空白内容按「无原文」处理。 */
export function rawContentInput(value: unknown): string | null {
  const text = typeof value === 'string' ? value : '';
  return text.trim() ? text : null;
}

export function rawContentLimitError(value: string | null): string | null {
  if (!value || value.length <= MAX_RAW_CONTENT_CHARS) return null;
  return `需求原文超过 ${MAX_RAW_CONTENT_CHARS} 字符上限，请拆分为多份文档`;
}

/** 整理摘要：保存回包只带规模与命中规则，完整章节清单由预览接口按需返回 */
export function outlineSummary(outline: RequirementOutline) {
  return {
    section_count: outline.section_count,
    inserted: outline.inserted,
    rules: outline.rules,
    truncated: outline.truncated,
  };
}

export class RequirementWriteError extends Error {
  constructor(
    public readonly status: number,
    public readonly payload: Record<string, unknown>,
  ) {
    super(String(payload.error || '需求写入失败'));
    this.name = 'RequirementWriteError';
  }
}

export interface RequirementActor {
  id?: number;
  username?: string;
  display_name?: string;
}

export async function createRequirementDocument(
  database: AsyncQueryable,
  input: { project_id?: unknown; name?: unknown; version?: unknown; description?: unknown; endpoint_id?: unknown; raw_content?: unknown },
  actor: RequirementActor,
): Promise<{ id: number; has_raw_content: boolean; raw_content: string | null; outline: ReturnType<typeof outlineSummary> | null }> {
  const projectId = Number(input.project_id);
  const name = String(input.name || '').trim();
  if (!projectId || !name) {
    throw new RequirementWriteError(400, { error: '项目与需求名称必填' });
  }
  await requireProjectPermission(actor.id, projectId, 'story.write', 'project_not_found', '项目不存在或无权访问');
  const rawInput = rawContentInput(input.raw_content);
  const rawLimit = rawContentLimitError(rawInput);
  if (rawLimit) {
    throw new RequirementWriteError(400, { error: rawLimit });
  }
  const raw = rawInput ? applyRequirementOutline(rawInput) : null;
  const rawContent = raw?.text ?? null;
  const id = await insertRequirementDocumentFull({
    projectId,
    name,
    version: String(input.version || ''),
    description: String(input.description || ''),
    createdBy: actor.display_name || actor.username || '',
    endpointId: input.endpoint_id ? Number(input.endpoint_id) : null,
    rawContent,
  }, database);
  scheduleProjectIndex(projectId);
  logAudit(
    actor.display_name || actor.username,
    'req_create',
    `req:${id}`,
    `新建需求文档「${name}」${rawContent ? `，含原文 ${rawContent.length} 字符` : ''}${raw?.inserted ? `，自动整理 ${raw.inserted} 个章节标题` : ''}`,
  );
  return {
    id,
    has_raw_content: Boolean(rawContent),
    raw_content: rawContent,
    outline: raw ? outlineSummary(raw) : null,
  };
}

/** 文档更新：显式字段合并；原文仅在显式携带字符串时更新；文档端变更带原型冲突保护并补齐需求点端。 */
export async function updateRequirementDocument(
  database: AsyncDatabase,
  requirementId: number,
  patch: { name?: unknown; version?: unknown; description?: unknown; endpoint_id?: unknown; raw_content?: unknown; force_endpoint?: unknown },
  actor: RequirementActor,
): Promise<{ raw_changed: boolean; has_raw_content: boolean; raw_content: string | null; outline: ReturnType<typeof outlineSummary> | null; points_filled: number }> {
  const existing = await findRequirementRowAsync(requirementId, database);
  if (!existing) {
    throw new RequirementWriteError(404, { error: '需求文档不存在' });
  }
  await requireProjectPermission(actor.id, Number(existing.project_id), 'story.write', 'requirement_not_found', '需求文档不存在');
  const endpointId = patch.endpoint_id === undefined ? existing.endpoint_id : (patch.endpoint_id ? Number(patch.endpoint_id) : null);
  if (endpointId && !(await findProjectEndpointRef(existing.project_id, endpointId, database))) {
    throw new RequirementWriteError(400, { error: 'endpoint_not_in_project' });
  }
  // 文档绑定原型的端是权威来源：唯一且与所选端冲突时拒绝（除非显式 force），
  // 否则错误端会被补齐到全部需求点，测试点/用例随之按错误端生成（2026-10-28 事故）。
  if (patch.endpoint_id !== undefined && endpointId && patch.force_endpoint !== true) {
    const prototypeEndpoints = await listRequirementBoundPrototypeEndpoints(requirementId, database);
    const boundEndpointIds = [...new Set(prototypeEndpoints
      .map((item) => Number(item.endpoint_id))
      .filter((id) => Number.isInteger(id) && id > 0))];
    if (boundEndpointIds.length === 1 && boundEndpointIds[0] !== endpointId) {
      const prototypeName = prototypeEndpoints.find((item) => Number(item.endpoint_id) === boundEndpointIds[0])?.name || '绑定原型';
      const expectedName = (await findProjectEndpointName(boundEndpointIds[0], database))?.name;
      const selectedName = (await findProjectEndpointName(endpointId, database))?.name;
      throw new RequirementWriteError(409, {
        error: 'prototype_endpoint_mismatch',
        message: `该文档绑定的原型「${prototypeName}」属于「${expectedName || boundEndpointIds[0]}」，与所选的「${selectedName || endpointId}」不一致。请先修正原型端，或显式确认强制覆盖。`,
      });
    }
  }
  // 原文仅在请求显式携带字符串时更新：不感知该字段的调用方（AI 工具、旧客户端）不会把已保存的原文清空
  const hasRawInput = typeof patch.raw_content === 'string';
  const rawInput = hasRawInput ? rawContentInput(patch.raw_content) : null;
  const rawLimit = rawContentLimitError(rawInput);
  if (rawLimit) {
    throw new RequirementWriteError(400, { error: rawLimit });
  }
  const proposed = rawInput ? applyRequirementOutline(rawInput) : null;
  const proposedRaw = proposed?.text ?? '';
  const previousRaw = String(existing.raw_content || '');
  const rawChanged = hasRawInput && previousRaw.trim() !== proposedRaw.trim();
  const storedRaw = rawChanged ? proposedRaw : existing.raw_content;
  let pointsFilled = 0;
  // 文档字段与需求点端补齐在同一事务内，避免文档端已改、点级端未补齐的中间态
  await database.tx(async (tx) => {
    await updateRequirementDocumentRow({
      id: requirementId,
      name: String(patch.name ?? '').trim() || existing.name,
      version: (patch.version ?? existing.version) as string | null,
      description: (patch.description ?? existing.description) as string | null,
      endpointId,
      rawContent: storedRaw ?? null,
      updatedAt: now(),
    }, tx);
    if (patch.endpoint_id !== undefined && endpointId) {
      pointsFilled = await fillMissingPointEndpointsByRequirement(requirementId, endpointId, tx);
    }
  });
  if (existing.project_id) scheduleProjectIndex(Number(existing.project_id));
  if (patch.endpoint_id !== undefined) {
    logAudit(actor.display_name || actor.username, 'req_endpoint_set', `req:${requirementId}`, `端归属 → ${endpointId ?? '未标端'}${pointsFilled ? `，补齐 ${pointsFilled} 个需求点` : ''}`);
  }
  if (rawChanged) {
    logAudit(
      actor.display_name || actor.username,
      'req_raw_update',
      `req:${requirementId}`,
      `${previousRaw.trim() ? '原文更新' : '补充原文'}：${previousRaw.length} → ${proposedRaw.length} 字符${proposed?.inserted ? `，自动整理 ${proposed.inserted} 个章节标题` : ''}`,
    );
  }
  return {
    raw_changed: rawChanged,
    has_raw_content: Boolean(storedRaw),
    raw_content: storedRaw ?? null,
    outline: proposed ? outlineSummary(proposed) : null,
    points_filled: pointsFilled,
  };
}

/** 新建需求点：分类规范化（端/页面拆分）、端与业务域归属校验、排序编号、索引刷新。 */
export async function createRequirementPoint(
  database: AsyncQueryable,
  requirementId: number,
  input: { title?: unknown; description?: unknown; priority?: unknown; category?: unknown; code?: unknown; endpoint_id?: unknown; business_domain_id?: unknown; status?: unknown },
  actor: RequirementActor,
): Promise<{ id: number }> {
  if (!String(input.title || '').trim()) {
    throw new RequirementWriteError(400, { error: '需求点标题必填' });
  }
  const project = await findRequirementRowAsync(requirementId, database);
  if (!project) {
    throw new RequirementWriteError(404, { error: 'requirement_not_found', message: 'Requirement not found' });
  }
  await requireProjectPermission(actor.id, Number(project.project_id), 'story.write', 'requirement_not_found', 'Requirement not found');
  const normalized = normalizeCategory(input.category != null ? String(input.category) : null, await projectEndpointsAsync(project.project_id, database));
  let endpointId = input.endpoint_id ? Number(input.endpoint_id) : null;
  if (!endpointId && normalized.endpointId) endpointId = normalized.endpointId;
  const domainId = input.business_domain_id ? Number(input.business_domain_id) : null;
  if (endpointId && !(await findProjectEndpointRef(project.project_id, endpointId, database))) {
    throw new RequirementWriteError(400, { error: 'cross_project_reference', message: 'Endpoint does not belong to project' });
  }
  if (domainId && !(await findBusinessDomainById(domainId, project.project_id, database))) {
    throw new RequirementWriteError(400, { error: 'cross_project_reference', message: 'Business domain does not belong to project' });
  }
  const sort = (await nextRequirementPointSort(requirementId, database)) + 1;
  const id = await insertRequirementPointFull({
    requirementId,
    title: String(input.title).trim(),
    description: String(input.description || ''),
    priority: ['P0', 'P1', 'P2', 'P3'].includes(String(input.priority)) ? String(input.priority) : 'P2',
    category: normalized.category,
    code: String(input.code || '').trim().slice(0, 100) || null,
    endpointId,
    businessDomainId: domainId,
    status: ['open', 'clarifying', 'confirmed'].includes(String(input.status)) ? String(input.status) : 'open',
    sort,
  }, database);
  scheduleProjectIndex(project.project_id);
  return { id };
}

/** 需求点更新：显式字段合并；状态/分类/端/业务域校验与路由原口径一致，并标记分析失效。 */
export async function updateRequirementPoint(
  database: AsyncQueryable,
  pointId: number,
  patch: { title?: unknown; description?: unknown; priority?: unknown; category?: unknown; code?: unknown; endpoint_id?: unknown; business_domain_id?: unknown; status?: unknown },
  actor: RequirementActor,
): Promise<void> {
  const owner = await findPointOwnerAsync(pointId, database);
  if (!owner) {
    throw new RequirementWriteError(404, { error: 'requirement_point_not_found', message: 'Requirement point not found' });
  }
  await requireProjectPermission(actor.id, Number(owner.project_id), 'story.write', 'requirement_point_not_found', 'Requirement point not found');
  // 编码仅在请求里显式携带时更新，避免不感知该字段的调用方把已补的编码清掉
  const code = patch.code !== undefined ? (String(patch.code).trim().slice(0, 100) || null) : (owner.code ?? null);
  const provided = (key: keyof typeof patch) => patch[key] !== undefined;
  const categoryInput = provided('category') ? (patch.category != null ? String(patch.category) : null) : owner.category;
  const normalized = normalizeCategory(categoryInput, await projectEndpointsAsync(owner.project_id, database));
  let endpointId = provided('endpoint_id') ? (patch.endpoint_id ? Number(patch.endpoint_id) : null) : (owner.endpoint_id ?? null);
  if (!endpointId && normalized.endpointId) endpointId = normalized.endpointId;
  const domainId = provided('business_domain_id') ? (patch.business_domain_id ? Number(patch.business_domain_id) : null) : (owner.business_domain_id ?? null);
  if (endpointId && !(await findProjectEndpointRef(owner.project_id, endpointId, database))) {
    throw new RequirementWriteError(400, { error: 'cross_project_reference', message: 'Endpoint does not belong to project' });
  }
  if (domainId && !(await findBusinessDomainById(domainId, owner.project_id, database))) {
    throw new RequirementWriteError(400, { error: 'cross_project_reference', message: 'Business domain does not belong to project' });
  }
  const priority = provided('priority') && ['P0', 'P1', 'P2', 'P3'].includes(String(patch.priority)) ? String(patch.priority) : owner.priority;
  const status = provided('status') && ['open', 'clarifying', 'confirmed'].includes(String(patch.status)) ? String(patch.status) : owner.status;
  await updateRequirementPointFull({
    id: pointId,
    title: provided('title') ? String(patch.title || '').trim() : owner.title,
    description: provided('description') ? String(patch.description || '') : owner.description,
    priority,
    category: normalized.category,
    code,
    endpointId,
    businessDomainId: domainId,
    status,
    updatedAt: now(),
  }, database);
  await markRequirementAnalysisStale(Number(owner.requirement_id), pointId, database);
  scheduleProjectIndex(Number(owner.project_id));
  logAudit(actor.display_name || actor.username, 'requirement_point_update', `requirement_point:${pointId}`, `更新需求点「${provided('title') ? String(patch.title || '').trim() : owner.title}」`);
}

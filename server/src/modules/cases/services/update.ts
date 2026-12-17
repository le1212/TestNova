/**
 * 用例更新服务：REST PUT 与 MCP update_case 共用同一套归一化、diff 留痕、编号维护。
 * REST 走全量更新（前端总是提交完整表单）；MCP 走部分更新（只改传入字段，其余保留），
 * 两种模式的 diff 与操作留痕口径完全一致。
 */
import { now } from '../../../db.js';
import { splitSteps, splitTags } from './caseImport.js';
import { assignGeneratedCaseIdentifier, buildCaseIdentifier } from './caseIdentifier.js';
import { scheduleProjectIndex } from '../../../ai/rag.js';
import { replaceCaseEndpoints, setCaseEndpoints, caseEndpointIds } from './caseEndpoints.js';
import { canAccessProjectAsync, hasPermissionAsync } from '../../../rbac.js';
import { canEditCaseUser, logCaseAction, describeCaseValue, stepsText, type CaseFieldChange } from './shared.js';
import { findModuleInProject } from '../../modtree/public.js';
import { findRequirementPointsInProject } from '../../requirements/public.js';
import type { AuthedUser } from '../../../auth.js';
import type { AsyncDatabase, AsyncQueryable } from '../../../db/async.js';
import type { JsonObject } from '../../../ai/types.js';
import {
  countEnabledEndpoints,
  findCaseRowById,
  findModulePathRow,
  updateCaseRow,
} from '../repositories/update.js';

export const PRIORITIES = ['P0', 'P1', 'P2', 'P3'];
export const CASE_STATUSES = ['draft', 'reviewed', 'active', 'retired'];
export const CASE_TYPES = ['功能', '接口', '性能', '兼容', '安全'];

const CASE_FIELD_LABELS: Record<string, string> = {
  title: '标题', external_id: '用例编号', priority: '优先级', type: '类型', status: '状态',
  tags: '标签', precondition: '前置条件', steps: '测试步骤', expected: '预期结果',
  test_data: '测试数据', remark: '备注', author: '负责人', module: '所属模块',
};

/** 更新失败的可分类错误：REST 按状态码/错误码映射，MCP 转用户可见文案。 */
export class CaseUpdateError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: 'not_found' | 'permission' | 'owner' | 'title' | 'invalid' | 'driver',
    message: string,
  ) {
    super(message);
    this.name = 'CaseUpdateError';
  }
}

function parseJsonMap(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  try {
    const parsed = JSON.parse(String(value || '{}'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

async function modulePathOf(database: AsyncQueryable, moduleId: unknown): Promise<string> {
  const id = Number(moduleId);
  if (!id) return '';
  const names: string[] = [];
  let cursor: number | null = id;
  for (let depth = 0; cursor && depth < 3; depth += 1) {
    const moduleId: number = cursor;
    const row = await findModulePathRow(moduleId, database);
    if (!row) break;
    names.unshift(String(row.name));
    cursor = row.parent_id ? Number(row.parent_id) : null;
  }
  return names.join(' / ');
}

/** 请求体字段统一归一化：与创建入口共用同一份字段口径（校验前先整形）。 */
export function readCaseBody(body: any) {
  const b = body || {};
  return {
    external_id: b.external_id ? String(b.external_id) : null,
    module_id: b.module_id ? Number(b.module_id) : null,
    requirement_point_id: b.requirement_point_id ? Number(b.requirement_point_id) : null,
    endpoint_id: b.endpoint_id ? Number(b.endpoint_id) : null,
    business_domain_id: b.business_domain_id ? Number(b.business_domain_id) : null,
    title: String(b.title || '').trim(),
    priority: PRIORITIES.includes(b.priority) ? b.priority : 'P2',
    type: b.type || null,
    tags: JSON.stringify(splitTags(b.tags ?? [])),
    precondition: b.precondition ? String(b.precondition) : '',
    steps: JSON.stringify(splitSteps(b.steps ?? [])),
    expected: b.expected ? String(b.expected) : '',
    author: b.author ? String(b.author) : '',
    author_user_id: b.author_user_id ? Number(b.author_user_id) : null,
    status: CASE_STATUSES.includes(b.status) ? b.status : 'draft',
    custom: JSON.stringify(b.custom ?? {}),
  };
}

async function diffCaseFields(database: AsyncQueryable, oldRow: any, updated: ReturnType<typeof readCaseBody>): Promise<CaseFieldChange[]> {
  const changes: CaseFieldChange[] = [];
  const oldCustom = parseJsonMap(oldRow.custom);
  const newCustom = parseJsonMap(updated.custom);
  const compare = (field: string, oldValue: unknown, newValue: unknown) => {
    const o = describeCaseValue(oldValue);
    const n = describeCaseValue(newValue);
    if (o !== n) changes.push({ field, label: CASE_FIELD_LABELS[field] || field, old: o, new: n });
  };
  const tagsText = (value: unknown) => (JSON.parse(String(value || '[]')) as string[]).join('、');
  compare('title', oldRow.title, updated.title);
  compare('external_id', oldRow.external_id, updated.external_id);
  compare('priority', oldRow.priority, updated.priority);
  compare('type', oldRow.type, updated.type);
  compare('status', oldRow.status, updated.status);
  compare('tags', tagsText(oldRow.tags), tagsText(updated.tags));
  compare('precondition', oldRow.precondition, updated.precondition);
  compare('steps', stepsText(oldRow.steps), stepsText(updated.steps));
  compare('expected', oldRow.expected, updated.expected);
  compare('author', oldRow.author, updated.author);
  compare('test_data', oldCustom.test_data, newCustom.test_data);
  compare('remark', oldCustom.remark, newCustom.remark);
  compare('module', await modulePathOf(database, oldRow.module_id), await modulePathOf(database, updated.module_id));
  return changes;
}

/** 把 existing 行还原成「原始请求体形态」，供部分更新合并（数组/对象字段还原为结构化值）。 */
function existingAsRawBody(existing: any, endpointIds: number[]): JsonObject {
  return {
    external_id: existing.external_id,
    module_id: existing.module_id,
    requirement_point_id: existing.requirement_point_id,
    endpoint_id: existing.endpoint_id,
    business_domain_id: existing.business_domain_id,
    title: existing.title,
    priority: existing.priority,
    type: existing.type,
    tags: JSON.parse(String(existing.tags || '[]')),
    precondition: existing.precondition,
    steps: JSON.parse(String(existing.steps || '[]')),
    expected: existing.expected,
    author: existing.author,
    author_user_id: existing.author_user_id,
    status: existing.status,
    custom: JSON.parse(String(existing.custom || '{}')),
    endpoint_ids: endpointIds,
  };
}

/**
 * 更新用例。partial=true 时只应用 rawBody 中出现的字段（MCP 语义）；
 * partial=false 时全量覆盖（REST PUT 语义，前端提交完整表单）。
 */
async function applyCaseUpdate(
  database: AsyncQueryable,
  caseId: number,
  rawBody: JsonObject,
  actor: AuthedUser,
  options: { partial: boolean },
  replaceEndpoints: (caseId: number, endpointIds: number[]) => Promise<void>,
): Promise<{ changes: number }> {
  const existing = await findCaseRowById(caseId, database);
  // 与 REST 同口径：用例不存在与非成员访问同形 404（不泄露存在性），缺权限 403，仅负责人/管理员可编辑
  if (!existing || !(await canAccessProjectAsync(actor.id, existing.project_id, database))) {
    throw new CaseUpdateError(404, 'not_found', '用例不存在');
  }
  if (!(await hasPermissionAsync(actor.id, 'case.write', existing.project_id, database))) {
    throw new CaseUpdateError(403, 'permission', '缺少权限：case.write');
  }
  if (!(await canEditCaseUser(actor, existing.author))) {
    throw new CaseUpdateError(403, 'owner', '仅用例负责人或管理员可编辑该用例，可通过留言反馈问题');
  }
  const currentEndpointIds = await caseEndpointIds(caseId, database);
  const providedKeys = new Set(Object.keys(rawBody || {}));
  const mergedBody: JsonObject = options.partial
    ? { ...existingAsRawBody(existing, currentEndpointIds), ...rawBody }
    : { ...rawBody };
  if (options.partial && (providedKeys.has('test_data') || providedKeys.has('remark'))) {
    const custom = parseJsonMap(mergedBody.custom);
    mergedBody.custom = {
      ...custom,
      ...(providedKeys.has('test_data') ? { test_data: String(rawBody.test_data ?? '') } : {}),
      ...(providedKeys.has('remark') ? { remark: String(rawBody.remark ?? '') } : {}),
    };
  }
  if (!options.partial && !providedKeys.has('endpoint_ids')) {
    // 全量模式下前端未传涉及端时保持原值（与既有 PUT 行为一致：只有显式数组才会重算）
    mergedBody.endpoint_ids = currentEndpointIds;
  }

  const b = readCaseBody(mergedBody);
  if (!b.title) {
    throw new CaseUpdateError(400, 'title', '用例标题不能为空');
  }

  const changes = await diffCaseFields(database, existing, b);
  await updateCaseRow(caseId, b, now(), database);

  // 涉及端：显式传入数组才参与重算；与原值不同时整体替换并留痕；归属校验防跨项目外键
  if (Array.isArray(mergedBody.endpoint_ids)) {
    const nextIds = (mergedBody.endpoint_ids as unknown[]).map(Number).filter(Boolean);
    if (nextIds.length) {
      const validCount = await countEnabledEndpoints(nextIds, existing.project_id, database);
      if (validCount !== nextIds.length) {
        throw new CaseUpdateError(400, 'invalid', '存在无效或已停用的涉及端 ID');
      }
    }
    const same = currentEndpointIds.length === nextIds.length && currentEndpointIds.every((v) => nextIds.includes(v));
    if (!same) {
      await replaceEndpoints(caseId, nextIds);
      changes.push({ field: 'endpoint_ids', label: '涉及端', old: String(currentEndpointIds), new: String(nextIds) });
    }
  }

  // 编号维护：未显式指定编号、或编号仍等于按旧模块生成的值时，按新模块重算
  const expectedIdentifier = existing.project_id ? await buildCaseIdentifier(Number(existing.project_id), existing.module_id, caseId, database) : null;
  if (existing.project_id && (!b.external_id || b.external_id === expectedIdentifier)) {
    await assignGeneratedCaseIdentifier(Number(existing.project_id), b.module_id, caseId, database);
  }

  if (changes.length) {
    const summary = changes.map((item) => item.label).join('、');
    await logCaseAction(caseId, actor, 'update', `修改了 ${summary}`, changes, database);
  }
  return { changes: changes.length };
}

export async function updateCase(
  database: AsyncDatabase,
  caseId: number,
  rawBody: JsonObject,
  actor: AuthedUser,
  options: { partial: boolean },
): Promise<{ changes: number }> {
  const result = await applyCaseUpdate(database, caseId, rawBody, actor, options, (id, endpointIds) =>
    setCaseEndpoints(id, endpointIds, database));
  if (result.changes) {
    const row = await findCaseRowById(caseId, database);
    if (row?.project_id) scheduleProjectIndex(Number(row.project_id));
  }
  return result;
}

const BULK_CASE_PATCH_FIELDS = new Set([
  'title', 'external_id', 'priority', 'type', 'status', 'precondition', 'steps', 'expected', 'tags',
  'author', 'module_id', 'requirement_point_id', 'endpoint_ids', 'test_data', 'remark',
]);

function normalizeBulkCasePatch(rawPatch: JsonObject): JsonObject {
  const patch = rawPatch && typeof rawPatch === 'object' && !Array.isArray(rawPatch) ? rawPatch : {};
  const keys = Object.keys(patch);
  if (!keys.length) throw new CaseUpdateError(400, 'invalid', '没有需要更新的字段');
  const unsupported = keys.filter((key) => !BULK_CASE_PATCH_FIELDS.has(key));
  if (unsupported.length) throw new CaseUpdateError(400, 'invalid', `不支持批量修改字段：${unsupported.join('、')}`);
  if ('title' in patch && (typeof patch.title !== 'string' || !patch.title.trim())) {
    throw new CaseUpdateError(400, 'title', '用例标题不能为空');
  }
  if ('priority' in patch && !PRIORITIES.includes(String(patch.priority))) {
    throw new CaseUpdateError(400, 'invalid', '优先级非法');
  }
  if ('status' in patch && !CASE_STATUSES.includes(String(patch.status))) {
    throw new CaseUpdateError(400, 'invalid', '状态非法');
  }
  if ('type' in patch && !CASE_TYPES.includes(String(patch.type))) {
    throw new CaseUpdateError(400, 'invalid', '用例类型非法');
  }
  for (const key of ['external_id', 'precondition', 'expected', 'author', 'test_data', 'remark']) {
    if (key in patch && typeof patch[key] !== 'string') throw new CaseUpdateError(400, 'invalid', `${key} 必须是字符串`);
  }
  for (const key of ['module_id', 'requirement_point_id']) {
    if (!(key in patch) || patch[key] === null) continue;
    const value = Number(patch[key]);
    if (!Number.isInteger(value) || value <= 0) throw new CaseUpdateError(400, 'invalid', `${key} 必须是正整数或 null`);
    patch[key] = value;
  }
  if ('endpoint_ids' in patch) {
    if (!Array.isArray(patch.endpoint_ids)) throw new CaseUpdateError(400, 'invalid', 'endpoint_ids 必须是数组');
    const endpointIds = patch.endpoint_ids.map(Number);
    if (endpointIds.some((id) => !Number.isInteger(id) || id <= 0)) {
      throw new CaseUpdateError(400, 'invalid', 'endpoint_ids 必须只包含正整数');
    }
    patch.endpoint_ids = [...new Set(endpointIds)];
  }
  if ('steps' in patch && !(typeof patch.steps === 'string' || (Array.isArray(patch.steps) && patch.steps.every((step) => typeof step === 'string')))) {
    throw new CaseUpdateError(400, 'invalid', 'steps 必须是字符串或字符串数组');
  }
  if ('tags' in patch && !(typeof patch.tags === 'string' || (Array.isArray(patch.tags) && patch.tags.every((tag) => typeof tag === 'string')))) {
    throw new CaseUpdateError(400, 'invalid', 'tags 必须是字符串或字符串数组');
  }
  if (Array.isArray(patch.steps)) patch.steps = patch.steps as unknown as JsonObject[string];
  return patch;
}

/** 批量应用同一部分字段补丁：整批预检、单事务提交，任一目标不合规则不写入。 */
export async function bulkUpdateCases(
  database: AsyncDatabase,
  caseIds: number[],
  rawPatch: JsonObject,
  actor: AuthedUser,
): Promise<{ updated: number[]; unchanged: number[]; changes: number }> {
  if (!Array.isArray(caseIds) || !caseIds.length) throw new CaseUpdateError(400, 'invalid', 'case_ids 不能为空');
  if (caseIds.some((id) => !Number.isInteger(Number(id)) || Number(id) <= 0)) {
    throw new CaseUpdateError(400, 'invalid', 'case_ids 必须只包含正整数');
  }
  const ids = [...new Set(caseIds.map(Number))];
  if (ids.length > 100) throw new CaseUpdateError(400, 'invalid', '单次最多批量修改 100 条用例');
  const patch = normalizeBulkCasePatch({ ...rawPatch });
  const rows = await Promise.all(ids.map((id) => findCaseRowById(id, database)));
  if (rows.some((row) => !row || row.deleted_at)) throw new CaseUpdateError(404, 'not_found', '存在不存在或已删除的用例');
  const projects = new Set(rows.map((row) => Number(row!.project_id)));
  if (projects.size !== 1) throw new CaseUpdateError(400, 'invalid', '批量修改仅支持同一项目的用例');
  const projectId = [...projects][0];
  if (!(await canAccessProjectAsync(actor.id, projectId, database))) throw new CaseUpdateError(404, 'not_found', '用例不存在');
  if (!(await hasPermissionAsync(actor.id, 'case.write', projectId, database))) throw new CaseUpdateError(403, 'permission', '缺少权限：case.write');
  for (const row of rows) {
    if (!(await canEditCaseUser(actor, row!.author))) throw new CaseUpdateError(403, 'owner', '仅用例负责人或管理员可编辑该用例，可通过留言反馈问题');
  }
  if ('module_id' in patch && patch.module_id !== null && !(await findModuleInProject(Number(patch.module_id), projectId, database))) {
    throw new CaseUpdateError(400, 'invalid', '目标模块不存在或不属于该项目');
  }
  if ('requirement_point_id' in patch && patch.requirement_point_id !== null) {
    const points = await findRequirementPointsInProject([Number(patch.requirement_point_id)], projectId, database);
    if (!points.length) throw new CaseUpdateError(400, 'invalid', '需求点不存在或不属于该项目');
  }
  if ('endpoint_ids' in patch && (patch.endpoint_ids as number[]).length) {
    const validCount = await countEnabledEndpoints(patch.endpoint_ids as number[], projectId, database);
    if (validCount !== (patch.endpoint_ids as number[]).length) throw new CaseUpdateError(400, 'invalid', '存在无效或已停用的涉及端 ID');
  }

  const updated: number[] = [];
  const unchanged: number[] = [];
  let changes = 0;
  await database.tx(async (tx) => {
    for (const id of ids) {
      const result = await applyCaseUpdate(tx as AsyncDatabase, id, patch, actor, { partial: true }, (caseId, endpointIds) =>
        replaceCaseEndpoints(caseId, endpointIds, tx));
      if (result.changes) {
        updated.push(id);
        changes += result.changes;
      } else {
        unchanged.push(id);
      }
    }
  });
  if (updated.length) scheduleProjectIndex(projectId);
  return { updated, unchanged, changes };
}

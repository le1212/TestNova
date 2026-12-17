/** 用例生命周期用例：创建/更新/回收站/软删除与恢复。 */
import { asyncDb, now } from '../../../db.js';
import type { AuthedUser } from '../../../auth.js';
import { logAudit } from '../../platform/public.js';
import { readCaseBody, updateCase, CaseUpdateError } from './update.js';
import { scheduleProjectIndex } from '../../../ai/rag.js';
import { assignGeneratedCaseIdentifier } from './caseIdentifier.js';
import { setCaseEndpoints } from './caseEndpoints.js';
import * as casesRepo from '../repositories/index.js';
import * as projectsRepo from '../../projects/index.js';
import { findBusinessDomainById } from '../../modtree/public.js';
import { assertCaseIds, assertPermission, fail, logCaseAction, type CaseActor, CASE_NOT_FOUND } from './shared.js';

export async function createCase(actor: CaseActor | undefined, body: Record<string, any> | undefined) {
  const normalized = readCaseBody(body);
  if (!normalized.title) fail(400, '用例标题不能为空');
  const projectId = Number(body?.project_id);
  await assertPermission(actor, 'case.write', projectId);
  if (normalized.endpoint_id && !await projectsRepo.findProjectEndpointById(normalized.endpoint_id, projectId)) {
    fail(400, 'cross_project_reference', { message: 'Endpoint does not belong to project' });
  }
  if (normalized.business_domain_id && !await findBusinessDomainById(normalized.business_domain_id, projectId)) {
    fail(400, 'cross_project_reference', { message: 'Business domain does not belong to project' });
  }

  // 创建用例时：如果前端未传 author_user_id，使用当前用户 ID；同时写入 author 显示名称
  const authorUserId = normalized.author_user_id || actor!.id;
  const authorName = normalized.author || actor?.display_name || actor?.username || '';
  const id = await casesRepo.insertCase({
    external_id: normalized.external_id,
    project_id: projectId,
    module_id: normalized.module_id,
    requirement_point_id: normalized.requirement_point_id,
    endpoint_id: normalized.endpoint_id,
    business_domain_id: normalized.business_domain_id,
    title: normalized.title,
    priority: normalized.priority,
    type: normalized.type,
    tags: normalized.tags,
    precondition: normalized.precondition,
    steps: normalized.steps,
    expected: normalized.expected,
    author: authorName,
    author_user_id: authorUserId,
    status: normalized.status,
    custom: normalized.custom,
  });
  if (Array.isArray(body?.endpoint_ids)) {
    await setCaseEndpoints(id, body.endpoint_ids.map(Number).filter(Boolean));
  } else if (normalized.endpoint_id) {
    await setCaseEndpoints(id, [Number(normalized.endpoint_id)]);
  }
  await logCaseAction(id, actor, 'create', '创建用例');
  const externalId = normalized.external_id || await assignGeneratedCaseIdentifier(projectId, normalized.module_id, id);
  scheduleProjectIndex(projectId);
  return { id, external_id: externalId };
}

export async function updateCaseForActor(
  actor: CaseActor,
  rawCaseId: string,
  body: Record<string, any> | undefined,
) {
  try {
    const result = await updateCase(asyncDb, Number(rawCaseId), body || {}, actor as AuthedUser, { partial: false });
    return { ok: true, changes: result.changes };
  } catch (error) {
    if (error instanceof CaseUpdateError) {
      if (error.code === 'not_found') fail(404, CASE_NOT_FOUND);
      if (error.code === 'permission') fail(403, 'permission_denied', { permission: 'case.write' });
      fail(error.status, error.message);
    }
    throw error;
  }
}

export async function clearCaseTrash(actor: CaseActor | undefined, query: Record<string, any>) {
  const projectId = Number(query.project_id);
  if (!projectId) fail(400, 'missing_project');
  await assertPermission(actor, 'case.delete', projectId);
  const deleted = await casesRepo.clearDeletedCases(projectId);
  scheduleProjectIndex(projectId);
  logAudit(actor?.display_name || actor?.username, 'case_trash_clear', `project:${projectId}`, `清空回收站 ${deleted} 条用例`);
  return { ok: true, deleted };
}

export async function deleteCase(actor: CaseActor | undefined, rawCaseId: string) {
  const project = await casesRepo.findCaseProjectId(rawCaseId);
  if (!project) fail(404, CASE_NOT_FOUND);
  await assertPermission(actor, 'case.delete', project.project_id);
  await casesRepo.softDeleteCase(rawCaseId, now());
  scheduleProjectIndex(project.project_id);
  logAudit(actor?.display_name || actor?.username, 'case_delete', `case:${rawCaseId}`, '软删除用例');
  return { ok: true };
}

export async function bulkDeleteCases(actor: CaseActor | undefined, body: Record<string, any> | undefined) {
  const ids = (body?.ids || []).map(Number);
  await assertCaseIds(actor, ids, 'case.delete');
  if (ids.length) {
    await casesRepo.softDeleteCasesByIds(ids, now());
    const projects = await casesRepo.listDistinctProjectIdsByCaseIds(ids);
    projects.forEach((project) => scheduleProjectIndex(project.project_id));
    logAudit(actor?.display_name || actor?.username, 'case_bulk_delete', `cases:${ids.join(',')}`, `批量软删除 ${ids.length} 条`);
  }
  return { ok: true };
}

export async function listDeletedCases(actor: CaseActor | undefined, query: Record<string, any>) {
  const projectId = Number(query.project_id);
  await assertPermission(actor, 'case.read', projectId);
  const rows = await casesRepo.listDeletedCases(projectId);
  return rows.map((row: any) => ({ ...row, tags: JSON.parse(row.tags || '[]'), steps: JSON.parse(row.steps || '[]') }));
}

export async function restoreCase(actor: CaseActor | undefined, rawCaseId: string) {
  const project = await casesRepo.findCaseProjectId(rawCaseId);
  if (!project) fail(404, CASE_NOT_FOUND);
  await assertPermission(actor, 'case.delete', project.project_id);
  await casesRepo.restoreCase(rawCaseId);
  scheduleProjectIndex(project.project_id);
  await logCaseAction(Number(rawCaseId), actor, 'restore', '从回收站恢复');
  logAudit(actor?.display_name || actor?.username, 'case_restore', `case:${rawCaseId}`, '从回收站恢复用例');
  return { ok: true };
}

export async function permanentDeleteCase(actor: CaseActor | undefined, rawCaseId: string) {
  const project = await casesRepo.findCaseProjectId(rawCaseId);
  if (!project) fail(404, CASE_NOT_FOUND);
  await assertPermission(actor, 'case.delete', project.project_id);
  await casesRepo.deleteCasePermanently(rawCaseId);
  scheduleProjectIndex(project.project_id);
  logAudit(actor?.display_name || actor?.username, 'case_permanent_delete', `case:${rawCaseId}`, '彻底删除用例');
  return { ok: true };
}

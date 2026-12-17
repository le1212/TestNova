/** 研发协作用例：迭代、需求导航、任务、发布与质量门禁编排。 */
import { now } from '../../../db.js';
import { auditAuth, hasPermissionAsync } from '../../../rbac.js';
import { OPEN_DEFECT_STATUSES } from '../../../defectStatuses.js';
import {
  approveReleaseRow,
  countIterationTasks,
  countReleaseGateBlockers,
  defectExistsInProject,
  deleteDevTaskRow,
  deleteIterationRow,
  endpointExistsInProject,
  findDevTaskById,
  findIterationById,
  findReleaseById,
  findCollaborationRequirementPoint,
  insertDevTaskRow,
  insertIterationRow,
  insertReleaseRow,
  isActiveProjectMember,
  listCollaborationMembers,
  listCollaborationRequirementPoints as listCollaborationRequirementPointRows,
  listDevTaskRows,
  listIterationRows,
  listReleaseRows,
  listRequirementTreeCategories,
  listRequirementTreeDocs,
  updateDevTaskRow,
  updateIterationRow,
  type DevTaskRow,
  type IterationRow,
  type ReleaseRow,
} from '../repositories/collaboration.js';

export function listProjectCollaborationMembers(projectId: number) {
  return listCollaborationMembers(projectId);
}

export function listProjectIterations(projectId: number) {
  return listIterationRows(projectId);
}

export async function getProjectIteration(id: number): Promise<IterationRow | undefined> {
  return findIterationById(id);
}

export async function createProjectIteration(
  projectId: number,
  body: Record<string, any>,
  actorId: number,
): Promise<number> {
  const name = String(body?.name || '').trim();
  const id = await insertIterationRow({
    projectId,
    name,
    status: body?.status || 'planned',
    startDate: body?.start_date || null,
    endDate: body?.end_date || null,
    ownerUserId: body?.owner_user_id ? Number(body.owner_user_id) : actorId,
  });
  auditAuth(actorId, 'iteration_created', `iteration:${id}`, { project_id: projectId, name });
  return id;
}

export async function saveProjectIteration(
  iteration: IterationRow,
  body: Record<string, any>,
  actorId: number,
): Promise<void> {
  const ownerUserId = body?.owner_user_id === undefined ? iteration.owner_user_id : (body.owner_user_id ? Number(body.owner_user_id) : null);
  await updateIterationRow({
    id: Number(iteration.id),
    name: String(body?.name ?? iteration.name).trim(),
    status: String(body?.status ?? iteration.status),
    startDate: body?.start_date ?? iteration.start_date,
    endDate: body?.end_date ?? iteration.end_date,
    ownerUserId,
    updatedAt: now(),
  });
  auditAuth(actorId, 'iteration_updated', `iteration:${iteration.id}`, body || {});
}

export async function removeProjectIteration(
  iteration: IterationRow,
  actorId: number,
): Promise<{ status: 'ok' } | { status: 'has_tasks'; taskCount: number }> {
  const taskCount = await countIterationTasks(Number(iteration.id));
  if (taskCount > 0) return { status: 'has_tasks', taskCount };
  await deleteIterationRow(Number(iteration.id));
  auditAuth(actorId, 'iteration_deleted', `iteration:${iteration.id}`, { name: iteration.name });
  return { status: 'ok' };
}

export async function getRequirementNavigationTree(projectId: number) {
  const docs = await listRequirementTreeDocs(projectId);
  const categories = await listRequirementTreeCategories(projectId);
  return docs.map((doc) => ({
    ...doc,
    categories: categories.filter((item) => item.requirement_id === doc.id).map((item) => ({ name: item.category, point_total: item.point_total })),
  }));
}

export async function listCollaborationRequirementPoints(
  projectId: number,
  query: Record<string, any>,
) {
  const requirementId = query.requirement_id ? Number(query.requirement_id) : null;
  const category = String(query.category || '').trim();
  const keyword = String(query.keyword || '').trim();
  const endpointId = query.endpoint_id ? Number(query.endpoint_id) : null;
  const limit = Math.min(500, Math.max(1, Number(query.limit || 200)));
  return listCollaborationRequirementPointRows({ projectId, requirementId, category, keyword, endpointId, limit });
}

export function listProjectDevTasks(projectId: number) {
  return listDevTaskRows(projectId);
}

export async function getProjectDevTask(id: number): Promise<DevTaskRow | undefined> {
  return findDevTaskById(id);
}

export interface DevTaskMutationError {
  status: 400;
  error: string;
}

export async function createProjectDevTask(
  projectId: number,
  body: Record<string, any>,
  actorId: number,
): Promise<{ status: 'ok'; id: number } | DevTaskMutationError> {
  const title = String(body?.title || '').trim();
  if (!title) return { status: 400, error: '任务标题不能为空' };
  const assigneeId = body?.assignee_user_id ? Number(body.assignee_user_id) : null;
  if (assigneeId && !(await isActiveProjectMember(projectId, assigneeId))) return { status: 400, error: 'assignee_not_project_member' };
  const pointId = body?.requirement_point_id ? Number(body.requirement_point_id) : null;
  let requirementId = body?.requirement_id ? Number(body.requirement_id) : null;
  if (pointId) {
    const point = await findCollaborationRequirementPoint(pointId, projectId);
    if (!point) return { status: 400, error: 'requirement_point_not_in_project' };
    requirementId = Number(point.requirement_id);
  }
  const defectId = body?.defect_id ? Number(body.defect_id) : null;
  if (defectId && !(await defectExistsInProject(defectId, projectId))) return { status: 400, error: 'defect_not_in_project' };
  const endpointId = body?.endpoint_id ? Number(body.endpoint_id) : null;
  if (endpointId && !(await endpointExistsInProject(endpointId, projectId))) return { status: 400, error: 'endpoint_not_in_project' };
  const id = await insertDevTaskRow({
    projectId,
    iterationId: body?.iteration_id ? Number(body.iteration_id) : null,
    requirementId,
    requirementPointId: pointId,
    defectId,
    endpointId,
    title,
    taskType: body?.task_type || 'development',
    priority: body?.priority || 'P2',
    status: body?.status || 'todo',
    assigneeUserId: assigneeId,
    estimateHours: body?.estimate_hours ?? null,
    result: String(body?.result || ''),
    createdByUserId: actorId,
  });
  auditAuth(actorId, 'task_created', `task:${id}`, { project_id: projectId, title });
  return { status: 'ok', id };
}

export interface DevTaskUpdateResult {
  status: 'ok' | 403 | 400;
  permission?: string;
  error?: string;
}

export async function updateProjectDevTask(
  task: DevTaskRow,
  body: Record<string, any>,
  userId: number,
): Promise<DevTaskUpdateResult> {
  const canWrite = await hasPermissionAsync(userId, 'task.write', Number(task.project_id));
  const canTransitionOwnTask = Number(task.assignee_user_id) === Number(userId) && await hasPermissionAsync(userId, 'task.transition', Number(task.project_id));
  if (!canWrite && !canTransitionOwnTask) return { status: 403, permission: 'task.write' };
  const canAssign = await hasPermissionAsync(userId, 'task.assign', Number(task.project_id));
  if (body?.assignee_user_id !== undefined && !canAssign) return { status: 403, permission: 'task.assign' };
  if (!canWrite) {
    const restrictedFields = ['title', 'priority', 'assignee_user_id', 'estimate_hours', 'requirement_id', 'requirement_point_id', 'defect_id', 'endpoint_id'];
    if (restrictedFields.some((field) => body?.[field] !== undefined)) return { status: 403, permission: 'task.write' };
  }
  const assigneeId = body?.assignee_user_id === undefined ? task.assignee_user_id : (body.assignee_user_id ? Number(body.assignee_user_id) : null);
  if (assigneeId && !(await isActiveProjectMember(Number(task.project_id), assigneeId))) return { status: 400, error: 'assignee_not_project_member' };
  // 关联字段可编辑：选需求点时自动派生上游文档；清空需求点则同时清空文档级关联
  const pointProvided = body?.requirement_point_id !== undefined;
  const pointId = pointProvided ? (body.requirement_point_id ? Number(body.requirement_point_id) : null) : task.requirement_point_id;
  let requirementId = body?.requirement_id === undefined ? task.requirement_id : (body.requirement_id ? Number(body.requirement_id) : null);
  if (pointProvided) {
    if (pointId) {
      const point = await findCollaborationRequirementPoint(Number(pointId), Number(task.project_id));
      if (!point) return { status: 400, error: 'requirement_point_not_in_project' };
      requirementId = Number(point.requirement_id);
    } else if (body?.requirement_id === undefined) {
      requirementId = null;
    }
  }
  const defectId = body?.defect_id === undefined ? task.defect_id : (body.defect_id ? Number(body.defect_id) : null);
  if (defectId && !(await defectExistsInProject(Number(defectId), Number(task.project_id)))) return { status: 400, error: 'defect_not_in_project' };
  const endpointId = body?.endpoint_id === undefined ? task.endpoint_id : (body.endpoint_id ? Number(body.endpoint_id) : null);
  if (endpointId && !(await endpointExistsInProject(Number(endpointId), Number(task.project_id)))) return { status: 400, error: 'endpoint_not_in_project' };
  await updateDevTaskRow({
    id: Number(task.id),
    title: String(body?.title ?? task.title).trim(),
    status: String(body?.status ?? task.status),
    priority: String(body?.priority ?? task.priority),
    assigneeUserId: assigneeId,
    estimateHours: body?.estimate_hours === undefined ? task.estimate_hours : body.estimate_hours,
    result: String(body?.result ?? task.result),
    requirementId,
    requirementPointId: pointId,
    defectId,
    endpointId,
    updatedAt: now(),
  });
  auditAuth(userId, 'task_updated', `task:${task.id}`, body || {});
  return { status: 'ok' };
}

export async function removeProjectDevTask(task: DevTaskRow, actorId: number): Promise<void> {
  await deleteDevTaskRow(Number(task.id));
  auditAuth(actorId, 'task_deleted', `task:${task.id}`, { title: task.title });
}

export function listProjectReleases(projectId: number) {
  return listReleaseRows(projectId);
}

export async function createProjectRelease(
  projectId: number,
  body: Record<string, any>,
  actorId: number,
): Promise<number> {
  const name = String(body?.name || '').trim();
  const id = await insertReleaseRow({
    projectId,
    versionId: body?.version_id ? Number(body.version_id) : null,
    name,
    status: body?.status || 'planned',
    rollbackPlan: String(body?.rollback_plan || ''),
  });
  auditAuth(actorId, 'release_created', `release:${id}`, { project_id: projectId, name });
  return id;
}

export async function getProjectRelease(id: number): Promise<ReleaseRow | undefined> {
  return findReleaseById(id);
}

/** 发布质量门禁五项检查：P0/P1 未闭环、逾期未修复、待验证、被阻塞缺陷、关联版本未执行用例。 */
export function releaseGateBlockers(release: ReleaseRow): Promise<Record<string, number>> {
  return countReleaseGateBlockers(release, OPEN_DEFECT_STATUSES);
}

export async function approveProjectRelease(
  release: ReleaseRow,
  userId: number,
): Promise<{ status: 'ok'; gate_snapshot: Record<string, unknown> } | { status: 'gate_failed'; blockers: Record<string, number> }> {
  const blockers = await releaseGateBlockers(release);
  if (Object.values(blockers).some((value) => value > 0)) return { status: 'gate_failed', blockers };
  const snapshot = { ...blockers, approved_by: userId, approved_at: now() };
  await approveReleaseRow({
    id: Number(release.id),
    gateSnapshot: JSON.stringify(snapshot),
    approvedByUserId: userId,
    approvedAt: now(),
    updatedAt: now(),
  });
  auditAuth(userId, 'release_approved', `release:${release.id}`, snapshot);
  return { status: 'ok', gate_snapshot: snapshot };
}

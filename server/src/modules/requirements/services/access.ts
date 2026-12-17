/**
 * 需求域访问守卫：资源 id → 归属项目 → 项目访问 + 权限码。
 *
 * 统一口径（与缺陷域 requireBug / 项目守卫一致）：
 * - 资源不存在与跨项目访问同形 404（不泄露其他项目资源是否存在）；
 * - 项目内但缺少权限码 → 403 permission_denied。
 * 服务层直接调用，防止绕过 HTTP 路由直调服务造成越权。
 */
import { ApiError } from '../../../errors.js';
import { canAccessProjectAsync, hasPermissionAsync } from '../../../rbac.js';
import { findRequirementProjectId } from '../repositories/requirements.js';
import { findPointOwnerAsync, type RequirementPointOwnerRow } from '../repositories/points.js';
import { findScenarioAccess, type ScenarioAccessRow } from '../repositories/scenarios.js';
import { findRequirementAnnotationWithProject, type AnnotationWithProjectRow } from '../repositories/annotations.js';

function notFound(error: string, message: string): never {
  throw new ApiError(404, message, { error, message });
}

function permissionDenied(permission: string): never {
  throw new ApiError(403, `缺少权限：${permission}`, { error: 'permission_denied', permission, message: `缺少权限：${permission}` });
}

/** 项目级守卫：先判访问权（404），再判权限码（403）。 */
export async function requireProjectPermission(
  actorId: number | undefined,
  projectId: number | null | undefined,
  permission: string,
  notFoundCode = 'project_not_found',
  notFoundMessage = '项目不存在或无权访问',
): Promise<void> {
  if (!actorId || !projectId || !(await canAccessProjectAsync(actorId, projectId))) {
    notFound(notFoundCode, notFoundMessage);
  }
  if (!(await hasPermissionAsync(actorId, permission, projectId))) permissionDenied(permission);
}

/** 需求文档守卫：返回归属项目 id。 */
export async function requireRequirementPermission(
  actorId: number | undefined,
  requirementId: number,
  permission: string,
): Promise<number> {
  const row = await findRequirementProjectId(requirementId);
  if (!row) notFound('requirement_not_found', '需求文档不存在');
  await requireProjectPermission(actorId, Number(row.project_id), permission, 'requirement_not_found', '需求文档不存在');
  return Number(row.project_id);
}

/** 需求点守卫：返回所有者行（含需求与项目归属）。 */
export async function requirePointPermission(
  actorId: number | undefined,
  pointId: number,
  permission: string,
): Promise<RequirementPointOwnerRow> {
  const owner = await findPointOwnerAsync(pointId);
  if (!owner) notFound('requirement_point_not_found', '需求点不存在');
  await requireProjectPermission(actorId, Number(owner.project_id), permission, 'requirement_point_not_found', '需求点不存在');
  return owner;
}

/** 业务场景守卫：返回场景归属行（含需求与项目归属）。 */
export async function requireScenarioPermission(
  actorId: number | undefined,
  scenarioId: number,
  permission: string,
): Promise<ScenarioAccessRow> {
  const scenario = await findScenarioAccess(scenarioId);
  if (!scenario) notFound('scenario_not_found', '场景不存在');
  await requireProjectPermission(actorId, Number(scenario.project_id), permission, 'scenario_not_found', '场景不存在');
  return scenario;
}

/** 批注守卫：返回批注归属行（含需求与项目归属）。 */
export async function requireAnnotationPermission(
  actorId: number | undefined,
  annotationId: number,
  permission: string,
): Promise<AnnotationWithProjectRow> {
  const annotation = await findRequirementAnnotationWithProject(annotationId);
  if (!annotation) notFound('annotation_not_found', '批注不存在');
  await requireProjectPermission(actorId, Number(annotation.project_id), permission, 'annotation_not_found', '批注不存在');
  return annotation;
}

/**
 * 项目域应用服务：项目/端/业务域/成员/模块的用例编排、权限守卫与审计，
 * 以及项目概览的跨表装配；数据访问全部下沉到 repositories/projects.ts，本文件不含 SQL。
 * 创建项目/成员/模块继续复用 projectCreate / projectMember / moduleWrite / modules，
 * 不重复实现第二套写入规则。
 */
import { ApiError } from '../errors.js';
import { asyncDb, now } from '../db.js';
import { canAccessProjectAsync, hasPermissionAsync, isSystemAdminAsync } from '../rbac.js';
import type { AuthedUser } from '../auth.js';
import { buildProjectCode } from '../modules/cases/public.js';
import { logAudit } from '../modules/platform/public.js';
import { createProject } from './projectCreate.js';
import { ProjectMemberError, setProjectMemberRoles } from './projectMember.js';
import { createModule, ModuleWriteError, updateModule } from './moduleWrite.js';
import { ensureModulePath, mergeModules } from './modules.js';
import { findModuleProjectId } from '../modules/modtree/public.js';
import * as projectsRepo from '../modules/projects/index.js';
import { getProjectOverview } from './projectOverview.js';
export { getProjectOverview };

export type ProjectActor = Pick<AuthedUser, 'id' | 'username' | 'display_name' | 'role'>;

/** 统一错误体：保持各端点既有 `{ error, ... }` 形状，由全局错误中间件透出。 */
function fail(status: number, body: Record<string, unknown>): never {
  throw new ApiError(status, String(body.error || body.message || '请求失败'), body);
}

const PROJECT_NOT_FOUND = { error: 'project_not_found', message: 'Project not found' };
const MEMBER_PERMISSION_DENIED = { error: 'permission_denied', message: '仅项目经理或系统管理员可以管理成员' };

/** 路径参数可能是任意字符串；非数字按「不存在」处理，与 SQL 无匹配行的原行为一致。 */
function normalizeId(raw: unknown): number {
  const value = Number(raw);
  return Number.isFinite(value) ? value : -1;
}

function permissionDenied(permission: string): never {
  fail(403, { error: 'permission_denied', permission });
}

/** 项目维护权守卫：项目不存在或不可见同形 404；可见项目内缺 project.write 返回 403。 */
async function requireProjectWrite(actorId: number, projectId: number): Promise<void> {
  if (!(await projectsRepo.findProjectById(projectId)) || !(await canAccessProjectAsync(actorId, projectId))) {
    fail(404, PROJECT_NOT_FOUND);
  }
  if (!(await hasPermissionAsync(actorId, 'project.write', projectId))) permissionDenied('project.write');
}

/**
 * 按 id 寻址的模块写入守卫：先解析模块归属项目，再校验 project.write。
 * 跨项目与不存在同形 404（对无权项目不泄露模块存在性，也不区分「存在但无权」）。
 */
async function requireModuleWrite(actorId: number, moduleId: number): Promise<void> {
  const projectId = await findModuleProjectId(moduleId);
  if (!projectId || !(await hasPermissionAsync(actorId, 'project.write', projectId))) {
    fail(404, { error: 'module_not_found', message: 'Module not found' });
  }
}

/** 成员管理权：系统管理员，或本项目内持有 project.member.manage 权限的成员。 */
async function canManageProjectMembers(userId: number, projectId: number): Promise<boolean> {
  if (await isSystemAdminAsync(userId)) return true;
  return hasPermissionAsync(userId, 'project.member.manage', projectId);
}

async function requireProject(projectId: number): Promise<projectsRepo.ProjectRow> {
  const project = await projectsRepo.findProjectById(projectId);
  if (!project) fail(404, PROJECT_NOT_FOUND);
  return project;
}

export async function listProjects(actor: ProjectActor): Promise<projectsRepo.ProjectListRow[]> {
  const rows = await projectsRepo.listProjectSummaries(actor.id, await isSystemAdminAsync(actor.id));
  return applyOrgAdminPermissions(rows, actor.id);
}

/**
 * 组织管理员在 hasPermissionAsync 里对本组织项目直通，但 my_permissions 只聚合 project_members，
 * 前端 can() 会误判为「无权限」。这里按组织管理员身份补齐全量 project 作用域权限码，
 * 使前端判定与后端 hasPermissionAsync 同口径。组织表缺失（部分迁移的隔离库）时保持原样。
 */
async function applyOrgAdminPermissions(
  rows: projectsRepo.ProjectListRow[],
  userId: number,
): Promise<projectsRepo.ProjectListRow[]> {
  if (!rows.length) return rows;
  let adminOrgIds: Set<number>;
  try {
    adminOrgIds = new Set(await projectsRepo.listOrgAdminOrgIds(userId));
  } catch {
    return rows;
  }
  if (!adminOrgIds.size) return rows;
  const allCodes = (await projectsRepo.listProjectScopePermissionCodes()).join(',');
  for (const row of rows) {
    if (row.org_id != null && adminOrgIds.has(Number(row.org_id))) row.my_permissions = allCodes;
  }
  return rows;
}

export async function createProjectForActor(
  actor: ProjectActor,
  body: Record<string, unknown> | undefined,
): Promise<{ id: number }> {
  try {
    const result = await createProject(
      { name: body?.name as string, code: body?.code as string, description: body?.description as string },
      actor,
    );
    return { id: result.id };
  } catch (error) {
    fail(400, { error: error instanceof Error ? error.message : '创建项目失败' });
  }
}

export async function updateProject(
  actor: ProjectActor,
  rawProjectId: unknown,
  body: Record<string, unknown> | undefined,
): Promise<{ ok: true }> {
  const projectId = normalizeId(rawProjectId);
  const projectName = typeof body?.name === 'string' ? body.name.trim() : '';
  if (!projectName) {
    fail(400, { error: 'invalid_project', message: 'Project name is required' });
  }
  await requireProjectWrite(actor.id, projectId);
  const code = typeof body?.code === 'string' ? body.code.trim() : '';
  const description = String(body?.description || '');
  const endpointList = Array.isArray(body?.endpoints) ? body.endpoints : null;
  await asyncDb.tx(async (tx) => {
    const changes = await projectsRepo.updateProjectInfo(
      projectId,
      { name: projectName, code: buildProjectCode(code || projectName, projectId), description, updatedAt: now() },
      tx,
    );
    if (!changes) fail(404, PROJECT_NOT_FOUND);
    if (endpointList) {
      for (const [index, rawItem] of endpointList.entries()) {
        const item = rawItem as { id?: unknown; name?: unknown; sort?: unknown; enabled?: unknown } | null;
        const endpointId = Number(item?.id);
        if (!endpointId) continue;
        const endpointName = String(item?.name || '').trim();
        if (!endpointName) continue;
        await projectsRepo.updateProjectEndpoint(endpointId, projectId, {
          name: endpointName,
          sort: Number.isFinite(Number(item?.sort)) ? Number(item?.sort) : index,
          enabled: item?.enabled === false ? 0 : 1,
        }, tx);
      }
    }
  });
  return { ok: true };
}

export async function deleteProject(actor: ProjectActor, rawProjectId: unknown): Promise<{ ok: true }> {
  const projectId = normalizeId(rawProjectId);
  const project = await projectsRepo.findProjectById(projectId);
  if (!project || !(await canAccessProjectAsync(actor.id, projectId))) fail(404, PROJECT_NOT_FOUND);
  if (actor.role !== 'admin' && !(await isSystemAdminAsync(actor.id))) permissionDenied('system.user.manage');
  const changes = await projectsRepo.deleteProjectById(projectId);
  if (!changes) fail(404, PROJECT_NOT_FOUND);
  return { ok: true };
}

export async function setProjectStatus(
  actor: ProjectActor,
  rawProjectId: unknown,
  body: Record<string, unknown> | undefined,
): Promise<{ ok: true }> {
  const projectId = normalizeId(rawProjectId);
  await requireProjectWrite(actor.id, projectId);
  const status = body?.status === 'archived' ? 'archived' : 'active';
  const changes = await projectsRepo.updateProjectStatus(projectId, status, now());
  if (!changes) fail(404, PROJECT_NOT_FOUND);
  return { ok: true };
}

export async function listProjectRoles(_actor: ProjectActor): Promise<projectsRepo.ProjectScopeRoleRow[]> {
  return projectsRepo.listProjectScopeRoles();
}

/** 成员列表：按用户聚合角色，仅成员管理权可见。 */
export async function listProjectMembers(
  actor: ProjectActor,
  rawProjectId: unknown,
): Promise<Array<{
  user_id: number;
  username: string;
  display_name: string;
  status: string;
  roles: Array<{ code: string; name: string }>;
}>> {
  const projectId = normalizeId(rawProjectId);
  await requireProject(projectId);
  if (!(await canManageProjectMembers(actor.id, projectId))) fail(403, MEMBER_PERMISSION_DENIED);
  const rows = await projectsRepo.listProjectMemberRoles(projectId);
  const byUser = new Map<number, {
    user_id: number;
    username: string;
    display_name: string;
    status: string;
    roles: Array<{ code: string; name: string }>;
  }>();
  for (const row of rows) {
    let entry = byUser.get(row.user_id);
    if (!entry) {
      entry = { user_id: row.user_id, username: row.username, display_name: row.display_name, status: row.status, roles: [] };
      byUser.set(row.user_id, entry);
    }
    entry.roles.push({ code: row.role_code, name: row.role_name });
  }
  return [...byUser.values()];
}

export async function listAssignableUsers(
  actor: ProjectActor,
  rawProjectId: unknown,
): Promise<projectsRepo.AssignableUserRow[]> {
  const projectId = normalizeId(rawProjectId);
  if (!(await canManageProjectMembers(actor.id, projectId))) fail(403, MEMBER_PERMISSION_DENIED);
  return projectsRepo.listAssignableUsers();
}

export async function setMemberRoles(
  actor: ProjectActor,
  rawProjectId: unknown,
  body: Record<string, unknown> | undefined,
): Promise<{ ok: true }> {
  const projectId = normalizeId(rawProjectId);
  if (!(await canManageProjectMembers(actor.id, projectId))) fail(403, MEMBER_PERMISSION_DENIED);
  try {
    return await setProjectMemberRoles(
      projectId,
      Number(body?.user_id),
      Array.isArray(body?.role_codes) ? body.role_codes : [],
      actor,
      asyncDb,
    );
  } catch (error) {
    if (error instanceof ProjectMemberError) {
      throw new ApiError(error.status, String(error.payload.error || '成员设置失败'), error.payload);
    }
    throw error;
  }
}

export async function removeProjectMember(
  actor: ProjectActor,
  rawProjectId: unknown,
  rawUserId: unknown,
): Promise<{ ok: true }> {
  const projectId = normalizeId(rawProjectId);
  if (!(await canManageProjectMembers(actor.id, projectId))) fail(403, MEMBER_PERMISSION_DENIED);
  const userId = normalizeId(rawUserId);
  const changes = await projectsRepo.deleteProjectMember(projectId, userId);
  if (!changes) fail(404, { error: 'member_not_found', message: '成员不存在' });
  logAudit(actor.username, 'project_member_remove', `project:${projectId}`, `移出用户 ${rawUserId}`);
  return { ok: true };
}

export async function listProjectModules(
  actor: ProjectActor,
  rawProjectId: unknown,
): Promise<projectsRepo.ModuleRow[]> {
  const projectId = normalizeId(rawProjectId);
  if (!(await hasPermissionAsync(actor.id, 'project.read', projectId))) permissionDenied('project.read');
  return projectsRepo.listModulesByProjectId(projectId);
}

export async function getProjectDimensions(
  actor: ProjectActor,
  rawProjectId: unknown,
  includeDisabled: boolean,
): Promise<{ endpoints: projectsRepo.ProjectEndpointRow[]; domains: projectsRepo.BusinessDomainRow[] }> {
  const projectId = normalizeId(rawProjectId);
  if (!(await hasPermissionAsync(actor.id, 'project.read', projectId))) permissionDenied('project.read');
  await requireProject(projectId);
  return {
    endpoints: await projectsRepo.listProjectEndpoints(projectId, includeDisabled),
    domains: await projectsRepo.listBusinessDomains(projectId),
  };
}

/** 端被真实业务数据引用时禁止删除；business_domains 的挂靠不算引用（删除时解绑）。 */
const ENDPOINT_REFERENCE_SOURCES: readonly projectsRepo.EndpointReferenceSource[] = [
  { table: 'case_endpoints', column: 'endpoint_id', label: '用例涉及端' },
  { table: 'cases', column: 'endpoint_id', label: '用例' },
  { table: 'exec_records', column: 'endpoint_id', label: '执行记录' },
  { table: 'execution_events', column: 'endpoint_id', label: '执行动态' },
  { table: 'round_case_execution', column: 'endpoint_id', label: '轮次执行实例' },
  { table: 'requirement_points', column: 'endpoint_id', label: '需求点' },
  { table: 'requirements', column: 'endpoint_id', label: '需求' },
  { table: 'dev_tasks', column: 'endpoint_id', label: '开发任务' },
];

export async function deleteProjectEndpoint(
  actor: ProjectActor,
  rawProjectId: unknown,
  rawEndpointId: unknown,
): Promise<{ ok: true }> {
  const projectId = normalizeId(rawProjectId);
  const endpointId = normalizeId(rawEndpointId);
  await requireProjectWrite(actor.id, projectId);
  if (!await projectsRepo.findProjectEndpointById(endpointId, projectId)) {
    fail(404, { error: 'endpoint_not_found', message: 'Endpoint not found' });
  }
  const usedBy = await projectsRepo.findEndpointReferenceLabels(endpointId, ENDPOINT_REFERENCE_SOURCES);
  if (usedBy.length) {
    fail(409, { error: 'endpoint_in_use', message: `该端仍被${usedBy.join('、')}引用，无法删除；可先停用隐藏` });
  }
  await asyncDb.tx(async (tx) => {
    await projectsRepo.detachDomainsFromEndpoint(endpointId, tx);
    await projectsRepo.deleteProjectEndpoint(endpointId, projectId, tx);
    const rounds = await projectsRepo.listRoundsWithEndpointScopes(projectId, tx);
    for (const round of rounds) {
      let scope: number[];
      try {
        scope = JSON.parse(round.scope_endpoints || '[]');
      } catch {
        continue;
      }
      if (!Array.isArray(scope)) continue;
      const next = scope.filter((id) => Number(id) !== endpointId);
      if (next.length !== scope.length) await projectsRepo.updateRoundScopeEndpoints(round.id, JSON.stringify(next), tx);
    }
  });
  return { ok: true };
}

export async function createProjectEndpoint(
  actor: ProjectActor,
  rawProjectId: unknown,
  body: Record<string, unknown> | undefined,
): Promise<{ id: number }> {
  const projectId = normalizeId(rawProjectId);
  await requireProjectWrite(actor.id, projectId);
  await requireProject(projectId);
  const name = String(body?.name || '').trim();
  if (!name) fail(400, { error: 'invalid_dimension', message: 'name is required' });
  const rawKey = String(body?.endpoint_key || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  const key = rawKey || `custom_${Date.now().toString(36)}`;
  try {
    const id = await projectsRepo.insertProjectEndpoint({ projectId, endpointKey: key, name });
    return { id: Number(id) };
  } catch (error) {
    if (String((error as { code?: unknown })?.code || '').includes('CONSTRAINT')) {
      fail(409, { error: 'duplicate_endpoint', message: 'Endpoint already exists' });
    }
    throw error;
  }
}

export async function createProjectDomain(
  actor: ProjectActor,
  rawProjectId: unknown,
  body: Record<string, unknown> | undefined,
): Promise<{ id: number }> {
  const projectId = normalizeId(rawProjectId);
  await requireProjectWrite(actor.id, projectId);
  await requireProject(projectId);
  const name = String(body?.name || '').trim();
  const code = body?.code ? String(body.code).trim() : null;
  const endpointId = body?.endpoint_id ? Number(body.endpoint_id) : null;
  if (!name) fail(400, { error: 'invalid_dimension', message: 'name is required' });
  if (endpointId && !await projectsRepo.findProjectEndpointById(endpointId, projectId)) {
    fail(400, { error: 'cross_project_reference', message: 'Endpoint does not belong to project' });
  }
  try {
    const id = await projectsRepo.insertBusinessDomain({ projectId, name, code, endpointId });
    return { id: Number(id) };
  } catch (error) {
    if (String((error as { code?: unknown })?.code || '').includes('CONSTRAINT')) {
      fail(409, { error: 'duplicate_domain', message: 'Business domain already exists' });
    }
    throw error;
  }
}

export async function createProjectModule(
  actor: ProjectActor,
  rawProjectId: unknown,
  body: Record<string, unknown> | undefined,
): Promise<{ id: number }> {
  const projectId = normalizeId(rawProjectId);
  await requireProjectWrite(actor.id, projectId);
  try {
    return await createModule(asyncDb, projectId, body || {});
  } catch (error) {
    if (error instanceof ModuleWriteError) {
      throw new ApiError(error.status, String(error.payload.error || '模块写入失败'), error.payload);
    }
    throw error;
  }
}

export async function mergeProjectModules(
  actor: ProjectActor,
  body: Record<string, unknown> | undefined,
): Promise<{ moved_cases: number; removed_modules: number[] }> {
  const projectId = Number(body?.project_id);
  const sourceId = Number(body?.source_id);
  const targetId = Number(body?.target_id);
  if (!projectId || !sourceId || !targetId) fail(400, { error: '缺少项目或模块 ID' });
  await requireProjectWrite(actor.id, projectId);
  try {
    const result = await mergeModules(projectId, sourceId, targetId);
    logAudit(
      actor.display_name || actor.username,
      'module_merge',
      `project:${projectId}`,
      `模块合并：移动 ${result.moved_cases} 条用例，删除 ${result.removed_modules.length} 个模块`,
    );
    return result;
  } catch (error) {
    fail(400, { error: error instanceof Error ? error.message || '模块合并失败' : '模块合并失败' });
  }
}

export async function ensureProjectModulePath(
  actor: ProjectActor,
  rawProjectId: unknown,
  body: Record<string, unknown> | undefined,
): Promise<{ module_id: number | null; modules: Array<{ id: number; name: string; code: string; parent_id: number | null }> }> {
  const projectId = normalizeId(rawProjectId);
  await requireProjectWrite(actor.id, projectId);
  await requireProject(projectId);
  return ensureModulePath(projectId, Array.isArray(body?.names) ? body.names : []);
}

export async function updateProjectModule(
  actor: ProjectActor,
  rawModuleId: unknown,
  body: Record<string, unknown> | undefined,
): Promise<{ ok: true }> {
  const moduleId = normalizeId(rawModuleId);
  await requireModuleWrite(actor.id, moduleId);
  try {
    return await updateModule(asyncDb, moduleId, body || {});
  } catch (error) {
    if (error instanceof ModuleWriteError) {
      throw new ApiError(error.status, String(error.payload.error || '模块写入失败'), error.payload);
    }
    throw error;
  }
}

export async function deleteProjectModule(actor: ProjectActor, rawModuleId: unknown): Promise<{ ok: true }> {
  const moduleId = normalizeId(rawModuleId);
  await requireModuleWrite(actor.id, moduleId);
  const changes = await projectsRepo.deleteModuleById(moduleId);
  if (!changes) fail(404, { error: 'module_not_found', message: 'Module not found' });
  return { ok: true };
}

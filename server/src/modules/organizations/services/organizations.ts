/**
 * 组织协作层应用服务：承接路由层的用例编排、权限校验、事务边界与审计，
 * 数据访问全部下沉到 repositories/organizations.ts。
 */
import { ApiError } from '../../../errors.js';
import { asyncDb, now } from '../../../db.js';
import { isOrgMemberAsync, isSystemAdminAsync } from '../../../rbac.js';
import type { AuthedUser } from '../../../auth.js';
import { logAudit } from '../../platform/public.js';
import * as organizations from '../repositories/organizations.js';

export type OrganizationActor = Pick<AuthedUser, 'id' | 'username' | 'display_name'>;

function actorName(actor: OrganizationActor): string {
  return actor.display_name || actor.username || 'unknown';
}

function apiError(status: number, code: string, message: string, extra?: Record<string, unknown>): never {
  throw new ApiError(status, message, { error: code, message, ...extra });
}

const ORG_NOT_FOUND = (): never => apiError(404, 'org_not_found', '组织不存在');

async function requireOrganization(orgId: number): Promise<organizations.OrganizationRow> {
  const org = await organizations.findOrganizationById(orgId);
  if (!org) return ORG_NOT_FOUND();
  return org;
}

async function requireVisibleOrganization(actor: OrganizationActor, orgId: number): Promise<organizations.OrganizationRow> {
  const org = await organizations.findOrganizationById(orgId);
  if (!org || (!await isSystemAdminAsync(actor.id) && !await isOrgMemberAsync(actor.id, org.id))) return ORG_NOT_FOUND();
  return org;
}

/** 成员管理权：系统管理员，或本组织内持有 org.member.manage 权限的成员。 */
export async function canManageOrganization(actorId: number, orgId: number): Promise<boolean> {
  if (await isSystemAdminAsync(actorId)) return true;
  const rows = await organizations.listMemberPermissionCodes(actorId, orgId);
  return rows.some((row) => row.code === 'org.member.manage');
}

async function requireMemberManager(actor: OrganizationActor, orgId: number): Promise<void> {
  if (!await canManageOrganization(actor.id, orgId)) {
    apiError(403, 'permission_denied', '缺少权限：org.member.manage', { permission: 'org.member.manage' });
  }
}

export async function listOrganizations(actor: OrganizationActor): Promise<{ organizations: organizations.OrganizationListRow[] }> {
  const rows = await organizations.listOrganizations(await isSystemAdminAsync(actor.id) ? null : actor.id);
  return { organizations: rows };
}

export async function getOrganization(
  actor: OrganizationActor,
  orgId: number,
): Promise<{ organization: organizations.OrganizationRow; projects: organizations.OrganizationProjectRow[] }> {
  const org = await requireVisibleOrganization(actor, orgId);
  return { organization: org, projects: await organizations.listProjectsByOrganizationId(org.id) };
}

export async function createOrganization(
  actor: OrganizationActor,
  body: Record<string, unknown> | undefined,
): Promise<{ organization: organizations.OrganizationRow | undefined }> {
  const name = String(body?.name || '').trim();
  if (!name) apiError(400, 'invalid_body', '组织名称必填');
  const code = String(body?.code || '').trim() || null;
  if (code && await organizations.findOrganizationByCode(code)) {
    apiError(409, 'duplicate_code', `组织编码已存在：${code}`);
  }
  const id = await organizations.insertOrganization({
    name,
    code,
    description: String(body?.description || ''),
  });
  logAudit(actorName(actor), 'org_create', `org:${id}`, `创建组织 ${name}`);
  return { organization: await organizations.findOrganizationById(id) };
}

export async function updateOrganization(
  actor: OrganizationActor,
  orgId: number,
  body: Record<string, unknown> | undefined,
): Promise<{ organization: organizations.OrganizationRow | undefined }> {
  const org = await requireOrganization(orgId);
  const name = String(body?.name ?? org.name).trim();
  const code = body?.code !== undefined ? (String(body.code).trim() || null) : org.code;
  if (!name) apiError(400, 'invalid_body', '组织名称必填');
  if (code && code !== org.code && await organizations.findOrganizationByCode(code, org.id)) {
    apiError(409, 'duplicate_code', `组织编码已存在：${code}`);
  }
  await organizations.updateOrganization(org.id, {
    name,
    code,
    description: String(body?.description ?? org.description),
    updatedAt: now(),
  });
  logAudit(actorName(actor), 'org_update', `org:${org.id}`, `更新组织 ${name}`);
  return { organization: await organizations.findOrganizationById(org.id) };
}

export async function deleteOrganization(actor: OrganizationActor, orgId: number): Promise<{ ok: true }> {
  const org = await requireOrganization(orgId);
  const projectCount = await organizations.countActiveProjects(org.id);
  if (projectCount > 0) {
    apiError(400, 'org_in_use', `组织下仍有 ${projectCount} 个项目，请先迁移项目归属`);
  }
  await organizations.deleteOrganization(org.id);
  logAudit(actorName(actor), 'org_delete', `org:${org.id}`, `删除组织 ${org.name}`);
  return { ok: true };
}

export async function listMembers(
  actor: OrganizationActor,
  orgId: number,
): Promise<{ members: organizations.OrganizationMemberRow[] }> {
  const org = await requireVisibleOrganization(actor, orgId);
  return { members: await organizations.listOrganizationMembers(org.id) };
}

export async function listAssignableUsers(
  actor: OrganizationActor,
  orgId: number,
): Promise<{ users: organizations.UserOptionRow[] }> {
  const org = await organizations.findOrganizationById(orgId);
  if (!org || !await canManageOrganization(actor.id, org.id)) {
    apiError(404, 'org_not_found', '组织不存在或无权管理');
  }
  return { users: await organizations.listAssignableUsers() };
}

export async function listRoles(
  _actor: OrganizationActor,
  orgId: number,
): Promise<{ roles: organizations.OrganizationRoleRow[] }> {
  await requireOrganization(orgId);
  return { roles: await organizations.listOrganizationRoles() };
}

export async function setMemberRoles(
  actor: OrganizationActor,
  orgId: number,
  userId: number,
  body: Record<string, unknown> | undefined,
): Promise<{ ok: true }> {
  const org = await requireOrganization(orgId);
  if (!Number.isInteger(userId) || userId <= 0) ORG_NOT_FOUND();
  await requireMemberManager(actor, org.id);

  const roleCodes = Array.isArray(body?.role_codes) ? body.role_codes.map(String) : [];
  if (!roleCodes.length) apiError(400, 'invalid_body', '至少选择一个组织角色（移除成员请使用删除接口）');
  const validRoles = await organizations.listEnabledOrganizationRoles();
  const roleMap = new Map<string, number>(validRoles.map((role) => [role.code, role.id] as [string, number]));
  const roleIds: number[] = [];
  for (const code of roleCodes) {
    const roleId = roleMap.get(code);
    if (roleId !== undefined) roleIds.push(roleId);
  }
  if (!roleIds.length) apiError(400, 'invalid_body', '角色编码无效或不含组织作用域角色');

  const target = await organizations.findActiveUserById(userId);
  if (!target) apiError(404, 'user_not_found', '用户不存在或已禁用');

  await asyncDb.tx(async (tx) => {
    await organizations.deleteOrganizationMember(org.id, userId, tx);
    for (const roleId of roleIds) {
      await organizations.insertOrganizationMember(org.id, userId, roleId, tx);
    }
  });
  logAudit(actorName(actor), 'org_member_set', `org:${org.id}`, `设置 ${target.display_name || target.username} 的组织角色：${roleCodes.join(', ')}`);
  return { ok: true };
}

export async function batchAddMembers(
  actor: OrganizationActor,
  orgId: number,
  body: Record<string, unknown> | undefined,
): Promise<{ ok: true; total: number; added: number; unchanged: number; role_name: string }> {
  const org = await requireOrganization(orgId);
  await requireMemberManager(actor, org.id);

  const userIds: number[] = Array.isArray(body?.user_ids)
    ? [...new Set<number>(body.user_ids.map(Number).filter((id: number) => Number.isInteger(id) && id > 0))]
    : [];
  const roleCode = String(body?.role_code || '');
  if (!userIds.length) apiError(400, 'invalid_body', '请至少选择一名成员');
  const role = await organizations.findEnabledOrganizationRoleByCode(roleCode);
  if (!role) apiError(400, 'invalid_body', '组织角色无效');

  const found = await organizations.findActiveUsersByIds(userIds);
  if (found.length !== userIds.length) {
    apiError(400, 'user_not_found', '部分用户不存在或已禁用，请刷新后重试');
  }

  const added = await asyncDb.tx(async (tx) => {
    let count = 0;
    for (const user of found) {
      count += await organizations.insertOrganizationMemberIgnore(org.id, user.id, role.id, tx);
    }
    return count;
  });
  logAudit(actorName(actor), 'org_member_batch_add', `org:${org.id}`, `批量添加 ${found.length} 名成员为 ${role.name}（新增 ${added} 条）`);
  return { ok: true, total: found.length, added, unchanged: found.length - added, role_name: role.name };
}

export async function removeMember(
  actor: OrganizationActor,
  orgId: number,
  userId: number,
): Promise<{ ok: true }> {
  const org = await requireOrganization(orgId);
  if (!Number.isInteger(userId) || userId <= 0) ORG_NOT_FOUND();
  await requireMemberManager(actor, org.id);

  const changes = await organizations.deleteOrganizationMember(org.id, userId);
  if (changes === 0) apiError(404, 'member_not_found', '该用户不是组织成员');
  logAudit(actorName(actor), 'org_member_remove', `org:${org.id}`, `移除组织成员（user_id=${userId}）`);
  return { ok: true };
}

export async function assignProject(
  actor: OrganizationActor,
  orgId: number,
  projectId: number,
): Promise<{ ok: true }> {
  const org = await requireOrganization(orgId);
  if (!Number.isInteger(projectId) || projectId <= 0) ORG_NOT_FOUND();
  if (!await canManageOrganization(actor.id, org.id)) {
    apiError(403, 'permission_denied', '缺少权限：org.project.manage', { permission: 'org.project.manage' });
  }

  const project = await organizations.findProjectRef(projectId);
  if (!project) apiError(404, 'project_not_found', '项目不存在');
  if (project.org_id === org.id) apiError(400, 'already_assigned', '项目已归属该组织');

  await organizations.updateProjectOrganization(project.id, org.id, now());
  logAudit(actorName(actor), 'org_project_assign', `org:${org.id}`, `项目 ${project.name} 归属调整至组织 ${org.name}`);
  return { ok: true };
}

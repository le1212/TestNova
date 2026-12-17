/** 设置域账号用例：个人资料/密码、用户、角色与项目成员。 */
import bcrypt from 'bcryptjs';
import { unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { AI_ATTACH_DIR, asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import { auditAuth, builtinRoles, isSystemAdminAsync } from '../../../rbac.js';
import { logAudit } from '../../platform/public.js';
import * as repository from '../repositories/settings.js';
import { actorName, fail, type SettingsActor } from './settingsShared.js';

/* ---------- 个人资料 ---------- */

export async function getProfile(userId: number): Promise<repository.UserProfileRow> {
  const row = await repository.findUserProfile(userId);
  if (!row) fail(404, { error: '用户不存在' });
  return row;
}

export async function updateProfile(
  actor: SettingsActor,
  body: Record<string, unknown> | undefined,
): Promise<{ ok: true; display_name: string }> {
  const displayName = String(body?.display_name || '').trim();
  if (!displayName || displayName.length > 50) {
    fail(400, { error: '显示名必填且不超过 50 字' });
  }
  const before = actor.display_name || '';
  await repository.updateUserDisplayName(actor.id, displayName);
  auditAuth(actor.id, 'profile_updated', `user:${actor.id}`, { before, after: displayName });
  return { ok: true, display_name: displayName };
}

export async function changePassword(
  actor: SettingsActor,
  body: Record<string, unknown> | undefined,
): Promise<{ ok: true }> {
  const oldPassword = String(body?.old_password || '');
  const newPassword = String(body?.new_password || '');
  if (newPassword.length < 6) fail(400, { error: '新密码至少 6 位' });
  const row = await repository.findUserPasswordHash(actor.id);
  if (!row || !bcrypt.compareSync(oldPassword, row.password_hash)) {
    fail(400, { error: '原密码不正确' });
  }
  await repository.updateUserPasswordHash(actor.id, bcrypt.hashSync(newPassword, 10), false);
  logAudit(actorName(actor), 'password_change', `user:${actor.id}`, '修改登录密码');
  return { ok: true };
}

/* ---------- 用户管理 ---------- */

export async function listUsers(database: AsyncQueryable = asyncDb): Promise<repository.UserListRow[]> {
  return repository.listUsers(database);
}

export async function createUser(
  actor: SettingsActor,
  body: Record<string, unknown> | undefined,
): Promise<{ id: number }> {
  const b = (body || {}) as Record<string, unknown>;
  const username = String(b.username ?? '').trim();
  const password = String(b.password ?? '');
  if (!username || !password.trim()) fail(400, { error: '用户名与密码必填' });
  if (await repository.findUserIdByUsername(username)) {
    fail(400, { error: '用户名已存在' });
  }
  const hash = bcrypt.hashSync(password, 10);
  const legacyRole = ['admin', 'member', 'readonly'].includes(String(b.role)) ? String(b.role) : 'member';
  const id = await repository.insertUser({
    username,
    passwordHash: hash,
    displayName: String(b.display_name || username),
    legacyRole,
  });
  if (String(b.role || '') === 'admin') {
    const roleId = await repository.findRoleIdByCode('system_admin');
    if (roleId) await repository.insertUserRoleAssignment(id, roleId);
  }
  auditAuth(actor.id, 'user_created', `user:${id}`, { username, legacy_role: b.role || 'member' });
  return { id };
}

export async function setUserStatus(
  actor: SettingsActor,
  rawId: unknown,
  body: Record<string, unknown> | undefined,
): Promise<{ ok: true; status: string }> {
  const id = Number(rawId);
  const status = body?.status === 'disabled' ? 'disabled' : 'active';
  if (id === actor.id && status === 'disabled') fail(400, { error: '不能禁用当前登录用户' });
  const target = await repository.findUserIdentity(id);
  if (!target) fail(404, { error: '用户不存在' });
  if (status === 'disabled' && await isSystemAdminAsync(id)) {
    if (await repository.countActiveAdmins() <= 1) fail(400, { error: '不能禁用最后一个活跃系统管理员' });
  }
  await repository.updateUserStatus(id, status);
  auditAuth(
    actor.id,
    status === 'disabled' ? 'user_disabled' : 'user_enabled',
    `user:${id}`,
    { before: target.status, after: status },
  );
  return { ok: true, status };
}

/** 管理员重置用户密码：立即失效该用户已有会话（session_version + 1）。 */
export async function resetUserPassword(
  actor: SettingsActor,
  rawId: unknown,
  body: Record<string, unknown> | undefined,
): Promise<{ ok: true }> {
  const id = Number(rawId);
  const newPassword = String(body?.new_password || '');
  if (newPassword.length < 6) fail(400, { error: '新密码至少 6 位' });
  if (id === actor.id) fail(400, { error: '不能重置自己的密码，请在左下角「个人信息」中修改' });
  const target = await repository.findUserUsername(id);
  if (!target) fail(404, { error: '用户不存在' });
  await repository.updateUserPasswordHash(id, bcrypt.hashSync(newPassword, 10), true);
  auditAuth(actor.id, 'password_reset', `user:${id}`, { username: target.username });
  return { ok: true };
}

export async function deleteUser(actor: SettingsActor, rawId: unknown): Promise<{ ok: true }> {
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) fail(400, { error: '无效的用户 ID' });
  if (id === actor.id) fail(400, { error: '不能删除当前登录用户' });
  const target = await repository.findUserSummary(id);
  if (!target) fail(404, { error: '用户不存在' });
  if (await isSystemAdminAsync(id) && target.status === 'active') {
    if (await repository.countActiveAdmins() <= 1) fail(400, { error: '不能删除最后一个有效管理员' });
  }

  // 业务足迹分级：强足迹（团队资产归属）存在即拒绝删除，禁用即可达到同样管理目的；
  // 评论、事件流、AI 分析记录等历史留痕随 FK 置空，不阻塞删除。
  const footprint = (await repository.listUserFootprintCounts(id))
    .map((item) => ({ label: item.label, n: Number(item.n || 0) }))
    .filter((item) => item.n > 0);
  if (footprint.length) {
    fail(400, {
      error: `该用户名下有业务数据（${footprint.map((item) => `${item.label} ${item.n} 条`).join('、')}），删除会抹掉归属或连带删除规划数据，请改用「禁用」`,
    });
  }

  // ai_attachments 随 FK 级联删行，磁盘文件须在删行前收集、提交后清理（并发已删则忽略）
  const attachFiles = (await repository.listUserAttachmentStorageKeys(id))
    .map((storageKey) => join(AI_ATTACH_DIR, storageKey));

  await asyncDb.tx(async (tx) => {
    await repository.deleteUserById(id, tx);
    auditAuth(actor.id, 'user_deleted', `user:${id}`, {
      username: target.username,
      display_name: target.display_name,
    });
  });

  for (const file of attachFiles) {
    try { unlinkSync(file); } catch { /* 已被并发删除 */ }
  }
  return { ok: true };
}

/* ---------- 角色 / 权限 ---------- */

export async function listRoles(database: AsyncQueryable = asyncDb) {
  const roles = await repository.listRolesWithAssignmentCounts(database);
  const permissions = await repository.listPermissions(database);
  return { roles, permissions, builtin: builtinRoles() };
}

export async function createRole(
  actor: SettingsActor,
  body: Record<string, unknown> | undefined,
): Promise<{ id: number }> {
  const name = String(body?.name || '').trim();
  const scope = ['product', 'project'].includes(String(body?.scope)) ? String(body?.scope) : 'project';
  const codes = Array.isArray(body?.permissions) ? body.permissions.map(String) : [];
  if (!name || !codes.length) fail(400, { error: '角色名称和至少一项权限必填' });
  const valid = await repository.listPermissionCodes(codes, scope);
  if (valid.length !== new Set(codes).size) {
    fail(400, { error: '存在无效或作用域不匹配的权限' });
  }
  try {
    const roleId = await asyncDb.tx(async (tx) => {
      const newRoleId = await repository.insertRole({
        name,
        code: `custom_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        description: String(body?.description || ''),
        scope,
      }, tx);
      for (const item of valid) {
        const permission = await repository.findPermissionIdByCode(item.code, tx);
        if (!permission) throw new Error(`权限不存在：${item.code}`);
        await repository.insertRolePermission(newRoleId, permission.id, tx);
      }
      return newRoleId;
    });
    auditAuth(actor.id, 'role_created', `role:${roleId}`, { name, scope, permissions: codes });
    return { id: roleId };
  } catch (error: any) {
    return fail(409, {
      error: String(error?.message || '').includes('UNIQUE') ? '角色名称已存在' : '角色创建失败',
    });
  }
}

export async function updateRole(
  actor: SettingsActor,
  rawRoleId: unknown,
  body: Record<string, unknown> | undefined,
): Promise<{ ok: true }> {
  const role = await repository.findRoleById(Number(rawRoleId));
  if (!role) fail(404, { error: '角色不存在' });
  if (role.is_builtin) fail(400, { error: '预置角色不可修改' });
  const enabled = body?.enabled === undefined ? role.enabled : (body.enabled ? 1 : 0);
  const name = String(body?.name ?? role.name).trim();
  if (!name) fail(400, { error: '角色名称不能为空' });
  await repository.updateRoleFields({
    id: role.id,
    name,
    description: String(body?.description ?? role.description),
    enabled,
  });
  if (Array.isArray(body?.permissions)) {
    const codes = body.permissions.map(String);
    const valid = await repository.listPermissionIdsByCodes(codes, role.scope);
    if (valid.length !== new Set(codes).size) {
      fail(400, { error: '存在无效或作用域不匹配的权限' });
    }
    await asyncDb.tx(async (tx) => {
      await repository.deleteRolePermissions(role.id, tx);
      for (const item of valid) {
        await repository.insertRolePermission(role.id, item.id, tx);
      }
    });
  }
  auditAuth(actor.id, 'role_updated', `role:${role.id}`, { before: role, after: { name, enabled } });
  return { ok: true };
}

/* ---------- 项目成员 ---------- */
/** 过渡：设置页历史入口的纯转发壳；新代码走 services/projects.listProjectMembers，返回形状不同，不合并。 */
export async function listProjectMembers(projectId: number): Promise<repository.ProjectMemberRoleRow[]> {
  return repository.listProjectMemberRoleRows(projectId);
}

/** 过渡：设置页历史接口（roles/审计 member_role_changed）；与 projectMember（role_codes/通知/审计 project_member_set）契约不同，暂不合并。 */
export async function setProjectMemberRoles(
  actor: SettingsActor,
  projectId: number,
  userId: number,
  body: Record<string, unknown> | undefined,
): Promise<{ ok: true }> {
  const roleCodes = Array.isArray(body?.roles) ? body.roles.map(String) : [];
  if (!roleCodes.length) fail(400, { error: '至少选择一个项目角色' });
  const roles = await repository.listEnabledProjectRolesByCodes(roleCodes);
  if (roles.length !== new Set(roleCodes).size) {
    fail(400, { error: '存在无效项目角色' });
  }
  const user = await repository.findUserIdentity(userId);
  if (!user || user.status === 'disabled') {
    fail(400, { error: '目标账户不存在或已禁用' });
  }
  await asyncDb.tx(async (tx) => {
    await repository.deleteProjectMember(projectId, userId, tx);
    for (const role of roles) {
      await repository.insertProjectMember(projectId, userId, role.id, tx);
    }
  });
  auditAuth(actor.id, 'member_role_changed', `project:${projectId}/user:${userId}`, { roles: roleCodes });
  return { ok: true };
}

/** 过渡：设置页历史删除入口（审计 member_removed）；新代码走 services/projects.removeProjectMember。 */
export async function removeProjectMember(
  actor: SettingsActor,
  projectId: number,
  userId: number,
): Promise<{ ok: true }> {
  await repository.deleteProjectMember(projectId, userId);
  auditAuth(actor.id, 'member_removed', `project:${projectId}/user:${userId}`, {});
  return { ok: true };
}


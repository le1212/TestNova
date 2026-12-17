/**
 * 项目成员角色设置服务：REST（项目编辑抽屉）与 MCP set_project_member 共用。
 * 语义保持原路由：整组角色覆盖写、角色白名单校验、新成员通知、操作审计。
 * SQL 全部位于 repositories/projects.ts。
 */
import { asyncDb } from '../db.js';
import type { AsyncDatabase } from '../db/async.js';
import { logAudit } from '../modules/platform/public.js';
import { notifyUser } from '../modules/defects/index.js';
import { notifyFailureHandler } from '../modules/notifications/public.js';
import {
  deleteProjectMemberRoles,
  findProjectById,
  findProjectMemberExists,
  findProjectName,
  findUserDisplayName,
  findUserStatus,
  insertProjectMemberRole,
  listEnabledProjectRoles,
} from '../modules/projects/index.js';

export class ProjectMemberError extends Error {
  constructor(
    public readonly status: number,
    public readonly payload: Record<string, unknown>,
  ) {
    super(String(payload.error || '成员设置失败'));
    this.name = 'ProjectMemberError';
  }
}

export async function setProjectMemberRoles(
  projectId: number,
  userId: number,
  roleCodesRaw: unknown[],
  actor: { id?: number; username?: string; display_name?: string },
  database: AsyncDatabase = asyncDb,
): Promise<{ ok: true }> {
  if (!(await findProjectById(projectId, database))) {
    throw new ProjectMemberError(404, { error: 'project_not_found', message: 'Project not found' });
  }
  const user = await findUserStatus(userId, database);
  if (!user || user.status !== 'active') {
    throw new ProjectMemberError(400, { error: '用户不存在或已禁用' });
  }
  const roleCodes = roleCodesRaw.map(String);
  if (!roleCodes.length) {
    throw new ProjectMemberError(400, { error: '至少选择一个项目角色' });
  }
  const previousProjectMember = Boolean(await findProjectMemberExists(projectId, userId, database));
  const roles = await listEnabledProjectRoles(database);
  const roleByCode = new Map(roles.map((role) => [role.code, role.id]));
  const roleIds = [...new Set(roleCodes)].map((code) => roleByCode.get(code)).filter((id): id is number => Boolean(id));
  if (roleIds.length !== new Set(roleCodes).size) {
    throw new ProjectMemberError(400, { error: '存在无效的项目角色' });
  }
  await database.tx(async (tx) => {
    await deleteProjectMemberRoles(projectId, userId, tx);
    for (const roleId of roleIds) {
      await insertProjectMemberRole(projectId, userId, roleId, tx);
    }
  });
  // 新成员收一条站内通知（触发器自动流转到绑定的微信群）；操作者本人不通知
  if (!previousProjectMember && userId !== actor.id) {
    const project = await findProjectName(projectId, database);
    const operator = actor.id != null ? await findUserDisplayName(actor.id, database) : undefined;
    void notifyUser(userId, projectId, null, 'project_member', '你已被加入项目', `「${project?.name || projectId}」：${operator?.name || actor.username} 将你添加为项目成员（角色：${[...new Set(roleCodes)].join('、')}）`).catch(notifyFailureHandler('项目成员通知'));
  }
  logAudit(actor.username || actor.display_name, 'project_member_set', `project:${projectId}`, `设置用户 ${userId} 的项目角色：${[...new Set(roleCodes)].join(', ')}`);
  return { ok: true };
}

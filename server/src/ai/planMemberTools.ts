/** 项目成员与项目角色管理工具（仅管理员开放）。 */
import type { AgentTool, ToolContext, ToolResult } from './types.js';
import {
  deleteProjectMember,
  findUserStatus,
  listAssignableUsers,
  listProjectMemberRoles,
  listProjectScopeRoles,
} from '../modules/projects/index.js';
import { replaceAiProjectMemberRoles, resolveAiUsers } from '../services/aiPlan.js';
import { logAudit } from '../modules/platform/public.js';
import { hasPermissionAsync } from '../rbac.js';
import { fail, projectId } from './toolHelpers.js';

function adminOnly(ctx: ToolContext): ToolResult | null {
  if (ctx.userRole !== 'admin') return fail('项目成员角色管理仅对管理员开放');
  return null;
}

const listProjectMembersTool: AgentTool = {
  name: 'list_project_members',
  description: '查询当前项目的成员及其项目角色、可用的项目角色列表和候选用户。调整成员角色前先用本工具查看现状。',
  inputSchema: { type: 'object', properties: {} },
  isReadOnly: () => true,
  async call(_input: any, ctx: ToolContext): Promise<ToolResult> {
    const pid = projectId(ctx);
    if (!pid) return fail('缺少当前项目');
    const members = await listProjectMemberRoles(pid);
    const candidates = await listAssignableUsers();
    const roles = await listProjectScopeRoles();
    return { success: true, data: { 成员: members, 候选用户: candidates, 可用项目角色: roles } };
  },
};

const setProjectMemberRolesTool: AgentTool = {
  name: 'set_project_member_roles',
  description:
    '设置某用户在当前项目中的项目角色（整体替换为给定角色列表）。角色代码来自 list_project_members 的可用项目角色（如 test_lead、tester）。',
  inputSchema: {
    type: 'object',
    properties: {
      user: { type: 'string', description: '用户名或显示名' },
      roles: { type: 'array', items: { type: 'string' }, description: '项目角色代码列表，如 ["test_lead"]' },
    },
    required: ['user', 'roles'],
  },
  isReadOnly: () => false,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const denied = adminOnly(ctx);
    if (denied) return denied;
    const pid = projectId(ctx);
    if (!pid) return fail('缺少当前项目');
    if (!ctx.userKey || !await hasPermissionAsync(Number(ctx.userKey), 'project.member.manage', pid)) return fail('缺少项目成员管理权限（project.member.manage）');
    const rawRoles: unknown[] = Array.isArray(input.roles) ? input.roles : [];
    const roleCodes = [...new Set(rawRoles.map((r) => String(r).trim()).filter(Boolean))];
    if (!roleCodes.length) return fail('至少选择一个项目角色');
    const user = await resolveAiUsers([input.user]);
    if (user.unknown.length) return fail(`未找到用户：${user.unknown.join('、')}`);
    const userId = user.ids[0];
    const target = await findUserStatus(userId);
    if (!target || target.status === 'disabled') return fail('目标账户不存在或已禁用');
    const roleChange = await replaceAiProjectMemberRoles(pid, userId, roleCodes);
    if (!roleChange.ok) return fail(`存在无效项目角色，可用角色代码：${roleChange.available}`);
    logAudit(ctx.userId || 'ai-agent', 'ai_member_roles_set', `project:${pid}/user:${userId}`, `角色：${roleCodes.join(', ')}`);
    return { success: true, data: { user_id: userId, roles: roleCodes } };
  },
};

const removeProjectMemberTool: AgentTool = {
  name: 'remove_project_member',
  description: '把用户移出当前项目（移除其全部项目角色）。移除前建议先用 list_project_members 确认现状。',
  inputSchema: {
    type: 'object',
    properties: { user: { type: 'string', description: '用户名或显示名' } },
    required: ['user'],
  },
  isReadOnly: () => false,
  async call(input: any, ctx: ToolContext): Promise<ToolResult> {
    const denied = adminOnly(ctx);
    if (denied) return denied;
    const pid = projectId(ctx);
    if (!pid) return fail('缺少当前项目');
    if (!ctx.userKey || !await hasPermissionAsync(Number(ctx.userKey), 'project.member.manage', pid)) return fail('缺少项目成员管理权限（project.member.manage）');
    const user = await resolveAiUsers([input.user]);
    if (user.unknown.length) return fail(`未找到用户：${user.unknown.join('、')}`);
    const userId = user.ids[0];
    if (userId === Number(ctx.userKey)) return fail('不能移除当前登录用户自己');
    await deleteProjectMember(pid, userId);
    logAudit(ctx.userId || 'ai-agent', 'ai_member_removed', `project:${pid}/user:${userId}`, '通过 AI 助手移出项目');
    return { success: true, data: { removed_user_id: userId } };
  },
};


export const adminPlanTools: AgentTool[] = [listProjectMembersTool, setProjectMemberRolesTool, removeProjectMemberTool];

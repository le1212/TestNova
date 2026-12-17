/**
 * MCP 工具 · 破坏性操作：用例进回收站、模块删除/合并、缺陷合并、移出项目成员。
 *
 * 为什么单独成域：这些动作会影响或移除既有数据，必须同时满足两道闸——
 * 1) annotations.destructiveHint=true，MCP 客户端据此要求用户确认；
 * 2) 服务端二次确认令牌（confirmations.ts），首次调用只返回预览，确认后带令牌复调才执行。
 *
 * 业务逻辑全部复用既有 service（事务、权限、审计、通知都在服务层），本文件只做适配；
 * 权限口径优先于 REST：先用项目守卫挡掉跨项目访问，再由 service 复核细粒度权限。
 */
import { registerMcpTool, DESTRUCTIVE_ANNOTATIONS, WRITE_ANNOTATIONS, type McpToolCallResult, type McpToolContext, type McpToolDefinition } from '../registry.js';
import type { JsonObject } from '../../ai/types.js';
import { McpToolError } from '../errors.js';
import { actorOf, assertActiveRole, callApiService, guardProjectAccess, toolJson } from '../shared.js';
import { consumeConfirmation, issueConfirmation, type ConfirmationTicket } from '../confirmations.js';
import { bulkDeleteCases, findCaseProjectId, findCaseProjectsByIds, restoreCase } from '../../modules/cases/index.js';
import { findModuleBriefById, findModuleInProject } from '../../modules/modtree/public.js';
import { mergeDefects, findDefectById, findDefectProjectId } from '../../modules/defects/index.js';
import { deleteProjectModule, mergeProjectModules, removeProjectMember } from '../../services/projects.js';
import { findModuleProjectId } from '../../repositories/mcpTools.js';

const CONFIRM_INSTRUCTION = '这是破坏性操作：请先向用户复述影响范围；用户明确确认后，携带同一 confirm_token 再次调用本工具。令牌 10 分钟内有效、仅可使用一次，且绑定本次全部参数。';

/** 首次调用统一返回：预览 + 令牌，不做任何写入。 */
function confirmationRequired(ticket: ConfirmationTicket, summary: string, preview: Record<string, unknown>): McpToolCallResult {
  return {
    content: [{
      type: 'text',
      text: toolJson({
        requires_confirmation: true,
        confirm_token: ticket.token,
        expires_at: ticket.expiresAt,
        summary,
        preview,
        instruction: CONFIRM_INSTRUCTION,
      }),
    }],
  };
}

function uniqueIds(value: unknown, label: string, max: number): number[] {
  const ids = [...new Set((Array.isArray(value) ? value : []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  if (!ids.length) throw new McpToolError(`缺少${label}`);
  if (ids.length > max) throw new McpToolError(`${label}单次最多 ${max} 条`);
  return ids;
}

const destructiveTools: McpToolDefinition[] = [
  {
    name: 'delete_cases',
    description: '批量删除用例（软删除进回收站，可恢复）。破坏性操作：首次调用返回预览与 confirm_token，用户确认后带令牌复调才执行。',
    annotations: DESTRUCTIVE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        case_ids: { type: 'array', items: { type: 'integer' }, description: '要删除的用例 ID，最多 100 条' },
        confirm_token: { type: 'string', description: '二次确认令牌：首次调用不带，确认后带上次返回的令牌' },
      },
      required: ['case_ids'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      assertActiveRole(ctx, '删除用例');
      const caseIds = uniqueIds(input.case_ids, '要删除的用例 ID', 100);
      const rows = await findCaseProjectsByIds(caseIds, ctx.database);
      if (rows.length !== caseIds.length) throw new McpToolError('部分用例不存在或已被删除，请刷新后重试');
      const projectIds = [...new Set(rows.map((row) => Number(row.project_id)))];
      for (const projectId of projectIds) await guardProjectAccess(ctx, projectId, 'case.delete');
      const token = String(input.confirm_token || '');
      if (!token) {
        return confirmationRequired(
          issueConfirmation(ctx, 'delete_cases', input),
          `软删除 ${caseIds.length} 条用例，涉及 ${projectIds.length} 个项目；删除后进入回收站，可恢复`,
          { case_ids: caseIds, project_ids: projectIds, location: '回收站' },
        );
      }
      consumeConfirmation(ctx, token, 'delete_cases', input);
      const result = await callApiService(() => bulkDeleteCases(actorOf(ctx) as any, { ids: caseIds }));
      ctx.audit('mcp_cases_delete', `批量删除 ${caseIds.length} 条用例（进回收站）`);
      return { content: [{ type: 'text', text: toolJson({ ...result, deleted: caseIds.length, case_ids: caseIds, location: '回收站' }) }] };
    },
  },
  {
    name: 'restore_case',
    description: '从回收站恢复单条用例（可恢复操作，无需二次确认）。需要用例删除权限。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: { case_id: { type: 'number', description: '要恢复的用例 ID' } },
      required: ['case_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      assertActiveRole(ctx, '恢复用例');
      const caseId = Number(input.case_id);
      const project = await findCaseProjectId(caseId, ctx.database);
      if (!project) throw new McpToolError('用例不存在');
      await guardProjectAccess(ctx, Number(project.project_id), 'case.delete');
      const result = await callApiService(() => restoreCase(actorOf(ctx) as any, String(caseId)));
      ctx.audit('mcp_case_restore', `从回收站恢复用例 #${caseId}`);
      return { content: [{ type: 'text', text: toolJson({ ...result, case_id: caseId, location: '用例库' }) }] };
    },
  },
  {
    name: 'delete_module',
    description: '删除模块及其全部子模块；其下用例转为「未分类」（不删用例）。破坏性操作：需 confirm_token 二次确认。',
    annotations: DESTRUCTIVE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        module_id: { type: 'number', description: '模块 ID' },
        confirm_token: { type: 'string', description: '二次确认令牌：首次调用不带，确认后带上次返回的令牌' },
      },
      required: ['module_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      assertActiveRole(ctx, '删除模块');
      const moduleId = Number(input.module_id);
      const projectId = await findModuleProjectId(moduleId, ctx.database);
      if (!projectId) throw new McpToolError('模块不存在');
      await guardProjectAccess(ctx, projectId, 'project.write');
      const brief = await findModuleBriefById(moduleId, ctx.database);
      const token = String(input.confirm_token || '');
      if (!token) {
        return confirmationRequired(
          issueConfirmation(ctx, 'delete_module', input),
          `删除模块「${brief?.name ?? moduleId}」及其全部子模块，其下用例转为未分类（用例本身不删除）`,
          { module_id: moduleId, module_name: brief?.name ?? null, project_id: projectId },
        );
      }
      consumeConfirmation(ctx, token, 'delete_module', input);
      const result = await callApiService(() => deleteProjectModule(actorOf(ctx) as any, moduleId));
      ctx.audit('mcp_module_delete', `删除模块「${brief?.name ?? moduleId}」（项目 ${projectId}）`);
      return { content: [{ type: 'text', text: toolJson({ ...result, module_id: moduleId, module_name: brief?.name ?? null }) }] };
    },
  },
  {
    name: 'merge_modules',
    description: '合并模块：源模块（含子模块）下的全部用例并入目标模块，随后删除源模块子树。破坏性操作：需 confirm_token 二次确认。',
    annotations: DESTRUCTIVE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'number', description: '项目 ID' },
        source_id: { type: 'number', description: '被合并的源模块 ID' },
        target_id: { type: 'number', description: '目标模块 ID（不能在源模块子树内）' },
        confirm_token: { type: 'string', description: '二次确认令牌：首次调用不带，确认后带上次返回的令牌' },
      },
      required: ['project_id', 'source_id', 'target_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      assertActiveRole(ctx, '合并模块');
      const projectId = Number(input.project_id);
      const sourceId = Number(input.source_id);
      const targetId = Number(input.target_id);
      if (!Number.isInteger(sourceId) || !Number.isInteger(targetId) || sourceId === targetId) {
        throw new McpToolError('请提供不同的源模块与目标模块 ID');
      }
      await guardProjectAccess(ctx, projectId, 'project.write');
      const [source, target] = await Promise.all([
        findModuleInProject(sourceId, projectId, ctx.database),
        findModuleInProject(targetId, projectId, ctx.database),
      ]);
      if (!source || !target) throw new McpToolError('源模块或目标模块不存在，或不属于该项目');
      const [sourceBrief, targetBrief] = await Promise.all([
        findModuleBriefById(sourceId, ctx.database),
        findModuleBriefById(targetId, ctx.database),
      ]);
      const token = String(input.confirm_token || '');
      if (!token) {
        return confirmationRequired(
          issueConfirmation(ctx, 'merge_modules', input),
          `把「${sourceBrief?.name ?? sourceId}」（含子模块）下的用例并入「${targetBrief?.name ?? targetId}」，随后删除源模块子树`,
          {
            project_id: projectId,
            source: { id: sourceId, name: sourceBrief?.name ?? null },
            target: { id: targetId, name: targetBrief?.name ?? null },
          },
        );
      }
      consumeConfirmation(ctx, token, 'merge_modules', input);
      const result = await callApiService(() => mergeProjectModules(actorOf(ctx) as any, { project_id: projectId, source_id: sourceId, target_id: targetId }));
      ctx.audit('mcp_module_merge', `模块合并：移动 ${result.moved_cases} 条用例，删除 ${result.removed_modules.length} 个模块`);
      return { content: [{ type: 'text', text: toolJson({ ...result, project_id: projectId }) }] };
    },
  },
  {
    name: 'merge_defect',
    description: '把重复缺陷合并进主缺陷：源缺陷关联并入主缺陷，源缺陷流转为「已解决-重复缺陷」。破坏性操作：需 confirm_token 二次确认。',
    annotations: DESTRUCTIVE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        defect_id: { type: 'number', description: '要被合并的重复缺陷 ID' },
        target_defect_id: { type: 'number', description: '主缺陷 ID（保留的那个）' },
        note: { type: 'string', description: '合并说明，可省略' },
        confirm_token: { type: 'string', description: '二次确认令牌：首次调用不带，确认后带上次返回的令牌' },
      },
      required: ['defect_id', 'target_defect_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      assertActiveRole(ctx, '合并缺陷');
      const sourceId = Number(input.defect_id);
      const targetId = Number(input.target_defect_id);
      if (!Number.isInteger(sourceId) || !Number.isInteger(targetId) || sourceId === targetId) {
        throw new McpToolError('请提供不同的重复缺陷与主缺陷 ID');
      }
      const projectId = await findDefectProjectId(sourceId, ctx.database);
      if (!projectId) throw new McpToolError('缺陷不存在');
      await guardProjectAccess(ctx, Number(projectId), 'bug.resolve');
      const [source, target] = await Promise.all([
        findDefectById(sourceId, ctx.database),
        findDefectById(targetId, ctx.database),
      ]);
      if (!source) throw new McpToolError('缺陷不存在');
      if (!target) throw new McpToolError('主缺陷不存在');
      if (Number(source.project_id) !== Number(target.project_id)) throw new McpToolError('主缺陷必须与重复缺陷属于同一项目');
      const token = String(input.confirm_token || '');
      if (!token) {
        return confirmationRequired(
          issueConfirmation(ctx, 'merge_defect', input),
          `把缺陷 ${source.defect_no || sourceId} 合并进 ${target.defect_no || targetId}：关联数据并入主缺陷，源缺陷流转为已解决-重复缺陷`,
          {
            defect: { id: sourceId, defect_no: source.defect_no ?? null, title: source.title ?? null },
            target: { id: targetId, defect_no: target.defect_no ?? null, title: target.title ?? null },
            project_id: Number(projectId),
          },
        );
      }
      consumeConfirmation(ctx, token, 'merge_defect', input);
      const result = await callApiService(() => mergeDefects(actorOf(ctx) as any, sourceId, {
        target_id: targetId,
        note: input.note === undefined ? undefined : String(input.note),
      }));
      ctx.audit('mcp_defect_merge', `缺陷 #${sourceId} 合并至 #${targetId}`);
      return { content: [{ type: 'text', text: toolJson({ merged_defect_id: sourceId, target_defect_id: targetId, source_status: 'resolved', location: '缺陷管理', detail: result }) }] };
    },
  },
  {
    name: 'remove_project_member',
    description: '把用户移出项目（移除其全部项目角色）。破坏性操作：需 confirm_token 二次确认；不能移除当前登录用户自己。',
    annotations: DESTRUCTIVE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'number', description: '项目 ID' },
        user_id: { type: 'number', description: '要移出的用户 ID' },
        confirm_token: { type: 'string', description: '二次确认令牌：首次调用不带，确认后带上次返回的令牌' },
      },
      required: ['project_id', 'user_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      assertActiveRole(ctx, '移除项目成员');
      const projectId = Number(input.project_id);
      const userId = Number(input.user_id);
      if (!Number.isInteger(userId) || userId <= 0) throw new McpToolError('缺少有效的用户 ID');
      if (userId === ctx.userId) throw new McpToolError('不能移除当前登录用户自己');
      await guardProjectAccess(ctx, projectId, 'project.member.manage');
      const token = String(input.confirm_token || '');
      if (!token) {
        return confirmationRequired(
          issueConfirmation(ctx, 'remove_project_member', input),
          `把用户 ${userId} 移出项目 ${projectId}，并移除其在该项目的全部角色`,
          { project_id: projectId, user_id: userId },
        );
      }
      consumeConfirmation(ctx, token, 'remove_project_member', input);
      const result = await callApiService(() => removeProjectMember(actorOf(ctx) as any, projectId, userId));
      ctx.audit('mcp_member_remove', `移出项目 ${projectId} 成员 ${userId}`);
      return { content: [{ type: 'text', text: toolJson({ ...result, project_id: projectId, user_id: userId }) }] };
    },
  },
];

for (const tool of destructiveTools) registerMcpTool(tool);

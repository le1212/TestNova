/**
 * MCP 工具 · 管理员只读域：系统角色/权限、账号、审计日志、文件备份清单。
 *
 * 与 REST /api/settings 的 admin 路由同口径：仅管理员可见，全部只读，不返回任何密钥/口令。
 * 备份「创建/恢复/删除」与账号/角色写入暂不暴露：生产已切 MySQL，SQLite 文件备份不适用；
 * 账号与权限写入属于安全面变更，需要比二次确认更强的人工审批通道，留待审批中心落地。
 */
import { registerMcpTool, READ_ONLY_ANNOTATIONS, type McpToolContext, type McpToolDefinition } from '../registry.js';
import type { JsonObject } from '../../ai/types.js';
import { assertAdminRole, normalizePaging, toolJson } from '../shared.js';
import { getBackupList, listAuditLogs, listRoles, listUsers } from '../../modules/settings/index.js';

const adminTools: McpToolDefinition[] = [
  {
    name: 'list_system_roles',
    description: '列出系统角色与权限码（只读，仅管理员）：内置角色、自定义角色、授予人数与可用权限清单。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: { type: 'object', properties: {} },
    call: async (_input: JsonObject, ctx: McpToolContext) => {
      await assertAdminRole(ctx, '查看系统角色');
      return { content: [{ type: 'text', text: toolJson(await listRoles(ctx.database)) }] };
    },
  },
  {
    name: 'list_users',
    description: '列出系统账号（只读，仅管理员）：用户名、显示名、角色、状态、最后登录与所属项目数。不含口令哈希。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: { type: 'object', properties: {} },
    call: async (_input: JsonObject, ctx: McpToolContext) => {
      await assertAdminRole(ctx, '查看系统账号');
      return { content: [{ type: 'text', text: toolJson({ users: await listUsers(ctx.database) }) }] };
    },
  },
  {
    name: 'list_audit_logs',
    description: '查询审计日志（只读，仅管理员）：可按动作/操作人过滤，分页返回。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', description: '动作关键词（精确匹配，如 case_delete / backup_create）' },
        user: { type: 'string', description: '操作人显示名（精确匹配）' },
        page: { type: 'number', description: '页码，默认 1' },
        page_size: { type: 'number', description: '每页条数，默认 50，最大 200' },
      },
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      await assertAdminRole(ctx, '查看审计日志');
      const { page } = normalizePaging(input, 200);
      const rawPageSize = Number(input.page_size);
      const pageSize = Number.isFinite(rawPageSize) && rawPageSize >= 1 ? Math.min(Math.trunc(rawPageSize), 200) : 50;
      const result = await listAuditLogs({
        action: input.action ? String(input.action) : undefined,
        user: input.user ? String(input.user) : undefined,
        page,
        pageSize,
      }, ctx.database);
      return { content: [{ type: 'text', text: toolJson({ total: result.total, page, page_size: pageSize, rows: result.rows }) }] };
    },
  },
  {
    name: 'list_backups',
    description: '列出文件级备份（只读，仅管理员）：名称、大小、时间。MySQL 驱动下文件级备份不适用，通常为空。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: { type: 'object', properties: {} },
    call: async (_input: JsonObject, ctx: McpToolContext) => {
      await assertAdminRole(ctx, '查看备份清单');
      return { content: [{ type: 'text', text: toolJson(getBackupList()) }] };
    },
  },
];

for (const tool of adminTools) registerMcpTool(tool);

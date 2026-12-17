/** MCP 接口用例/接口定义写入工具（复用 apiCaseWrite 服务层）。 */
import { asyncDb } from '../../db.js';
import {
  ApiWriteError,
  createApiCase,
  createApiDefinition,
  findApiCaseById,
  findApiDefinitionById,
  spawnApiCaseFromDefinition,
  syncApiCaseFromDefinition,
  updateApiCase,
  updateApiDefinition,
} from '../../modules/apitest/index.js';
import { canAccessProjectAsync } from '../../rbac.js';
import type { JsonObject } from '../../ai/types.js';
import { McpToolError } from '../errors.js';
import { WRITE_ANNOTATIONS, type McpToolContext, type McpToolDefinition } from '../registry.js';
import { assertActiveRole, guardProjectAccess, guardResourceProject, toolJson } from '../shared.js';
import { auditWrite } from './auditWrite.js';

/** 接口写入服务层的错误桥接：ApiWriteError 的文案对用户可读，其余异常原样抛出。 */
async function runApiWrite<T>(run: () => Promise<T> | T): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ApiWriteError) throw new McpToolError(error.message);
    throw error;
  }
}

/** 接口资源级写守卫（用例/定义共用）：查归属行 → 存在性与无权同形 → 角色门禁 → case.write 权限码。 */
async function guardApiWriteResource(
  ctx: McpToolContext,
  table: 'api_cases' | 'api_definitions',
  id: number,
  label: string,
): Promise<{ project_id: number; name: string }> {
  const database = ctx.database;
  const row = table === 'api_cases' ? await findApiCaseById(id, database) : await findApiDefinitionById(id, database);
  const projectId = row ? Number(row.project_id) : 0;
  if (!row || !(await canAccessProjectAsync(ctx.userId, projectId, ctx.database))) throw new McpToolError(`${label}不存在`);
  assertActiveRole(ctx, '接口用例写入');
  await guardResourceProject(ctx, projectId, 'case.write', label);
  return { project_id: projectId, name: String(row.name ?? '') };
}

export const apiWriteTools: McpToolDefinition[] = [
  /* ---------- 接口用例 / 接口定义写入（复用 apiCaseWrite 服务层） ---------- */

  {
    name: 'create_api_case',
    description: '创建接口用例：名称、请求地址必填；可选请求方法、请求头 JSON 数组、请求体、类型、断言、脚本、所属文件夹、关联接口定义 ID（挂接后自动进定义同步链）。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'number', description: '项目 ID' },
        name: { type: 'string', description: '用例名称' },
        method: { type: 'string', description: '请求方法：GET/POST/PUT/DELETE/PATCH 等，默认 GET' },
        url: { type: 'string', description: '请求地址（含查询参数）' },
        headers: { type: 'array', description: '请求头数组 [{key, value, enabled}]', items: { type: 'object' } },
        body: { type: 'string', description: '请求体内容' },
        body_type: { type: 'string', description: '请求体类型：none/json/text/xml/html/form/multipart' },
        assertions: { type: 'array', description: '断言数组（最多 20 条）', items: { type: 'object' } },
        scripts: { type: 'string', description: '前置/后置脚本' },
        description: { type: 'string', description: '描述' },
        folder: { type: 'string', description: '所属文件夹路径，如「用户端/登录」' },
        definition_id: { type: 'number', description: '关联接口定义 ID（可选，挂接后进同步链）' },
      },
      required: ['project_id', 'name', 'url'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const projectId = Number(input.project_id);
      assertActiveRole(ctx, '接口用例写入');
      await guardProjectAccess(ctx, projectId, 'case.write');
      const created = await runApiWrite(() => createApiCase(projectId, input, ctx.userName || 'MCP', asyncDb));
      await auditWrite(ctx, 'mcp_api_case_create', `case:${created.id}`, String(input.name || ''));
      return { content: [{ type: 'text', text: toolJson({ case: created }) }] };
    },
  },
  {
    name: 'update_api_case',
    description: '更新接口用例：手动编辑即以用例为准（有定义挂接时自动重算同步指纹）。用例 ID 必填，其余字段按需传入（缺省保留原值）。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        case_id: { type: 'number', description: '接口用例 ID' },
        name: { type: 'string', description: '用例名称' },
        method: { type: 'string', description: '请求方法' },
        url: { type: 'string', description: '请求地址' },
        headers: { type: 'array', description: '请求头数组', items: { type: 'object' } },
        body: { type: 'string', description: '请求体' },
        body_type: { type: 'string', description: '请求体类型' },
        assertions: { type: 'array', description: '断言数组', items: { type: 'object' } },
        scripts: { type: 'string', description: '脚本' },
        description: { type: 'string', description: '描述' },
        folder: { type: 'string', description: '文件夹路径' },
      },
      required: ['case_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const caseId = Number(input.case_id);
      const existing = await guardApiWriteResource(ctx, 'api_cases', caseId, '接口用例');
      // partial 语义：只传要改的字段；null 视为未传（清空字段请传空串）
      const patch: Record<string, unknown> = {};
      for (const key of ['name', 'method', 'url', 'headers', 'body', 'body_type', 'assertions', 'scripts', 'description', 'folder']) {
        if (input[key] !== undefined && input[key] !== null) patch[key] = input[key];
      }
      const updated = await runApiWrite(() => updateApiCase(caseId, patch, ctx.userName || 'MCP', { partial: true, database: asyncDb }));
      await auditWrite(ctx, 'mcp_api_case_update', `case:${caseId}`, String(input.name || existing.name || ''));
      return { content: [{ type: 'text', text: toolJson({ case: updated }) }] };
    },
  },
  {
    name: 'create_api_definition',
    description: '创建接口定义（API 契约）：名称、路径必填；method+path 项目内唯一。定义是接口用例的模板源头，可派生多条用例并进同步链。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'number', description: '项目 ID' },
        name: { type: 'string', description: '接口名称' },
        method: { type: 'string', description: '请求方法，默认 GET' },
        path: { type: 'string', description: '接口路径，如 /api/orders/{id}' },
        folder: { type: 'string', description: '所属文件夹路径' },
        headers: { type: 'array', description: '请求头数组', items: { type: 'object' } },
        body: { type: 'string', description: '请求体样例' },
        body_type: { type: 'string', description: '请求体类型' },
        response_definition: { type: 'string', description: '响应契约（预期响应结构样例）' },
        description: { type: 'string', description: '接口说明' },
      },
      required: ['project_id', 'name', 'path'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const projectId = Number(input.project_id);
      assertActiveRole(ctx, '接口定义写入');
      await guardProjectAccess(ctx, projectId, 'case.write');
      const definition = await runApiWrite(() => createApiDefinition(projectId, input, ctx.userName || 'MCP', asyncDb));
      await auditWrite(ctx, 'mcp_api_definition_create', `api_definition:${definition.id}`, `${String(input.method || 'GET')} ${String(input.path)}`);
      return { content: [{ type: 'text', text: toolJson({ definition }) }] };
    },
  },
  {
    name: 'update_api_definition',
    description: '更新接口定义：method+path 查重（排除自身）、content_hash 自动重算（触发下游用例 stale 判定）。定义 ID 必填。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        definition_id: { type: 'number', description: '接口定义 ID' },
        name: { type: 'string', description: '接口名称' },
        method: { type: 'string', description: '请求方法' },
        path: { type: 'string', description: '接口路径' },
        folder: { type: 'string', description: '文件夹路径' },
        headers: { type: 'array', description: '请求头数组', items: { type: 'object' } },
        body: { type: 'string', description: '请求体样例' },
        body_type: { type: 'string', description: '请求体类型' },
        response_definition: { type: 'string', description: '响应契约' },
        description: { type: 'string', description: '接口说明' },
      },
      required: ['definition_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const definitionId = Number(input.definition_id);
      const existing = await guardApiWriteResource(ctx, 'api_definitions', definitionId, '接口定义');
      // 字段白名单：只挑登记在 schema 里的键，未登记键不进服务层
      const patch: Record<string, unknown> = {};
      for (const key of ['name', 'method', 'path', 'folder', 'headers', 'body', 'body_type', 'response_definition', 'description']) {
        if (input[key] !== undefined && input[key] !== null) patch[key] = input[key];
      }
      const definition = await runApiWrite(() => updateApiDefinition(definitionId, Number(existing.project_id), patch, ctx.userName || 'MCP', asyncDb));
      await auditWrite(ctx, 'mcp_api_definition_update', `api_definition:${definitionId}`, String(input.name || existing.name || ''));
      return { content: [{ type: 'text', text: toolJson({ definition }) }] };
    },
  },
  {
    name: 'spawn_api_case',
    description: '从接口定义派生接口用例：拷贝请求要素到新用例，自动回填 definition_id/definition_hash 进同步链。同名用例自动加序号。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        definition_id: { type: 'number', description: '接口定义 ID' },
        name: { type: 'string', description: '用例名称（缺省用定义名）' },
      },
      required: ['definition_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const definitionId = Number(input.definition_id);
      const existing = await guardApiWriteResource(ctx, 'api_definitions', definitionId, '接口定义');
      const created = await runApiWrite(() => spawnApiCaseFromDefinition(
        definitionId, Number(existing.project_id), input.name ? String(input.name) : undefined, ctx.userName || 'MCP', asyncDb,
      ));
      await auditWrite(ctx, 'mcp_api_case_spawn', `case:${created.id}`, `从定义 #${definitionId} 派生 ${String(created.name)}`);
      return { content: [{ type: 'text', text: toolJson({ case: created }) }] };
    },
  },
  {
    name: 'sync_api_case',
    description: '同步接口定义变更到已挂接用例：覆盖 method/headers/body_type/body（契约要素），保留 url/name/assertions（实例化资产）。definition_hash 刷新为定义当前指纹。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        definition_id: { type: 'number', description: '接口定义 ID' },
        case_id: { type: 'number', description: '要同步的接口用例 ID（须已挂接该定义）' },
      },
      required: ['definition_id', 'case_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const definitionId = Number(input.definition_id);
      const caseId = Number(input.case_id);
      const definition = await guardApiWriteResource(ctx, 'api_definitions', definitionId, '接口定义');
      const updated = await runApiWrite(() => syncApiCaseFromDefinition(
        definitionId, Number(definition.project_id), caseId, ctx.userName || 'MCP', asyncDb,
      ));
      await auditWrite(ctx, 'mcp_api_case_sync', `case:${caseId}`, `同步定义 #${definitionId} → 用例 #${caseId}`);
      return { content: [{ type: 'text', text: toolJson({ case: updated }) }] };
    },
  },
];

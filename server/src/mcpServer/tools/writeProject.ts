/**
 * MCP 工具 · 需求 / 模块 / 版本写入域：补齐「从零建项目资产」的最后一段。
 *
 * 全部复用共享服务（requirementWrite / moduleWrite / versionWrite），与 REST 路由同一套校验、
 * 依赖副作用（索引刷新、分析失效、轮次同步）与权限口径；写前守卫在工具层显式执行。
 */
import { registerMcpTool, WRITE_ANNOTATIONS, type McpToolContext, type McpToolDefinition } from '../registry.js';
import type { JsonObject } from '../../ai/types.js';
import { guardProjectAccess, actorOf, toolJson } from '../shared.js';
import { McpToolError } from '../errors.js';
import {
  createRequirementDocument,
  updateRequirementDocument,
  createRequirementPoint,
  updateRequirementPoint,
  RequirementWriteError,
} from '../../modules/requirements/index.js';
import { createModule, updateModule, ModuleWriteError } from '../../services/moduleWrite.js';
import { createVersion, updateVersionFields, changeVersionCases, VersionWriteError } from '../../services/versionWrite.js';
import { findModuleProjectId, findRequirementPointProjectId } from '../../repositories/mcpTools.js';
import { findRequirementProjectId } from '../../modules/requirements/public.js';
import { findVersionProjectId } from '../../modules/versions/index.js';

const projectWriteTools: McpToolDefinition[] = [
  {
    name: 'create_requirement',
    description: '新建需求文档：可同时粘贴原文（自动整理章节标题，上限 50 万字符），创建后可用 create_requirement_point 补需求点。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'number', description: '项目 ID' },
        name: { type: 'string', description: '需求名称' },
        version: { type: 'string', description: '需求版本号（可选）' },
        description: { type: 'string', description: '需求描述（可选）' },
        endpoint_id: { type: 'number', description: '文档绑定的端 ID（可选）' },
        raw_content: { type: 'string', description: '需求原文（可选，超 50 万字符拒绝）' },
      },
      required: ['project_id', 'name'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const projectId = Number(input.project_id);
      await guardProjectAccess(ctx, projectId, 'story.write');
      try {
        const result = await createRequirementDocument(ctx.database, { ...input, project_id: projectId }, actorOf(ctx));
        ctx.audit('mcp_requirement_create', `新建需求文档 #${result.id}「${String(input.name)}」`);
        return { content: [{ type: 'text', text: toolJson(result) }] };
      } catch (error) {
        if (error instanceof RequirementWriteError) throw new McpToolError(error.message);
        throw error;
      }
    },
  },
  {
    name: 'update_requirement',
    description: '更新需求文档（显式字段合并）：名称/版本/描述/原文/绑定端；绑定端变更受原型冲突保护，冲突时需 force_endpoint=true 显式覆盖。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        requirement_id: { type: 'number', description: '需求文档 ID' },
        name: { type: 'string', description: '需求名称' },
        version: { type: 'string', description: '需求版本号' },
        description: { type: 'string', description: '需求描述' },
        endpoint_id: { type: 'number', description: '文档绑定的端 ID（传 0 表示清空）' },
        raw_content: { type: 'string', description: '需求原文（仅在显式传入字符串时更新）' },
        force_endpoint: { type: 'boolean', description: '原型端冲突时是否强制覆盖（默认 false）' },
      },
      required: ['requirement_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const requirementId = Number(input.requirement_id);
      const row = await findRequirementProjectId(requirementId, ctx.database);
      if (!row) throw new McpToolError('需求文档不存在');
      await guardProjectAccess(ctx, Number(row.project_id), 'story.write');
      try {
        const result = await updateRequirementDocument(ctx.database, requirementId, input, actorOf(ctx));
        ctx.audit('mcp_requirement_update', `更新需求文档 #${requirementId}`);
        return { content: [{ type: 'text', text: toolJson(result) }] };
      } catch (error) {
        if (error instanceof RequirementWriteError) throw new McpToolError(error.message);
        throw error;
      }
    },
  },
  {
    name: 'create_requirement_point',
    description: '新建需求点（需求库拆点）：标题必填，优先级/分类/端/业务域可选；分类里的端名会自动拆分为端归属。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        requirement_id: { type: 'number', description: '需求文档 ID' },
        title: { type: 'string', description: '需求点标题' },
        description: { type: 'string', description: '需求点说明' },
        priority: { type: 'string', enum: ['P0', 'P1', 'P2', 'P3'], description: '优先级' },
        category: { type: 'string', description: '分类（可含端名，服务端会拆分端归属）' },
        code: { type: 'string', description: '需求点编码（可选）' },
        endpoint_id: { type: 'number', description: '端 ID（可选）' },
        business_domain_id: { type: 'number', description: '业务域 ID（可选）' },
        status: { type: 'string', enum: ['open', 'clarifying', 'confirmed'], description: '状态' },
      },
      required: ['requirement_id', 'title'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const requirementId = Number(input.requirement_id);
      const row = await findRequirementProjectId(requirementId, ctx.database);
      if (!row) throw new McpToolError('需求文档不存在');
      await guardProjectAccess(ctx, Number(row.project_id), 'story.write');
      try {
        const result = await createRequirementPoint(ctx.database, requirementId, input, actorOf(ctx));
        ctx.audit('mcp_requirement_point_create', `新建需求点 #${result.id}「${String(input.title)}」`);
        return { content: [{ type: 'text', text: toolJson(result) }] };
      } catch (error) {
        if (error instanceof RequirementWriteError) throw new McpToolError(error.message);
        throw error;
      }
    },
  },
  {
    name: 'update_requirement_point',
    description: '更新需求点（显式字段合并）：只改传入字段，未传的保留原值（含编码/状态/端归属）。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        requirement_point_id: { type: 'number', description: '需求点 ID' },
        title: { type: 'string', description: '标题' },
        description: { type: 'string', description: '说明' },
        priority: { type: 'string', enum: ['P0', 'P1', 'P2', 'P3'], description: '优先级' },
        category: { type: 'string', description: '分类' },
        code: { type: 'string', description: '编码' },
        endpoint_id: { type: 'number', description: '端 ID（传 0 清空）' },
        business_domain_id: { type: 'number', description: '业务域 ID（传 0 清空）' },
        status: { type: 'string', enum: ['open', 'clarifying', 'confirmed'], description: '状态' },
      },
      required: ['requirement_point_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const pointId = Number(input.requirement_point_id);
      const projectId = await findRequirementPointProjectId(pointId, ctx.database);
      if (!projectId) throw new McpToolError('需求点不存在');
      await guardProjectAccess(ctx, projectId, 'story.write');
      try {
        await updateRequirementPoint(ctx.database, pointId, input, actorOf(ctx));
        ctx.audit('mcp_requirement_point_update', `更新需求点 #${pointId}`);
        return { content: [{ type: 'text', text: toolJson({ ok: true }) }] };
      } catch (error) {
        if (error instanceof RequirementWriteError) throw new McpToolError(error.message);
        throw error;
      }
    },
  },
  {
    name: 'create_module',
    description: '新建用例模块（可指定父模块形成层级）；编码由名称生成，同级自动追加排序。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'number', description: '项目 ID' },
        name: { type: 'string', description: '模块名称' },
        code: { type: 'string', description: '模块编码（可选，默认按名称生成）' },
        parent_id: { type: 'number', description: '父模块 ID（可选）' },
      },
      required: ['project_id', 'name'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const projectId = Number(input.project_id);
      await guardProjectAccess(ctx, projectId, 'project.write');
      try {
        const result = await createModule(ctx.database, projectId, input);
        ctx.audit('mcp_module_create', `新建模块 #${result.id}「${String(input.name)}」`);
        return { content: [{ type: 'text', text: toolJson(result) }] };
      } catch (error) {
        if (error instanceof ModuleWriteError) throw new McpToolError(error.message);
        throw error;
      }
    },
  },
  {
    name: 'update_module',
    description: '重命名模块（编码随名称重算，显式 code 优先）。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        module_id: { type: 'number', description: '模块 ID' },
        name: { type: 'string', description: '新模块名称' },
        code: { type: 'string', description: '模块编码（可选）' },
      },
      required: ['module_id', 'name'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const moduleId = Number(input.module_id);
      const projectId = await findModuleProjectId(moduleId, ctx.database);
      if (!projectId) throw new McpToolError('模块不存在');
      await guardProjectAccess(ctx, projectId, 'project.write');
      try {
        const result = await updateModule(ctx.database, moduleId, input);
        ctx.audit('mcp_module_update', `重命名模块 #${moduleId} 为「${String(input.name)}」`);
        return { content: [{ type: 'text', text: toolJson(result) }] };
      } catch (error) {
        if (error instanceof ModuleWriteError) throw new McpToolError(error.message);
        throw error;
      }
    },
  },
  {
    name: 'create_version',
    description: '新建版本（创建者自动加入版本成员）；计划时间格式 YYYY-MM-DD。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'number', description: '项目 ID' },
        name: { type: 'string', description: '版本名称' },
        code: { type: 'string', description: '版本编码（可选）' },
        owner: { type: 'string', description: '负责人（可选，默认当前用户）' },
        description: { type: 'string', description: '版本说明' },
        plan_start: { type: 'string', description: '计划开始（YYYY-MM-DD）' },
        plan_end: { type: 'string', description: '计划结束（YYYY-MM-DD）' },
      },
      required: ['project_id', 'name'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const projectId = Number(input.project_id);
      await guardProjectAccess(ctx, projectId, 'release.write');
      try {
        const result = await createVersion(ctx.database, { ...input, project_id: projectId }, actorOf(ctx));
        ctx.audit('mcp_version_create', `新建版本 #${result.id}「${String(input.name)}」`);
        return { content: [{ type: 'text', text: toolJson(result) }] };
      } catch (error) {
        if (error instanceof VersionWriteError) throw new McpToolError(error.message);
        throw error;
      }
    },
  },
  {
    name: 'update_version',
    description: '更新版本字段或生命周期：可改名称/编码/负责人/描述/计划时间，或把状态置为 active/released（发布标记）；仅创建者或管理员可改。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        version_id: { type: 'number', description: '版本 ID' },
        name: { type: 'string', description: '版本名称' },
        code: { type: 'string', description: '版本编码' },
        owner: { type: 'string', description: '负责人' },
        description: { type: 'string', description: '版本说明' },
        plan_start: { type: 'string', description: '计划开始（YYYY-MM-DD，传空清空）' },
        plan_end: { type: 'string', description: '计划结束（YYYY-MM-DD，传空清空）' },
        status: { type: 'string', enum: ['active', 'released'], description: '生命周期状态' },
      },
      required: ['version_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const versionId = Number(input.version_id);
      const row = await findVersionProjectId(versionId, ctx.database);
      if (!row) throw new McpToolError('版本不存在');
      await guardProjectAccess(ctx, Number(row.project_id), 'release.write');
      try {
        const result = await updateVersionFields(ctx.database, versionId, input, actorOf(ctx));
        ctx.audit('mcp_version_update', `更新版本 #${versionId}`);
        return { content: [{ type: 'text', text: toolJson(result) }] };
      } catch (error) {
        if (error instanceof VersionWriteError) throw new McpToolError(error.message);
        throw error;
      }
    },
  },
  {
    name: 'change_version_cases',
    description: '调整版本用例集：mode=add 支持 case_ids 或 filters（按筛选圈定），mode=remove 按 case_ids 移出；变更后自动同步进行中的轮次范围。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        version_id: { type: 'number', description: '版本 ID' },
        mode: { type: 'string', enum: ['add', 'remove'], description: 'add 加入 / remove 移出' },
        case_ids: { type: 'array', items: { type: 'integer' }, description: '用例 ID 列表（add/remove 均可）' },
        filters: { type: 'object', description: '筛选条件（仅 add）：keyword/module_ids/endpoint_ids/priorities/types/tags/statuses/authors' },
      },
      required: ['version_id', 'mode'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const versionId = Number(input.version_id);
      const row = await findVersionProjectId(versionId, ctx.database);
      if (!row) throw new McpToolError('版本不存在');
      await guardProjectAccess(ctx, Number(row.project_id), 'release.write');
      try {
        const result = await changeVersionCases(ctx.database, versionId, input, actorOf(ctx));
        ctx.audit('mcp_version_cases_change', `调整版本 #${versionId} 用例集：新增 ${result.added} / 移出 ${result.removed}`);
        return { content: [{ type: 'text', text: toolJson({ added: result.added, removed: result.removed, total: result.total, sync: result.sync }) }] };
      } catch (error) {
        if (error instanceof VersionWriteError) throw new McpToolError(error.message);
        throw error;
      }
    },
  },
];

for (const tool of projectWriteTools) registerMcpTool(tool);

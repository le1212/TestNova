/**
 * MCP 只读工具 · 项目 / 需求 / 测试点 / 用例。
 *
 * 全部只读；每个工具先做项目/资源级权限校验再查询。
 * 输出经过 toolJson 截断，列表一律分页，防止撑爆调用方上下文。
 */
// 数据库连接来自 ctx.database（注入模式，对齐 capability runner），不持有全局单例
import { isSystemAdminAsync } from '../../rbac.js';
import { listModuleTree } from '../../services/moduleWrite.js';
import { listCaseEndpoints, queryCases, type CaseFilter } from '../../modules/cases/index.js';
import { listProjectsForMcp, searchProjectsForMcp } from '../../modules/projects/index.js';
import {
  findRequirementBriefForMcp,
  getCaseDetailForMcp,
  getProjectContext,
  listCaseHistoryForMcp,
  listRequirementPageForMcp,
  listRequirementPointsForMcp,
} from '../../repositories/mcpTools.js';
import { registerMcpTool, READ_ONLY_ANNOTATIONS, type McpToolContext, type McpToolDefinition } from '../registry.js';
import type { JsonObject } from '../../ai/types.js';
import { guardProjectAccess, guardResourceProject, normalizePaging, parseIdList, toolJson } from '../shared.js';

function parseJsonSafe(value: unknown, fallback: unknown): unknown {
  try {
    return value ? JSON.parse(String(value)) : fallback;
  } catch {
    return fallback;
  }
}

function modulePath(row: { module1_name?: string | null; module2_name?: string | null; module3_name?: string | null }): string {
  return [row.module3_name, row.module2_name, row.module1_name].filter(Boolean).join(' / ') || '未分类';
}

const projectTools: McpToolDefinition[] = [
  {
    name: 'list_projects',
    description: '列出当前用户可见的测试项目（含用例数、版本数、本人项目角色）。返回全部可见项目，无需分页。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: { type: 'object', properties: {} },
    call: async (_input: JsonObject, ctx: McpToolContext) => {
      // 与 REST 项目列表同口径：系统管理员直通，否则按成员关系过滤
      const rows = await listProjectsForMcp(ctx.userId, await isSystemAdminAsync(ctx.userId, ctx.database), ctx.database);
      return { content: [{ type: 'text', text: toolJson({ total: rows.length, projects: rows }) }] };
    },
  },
  {
    name: 'get_project_context',
    description: '获取项目上下文：基础信息、模块树、被测端、业务域清单。写用例/缺陷前应先调用此工具了解项目结构。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: { project_id: { type: 'number', description: '项目 ID' } },
      required: ['project_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const projectId = Number(input.project_id);
      await guardProjectAccess(ctx, projectId, 'project.read');
      const context = await getProjectContext(projectId, ctx.database);
      if (!context.project) {
        return { content: [{ type: 'text', text: '项目不存在' }], isError: true };
      }
      return {
        content: [{
          type: 'text',
          text: toolJson({ project: context.project, modules: context.modules, endpoints: context.endpoints, domains: context.domains }),
        }],
      };
    },
  },
  {
    name: 'resolve_project',
    description: '按名称或编码模糊定位项目，返回 project_id。MCP 调用没有「当前项目」会话，切换项目 = 后续所有工具调用改带新拿到的 project_id。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: { keyword: { type: 'string', description: '项目名称或编码的关键词' } },
      required: ['keyword'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const keyword = `%${String(input.keyword || '').trim()}%`;
      const rows = await searchProjectsForMcp(keyword, ctx.userId, await isSystemAdminAsync(ctx.userId, ctx.database), ctx.database);
      return { content: [{ type: 'text', text: toolJson({ total: rows.length, projects: rows }) }] };
    },
  },
  {
    name: 'list_modules',
    description: '读取项目模块树：每节点含模块编码、父模块、直接用例数与子节点，用于规划用例归属或核对模块结构。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: { project_id: { type: 'number', description: '项目 ID' } },
      required: ['project_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const projectId = Number(input.project_id);
      await guardProjectAccess(ctx, projectId, 'project.read');
      return { content: [{ type: 'text', text: toolJson(await listModuleTree(ctx.database, projectId)) }] };
    },
  },
  {
    name: 'list_requirements',
    description: '列出项目的需求文档（含每份文档的需求点数量）。按更新时间倒序，支持分页。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'number', description: '项目 ID' },
        page: { type: 'number', description: '页码，默认 1' },
        page_size: { type: 'number', description: '每页条数，默认 20，最大 50' },
      },
      required: ['project_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const projectId = Number(input.project_id);
      await guardProjectAccess(ctx, projectId, 'story.read');
      const { page, pageSize } = normalizePaging(input);
      const result = await listRequirementPageForMcp(projectId, pageSize, (page - 1) * pageSize, ctx.database);
      return { content: [{ type: 'text', text: toolJson({ total: result.total, page, page_size: pageSize, requirements: result.rows }) }] };
    },
  },
  {
    name: 'get_requirement',
    description: '获取需求文档详情：基础信息 + 全部需求点（标题/优先级/状态/覆盖情况）。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: { requirement_id: { type: 'number', description: '需求文档 ID' } },
      required: ['requirement_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const requirementId = Number(input.requirement_id);
      const doc = await findRequirementBriefForMcp(requirementId, ctx.database);
      if (!doc) {
        return { content: [{ type: 'text', text: '需求文档不存在' }], isError: true };
      }
      await guardResourceProject(ctx, Number(doc.project_id), 'story.read', '需求文档');
      const points = await listRequirementPointsForMcp(requirementId, ctx.database);
      return { content: [{ type: 'text', text: toolJson({ ...doc, points }) }] };
    },
  },
  {
    name: 'search_cases',
    description: '按条件搜索用例：关键词（标题/前置/步骤/预期/需求点标题）、模块、优先级、类型、状态、执行结果、需求关联等。支持分页，返回用例摘要（不含完整步骤）。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'number', description: '项目 ID' },
        keyword: { type: 'string', description: '关键词模糊匹配' },
        module_ids: { type: 'string', description: '模块 ID，逗号分隔（含子模块）' },
        priorities: { type: 'string', description: '优先级，逗号分隔，如 P0,P1' },
        statuses: { type: 'string', description: '状态，逗号分隔：draft/reviewed/active/retired' },
        types: { type: 'string', description: '类型，逗号分隔：功能/接口/性能/兼容/安全' },
        endpoint_ids: { type: 'string', description: '涉及端 ID，逗号分隔' },
        exec_status: { type: 'string', description: '执行结果筛选（需配合 round_id）：passed/failed/blocked/skipped/unexecuted' },
        round_id: { type: 'number', description: '轮次 ID（exec_status 需要它限定轮次范围）' },
        has_requirement: { type: 'string', enum: ['yes', 'no'], description: '是否已关联需求点' },
        has_scenario: { type: 'string', enum: ['yes', 'no'], description: '是否为 E2E 场景用例' },
        page: { type: 'number', description: '页码，默认 1' },
        page_size: { type: 'number', description: '每页条数，默认 20，最大 50' },
      },
      required: ['project_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const projectId = Number(input.project_id);
      await guardProjectAccess(ctx, projectId, 'case.read');
      const { page, pageSize } = normalizePaging(input);
      const filter: CaseFilter = {
        keyword: input.keyword ? String(input.keyword) : undefined,
        module_ids: parseIdList(input.module_ids, 'module_ids'),
        endpoint_ids: parseIdList(input.endpoint_ids, 'endpoint_ids'),
        priorities: input.priorities ? String(input.priorities).split(',').map((s) => s.trim()).filter(Boolean) : undefined,
        statuses: input.statuses ? String(input.statuses).split(',').map((s) => s.trim()).filter(Boolean) : undefined,
        types: input.types ? String(input.types).split(',').map((s) => s.trim()).filter(Boolean) : undefined,
        exec_status: input.exec_status ? String(input.exec_status) : undefined,
        round_id: input.round_id ? Number(input.round_id) : undefined,
        has_requirement: input.has_requirement === 'yes' || input.has_requirement === 'no' ? (input.has_requirement as 'yes' | 'no') : undefined,
        has_scenario: input.has_scenario === 'yes' || input.has_scenario === 'no' ? (input.has_scenario as 'yes' | 'no') : undefined,
        page,
        page_size: pageSize,
      };
      const result = await queryCases(filter, projectId, ctx.database);
      // 输出瘦身：列表只回摘要字段，steps/tags 等大字段留给 get_case 详情
      const rows = result.rows.map((row: any) => ({
        id: row.id,
        external_id: row.external_id,
        title: row.title,
        priority: row.priority,
        type: row.type,
        status: row.status,
        module: modulePath(row),
        requirement_point_title: row.requirement_point_title,
        requirement_name: row.requirement_name,
        scenario_name: row.scenario_name,
        endpoints: (row.endpoints || []).map((e: any) => e.name),
      }));
      return { content: [{ type: 'text', text: toolJson({ total: result.total, page: result.page, page_size: result.page_size, cases: rows }) }] };
    },
  },
  {
    name: 'get_case',
    description: '获取用例完整详情：前置条件、测试步骤、预期结果、涉及端、关联需求点、最近执行历史（最多 20 条）。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: { case_id: { type: 'number', description: '用例 ID' } },
      required: ['case_id'],
    },
    call: async (input: JsonObject, ctx: McpToolContext) => {
      const caseId = Number(input.case_id);
      const row = await getCaseDetailForMcp(caseId, ctx.database);
      if (!row) {
        return { content: [{ type: 'text', text: '用例不存在或已删除' }], isError: true };
      }
      await guardResourceProject(ctx, Number(row.project_id), 'case.read', '用例');
      const endpoints = await listCaseEndpoints(caseId, ctx.database);
      const history = await listCaseHistoryForMcp(caseId, ctx.database);
      const custom = parseJsonSafe(row.custom, {}) as Record<string, unknown>;
      return {
        content: [{
          type: 'text',
          text: toolJson({
            id: row.id,
            external_id: row.external_id,
            title: row.title,
            priority: row.priority,
            type: row.type,
            status: row.status,
            module: modulePath(row),
            precondition: row.precondition,
            steps: parseJsonSafe(row.steps, []),
            expected: row.expected,
            test_data: custom?.test_data ?? null,
            remark: custom?.remark ?? null,
            author: row.author,
            requirement: row.requirement_point_title ? { point_id: row.requirement_point_id, title: row.requirement_point_title, requirement_name: row.requirement_name } : null,
            scenario: row.scenario_name,
            endpoints,
            recent_executions: history,
          }),
        }],
      };
    },
  },
];

for (const tool of projectTools) registerMcpTool(tool);

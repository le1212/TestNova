/**
 * MCP 工具 · AI 能力层：驱动既有 AI 能力目录（同步 run/read + 后台任务 create/read/cancel/latest）。
 *
 * 全部执行走统一 capability runner（入参校验、项目解析、成员与资源级权限、超时、错误映射、审计
 * 由 runner 负责），MCP 层只做协议适配——不复制模型调用，不绕过权限链。
 * 角色门禁与 REST 统一入口同口径：admin/member 可执行（只读访客角色会被 runCapability 的
 * 资源级校验拒绝，这里再用角色码前置拒绝，与 REST requireRole(ACTIVE_ROLES) 一致）。
 */
import { createJob, latestJob, listCapabilities, readCapability, readJob, cancelJob, consumeJob, runCapability, CapabilityError } from '../../ai/capabilities/index.js';
import type { CapabilityContext } from '../../ai/capabilities/index.js';
import { registerMcpTool, READ_ONLY_ANNOTATIONS, WRITE_ANNOTATIONS, type McpToolContext, type McpToolDefinition } from '../registry.js';
import type { JsonObject } from '../../ai/types.js';
import { guardProjectAccess, toolJson, assertActiveRole } from '../shared.js';

import { McpToolError } from '../errors.js';
import { listExistingRequirementIds } from '../../repositories/mcpTools.js';
import { buildCapabilityContext } from '../../modules/ai/index.js';

/** McpToolContext → CapabilityContext：注入真实数据库与审计，走 runner 的完整权限链。 */
function capabilityCtx(ctx: McpToolContext, payload: JsonObject): CapabilityContext {
  return buildCapabilityContext(
    { id: ctx.userId, display_name: ctx.userName, role: ctx.userRole },
    payload,
    { audit: (action, detail, projectId) => ctx.audit(action, `${detail}（项目 ${projectId}）`) },
  );
}

function mapCapabilityError(error: unknown): never {
  if (error instanceof CapabilityError) {
    throw new McpToolError(error.message);
  }
  throw error instanceof Error ? error : new Error('AI 能力执行失败');
}

/** 入参型工具（run/read/create）共用的前置：角色门禁 + 解析能力入参。 */
function resolveCapabilityInput(ctx: McpToolContext, input: JsonObject): { capabilityId: string; payload: JsonObject } {
  assertActiveRole(ctx, 'AI 能力执行');
  const raw = input.input;
  const payload = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as JsonObject;
  if (payload.project_id === undefined) {
    throw new McpToolError('input 缺少 project_id');
  }
  return { capabilityId: String(input.capability || ''), payload };
}

function findCapabilityOrThrow(capabilityId: string) {
  const definition = listCapabilities().find((item) => item.id === capabilityId);
  if (!definition) {
    throw new McpToolError(`AI 能力不存在：${capabilityId}`);
  }
  return definition;
}

/** 任务型工具（get/cancel）共用的前置：角色门禁 + 任务 ID 校验。 */
function resolveTaskRef(ctx: McpToolContext, input: JsonObject): { capabilityId: string; taskId: number } {
  assertActiveRole(ctx, 'AI 能力执行');
  const taskId = Number(input.task_id);
  if (!Number.isInteger(taskId) || taskId <= 0) {
    throw new McpToolError('缺少有效的任务 ID');
  }
  return { capabilityId: String(input.capability || ''), taskId };
}

const capabilityTools: McpToolDefinition[] = [
  {
    name: 'run_ai_capability',
    description: '执行一个同步 AI 能力（分钟级返回）。能力清单先用 list_ai_capabilities 查询；长任务请改用 create_ai_job。入参 schema 见能力目录。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        capability: { type: 'string', description: '能力 ID，如 case_insight / defect_summary' },
        input: { type: 'object', description: '能力入参（必须含 project_id 及能力 schema 要求的字段）' },
      },
      required: ['capability', 'input'],
    },
    call: async (input, ctx) => {
      const { capabilityId, payload } = resolveCapabilityInput(ctx, input);
      const definition = findCapabilityOrThrow(capabilityId);
      if (definition.mode === 'job') {
        throw new McpToolError(`能力 ${capabilityId} 是后台任务型，请使用 create_ai_job`);
      }
      // 运行前先走项目守卫（runner 内部还会做一次成员校验，这里保证错误语义与其它工具一致）
      await guardProjectAccess(ctx, Number(payload.project_id), 'story.read');
      try {
        const result = await runCapability(capabilityId, payload, capabilityCtx(ctx, payload));
        return { content: [{ type: 'text', text: toolJson(result.data) }] };
      } catch (error) {
        mapCapabilityError(error);
      }
    },
  },
  {
    name: 'read_ai_capability',
    description: '读取同步 AI 能力的已有结果（缓存/最近一次），不触发模型调用、不计费。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        capability: { type: 'string', description: '能力 ID' },
        input: { type: 'object', description: '能力入参（必须含 project_id）' },
      },
      required: ['capability', 'input'],
    },
    call: async (input, ctx) => {
      const { capabilityId, payload } = resolveCapabilityInput(ctx, input);
      const definition = findCapabilityOrThrow(capabilityId);
      if (!definition.supportsRead) {
        throw new McpToolError(`能力 ${capabilityId} 不支持读取已有结果`);
      }
      await guardProjectAccess(ctx, Number(payload.project_id), 'story.read');
      try {
        const result = await readCapability(capabilityId, payload, capabilityCtx(ctx, payload));
        return { content: [{ type: 'text', text: toolJson({ cached: result.cached ?? false, data: result.data }) }] };
      } catch (error) {
        mapCapabilityError(error);
      }
    },
  },
  {
    name: 'create_ai_job',
    description: '创建一个后台 AI 任务（用例生成、测试点提取、场景提取等长任务），立即返回 task_id。用 get_ai_job 轮询进度，cancel_ai_job 可取消。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        capability: { type: 'string', description: '后台任务型能力 ID' },
        input: { type: 'object', description: '能力入参（必须含 project_id 及能力 schema 要求的字段）' },
      },
      required: ['capability', 'input'],
    },
    call: async (input, ctx) => {
      const { capabilityId, payload } = resolveCapabilityInput(ctx, input);
      const definition = findCapabilityOrThrow(capabilityId);
      if (definition.mode !== 'job') {
        throw new McpToolError(`能力 ${capabilityId} 是同步型，请使用 run_ai_capability`);
      }
      await guardProjectAccess(ctx, Number(payload.project_id), 'story.read');
      try {
        const result = await createJob(capabilityId, payload, capabilityCtx(ctx, payload));
        return { content: [{ type: 'text', text: toolJson(result.data) }] };
      } catch (error) {
        mapCapabilityError(error);
      }
    },
  },
  {
    name: 'get_ai_job',
    description: '读取后台 AI 任务的进度与结果（按 task_id）。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        capability: { type: 'string', description: '创建任务时的能力 ID' },
        task_id: { type: 'number', description: '任务 ID' },
      },
      required: ['capability', 'task_id'],
    },
    call: async (input, ctx) => {
      const { capabilityId, taskId } = resolveTaskRef(ctx, input);
      try {
        const result = await readJob(capabilityId, { task_id: taskId }, capabilityCtx(ctx, { task_id: taskId }));
        return { content: [{ type: 'text', text: toolJson(result.data) }] };
      } catch (error) {
        mapCapabilityError(error);
      }
    },
  },
  {
    name: 'cancel_ai_job',
    description: '取消一个仍在排队/执行中的后台 AI 任务。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        capability: { type: 'string', description: '创建任务时的能力 ID' },
        task_id: { type: 'number', description: '任务 ID' },
      },
      required: ['capability', 'task_id'],
    },
    call: async (input, ctx) => {
      const { capabilityId, taskId } = resolveTaskRef(ctx, input);
      try {
        const result = await cancelJob(capabilityId, { task_id: taskId }, capabilityCtx(ctx, { task_id: taskId }));
        return { content: [{ type: 'text', text: toolJson(result.data) }] };
      } catch (error) {
        mapCapabilityError(error);
      }
    },
  },
  {
    name: 'get_latest_ai_job',
    description: '按业务键读取某能力最近一次后台任务（用例生成按 project_id，测试点提取按 requirement_id），适合恢复现场。',
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        capability: { type: 'string', description: '后台任务型能力 ID' },
        project_id: { type: 'number', description: '按项目查（用例生成）' },
        requirement_id: { type: 'number', description: '按需求文档查（测试点/场景提取）' },
      },
      required: ['capability'],
    },
    call: async (input, ctx) => {
      assertActiveRole(ctx, 'AI 能力执行');
      const capabilityId = String(input.capability || '');
      const payload: JsonObject = {};
      if (input.project_id != null) payload.project_id = Number(input.project_id);
      if (input.requirement_id != null) payload.requirement_id = Number(input.requirement_id);
      try {
        const result = await latestJob(capabilityId, payload, capabilityCtx(ctx, payload));
        return { content: [{ type: 'text', text: toolJson(result.data) }] };
      } catch (error) {
        mapCapabilityError(error);
      }
    },
  },
  {
    name: 'extract_test_points_batch',
    description: '批量提取测试点：为多份需求文档各创建一个后台提取任务（单次 1-20 份）。用 get_ai_job 逐个轮询，完成后用 save_test_points（append 模式）落库。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'number', description: '项目 ID' },
        requirement_ids: { type: 'array', items: { type: 'integer' }, description: '需求文档 ID 列表（1-20 份）' },
      },
      required: ['project_id', 'requirement_ids'],
    },
    call: async (input, ctx) => {
      assertActiveRole(ctx, 'AI 能力执行');
      const projectId = Number(input.project_id);
      await guardProjectAccess(ctx, projectId, 'story.read');
      const rawIds = Array.isArray(input.requirement_ids) ? input.requirement_ids : [];
      const ids = [...new Set(rawIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))];
      if (!ids.length) {
        throw new McpToolError('requirement_ids 必须包含至少一份需求文档 ID');
      }
      if (ids.length > 20) {
        throw new McpToolError('单次最多批量提取 20 份需求文档，请分批提交');
      }
      const validIds = new Set(await listExistingRequirementIds(projectId, ids, ctx.database));
      const missing = ids.filter((id) => !validIds.has(id));
      if (missing.length) {
        throw new McpToolError(`需求文档不存在或不属于该项目：${missing.map((id) => `#${id}`).join('、')}`);
      }
      const created: Array<{ requirement_id: number; task_id: number }> = [];
      const failed: Array<{ requirement_id: number; error: string }> = [];
      for (const requirementId of ids) {
        const payload: JsonObject = { requirement_id: requirementId, project_id: projectId };
        try {
          const result = await createJob('test-point-extraction', payload, capabilityCtx(ctx, payload));
          const taskId = Number((result.data as { task_id?: unknown } | null)?.task_id);
          if (!taskId) throw new Error('未返回任务 ID');
          created.push({ requirement_id: requirementId, task_id: taskId });
        } catch (error) {
          failed.push({ requirement_id: requirementId, error: error instanceof CapabilityError ? error.message : '创建提取任务失败' });
        }
      }
      ctx.audit('mcp_extract_points_batch', `批量提取测试点：${created.length} 个任务成功${failed.length ? `，${failed.length} 个失败` : ''}`);
      return { content: [{ type: 'text', text: toolJson({ total: ids.length, created, failed }) }] };
    },
  },
  {
    name: 'consume_ai_job',
    description: '标记后台 AI 任务结果已处理（通知消红、避免重复消费）：仅任务创建者或管理员可操作。',
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: 'object',
      properties: {
        capability: { type: 'string', description: '后台任务型能力 ID' },
        task_id: { type: 'number', description: '任务 ID' },
      },
      required: ['capability', 'task_id'],
    },
    call: async (input, ctx) => {
      const { capabilityId, taskId } = resolveTaskRef(ctx, input);
      const payload: JsonObject = { task_id: taskId };
      try {
        const result = await consumeJob(capabilityId, payload, capabilityCtx(ctx, payload));
        return { content: [{ type: 'text', text: toolJson(result.data) }] };
      } catch (error) {
        mapCapabilityError(error);
      }
    },
  },
];

for (const tool of capabilityTools) registerMcpTool(tool);

/**
 * AI 能力（后台任务）：从需求文档与需求点提取业务场景。
 * 长文档分块调用模型耗时数分钟，必须脱离 HTTP 请求生命周期：创建后立即返回任务 ID，结果留在任务行上供轮询/恢复/消费。
 */
import {
  cancelExtractionTask,
  consumeExtractionTask,
  createScenarioExtractionTask,
  getLatestScenarioExtractionTask,
  findExtractionTaskById,
  getScenarioExtractionTask,
  scenarioExtractionTaskView,
} from '../../modules/tasks/index.js';
import { findRequirementRowAsync } from '../../modules/requirements/public.js';
import { normalizeClientRequestId } from './requestId.js';
import { CapabilityError } from './runner.js';
import { cancelCapabilityJob } from './taskActions.js';
import type { AiCapabilityDefinition, CapabilityResult, ResolvedCapabilityContext } from './types.js';

async function taskRow(taskId: number) {
  const row = await getScenarioExtractionTask(taskId);
  if (!row) throw new CapabilityError(404, 'task_not_found', '场景提取任务不存在');
  return row;
}

/** 任务视图包含需求点归属与场景草案，仅创建者或管理员可读（与取消/消费同口径） */
function assertCanManage(row: any, ctx: ResolvedCapabilityContext): void {
  if (row.created_by_user_id !== ctx.userKey && ctx.userRole !== 'admin') {
    throw new CapabilityError(403, 'permission_denied', '仅任务创建者或管理员可以操作');
  }
}

async function createScenarioExtractionJob(ctx: ResolvedCapabilityContext): Promise<CapabilityResult> {
  const requirementId = Number(ctx.payload.requirement_id);
  if (!Number.isInteger(requirementId) || requirementId <= 0) {
    throw new CapabilityError(400, 'requirement_required', '缺少有效的需求文档 ID');
  }
  const doc = await findRequirementRowAsync(requirementId, ctx.database);
  if (!doc) throw new CapabilityError(404, 'requirement_not_found', '需求文档不存在');
  if (Number(doc.project_id) !== ctx.projectId) {
    throw new CapabilityError(400, 'requirement_project_mismatch', '需求文档不属于当前项目');
  }
  const rawPointIds = ctx.payload.point_ids;
  if (rawPointIds != null && !Array.isArray(rawPointIds)) {
    throw new CapabilityError(400, 'invalid_input', 'point_ids 必须是需求点 ID 数组');
  }
  const pointIds = Array.isArray(rawPointIds)
    ? (rawPointIds as unknown[]).map(Number).filter((id) => Number.isInteger(id) && id > 0)
    : [];
  if (Array.isArray(rawPointIds) && rawPointIds.length && !pointIds.length) {
    throw new CapabilityError(400, 'invalid_input', 'point_ids 中没有有效的需求点 ID');
  }
  const requestId = normalizeClientRequestId(ctx.payload.client_request_id);
  if (ctx.payload.client_request_id && !requestId) {
    throw new CapabilityError(400, 'invalid_request_id', '请求标识格式不正确，请刷新后重试');
  }
  const row = await createScenarioExtractionTask(ctx.projectId, requirementId, ctx.userKey ?? null, pointIds, requestId);
  return { data: { task_id: row.id } };
}

async function readScenarioExtractionJob(ctx: ResolvedCapabilityContext): Promise<CapabilityResult> {
  const row = await taskRow(Number(ctx.payload.task_id));
  assertCanManage(row, ctx);
  return { data: scenarioExtractionTaskView(row) };
}

async function latestScenarioExtractionJob(ctx: ResolvedCapabilityContext): Promise<CapabilityResult> {
  const row = await getLatestScenarioExtractionTask(
    ctx.projectId,
    ctx.userKey ?? null,
    Number(ctx.payload.requirement_id) || 0
  );
  return { data: { task: row ? scenarioExtractionTaskView(row) : null } };
}

async function cancelScenarioExtractionJob(ctx: ResolvedCapabilityContext): Promise<CapabilityResult> {
  return cancelCapabilityJob(ctx, taskRow, assertCanManage, cancelExtractionTask);
}

async function consumeScenarioExtractionJob(ctx: ResolvedCapabilityContext): Promise<CapabilityResult> {
  const row = await taskRow(Number(ctx.payload.task_id));
  assertCanManage(row, ctx);
  await consumeExtractionTask(row.id);
  return { data: { ok: true } };
}

export const scenarioExtractionCapability: AiCapabilityDefinition = {
  id: 'scenario-extraction',
  label: '需求业务场景 AI 提取',
  description: '从需求文档与需求点提取主流程/备选/异常业务场景，后台执行，支持进度轮询、取消与结果消费。',
  inputSchema: {
    type: 'object',
    properties: {
      project_id: { type: 'integer', description: '项目 ID（可选，默认取需求文档所属项目）' },
      requirement_id: { type: 'integer', description: '需求文档 ID' },
      point_ids: { type: 'array', items: { type: 'integer' }, description: '指定需求点 ID；不传表示整篇文档' },
      task_id: { type: 'integer', description: '任务 ID（读取/取消/消费）' },
      client_request_id: { type: 'string', description: '客户端幂等键' },
    },
  },
  resolveProjectId: async (input, database) => {
    if (input.task_id != null) {
      const row = await findExtractionTaskById(Number(input.task_id), database);
      if (!row || row.kind !== 'scenario_extraction') {
        throw new CapabilityError(404, 'task_not_found', '场景提取任务不存在');
      }
      return Number(row.project_id) || null;
    }
    const requirementId = Number(input.requirement_id);
    if (Number.isInteger(requirementId) && requirementId > 0) {
      const row = await findRequirementRowAsync(requirementId, database);
      if (!row) throw new CapabilityError(404, 'requirement_not_found', '需求文档不存在');
      return Number(row.project_id) || null;
    }
    return Number(input.project_id);
  },
  job: {
    create: createScenarioExtractionJob,
    read: readScenarioExtractionJob,
    cancel: cancelScenarioExtractionJob,
    consume: consumeScenarioExtractionJob,
    latest: latestScenarioExtractionJob,
  },
  timeoutMs: 60_000,
  auditAction: 'ai_extract_scenarios',
};

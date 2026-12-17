/** AI 能力（后台任务）：按需求点范围提取测试点。 */
import {
  cancelExtractionTask,
  canManageExtractionTask,
  consumeExtractionTask,
  createExtractionTask,
  extractionTaskView,
  findExtractionTaskById,
  getExtractionTask,
  getLatestExtractionTask,
} from '../../modules/tasks/index.js';
import { resolveExtractionScope, toScopedPoints } from '../../modules/requirements/index.js';
import { findRequirementRowAsync } from '../../modules/requirements/public.js';
import { CapabilityError } from './runner.js';
import { cancelCapabilityJob } from './taskActions.js';
import type { AiCapabilityDefinition, CapabilityResult, ResolvedCapabilityContext } from './types.js';

async function taskRow(taskId: number) {
  const row = await getExtractionTask(taskId);
  // 共享任务表同时服务用例生成；提取链路的读写不能串到生成任务
  if (!row || row.kind === 'case_generation') throw new CapabilityError(404, 'task_not_found', '提取任务不存在');
  return row;
}

function assertCanManage(row: any, ctx: ResolvedCapabilityContext): void {
  if (!canManageExtractionTask(row, ctx.userKey ?? null, ctx.userRole === 'admin')) {
    throw new CapabilityError(403, 'permission_denied', '仅任务创建者或管理员可以操作');
  }
}

async function createExtractionJob(ctx: ResolvedCapabilityContext): Promise<CapabilityResult> {
  const requirementId = Number(ctx.payload.requirement_id);
  const resolved = await resolveExtractionScope(requirementId, ctx.payload.point_ids, ctx.database);
  if (resolved.error || !resolved.scope || !resolved.projectId) {
    throw new CapabilityError(resolved.status || 400, 'invalid_scope', resolved.error || '提取范围无效');
  }
  // project_id 是可选的交叉校验：需求文档归属由 resolveProjectId 解析，显式传入时只用于发现调用方传错项目
  if (ctx.payload.project_id != null && Number(ctx.payload.project_id) !== resolved.projectId) {
    throw new CapabilityError(400, 'project_mismatch', '项目与需求文档不匹配');
  }
  const row = await createExtractionTask(resolved.projectId, requirementId, ctx.userKey ?? null, toScopedPoints(resolved.scope));
  return { data: { task_id: row.id, scope_point_count: resolved.scope.length } };
}

async function readExtractionJob(ctx: ResolvedCapabilityContext): Promise<CapabilityResult> {
  return { data: extractionTaskView(await taskRow(Number(ctx.payload.task_id))) };
}

async function cancelExtractionJob(ctx: ResolvedCapabilityContext): Promise<CapabilityResult> {
  return cancelCapabilityJob(ctx, taskRow, assertCanManage, cancelExtractionTask);
}

async function consumeExtractionJob(ctx: ResolvedCapabilityContext): Promise<CapabilityResult> {
  const row = await taskRow(Number(ctx.payload.task_id));
  assertCanManage(row, ctx);
  await consumeExtractionTask(row.id);
  return { data: { ok: true } };
}

async function latestExtractionJob(ctx: ResolvedCapabilityContext): Promise<CapabilityResult> {
  const row = await getLatestExtractionTask(Number(ctx.payload.requirement_id), ctx.userKey ?? null);
  return { data: { task: row ? extractionTaskView(row) : null } };
}

export const testPointExtractionCapability: AiCapabilityDefinition = {
  id: 'test-point-extraction',
  label: '需求点 AI 提取测试点',
  description: '按需求点范围后台提取测试点，支持进度轮询、取消与结果消费。',
  inputSchema: {
    type: 'object',
    properties: {
      requirement_id: { type: 'integer', description: '需求文档 ID' },
      project_id: { type: 'integer', description: '项目 ID（可选，用于校验与需求文档一致）' },
      point_ids: { type: 'array', items: { type: 'integer' }, description: '指定需求点 ID（缺省为增量提取）' },
    },
    required: ['requirement_id'],
  },
  resolveProjectId: async (input, database) => {
    if (input.task_id != null) {
      const row = await findExtractionTaskById(Number(input.task_id), database);
      if (!row || row.kind === 'case_generation') throw new CapabilityError(404, 'task_not_found', '提取任务不存在');
      return Number(row.project_id) || null;
    }
    const row = await findRequirementRowAsync(Number(input.requirement_id), database);
    if (!row) throw new CapabilityError(404, 'requirement_not_found', '需求文档不存在');
    return Number(row.project_id) || null;
  },
  job: {
    create: createExtractionJob,
    read: readExtractionJob,
    cancel: cancelExtractionJob,
    consume: consumeExtractionJob,
    latest: latestExtractionJob,
  },
  timeoutMs: 30_000,
  auditAction: 'ai_extract_req_points',
};

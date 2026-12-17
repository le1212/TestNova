/** AI 能力（后台任务）：按测试点后台生成用例，支持查重预检、进度轮询、取消与结果消费。 */
import { MAX_GENERATION_POINTS } from '../caseBatchPlan.js';
import { AiError } from '../client.js';
import { findExistingCasesForPoints } from '../../modules/cases/public.js';
import {
  cancelExtractionTask,
  consumeExtractionTask,
  createCaseGenerationTask,
  getCaseGenerationTask,
  findExtractionTaskById,
  getLatestCaseGenerationTask,
  type CaseGenerationOrigin,
  type CaseGenerationScope,
} from '../../modules/tasks/index.js';
import { resolveGenerationTargets } from '../../modules/ai/index.js';
import { caseGenerationTaskView } from '../../services/caseGenerationView.js';
import { normalizeClientRequestId } from './requestId.js';
import { asyncDb } from '../../db.js';
import { CapabilityError } from './runner.js';
import { cancelCapabilityJob } from './taskActions.js';
import type { AiCapabilityDefinition, CapabilityResult, ResolvedCapabilityContext } from './types.js';

const MAX_GENERATION_PAYLOAD_CHARS = 500_000;
const MAX_GENERATION_CONTEXT_CHARS = 50_000;

function parseLatestOrigin(raw: unknown): CaseGenerationOrigin | undefined {
  return raw === 'requirements_batch' || raw === 'point_workbench' || raw === 'ai_panel' ? raw : undefined;
}

async function taskRow(taskId: number) {
  const row = await getCaseGenerationTask(taskId);
  if (!row) throw new CapabilityError(404, 'task_not_found', '用例生成任务不存在');
  return row;
}

function assertCanManage(row: any, ctx: ResolvedCapabilityContext): void {
  if (row.created_by_user_id !== ctx.userKey && ctx.userRole !== 'admin') {
    throw new CapabilityError(403, 'permission_denied', '仅任务创建者或管理员可以操作');
  }
}

function view(row: any, payload: Record<string, unknown>) {
  return caseGenerationTaskView(row, payload.include_points === true, payload.include_coverage === true);
}

async function createGenerationJob(ctx: ResolvedCapabilityContext): Promise<CapabilityResult> {
  const points = ctx.payload.points;
  if (!Array.isArray(points) || !points.length) {
    throw new CapabilityError(400, 'points_required', '请先提取或填写测试点');
  }
  const targets = await resolveGenerationTargets(ctx.projectId, points, ctx.payload.requirement_id, asyncDb);
  if (targets.error || !targets.points) {
    throw new CapabilityError(400, 'invalid_points', targets.error || '测试点无效');
  }
  const normalized = targets.points;
  if (normalized.length > MAX_GENERATION_POINTS) {
    throw new CapabilityError(400, 'too_many_points', `单次最多为 ${MAX_GENERATION_POINTS} 个测试点生成用例，请分批提交`);
  }
  if (JSON.stringify(normalized).length > MAX_GENERATION_PAYLOAD_CHARS) {
    throw new CapabilityError(400, 'payload_too_large', '测试点内容过长，请精简描述后重试');
  }
  const contextText = ctx.payload.context ? String(ctx.payload.context) : '';
  if (contextText.length > MAX_GENERATION_CONTEXT_CHARS) {
    throw new CapabilityError(400, 'context_too_large', '业务场景上下文过长，请精简后重试');
  }
  const requestId = normalizeClientRequestId(ctx.payload.client_request_id);
  if (ctx.payload.client_request_id && !requestId) {
    throw new CapabilityError(400, 'invalid_request_id', '请求标识格式不正确，请刷新后重试');
  }

  // 默认先预检：目标需求点已有落链用例时不调 AI，用户确认「仍要生成」后带 force 重发
  if (ctx.payload.force !== true) {
    const existing = await findExistingCasesForPoints(ctx.projectId, targets.pointIds || []);
    if (existing.length) {
      return {
        data: {
          precheck: {
            points: existing,
            total_cases: existing.reduce((sum, item) => sum + item.cases.length, 0),
          },
        },
      };
    }
  }

  const origin: CaseGenerationOrigin =
    ctx.payload.origin === 'point_workbench'
      ? 'point_workbench'
      : ctx.payload.origin === 'requirements_batch'
        ? 'requirements_batch'
        : 'ai_panel';
  const options: CaseGenerationScope['options'] = {
    count: Number(ctx.payload.count) || undefined,
    style: ctx.payload.style === '简短' ? '简短' : ctx.payload.style === '详细' ? '详细' : undefined,
    pointIds: targets.pointIds,
    context: contextText || undefined,
    // 模板 id 随 scope 冻结；createCaseGenerationTask 内解析为具体模板内容
    template_id: typeof ctx.payload.template_id === 'string' ? ctx.payload.template_id : undefined,
  } as CaseGenerationScope['options'];
  try {
    const row = await createCaseGenerationTask(ctx.projectId, ctx.userKey ?? null, {
      origin,
      requirement_id: targets.requirementId || null,
      requirement_ids: targets.requirementIds,
      pointRequirementIds: targets.pointRequirementIds,
      points: normalized,
      options,
    }, requestId);
    return { data: { task_id: row.id, point_count: normalized.length } };
  } catch (error) {
    if (error instanceof AiError) throw new CapabilityError(409, 'task_conflict', error.message);
    throw error;
  }
}

async function readGenerationJob(ctx: ResolvedCapabilityContext): Promise<CapabilityResult> {
  // 任务视图包含测试点快照与生成结果，仅创建者或管理员可读（与取消/消费同口径）
  const row = await taskRow(Number(ctx.payload.task_id));
  assertCanManage(row, ctx);
  return { data: view(row, ctx.payload) };
}

async function latestGenerationJob(ctx: ResolvedCapabilityContext): Promise<CapabilityResult> {
  const row = await getLatestCaseGenerationTask(
    ctx.projectId,
    ctx.userKey ?? null,
    Number(ctx.payload.requirement_id) || 0,
    parseLatestOrigin(ctx.payload.origin),
  );
  return { data: { task: row ? view(row, ctx.payload) : null } };
}

async function cancelGenerationJob(ctx: ResolvedCapabilityContext): Promise<CapabilityResult> {
  return cancelCapabilityJob(ctx, taskRow, assertCanManage, cancelExtractionTask);
}

async function consumeGenerationJob(ctx: ResolvedCapabilityContext): Promise<CapabilityResult> {
  const row = await taskRow(Number(ctx.payload.task_id));
  assertCanManage(row, ctx);
  await consumeExtractionTask(row.id);
  return { data: { ok: true } };
}

export const caseGenerationCapability: AiCapabilityDefinition = {
  id: 'case-generation',
  label: '测试点 AI 生成用例',
  description: '按测试点后台生成用例，支持查重预检、进度轮询、取消与结果消费。',
  inputSchema: {
    type: 'object',
    properties: {
      project_id: { type: 'integer', description: '项目 ID' },
      points: { type: 'array', items: { type: 'object' }, description: '测试点列表' },
      count: { type: 'integer', description: '目标用例数量' },
      style: { type: 'string', enum: ['简短', '详细'], description: '生成风格' },
      force: { type: 'boolean', description: '跳过已有用例预检' },
      requirement_id: { type: 'integer', description: '需求文档 ID' },
      origin: { type: 'string', enum: ['ai_panel', 'point_workbench', 'requirements_batch'], description: '调用来源' },
      context: { type: 'string', description: '业务场景上下文' },
      client_request_id: { type: 'string', description: '客户端幂等键' },
      template_id: { type: 'string', description: '用例生成模板 id（缺省用系统激活模板）' },
      include_points: { type: 'boolean', description: '结果包含测试点快照' },
      include_coverage: { type: 'boolean', description: '结果包含覆盖信息' },
    },
    required: ['project_id'],
  },
  resolveProjectId: async (input, database) => {
    if (input.task_id != null) {
      const row = await findExtractionTaskById(Number(input.task_id), database);
      if (!row || row.kind !== 'case_generation') throw new CapabilityError(404, 'task_not_found', '用例生成任务不存在');
      return Number(row.project_id) || null;
    }
    return Number(input.project_id);
  },
  job: {
    create: createGenerationJob,
    read: readGenerationJob,
    cancel: cancelGenerationJob,
    consume: consumeGenerationJob,
    latest: latestGenerationJob,
  },
  timeoutMs: 60_000,
  auditAction: 'ai_generate_cases',
};

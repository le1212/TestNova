/**
 * 统一能力执行器：所有 AI 能力（新入口与旧路由适配层）都从这里执行。
 * 负责：入参校验 → 项目解析与成员校验 → 资源级权限 → 超时 → 错误映射 → 审计。
 */
import { canAccessProjectAsync } from '../../rbac.js';
import { findProjectById } from '../../modules/projects/index.js';
import { ToolInputError, validateInput } from '../tools.js';
import { getCapability } from './registry.js';
import type { AiCapabilityDefinition, CapabilityContext, CapabilityResult, ResolvedCapabilityContext } from './types.js';
import type { JsonObject } from '../types.js';

const DEFAULT_TIMEOUT_MS = 120_000;
const READ_TIMEOUT_MS = 15_000;

export class CapabilityError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'CapabilityError';
  }
}

function normalizeInput(payload: unknown): JsonObject {
  return payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as JsonObject : {};
}

async function resolveProjectId(definition: AiCapabilityDefinition, input: JsonObject, ctx: CapabilityContext): Promise<number> {
  const resolved = definition.resolveProjectId
    ? await definition.resolveProjectId(input, ctx.database)
    : Number(input.project_id);
  const projectId = resolved == null ? null : Number(resolved);
  if (projectId == null || !Number.isInteger(projectId) || projectId <= 0) {
    throw new CapabilityError(400, 'project_required', '缺少有效的项目 ID');
  }
  const exists = await findProjectById(projectId, ctx.database);
  // 非成员与资源不存在同形返回，避免通过能力接口探测项目存在性；内部调用跳过成员校验
  if (!exists || (!ctx.internal && !(await canAccessProjectAsync(ctx.userKey, projectId, ctx.database)))) {
    throw new CapabilityError(404, 'project_not_found', '项目不存在或无权访问');
  }
  return projectId;
}

function validatePayload(definition: AiCapabilityDefinition, input: JsonObject): void {
  try {
    validateInput(definition.inputSchema, input);
  } catch (error) {
    if (error instanceof ToolInputError) {
      throw new CapabilityError(400, 'invalid_input', error.message);
    }
    throw error;
  }
}

function withTimeout(signal: AbortSignal | undefined, timeoutMs: number) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  return {
    signal: combined,
    timedOut: () => controller.signal.aborted,
    cleanup: () => clearTimeout(timer),
  };
}

function mapFailure(
  id: string,
  error: unknown,
  timeout: ReturnType<typeof withTimeout>,
  ctx: CapabilityContext,
): CapabilityError {
  if (error instanceof CapabilityError) return error;
  if (timeout.timedOut()) return new CapabilityError(504, 'capability_timeout', 'AI 能力执行超时，请稍后重试');
  if (ctx.signal?.aborted) return new CapabilityError(408, 'request_aborted', '请求已取消');
  // AiError（client.ts）固定带 retryable 字段；用结构化判断避免为错误映射引入数据库依赖
  if (error instanceof Error && 'retryable' in error) {
    return new CapabilityError(502, 'ai_error', error.message);
  }
  console.error(`[ai-capability] ${id} failed`, error);
  return new CapabilityError(500, 'capability_failed', 'AI 能力执行失败');
}

async function prepare(
  id: string,
  payload: unknown,
  ctx: CapabilityContext,
): Promise<{ definition: AiCapabilityDefinition; input: JsonObject; projectId: number }> {
  const definition = getCapability(id);
  if (!definition) throw new CapabilityError(404, 'capability_not_found', `AI 能力不存在：${id}`);
  const input = normalizeInput(payload);
  validatePayload(definition, input);
  return { definition, input, projectId: await resolveProjectId(definition, input, ctx) };
}

/** 执行一次能力（可能命中能力内部缓存）。 */
export async function runCapability(id: string, payload: unknown, ctx: CapabilityContext): Promise<CapabilityResult> {
  const { definition, input, projectId } = await prepare(id, payload, ctx);
  if (!definition.run) throw new CapabilityError(405, 'capability_is_job', `该能力是后台任务型，请使用任务接口：${id}`);
  const timeout = withTimeout(ctx.signal, definition.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const resolved: ResolvedCapabilityContext = { ...ctx, projectId, payload: input, signal: timeout.signal };
  const startedAt = Date.now();
  try {
    if (!ctx.internal) await definition.authorize?.(resolved);
    const result = await definition.run(resolved);
    ctx.audit?.(
      definition.auditAction || 'ai_capability_run',
      `${id} ${result.cached ? '复用结果' : '生成结果'} ${Date.now() - startedAt}ms`,
      projectId,
    );
    return result;
  } catch (error) {
    throw mapFailure(id, error, timeout, ctx);
  } finally {
    timeout.cleanup();
  }
}

/** 读取能力的已有结果（缓存 / 最近一次），不触发模型调用。 */
export async function readCapability(id: string, payload: unknown, ctx: CapabilityContext): Promise<CapabilityResult> {
  const { definition, input, projectId } = await prepare(id, payload, ctx);
  if (!definition.read) throw new CapabilityError(405, 'read_not_supported', `该能力不支持读取已有结果：${id}`);
  const timeout = withTimeout(ctx.signal, READ_TIMEOUT_MS);
  const resolved: ResolvedCapabilityContext = { ...ctx, projectId, payload: input, signal: timeout.signal };
  try {
    if (!ctx.internal) await definition.authorize?.(resolved);
    return await definition.read(resolved);
  } catch (error) {
    throw mapFailure(id, error, timeout, ctx);
  } finally {
    timeout.cleanup();
  }
}

/* ---------- 后台任务型能力 ---------- */

const JOB_CREATE_TIMEOUT_MS = 30_000;
const JOB_READ_TIMEOUT_MS = 15_000;
export type JobOperation = 'create' | 'read' | 'cancel' | 'consume' | 'latest';

async function prepareJob(
  id: string,
  payload: unknown,
  ctx: CapabilityContext,
  operation: JobOperation,
): Promise<{ definition: AiCapabilityDefinition; input: JsonObject; projectId: number }> {
  const definition = getCapability(id);
  if (!definition) throw new CapabilityError(404, 'capability_not_found', `AI 能力不存在：${id}`);
  if (!definition.job) throw new CapabilityError(405, 'not_job_capability', `该能力不是后台任务型：${id}`);
  const input = normalizeInput(payload);
  if (operation === 'read' || operation === 'cancel' || operation === 'consume') {
    const taskId = Number(input.task_id);
    if (!Number.isInteger(taskId) || taskId <= 0) {
      throw new CapabilityError(400, 'invalid_input', '缺少有效的任务 ID');
    }
  } else {
    validatePayload(definition, input);
  }
  return { definition, input, projectId: await resolveProjectId(definition, input, ctx) };
}

async function runJobOperation(
  id: string,
  payload: unknown,
  ctx: CapabilityContext,
  operation: JobOperation,
): Promise<CapabilityResult> {
  const { definition, input, projectId } = await prepareJob(id, payload, ctx, operation);
  const handler = definition.job?.[operation];
  if (!handler) throw new CapabilityError(405, 'job_operation_unsupported', `该能力不支持 ${operation}`);
  const timeout = withTimeout(ctx.signal, operation === 'create' ? JOB_CREATE_TIMEOUT_MS : JOB_READ_TIMEOUT_MS);
  const resolved: ResolvedCapabilityContext = { ...ctx, projectId, payload: input, signal: timeout.signal };
  try {
    if (!ctx.internal) await definition.authorize?.(resolved);
    const result = await handler(resolved);
    if (operation === 'create') {
      const data = result.data as { task_id?: unknown; precheck?: unknown } | null | undefined;
      const taskId = data?.task_id;
      const detail = taskId
        ? `${id} 创建任务 #${String(taskId)}`
        : data?.precheck
          ? `${id} 预检命中，未创建任务`
          : `${id} 创建任务`;
      ctx.audit?.(definition.auditAction || 'ai_capability_job', detail, projectId);
    } else if (operation === 'cancel' || operation === 'consume') {
      ctx.audit?.(
        definition.auditAction || 'ai_capability_job',
        `${id} ${operation === 'cancel' ? '取消' : '消费'}任务 #${String(input.task_id)}`,
        projectId,
      );
    }
    return result;
  } catch (error) {
    throw mapFailure(id, error, timeout, ctx);
  } finally {
    timeout.cleanup();
  }
}

export function createJob(id: string, payload: unknown, ctx: CapabilityContext): Promise<CapabilityResult> {
  return runJobOperation(id, payload, ctx, 'create');
}

export function readJob(id: string, payload: unknown, ctx: CapabilityContext): Promise<CapabilityResult> {
  return runJobOperation(id, payload, ctx, 'read');
}

export function cancelJob(id: string, payload: unknown, ctx: CapabilityContext): Promise<CapabilityResult> {
  return runJobOperation(id, payload, ctx, 'cancel');
}

export function consumeJob(id: string, payload: unknown, ctx: CapabilityContext): Promise<CapabilityResult> {
  return runJobOperation(id, payload, ctx, 'consume');
}

export function latestJob(id: string, payload: unknown, ctx: CapabilityContext): Promise<CapabilityResult> {
  return runJobOperation(id, payload, ctx, 'latest');
}

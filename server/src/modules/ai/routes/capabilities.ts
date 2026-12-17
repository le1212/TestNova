/** 统一 AI 能力入口：列表、执行、读取已有结果。旧功能路由也会复用同一 runner。 */
import Router from '@koa/router';
import type { AppContext } from '../../../http/context.js';
import { requireRole } from '../../../auth.js';
import { cancelJob, consumeJob, createJob, latestJob, listCapabilities, readCapability, readJob, runCapability } from '../../../ai/capabilities/index.js';
import type { JsonObject } from '../../../ai/types.js';
import { reply } from '../../../http/reply.js';

const ACTIVE_ROLES = ['admin', 'member'];

export { capabilityContext, sendCapabilityError } from '../../../ai/capabilityHttp.js';
import { capabilityContext, sendCapabilityError } from '../../../ai/capabilityHttp.js';

/** 长调用的取消信号：客户端断开时中止模型请求。 */
function requestSignal(ctx: AppContext): AbortSignal {
  const controller = new AbortController();
  ctx.res.on('close', () => {
    if (!ctx.res.writableEnded) controller.abort();
  });
  return controller.signal;
}

function readInput(ctx: AppContext): JsonObject | null {
  const value = ctx.request.body?.input;
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    reply(ctx, 400, { error: 'input 必须是对象' });
    return null;
  }
  return value as JsonObject;
}

export function registerAiCapabilityRoutes(router: Router): void {
  router.get('/capabilities', (ctx: AppContext) => {
    ctx.body = { capabilities: listCapabilities() };
  });

  router.post('/capabilities/:id/run', requireRole(ACTIVE_ROLES), async (ctx: AppContext) => {
    const input = readInput(ctx);
    if (!input) return;
    const id = String(ctx.params.id || '');
    try {
      const result = await runCapability(id, input, capabilityContext(ctx, input, requestSignal(ctx)));
      if (!ctx.res.writableEnded) {
        ctx.body = { capability: id, data: result.data, cached: Boolean(result.cached), meta: result.meta || {} };
      }
    } catch (error) {
      if (!ctx.res.writableEnded) sendCapabilityError(ctx, error);
    }
  });

  router.post('/capabilities/:id/read', requireRole(ACTIVE_ROLES), async (ctx: AppContext) => {
    const input = readInput(ctx);
    if (!input) return;
    const id = String(ctx.params.id || '');
    try {
      const signal = requestSignal(ctx);
      const result = await readCapability(id, input, capabilityContext(ctx, input, signal));
      if (!ctx.res.writableEnded) {
        ctx.body = { capability: id, data: result.data, cached: Boolean(result.cached), meta: result.meta || {} };
      }
    } catch (error) {
      if (!ctx.res.writableEnded) sendCapabilityError(ctx, error);
    }
  });

  /* ---------- 后台任务型能力 ---------- */

  const sendJob = (ctx: AppContext, id: string, data: unknown) => {
    if (!ctx.res.writableEnded) ctx.body = { capability: id, data };
  };

  router.post('/capabilities/:id/jobs', requireRole(ACTIVE_ROLES), async (ctx: AppContext) => {
    const input = readInput(ctx);
    if (!input) return;
    const id = String(ctx.params.id || '');
    try {
      const result = await createJob(id, input, capabilityContext(ctx, input, requestSignal(ctx)));
      sendJob(ctx, id, result.data);
    } catch (error) {
      if (!ctx.res.writableEnded) sendCapabilityError(ctx, error);
    }
  });

  // latest 必须注册在 :taskId 之前，否则会被当成 taskId=latest
  router.get('/capabilities/:id/jobs/latest', requireRole(ACTIVE_ROLES), async (ctx: AppContext) => {
    const id = String(ctx.params.id || '');
    // 各能力的 latest 需要不同业务键（用例生成按项目，测试点提取按文档），按查询参数逐个透传
    const input: JsonObject = {};
    if (ctx.query.requirement_id != null) input.requirement_id = Number(ctx.query.requirement_id);
    if (ctx.query.project_id != null) input.project_id = Number(ctx.query.project_id);
    if (typeof ctx.query.origin === 'string' && ctx.query.origin) input.origin = ctx.query.origin;
    try {
      const result = await latestJob(id, input, capabilityContext(ctx, input, requestSignal(ctx)));
      sendJob(ctx, id, result.data);
    } catch (error) {
      if (!ctx.res.writableEnded) sendCapabilityError(ctx, error);
    }
  });

  router.get('/capabilities/:id/jobs/:taskId', requireRole(ACTIVE_ROLES), async (ctx: AppContext) => {
    const id = String(ctx.params.id || '');
    const input = { task_id: Number(ctx.params.taskId) };
    try {
      const result = await readJob(id, input, capabilityContext(ctx, input, requestSignal(ctx)));
      sendJob(ctx, id, result.data);
    } catch (error) {
      if (!ctx.res.writableEnded) sendCapabilityError(ctx, error);
    }
  });

  router.post('/capabilities/:id/jobs/:taskId/cancel', requireRole(ACTIVE_ROLES), async (ctx: AppContext) => {
    const id = String(ctx.params.id || '');
    const input = { task_id: Number(ctx.params.taskId) };
    try {
      const result = await cancelJob(id, input, capabilityContext(ctx, input, requestSignal(ctx)));
      sendJob(ctx, id, result.data);
    } catch (error) {
      if (!ctx.res.writableEnded) sendCapabilityError(ctx, error);
    }
  });

  router.post('/capabilities/:id/jobs/:taskId/consume', requireRole(ACTIVE_ROLES), async (ctx: AppContext) => {
    const id = String(ctx.params.id || '');
    const input = { task_id: Number(ctx.params.taskId) };
    try {
      const result = await consumeJob(id, input, capabilityContext(ctx, input, requestSignal(ctx)));
      sendJob(ctx, id, result.data);
    } catch (error) {
      if (!ctx.res.writableEnded) sendCapabilityError(ctx, error);
    }
  });
}

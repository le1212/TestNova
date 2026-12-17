/** AI 流式对话、内容生成、分析和任务编排接口。 */
import Router from '@koa/router';
import type { AppContext } from '../../http/context.js';
import { authRequired, isSystemAdminUser, requireRole } from '../../auth.js';
import { runChat, buildAgentTools } from '../../ai/agent.js';
import { AiError } from '../../ai/client.js';
import { readCapability, runCapability } from '../../ai/capabilities/index.js';
import { capabilityContext, registerAiCapabilityRoutes, sendCapabilityError } from './routes/capabilities.js';
import { route } from '../../http/route.js';
import { logAudit } from '../platform/public.js';
import type { AgentEvent, ChatMessage } from '../../ai/types.js';
import { capabilitySummary, normalizeAgentMode } from '../../ai/controlPlane.js';
import { registerAiWorkTaskRoutes } from './routes/workTasks.js';
import { registerAiInfrastructureRoutes } from './routes/infrastructure.js';
import { registerAiDesignRoutes } from './routes/design.js';
import { registerAiFailureRoutes } from './routes/failure.js';
import { registerAiSelectionRoutes } from './routes/selection.js';
import { registerAiReviewRoutes } from './routes/review.js';
import { registerAiAttachmentRoutes } from './routes/attachments.js';
import { registerAiApprovalRoutes } from './routes/approvals.js';
import { hydrateChatImages, visionDisabledMessage, visionEnabled } from '../../ai/images.js';
import { optimizeCase, verifyCaseOptimization } from './services/aiCaseOptimize.js';
import { buildPageContextBlock, normalizeChatMessagesForClient } from './services/aiChat.js';
import { isOwnedAiWorkTask } from './services/aiWorkTasks.js';
import { reply } from '../../http/reply.js';

export const aiRouter = new Router({ prefix: '/api/ai' });
aiRouter.use(authRequired);

const NORMALIZE_ROLES = ['admin', 'member'];
registerAiWorkTaskRoutes(aiRouter);
registerAiInfrastructureRoutes(aiRouter);
registerAiDesignRoutes(aiRouter);
registerAiFailureRoutes(aiRouter);
registerAiSelectionRoutes(aiRouter);
registerAiReviewRoutes(aiRouter);
registerAiAttachmentRoutes(aiRouter);
registerAiApprovalRoutes(aiRouter);
registerAiCapabilityRoutes(aiRouter);

/** Agent 控制平面：返回当前用户在项目上下文中可用的工具及风险分级（与 AI 能力注册表区分）。 */
aiRouter.get('/agent-capabilities', requireRole(NORMALIZE_ROLES), route('ai', async (ctx: AppContext) => {
  const projectId = Number(ctx.query.project_id);
  if (!Number.isInteger(projectId) || projectId <= 0) {
    reply(ctx, 400, { error: '缺少有效的项目 ID' });
    return;
  }
  try {
    const tools = await buildAgentTools(projectId, {
      projectId,
      userId: ctx.state.user?.display_name || ctx.state.user?.username,
      userKey: ctx.state.user?.id,
      userRole: ctx.state.user?.role,
    });
    ctx.body = capabilitySummary(tools);
  } catch (error: any) {
    reply(ctx, 500, { error: `获取 Agent 能力失败: ${error?.message || String(error)}` });
  }
}));

function sendSse(ctx: AppContext, event: AgentEvent) {
  ctx.res.write(`data: ${JSON.stringify(event)}\n\n`);
}

aiRouter.post('/optimize-case', requireRole(NORMALIZE_ROLES), route('ai', async (ctx: AppContext) => {
  const projectId = Number(ctx.request.body?.project_id);
  const input = ctx.request.body?.input && typeof ctx.request.body.input === 'object' ? ctx.request.body.input : {};
  const result = await optimizeCase(projectId, input, ctx.state.user?.id || null, ctx.state.user?.display_name || ctx.state.user?.username || '');
  reply(ctx, result.status, result.body);
}));

aiRouter.post('/optimize-case/verify', requireRole(NORMALIZE_ROLES), route('ai', async (ctx: AppContext) => {
  const projectId = Number(ctx.request.body?.project_id);
  const claim = String(ctx.request.body?.claim || '').trim();
  const pointId = Number(ctx.request.body?.requirement_point_id);
  const result = await verifyCaseOptimization(projectId, claim, pointId, ctx.state.user?.display_name || ctx.state.user?.username || '');
  reply(ctx, result.status, result.body);
}));

/**
 * 对话端点：默认 SSE 流式（text_delta / tool_start / tool_result / done / error 事件）
 * 请求体带 stream: false 时走 JSON 一次性返回（向后兼容）
 */
aiRouter.post('/chat', requireRole(NORMALIZE_ROLES), route('ai', async (ctx: AppContext) => {
  const { project_id, messages, stream, page_context } = ctx.request.body || {};
  if (!Array.isArray(messages) || !messages.length) {
    reply(ctx, 400, { error: '缺少对话消息' });
    return;
  }
  const projectId = Number(project_id);
  if (!Number.isInteger(projectId) || projectId <= 0) {
    reply(ctx, 400, { error: '缺少有效\u7684项目 ID' });
    return;
  }
  // 用户通过 / 显式引用的技能名，注入系统提示并优先加载
  const mentionedSkills = Array.isArray(ctx.request.body?.skills)
    ? (ctx.request.body.skills as unknown[]).filter((s): s is string => typeof s === 'string').slice(0, 8)
    : [];
  // 对话模式：plan=只读规划、build=标准执行（高危需确认）。
  // yolo 会跳过审批，只允许管理员显式使用；普通成员传 yolo 一律按 build 处理，防止用请求参数绕过审批。
  const requestedMode = normalizeAgentMode(ctx.request.body?.mode);
  const isAdmin = isSystemAdminUser(ctx.state.user);
  const mode = requestedMode === 'yolo' && !isAdmin ? 'build' : requestedMode;
  // 审批通道由入口声明：none 表示当前界面没有审批卡片（如解析会话），高危操作直接拒绝而不是挂起等待。
  // 客户端只能选择「拒绝高危操作」，不能借这个参数绕过审批。
  const approvalClient = ctx.request.body?.approval_client === 'none' ? 'none' : 'sse';
  // 会话归属校验：只接受当前用户、当前项目下的任务，避免拿别人的会话 ID 读压缩状态/写审批记录
  const requestedTaskId = Number(ctx.request.body?.task_id);
  let taskId: number | undefined;
  if (Number.isInteger(requestedTaskId) && requestedTaskId > 0) {
    const ownedTask = await isOwnedAiWorkTask(requestedTaskId, ctx.state.user!.id, projectId);
    if (ownedTask) taskId = requestedTaskId;
  }
  const history: ChatMessage[] = messages
    .filter((m: any) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .map((m: any) => ({
      role: m.role,
      content: m.content,
      // 图片只接受附件 ID，归属与文件信息由服务端水合（见 hydrateChatImages）
      images: Array.isArray(m.images) && m.role === 'user'
        ? m.images.map((ref: any) => ({ id: Number(ref?.id) })).filter((ref: any) => Number.isInteger(ref.id) && ref.id > 0)
        : undefined,
    }));
  const hydrated = await hydrateChatImages(history, ctx.state.user?.id);
  if (hydrated.imageCount > 0 && !visionEnabled()) {
    reply(ctx, 400, { error: visionDisabledMessage() });
    return;
  }
  const pageContextSystem = await buildPageContextBlock(projectId, page_context);

  if (stream === false) {
    try {
      const result = await runChat({
        projectId,
        history: hydrated.messages,
        system: pageContextSystem,
        mentionedSkills,
        mode,
        // JSON 一次性返回没有交互审批通道：高危工具直接拒绝，避免请求挂死
        approvalClient: 'none',
        taskId,
        userId: ctx.state.user?.display_name || ctx.state.user?.username,
        userKey: ctx.state.user?.id,
        userRole: ctx.state.user?.role,
      });
      logAudit(ctx.state.user?.display_name || ctx.state.user?.username, 'ai_chat', `project:${projectId}`, `对话 ${result.length} 条消息${hydrated.imageCount ? `，含 ${hydrated.imageCount} 张图片` : ''}`);
      ctx.body = { messages: normalizeChatMessagesForClient(result) };
    } catch (e: any) {
      if (e instanceof AiError) reply(ctx, 502, { error: e.message });
      else reply(ctx, 500, { error: `AI 调用失败: ${e.message}` });
    }
    return;
  }

  // ctx.respond=false 后由 Node 原始响应接管；若不显式设状态，Koa 默认 404 会被 flushHeaders() 发出，
  // 即使后续 SSE data 正常写出，fetch 客户端也会因 !res.ok 把整轮误判为失败。
  ctx.status = 200;
  ctx.set('Content-Type', 'text/event-stream; charset=utf-8');
  ctx.set('Cache-Control', 'no-cache, no-transform');
  ctx.set('Connection', 'keep-alive');
  ctx.set('X-Accel-Buffering', 'no');
  // SSE 直接持有 Node 响应（心跳/增量写出不能等 Koa 一次性发送 body），因此退出 Koa 的响应接管。
  ctx.respond = false;
  ctx.res.flushHeaders();

  const ctrl = new AbortController();
  // 用 res 而非 req 的 close：Node 中 req 'close' 在请求体读完即触发（过早），
  // res 'close' 在响应完成/连接中断时触发，此时才应中止模型调用
  ctx.res.on('close', () => {
    if (!ctx.res.writableEnded) ctrl.abort();
  });

  // SSE 心跳（harness gateway ping 模式）：模型长调用/工具执行期间链路无字节流动，
  // 中间代理可能掐断空闲连接，前端也无法区分「思考中」与「连接已死」。
  // SSE 注释行（: 开头）不进 data 解析，但能让前端的 read() 持续醒来确认链路存活。
  const heartbeat = setInterval(() => {
    try {
      ctx.res.write(': ping\n\n');
    } catch {}
  }, 15_000);
  heartbeat.unref?.();

  let doneCount = 0;
  const emit = (e: AgentEvent) => {
    try {
      sendSse(ctx, e);
    } catch {}
  };

  try {
    const result = await runChat({
      projectId,
      history: hydrated.messages,
      system: pageContextSystem,
      mentionedSkills,
      mode,
      approvalClient,
      taskId,
      userId: ctx.state.user?.display_name || ctx.state.user?.username,
      userKey: ctx.state.user?.id,
      userRole: ctx.state.user?.role,
      signal: ctrl.signal,
      onEvent: emit,
    });
    doneCount = result.length;
  } catch (e: any) {
    if (ctrl.signal.aborted) {
      // 客户端中止，直接结束
    } else if (e instanceof AiError) {
      emit({ type: 'error', message: e.message });
    } else {
      emit({ type: 'error', message: `AI 调用失败: ${e.message}` });
    }
  } finally {
    clearInterval(heartbeat);
  }
  if (!ctx.res.writableEnded && !ctx.res.destroyed) {
    logAudit(ctx.state.user?.display_name || ctx.state.user?.username, 'ai_chat', `project:${projectId}`, `对话完成（${doneCount} 条消息${hydrated.imageCount ? `，含 ${hydrated.imageCount} 张图片` : ''}）`);
    ctx.res.end();
  }
}));

aiRouter.get('/case-insight', requireRole(NORMALIZE_ROLES), route('ai', async (ctx: AppContext) => {
  const caseId = Number(ctx.query.case_id);
  if (!Number.isInteger(caseId) || caseId <= 0) {
    reply(ctx, 400, { error: '缺少有效的用例 ID' });
    return;
  }
  try {
    const result = await readCapability('case-insight', { case_id: caseId }, capabilityContext(ctx, { case_id: caseId }));
    ctx.body = result.data;
  } catch (error) {
    sendCapabilityError(ctx, error);
  }
}));

aiRouter.post('/case-insight', requireRole(NORMALIZE_ROLES), route('ai', async (ctx: AppContext) => {
  const caseId = Number(ctx.request.body?.case_id);
  const force = ctx.request.body?.force === true;
  if (!Number.isInteger(caseId) || caseId <= 0) {
    reply(ctx, 400, { error: '缺少有效的用例 ID' });
    return;
  }
  try {
    const result = await runCapability('case-insight', { case_id: caseId, force }, capabilityContext(ctx, { case_id: caseId, force }));
    ctx.body = result.data;
  } catch (error) {
    sendCapabilityError(ctx, error);
  }
}));

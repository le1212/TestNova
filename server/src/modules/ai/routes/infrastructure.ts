/** MCP and retrieval infrastructure routes. */
import Router from '@koa/router';
import type { AppContext } from '../../../http/context.js';
import { requireRole } from '../../../auth.js';
import { hasPermissionAsync } from '../../../rbac.js';
import { getAiConfig } from '../../../ai/client.js';
import { invalidateAllServers, listTools, testConnection } from '../../../ai/mcp.js';
import { deleteVectorJob, getRagStatus, getVectorBreakerState, getVectorJob, listVectorJobs, resetEndpointFailure, retryVectorJob, searchRag, startProjectIndex } from '../../../ai/rag.js';
import { logAudit } from '../../platform/public.js';
import { completeAiTodos, listAiTodos, removeAiTodo, setAiTodoStatus } from '../services/aiTodos.js';
import { reply } from '../../../http/reply.js';

const NORMALIZE_ROLES = ['admin', 'member'];

export function registerAiInfrastructureRoutes(router: Router): void {
router.post('/mcp-test', requireRole(['admin', 'member']), async (ctx: AppContext) => {
  const { url, headers, env, name, transport_type, command, args } = ctx.request.body || {};
  const transport = transport_type === 'stdio' ? 'stdio' : transport_type === 'sse' ? 'sse' : 'http';
  if (transport === 'http' && !url) {
    reply(ctx, 400, { error: '缺少 MCP 服务地址' });
    return;
  }
  if (transport === 'stdio' && !command) {
    reply(ctx, 400, { error: '缺少启动命令' });
    return;
  }
  const result = await testConnection({ url, headers: headers || {}, env: env || {}, name: name || 'probe', transport_type: transport, command, args });
  if (!result.ok) {
    reply(ctx, 400, { error: result.error });
    return;
  }
  ctx.body = { ok: true, tools: result.tools };
});

router.get('/mcp-tools', async (ctx: AppContext) => {
  try {
    const tools = await listTools();
    ctx.body = tools;
  } catch (e: any) {
    reply(ctx, 500, { error: e.message });
  }
});

router.post('/mcp-refresh', requireRole(['admin', 'member']), (ctx: AppContext) => {
  invalidateAllServers();
  ctx.body = { ok: true };
});

router.get('/status', (ctx: AppContext) => {
  const cfg = getAiConfig();
  ctx.body = { configured: Boolean(cfg.api_key), model: cfg.model, base_url: cfg.base_url };
});

/** RAG 可观测性与维护：索引在后台执行，查询始终可降级为关键词检索。 */
router.get('/rag/status', async (ctx: AppContext) => {
  const projectId = Number(ctx.query.project_id);
  if (!projectId) {
    reply(ctx, 400, { error: '缺少项目 ID' });
    return;
  }
  ctx.body = await getRagStatus(projectId);
});

router.post('/rag/reindex', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
  const projectId = Number(ctx.request.body?.project_id);
  if (!projectId) {
    reply(ctx, 400, { error: '缺少项目 ID' });
    return;
  }
  const force = Boolean(ctx.request.body?.force);
  if (force) resetEndpointFailure();
  const result = await startProjectIndex(projectId, force);
  logAudit(ctx.state.user?.display_name || ctx.state.user?.username, 'ai_rag_reindex', `project:${projectId}`, force ? '强制重建向量索引' : '增量构建向量索引');
  ctx.body = { ...result, status: await getRagStatus(projectId) };
});

router.get('/vector-jobs', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
  const projectId = Number(ctx.query.project_id);
  if (!projectId) {
    reply(ctx, 400, { error: '缺少项目 ID' });
    return;
  }
  ctx.body = { jobs: await listVectorJobs(projectId), breaker: getVectorBreakerState() };
});

router.post('/vector-jobs/:id/retry', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
  const jobId = Number(ctx.params.id);
  const job = await getVectorJob(jobId);
  if (!job) { reply(ctx, 404, { error: '任务不存在' }); return; }
  if (!await hasPermissionAsync(ctx.state.user!.id, 'project.write', Number(job.project_id))) { reply(ctx, 403, { error: 'permission_denied', permission: 'project.write' }); return; }
  resetEndpointFailure();
  const result = await retryVectorJob(jobId);
  if (!result.started) { reply(ctx, 409, { error: '任务已完成或当前无法启动索引（请检查 Embedding 配置）' }); return; }
  logAudit(ctx.state.user?.display_name || ctx.state.user?.username, 'ai_vector_job_retry', `vector_job:${jobId}`, `project:${job.project_id}`);
  ctx.body = { ok: true };
});

router.delete('/vector-jobs/:id', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
  const jobId = Number(ctx.params.id);
  const job = await getVectorJob(jobId);
  if (!job) { reply(ctx, 404, { error: '任务不存在' }); return; }
  if (!await hasPermissionAsync(ctx.state.user!.id, 'project.write', Number(job.project_id))) { reply(ctx, 403, { error: 'permission_denied', permission: 'project.write' }); return; }
  await deleteVectorJob(jobId);
  logAudit(ctx.state.user?.display_name || ctx.state.user?.username, 'ai_vector_job_delete', `vector_job:${jobId}`, `project:${job.project_id}`);
  ctx.body = { ok: true };
});

router.post('/todos/complete-by-ref', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
  const projectId = Number(ctx.request.body?.project_id);
  const ref = String(ctx.request.body?.ref || '');
  if (!projectId || !ref) { reply(ctx, 400, { error: '缺少项目 ID 或产物类型' }); return; }
  const completed = await completeAiTodos(projectId, ctx.state.user!.id, ref);
  ctx.body = { ok: true, completed };
});

router.get('/todos', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
  const projectId = Number(ctx.query.project_id);
  if (!projectId) { reply(ctx, 400, { error: '缺少项目 ID' }); return; }
  ctx.body = await listAiTodos(projectId, ctx.state.user!.id);
});

router.patch('/todos/:id', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
  const status = String(ctx.request.body?.status || '');
  if (!['pending', 'in_progress', 'completed', 'cancelled'].includes(status)) { reply(ctx, 400, { error: '状态非法' }); return; }
  const updated = await setAiTodoStatus(Number(ctx.params.id), ctx.state.user!.id, status);
  if (!updated) { reply(ctx, 404, { error: '待办不存在' }); return; }
  ctx.body = { ok: true };
});

router.delete('/todos/:id', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
  const removed = await removeAiTodo(Number(ctx.params.id), ctx.state.user!.id);
  if (!removed) { reply(ctx, 404, { error: '待办不存在' }); return; }
  ctx.body = { ok: true };
});

router.get('/rag/search', async (ctx: AppContext) => {
  const projectId = Number(ctx.query.project_id);
  const query = String(ctx.query.q || '').trim();
  if (!projectId || !query) {
    reply(ctx, 400, { error: '缺少项目 ID 或查询内容' });
    return;
  }
  try {
    const hits = await searchRag(projectId, query, Math.min(20, Math.max(1, Number(ctx.query.limit) || 8)));
    ctx.body = { hits };
  } catch (error: any) {
    reply(ctx, 500, { error: error?.message || '知识库检索失败' });
  }
});
}

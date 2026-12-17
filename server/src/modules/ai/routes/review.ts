/** Requirement-oriented AI review routes. */
import Router from '@koa/router';
import type { AppContext } from '../../../http/context.js';
import { requireRole } from '../../../auth.js';
import { extractTestPointsForPoints, toClientTestPoints } from '../../../ai/caseDesign.js';
import { AiError } from '../../../ai/client.js';
import { buildDocSummaryContext } from '../../../ai/docSummary.js';
import { logAudit } from '../../platform/public.js';
import { canAccessProjectAsync } from '../../../rbac.js';
import { resolveExtractionScope, toScopedPoints } from '../../requirements/index.js';
import { cancelJob, consumeJob, createJob, latestJob, readJob, runCapability } from '../../../ai/capabilities/index.js';
import { capabilityContext, sendCapabilityError } from './capabilities.js';
import { reply } from '../../../http/reply.js';

const NORMALIZE_ROLES = ['admin', 'member'];

export function registerAiReviewRoutes(router: Router): void {
// 按需求点范围提取测试点：传 point_ids 为指定范围；不传默认增量（只提取尚无测试点的需求点）
router.post('/extract-requirement-points', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
  const { project_id, requirement_id } = ctx.request.body || {};
  if (!requirement_id) {
    reply(ctx, 400, { error: '缺少需求文档 ID' });
    return;
  }
  try {
    const resolved = await resolveExtractionScope(Number(requirement_id), ctx.request.body?.point_ids);
    if (resolved.error || !resolved.scope || !resolved.projectId) {
      reply(ctx, resolved.status || 400, { error: resolved.error || '提取范围无效' });
      return;
    }
    if (!ctx.state.user || !await canAccessProjectAsync(ctx.state.user.id, resolved.projectId)) {
      reply(ctx, 403, { error: '无权访问该项目' });
      return;
    }
    if (project_id && Number(project_id) !== resolved.projectId) {
      reply(ctx, 400, { error: '项目与需求文档不匹配' });
      return;
    }
    const { points: result, failures } = await extractTestPointsForPoints(resolved.projectId, toScopedPoints(resolved.scope), { docContext: await buildDocSummaryContext(Number(requirement_id)) });
    const scope = resolved.scope;
    logAudit(ctx.state.user?.display_name || ctx.state.user?.username, 'ai_extract_req_points', `req:${requirement_id}`, `为 ${scope.length} 个需求点提取 ${result.length} 个测试点${failures.length ? `（${failures.length} 个需求点未完整覆盖）` : ''}`);
    ctx.body = {
      scope_point_count: scope.length,
      failures,
      points: toClientTestPoints(result, scope),
    };
  } catch (e: any) {
    if (e instanceof AiError) reply(ctx, 502, { error: e.message });
    else reply(ctx, 500, { error: `提取失败: ${e.message}` });
  }
});

// 后台任务版提取：创建任务立即返回，执行不受前端超时约束；完成/失败写站内通知，工作台轮询或经通知点回
router.post('/extract-requirement-points/async', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
  const input = {
    requirement_id: Number(ctx.request.body?.requirement_id),
    project_id: ctx.request.body?.project_id == null ? undefined : Number(ctx.request.body.project_id),
    point_ids: ctx.request.body?.point_ids,
  };
  try {
    const result = await createJob('test-point-extraction', input, capabilityContext(ctx, input));
    ctx.body = result.data;
  } catch (error) {
    sendCapabilityError(ctx, error);
  }
});

router.get('/extract-requirement-points/tasks/latest', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
  const input = { requirement_id: Number(ctx.query.requirement_id) };
  try {
    const result = await latestJob('test-point-extraction', input, capabilityContext(ctx, input));
    ctx.body = result.data;
  } catch (error) {
    sendCapabilityError(ctx, error);
  }
});

router.get('/extract-requirement-points/tasks/:id', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
  const input = { task_id: Number(ctx.params.id) };
  try {
    const result = await readJob('test-point-extraction', input, capabilityContext(ctx, input));
    ctx.body = result.data;
  } catch (error) {
    sendCapabilityError(ctx, error);
  }
});

router.post('/extract-requirement-points/tasks/:id/cancel', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
  const input = { task_id: Number(ctx.params.id) };
  try {
    const result = await cancelJob('test-point-extraction', input, capabilityContext(ctx, input));
    ctx.body = result.data;
  } catch (error) {
    sendCapabilityError(ctx, error);
  }
});

router.post('/extract-requirement-points/tasks/:id/consume', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
  const input = { task_id: Number(ctx.params.id) };
  try {
    const result = await consumeJob('test-point-extraction', input, capabilityContext(ctx, input));
    ctx.body = result.data;
  } catch (error) {
    sendCapabilityError(ctx, error);
  }
});


// 需求覆盖对账：原文逐段 ↔ 已保存测试点，列出没有任何测试点认领的原文片段（缓存按内容哈希失效）
router.post('/coverage-reconciliation', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
  const requirementId = Number(ctx.request.body?.requirement_id);
  if (!requirementId) {
    reply(ctx, 400, { error: '缺少需求文档 ID' });
    return;
  }
  try {
    const result = await runCapability(
      'coverage-reconciliation',
      { requirement_id: requirementId, force: ctx.request.body?.force === true },
      capabilityContext(ctx, { requirement_id: requirementId, force: ctx.request.body?.force === true }),
    );
    ctx.body = result.data;
  } catch (error) {
    sendCapabilityError(ctx, error);
  }
});

router.post('/review-test-points', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
  const requirementId = Number(ctx.request.body?.requirement_id);
  const points = ctx.request.body?.points;
  if (!requirementId) {
    reply(ctx, 400, { error: '缺少需求文档 ID' });
    return;
  }
  if (!Array.isArray(points) || !points.length) {
    reply(ctx, 400, { error: '缺少待评审的测试点' });
    return;
  }
  try {
    const result = await runCapability(
      'test-point-review',
      { requirement_id: requirementId, points },
      capabilityContext(ctx, { requirement_id: requirementId, points }),
    );
    ctx.body = result.data;
  } catch (error) {
    sendCapabilityError(ctx, error);
  }
});

}

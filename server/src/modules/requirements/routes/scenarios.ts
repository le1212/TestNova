/** 需求业务场景路由：场景 = 需求点的有序串联，覆盖口径由需求点用例派生。 */
import Router from '@koa/router';
import type { AppContext } from '../../../http/context.js';
import { ApiError } from '../../../errors.js';
import { isSystemAdminUser, requireRole } from '../../../auth.js';
import { canAccessProjectAsync } from '../../../rbac.js';
import { AiError } from '../../../ai/client.js';
import {
  createRequirementScenario,
  createRequirementScenariosBatch,
  deleteRequirementScenario,
  listRequirementScenarios,
  scenarioCoverageForActor,
  updateRequirementScenario,
} from '../services/scenarios.js';
import {
  cancelExtractionTask,
  canManageExtractionTask,
  consumeExtractionTask,
  createScenarioE2eBatchTask,
  getLatestScenarioE2eBatchTask,
  getScenarioE2eBatchTask,
  scenarioE2eBatchTaskView,
} from '../../tasks/index.js';
import { findRequirementContext } from '../services/documents.js';
import { reply } from '../../../http/reply.js';
import { route } from '../../../http/route.js';

const CLIENT_REQUEST_ID_RE = /^[A-Za-z0-9._:-]{8,128}$/;

/** 批量发起支持幂等键：格式不合法返回 null，由服务端忽略（前端传 UUID）。 */
function normalizeRequestId(raw: unknown): string | null {
  const value = raw == null || raw === '' ? null : String(raw).trim();
  return value && CLIENT_REQUEST_ID_RE.test(value) ? value : null;
}

/** 场景写入错误 → 响应：未知错误只回通用文案，细节留在服务端日志。 */
function sendWriteError(ctx: AppContext, error: any, fallback: string) {
  if (error?.payload) {
    reply(ctx, error.status || 500, error.payload);
    return;
  }
  reply(ctx, error?.status || 500, {
    error: error?.code || 'scenario_write_failed',
    message: error instanceof Error ? error.message : fallback,
  });
}

export function registerRequirementScenarioRoutes(router: Router): void {
  /** 项目级场景覆盖概览：供统计页与测试报告投影使用 */
  router.get('/scenarios-overview', route('requirements', async (ctx: AppContext) => {
    const projectId = Number(ctx.query.project_id);
    if (!projectId) {
      reply(ctx, 400, { error: '缺少项目 ID' });
      return;
    }
    ctx.body = await scenarioCoverageForActor(ctx.state.user!.id, projectId);
  }));

  /** 批量生成 E2E：scope=main/all，或显式 scenario_ids（失败重试用） */
  router.post('/:id/scenarios/e2e-batch', requireRole(['admin', 'member']), route('requirements', async (ctx: AppContext) => {
    const requirementId = Number(ctx.params.id);
    const requirement = await findRequirementContext(requirementId);
    if (!requirement) {
      reply(ctx, 404, { error: 'requirement_not_found', message: 'Requirement not found' });
      return;
    }
    const body = ctx.request.body || {};
    const requestedIds = Array.isArray(body.scenario_ids)
      ? [...new Set((body.scenario_ids as unknown[]).map(Number).filter((id) => Number.isInteger(id) && id > 0))]
      : [];
    const scope = body.scope === 'all' ? 'all' : 'main';
    let scenarioIds = requestedIds;
    if (!scenarioIds.length) {
      scenarioIds = (await listRequirementScenarios(ctx.state.user!.id, requirementId))
        .filter((scenario) => scenario.linked_count > 0 && !scenario.e2e_covered && (scope === 'all' || scenario.kind === 'main'))
        .map((scenario) => scenario.id);
    }
    if (!scenarioIds.length) {
      reply(ctx, 400, {
        error: 'no_scenarios',
        message: requestedIds.length ? '所选场景都没有可生成的条件' : `没有未覆盖 E2E 的${scope === 'main' ? '主流程' : '业务'}场景`,
      });
      return;
    }
    try {
      const row = await createScenarioE2eBatchTask(
        requirement.project_id,
        requirementId,
        ctx.state.user!.id,
        scenarioIds,
        normalizeRequestId(body.client_request_id),
      );
      const savedScope = JSON.parse(row.scope_json || '{}');
      ctx.body = { task_id: row.id, total: Array.isArray(savedScope.scenario_ids) ? savedScope.scenario_ids.length : scenarioIds.length };
    } catch (error) {
      // 业务校验失败返回可读原因；数据库等未知错误只回通用文案，细节留在服务端日志
      if (error instanceof AiError) {
        reply(ctx, 400, { error: error.message || '创建批量生成任务失败' });
        return;
      }
      if (error instanceof ApiError) {
        reply(ctx, error.status, error.body || { error: error.message });
        return;
      }
      console.error('[scenario-e2e] 创建批量生成任务失败', error);
      reply(ctx, 500, { error: '创建批量生成任务失败，请稍后重试' });
    }
  }));

  /** 最近一次可恢复的批量任务：运行中优先，其次未消费的成功结果 */
  router.get('/scenarios/e2e-batch/latest', route('requirements', async (ctx: AppContext) => {
    const requirementId = Number(ctx.query.requirement_id);
    if (!requirementId) {
      reply(ctx, 400, { error: '缺少需求文档 ID' });
      return;
    }
    const requirement = await findRequirementContext(requirementId);
    if (!requirement || !await canAccessProjectAsync(ctx.state.user!.id, requirement.project_id)) {
      reply(ctx, 404, { error: 'requirement_not_found' });
      return;
    }
    const row = await getLatestScenarioE2eBatchTask(requirement.project_id, ctx.state.user!.id, requirementId);
    ctx.body = { task: row ? scenarioE2eBatchTaskView(row) : null };
  }));

  router.get('/scenarios/e2e-batch/:taskId', route('requirements', async (ctx: AppContext) => {
    const row = await getScenarioE2eBatchTask(Number(ctx.params.taskId));
    if (!row || !await canAccessProjectAsync(ctx.state.user!.id, row.project_id)) {
      reply(ctx, 404, { error: 'task_not_found' });
      return;
    }
    ctx.body = { task: scenarioE2eBatchTaskView(row) };
  }));

  router.post('/scenarios/e2e-batch/:taskId/cancel', requireRole(['admin', 'member']), route('requirements', async (ctx: AppContext) => {
    const row = await getScenarioE2eBatchTask(Number(ctx.params.taskId));
    if (!row || !await canAccessProjectAsync(ctx.state.user!.id, row.project_id)) {
      reply(ctx, 404, { error: 'task_not_found' });
      return;
    }
    if (!canManageExtractionTask(row, ctx.state.user!.id, isSystemAdminUser(ctx.state.user))) {
      reply(ctx, 403, { error: 'permission_denied' });
      return;
    }
    if (!(await cancelExtractionTask(row.id))) {
      reply(ctx, 409, { error: 'not_running' });
      return;
    }
    ctx.body = { ok: true };
  }));

  router.post('/scenarios/e2e-batch/:taskId/consume', requireRole(['admin', 'member']), route('requirements', async (ctx: AppContext) => {
    const row = await getScenarioE2eBatchTask(Number(ctx.params.taskId));
    if (!row || !await canAccessProjectAsync(ctx.state.user!.id, row.project_id)) {
      reply(ctx, 404, { error: 'task_not_found' });
      return;
    }
    if (!canManageExtractionTask(row, ctx.state.user!.id, isSystemAdminUser(ctx.state.user))) {
      reply(ctx, 403, { error: 'permission_denied' });
      return;
    }
    if (row.status !== 'succeeded') {
      reply(ctx, 409, { error: 'not_succeeded' });
      return;
    }
    await consumeExtractionTask(row.id);
    ctx.body = { ok: true };
  }));

  router.get('/:id/scenarios', route('requirements', async (ctx: AppContext) => {
    ctx.body = await listRequirementScenarios(ctx.state.user!.id, Number(ctx.params.id));
  }));

  router.post('/:id/scenarios', requireRole(['admin', 'member']), route('requirements', async (ctx: AppContext) => {
    try {
      ctx.body = await createRequirementScenario(ctx.state.user!.id, Number(ctx.params.id), ctx.request.body || {});
    } catch (error) {
      sendWriteError(ctx, error, '创建场景失败');
    }
  }));

  /** 批量落库：AI 提取的场景草案一次采纳 */
  router.post('/:id/scenarios/batch', requireRole(['admin', 'member']), route('requirements', async (ctx: AppContext) => {
    try {
      ctx.body = await createRequirementScenariosBatch(ctx.state.user!.id, Number(ctx.params.id), ctx.request.body || {});
    } catch (error) {
      sendWriteError(ctx, error, '创建场景失败');
    }
  }));

  router.put('/scenarios/:scenarioId', requireRole(['admin', 'member']), route('requirements', async (ctx: AppContext) => {
    try {
      ctx.body = await updateRequirementScenario(Number(ctx.params.scenarioId), ctx.request.body || {}, ctx.state.user!.id);
    } catch (error) {
      sendWriteError(ctx, error, '更新场景失败');
    }
  }));

  router.delete('/scenarios/:scenarioId', requireRole(['admin', 'member']), route('requirements', async (ctx: AppContext) => {
    try {
      ctx.body = await deleteRequirementScenario(Number(ctx.params.scenarioId), ctx.state.user!.id);
    } catch (error) {
      sendWriteError(ctx, error, '删除场景失败');
    }
  }));
}

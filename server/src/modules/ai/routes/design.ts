/** AI test point and case design routes. */
import Router from '@koa/router';
import type { AppContext } from '../../../http/context.js';
import { requireRole } from '../../../auth.js';
import { extractTestPoints } from '../../../ai/agent.js';
import { AiError } from '../../../ai/client.js';
import { MAX_GENERATION_POINTS } from '../../../ai/caseBatchPlan.js';
import { canAccessProjectAsync } from '../../../rbac.js';
import { logAudit } from '../../platform/public.js';
import { cancelJob, consumeJob, createJob, latestJob, readJob, runCapability } from '../../../ai/capabilities/index.js';
import { capabilityContext, sendCapabilityError } from './capabilities.js';
import {
  buildRequirementPointGenerationPlan,
  canReadDesignTask,
  findDesignCaseDuplicates,
  findDesignPrecheck,
  generateDesignCases,
  retryUncoveredGenerationTask,
} from '../services/aiDesign.js';
import {
  createCaseGenerationTask,
  getCaseGenerationTask,
  type CaseGenerationScope,
  type ExtractionTaskRow,
} from '../../tasks/index.js';
import { reply } from '../../../http/reply.js';

const NORMALIZE_ROLES = ['admin', 'member'];

/** 同步接口的单次测试点上限：按 12 点/批、3 批并发、实测单批约 20s 折算 10 批约 1 分钟，远低于前端 600s 超时。 */
const SYNC_MAX_POINTS = 120;

/** 单任务测试点内容体积上限：防止超长 detail 让轮询/任务行体积失控；超限直接拒绝而非静默截断。 */
const MAX_GENERATION_PAYLOAD_CHARS = 500_000;

/** 创建生成任务：幂等键冲突等业务错误统一转 409，避免冒到全局错误处理变成 500。 */
async function createGenerationTaskOrRespond(ctx: AppContext, projectId: number, userId: number | null, scope: CaseGenerationScope, requestId: string | null
): Promise<ExtractionTaskRow | null> {
  try {
    return await createCaseGenerationTask(projectId, userId, scope, requestId);
  } catch (error: unknown) {
    if (error instanceof AiError) {
      reply(ctx, 409, { error: error.message });
      return null;
    }
    throw error;
  }
}

export function registerAiDesignRoutes(router: Router): void {
  router.post('/extract-points', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
    const { project_id, input } = ctx.request.body || {};
    if (!input?.trim()) {
      reply(ctx, 400, { error: '请提供需求描述或接口文档内容' });
      return;
    }
    const projectId = Number(project_id);
    if (!projectId) {
      reply(ctx, 400, { error: '缺少项目 ID' });
      return;
    }
    if (!ctx.state.user || !await canAccessProjectAsync(ctx.state.user.id, projectId)) {
      reply(ctx, 403, { error: '无权访问该项目' });
      return;
    }
    extractTestPoints(projectId, input)
      .then(({ points, failures }) => {
        logAudit(ctx.state.user?.display_name || ctx.state.user?.username, 'ai_extract_points', `project:${project_id || ''}`, `提取 ${points.length} 个测试点${failures.length ? `（${failures.length} 段未完整覆盖）` : ''}`);
        ctx.body = { points, failures };
      })
      .catch((e: any) => reply(ctx, 502, { error: e.message }));
  });

  router.post('/generate-cases', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
    const { project_id, points, count, style, force, requirement_id } = ctx.request.body || {};
    const projectId = Number(project_id);
    if (!projectId) {
      reply(ctx, 400, { error: '缺少项目 ID' });
      return;
    }
    if (!ctx.state.user || !await canAccessProjectAsync(ctx.state.user.id, projectId)) {
      reply(ctx, 403, { error: '无权访问该项目' });
      return;
    }
    if (!Array.isArray(points) || !points.length) {
      reply(ctx, 400, { error: '请先提取或填写测试点' });
      return;
    }
    if (points.length > SYNC_MAX_POINTS) {
      reply(ctx, 400, { error: `测试点超过 ${SYNC_MAX_POINTS} 个，请使用后台生成任务` });
      return;
    }
    try {
      const result = await generateDesignCases(projectId, { points, count, style, force, requirement_id }, ctx.state.user?.display_name || ctx.state.user?.username || '');
      reply(ctx, result.status, result.body);
    } catch (e: any) {
      reply(ctx, 502, { error: e.message });
    }
  });

  router.post('/case-generation-tasks', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
    const input = {
      project_id: Number(ctx.request.body?.project_id),
      points: ctx.request.body?.points,
      count: ctx.request.body?.count == null ? undefined : Number(ctx.request.body.count),
      style: ctx.request.body?.style,
      force: ctx.request.body?.force === true,
      origin: ctx.request.body?.origin,
      requirement_id: ctx.request.body?.requirement_id == null ? undefined : Number(ctx.request.body.requirement_id),
      context: ctx.request.body?.context,
      client_request_id: ctx.request.body?.client_request_id,
    };
    try {
      const result = await createJob('case-generation', input, capabilityContext(ctx, input));
      ctx.body = result.data;
    } catch (error) {
      sendCapabilityError(ctx, error);
    }
  });

  router.get('/case-generation-tasks/latest', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
    const input = {
      project_id: Number(ctx.query.project_id),
      requirement_id: Number(ctx.query.requirement_id) || 0,
      origin: ctx.query.origin,
      include_points: ctx.query.include_points === '1',
      include_coverage: ctx.query.include_coverage === '1',
    };
    try {
      const result = await latestJob('case-generation', input, capabilityContext(ctx, input));
      ctx.body = result.data;
    } catch (error) {
      sendCapabilityError(ctx, error);
    }
  });

  router.get('/case-generation-tasks/:id', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
    const input = {
      task_id: Number(ctx.params.id),
      include_points: ctx.query.include_points === '1',
      include_coverage: ctx.query.include_coverage === '1',
    };
    try {
      const result = await readJob('case-generation', input, capabilityContext(ctx, input));
      ctx.body = result.data;
    } catch (error) {
      sendCapabilityError(ctx, error);
    }
  });

  router.post('/case-generation-tasks/:id/cancel', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
    const input = { task_id: Number(ctx.params.id) };
    try {
      const result = await cancelJob('case-generation', input, capabilityContext(ctx, input));
      ctx.body = result.data;
    } catch (error) {
      sendCapabilityError(ctx, error);
    }
  });

  router.post('/case-generation-tasks/:id/consume', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
    const input = { task_id: Number(ctx.params.id) };
    try {
      const result = await consumeJob('case-generation', input, capabilityContext(ctx, input));
      ctx.body = result.data;
    } catch (error) {
      sendCapabilityError(ctx, error);
    }
  });

  router.post('/case-generation-tasks/from-requirement-points', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
    const { project_id, point_ids, count, style, force, client_request_id, template_id } = ctx.request.body || {};
    const projectId = Number(project_id);
    if (!projectId) {
      reply(ctx, 400, { error: '缺少项目 ID' });
      return;
    }
    if (!ctx.state.user || !await canAccessProjectAsync(ctx.state.user.id, projectId)) {
      reply(ctx, 403, { error: '无权访问该项目' });
      return;
    }
    const requested = [...new Set((Array.isArray(point_ids) ? point_ids : [])
      .map(Number)
      .filter((id) => Number.isInteger(id) && id > 0))];
    if (!requested.length) {
      reply(ctx, 400, { error: '请选择需求点' });
      return;
    }
    if (requested.length > MAX_GENERATION_POINTS) {
      reply(ctx, 400, { error: `单次最多选择 ${MAX_GENERATION_POINTS} 个需求点，请分批提交` });
      return;
    }
    const plan = await buildRequirementPointGenerationPlan(projectId, requested);
    if ('status' in plan) {
      reply(ctx, plan.status, plan.body);
      return;
    }
    if (plan.points.length > MAX_GENERATION_POINTS) {
      reply(ctx, 400, { error: `所选需求点共 ${plan.points.length} 个测试点，超过单次 ${MAX_GENERATION_POINTS} 个上限，请减少需求点后分批提交` });
      return;
    }
    if (JSON.stringify(plan.points).length > MAX_GENERATION_PAYLOAD_CHARS) {
      reply(ctx, 400, { error: '测试点内容过长，请减少需求点或精简描述后重试' });
      return;
    }
    if (!force) {
      const precheck = await findDesignPrecheck(projectId, plan.pointIds);
      if (precheck) {
        ctx.body = { precheck };
        return;
      }
    }
    const requestId = client_request_id == null || client_request_id === '' ? null : String(client_request_id).trim();
    if (client_request_id && !/^[A-Za-z0-9._:-]{8,128}$/.test(requestId || '')) {
      reply(ctx, 400, { error: '请求标识格式不正确，请刷新后重试' });
      return;
    }
    const row = await createGenerationTaskOrRespond(ctx, projectId, ctx.state.user.id, {
      origin: 'requirements_batch',
      requirement_id: plan.requirementIds.length === 1 ? plan.requirementIds[0] : null,
      requirement_ids: plan.requirementIds,
      pointRequirementIds: plan.pointRequirementIds,
      points: plan.points,
      options: {
        count: Number(count) || undefined,
        style: style === '简短' ? '简短' : style === '详细' ? '详细' : undefined,
        pointIds: plan.pointIds,
        template_id: typeof template_id === 'string' ? template_id : undefined,
      } as CaseGenerationScope['options'],
    }, requestId);
    if (!row) return;
    logAudit(
      ctx.state.user.display_name || ctx.state.user.username,
      'ai_generate_cases_batch',
      `project:${projectId}`,
      `批量生成任务 #${row.id}：${plan.requirementIds.length} 个需求文档 / ${plan.points.length} 个测试点（${plan.fallbackPointCount} 个需求点无测试点已用标题兜底）`
    );
    ctx.body = {
      task_id: row.id,
      point_count: plan.points.length,
      requirement_count: plan.requirementIds.length,
      fallback_point_count: plan.fallbackPointCount,
    };
  });

  /** 补生成未覆盖点：只把没有任何生成用例的需求点重新送进生成管线，避免整单重跑。 */
  router.post('/case-generation-tasks/:id/retry-uncovered', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
    const row = await getCaseGenerationTask(Number(ctx.params.id));
    if (!row) {
      reply(ctx, 404, { error: '用例生成任务不存在' });
      return;
    }
    if (!(await canReadDesignTask(ctx.state.user, row))) {
      reply(ctx, 403, { error: '仅任务创建者或管理员可以补生成' });
      return;
    }
    if (row.status !== 'succeeded') {
      reply(ctx, 409, { error: '仅已完成的生成任务可以补生成未覆盖点' });
      return;
    }
    const result = await retryUncoveredGenerationTask(
      row,
      ctx.request.body || {},
      ctx.state.user?.id ?? null,
      ctx.state.user?.display_name || ctx.state.user?.username || '',
    );
    reply(ctx, result.status, result.body);
  });

  router.post('/cases-duplicates', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
    const { project_id, cases } = ctx.request.body || {};
    if (!Array.isArray(cases)) {
      reply(ctx, 400, { error: '缺少用例列表' });
      return;
    }
    ctx.body = { duplicates: await findDesignCaseDuplicates(Number(project_id), cases) };
  });

  router.post('/generate-scenario-cases', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
    const input = {
      scenario_id: Number(ctx.request.body?.scenario_id),
      project_id: ctx.request.body?.project_id == null ? undefined : Number(ctx.request.body.project_id),
      // 旧路由保持点级生成的兼容语义；新入口显式传 mode=e2e 才生成整链用例
      mode: ctx.request.body?.mode === 'e2e' ? 'e2e' : 'point',
      force: ctx.request.body?.force === true,
    };
    try {
      const result = await runCapability('scenario-case-generation', input, capabilityContext(ctx, input));
      ctx.body = result.data;
    } catch (error) {
      sendCapabilityError(ctx, error);
    }
  });
}

/**
 * 自动化测试域 HTTP 适配：只做参数读取、路由级角色门禁与响应赋值。
 * 业务规则、权限校验、审计与事务编排在 services/automation.ts，数据访问在 repositories/automation.ts。
 *
 * - 场景 CRUD/版本历史/源码校验/试运行（不入库）/用例软链接
 * - 运行中心：批量与单独执行同一端点（POST /runs，scenario_ids 数组）、轮询详情、取消、重跑失败项
 * - 环境管理 / 登录态资产 / 项目执行设置（路径与语义沿用旧域，前端零改动）
 * 权限沿用 case.read / case.write；运行创建限 admin/member。
 */
import Router from '@koa/router';
import type { AppContext } from '../../http/context.js';
import type { Next } from 'koa';
import { authRequired, requireRole } from '../../auth.js';
import { route } from '../../http/route.js';
import { reply } from '../../http/reply.js';
import * as automation from './services/orchestrator.js';

export const automationRouter = new Router({ prefix: '/api/automation' });

// path-to-regexp 8 不再支持 :id(\d+)：数字约束下沉到 param 层，非数字与资源不存在同样返回 404。
for (const param of ['id', 'revisionId', 'caseId']) {
  automationRouter.param(param, async (value: string, ctx: AppContext, next: Next) => {
    if (!/^\d+$/.test(String(value))) {
      reply(ctx, 404, { error: 'not_found' });
      return;
    }
    await next();
  });
}
automationRouter.use(authRequired);

function bodyOf(ctx: AppContext): Record<string, unknown> | undefined {
  return ctx.request.body as Record<string, unknown> | undefined;
}

/* —————————————————————————————— 场景 CRUD —————————————————————————————— */

automationRouter.get('/scenarios', route('automation', async (ctx: AppContext) => {
  const projectId = Number(ctx.query.project_id);
  if (!projectId) return;
  ctx.body = await automation.listScenarios(ctx.state.user!, projectId, {
    format: String(ctx.query.format || ''),
    keyword: String(ctx.query.keyword || '').trim(),
    status: String(ctx.query.status || 'active'),
  });
}));

automationRouter.post('/scenarios', route('automation', async (ctx: AppContext) => {
  const projectId = Number(bodyOf(ctx)?.project_id);
  if (!projectId) return;
  reply(ctx, 201, await automation.createScenario(ctx.state.user!, bodyOf(ctx)));
}));

automationRouter.get('/scenarios/:id', route('automation', async (ctx: AppContext) => {
  ctx.body = await automation.getScenario(ctx.state.user!, Number(ctx.params.id));
}));

automationRouter.put('/scenarios/:id', route('automation', async (ctx: AppContext) => {
  ctx.body = await automation.updateScenario(ctx.state.user!, Number(ctx.params.id), bodyOf(ctx));
}));

automationRouter.delete('/scenarios/:id', route('automation', async (ctx: AppContext) => {
  ctx.body = await automation.retireScenario(ctx.state.user!, Number(ctx.params.id));
}));

/* —————————————————————————————— 版本历史 —————————————————————————————— */

automationRouter.get('/scenarios/:id/revisions', route('automation', async (ctx: AppContext) => {
  ctx.body = await automation.listScenarioRevisions(ctx.state.user!, Number(ctx.params.id));
}));

automationRouter.get('/scenarios/:id/revisions/:revisionId', route('automation', async (ctx: AppContext) => {
  ctx.body = await automation.getScenarioRevision(
    ctx.state.user!,
    Number(ctx.params.id),
    Number(ctx.params.revisionId),
  );
}));

automationRouter.post('/scenarios/:id/revisions', route('automation', async (ctx: AppContext) => {
  reply(ctx, 201, await automation.createScenarioRevision(ctx.state.user!, Number(ctx.params.id), bodyOf(ctx)));
}));

automationRouter.post('/scenarios/:id/validate', route('automation', async (ctx: AppContext) => {
  ctx.body = await automation.validateScenarioSource(ctx.state.user!, Number(ctx.params.id), bodyOf(ctx));
}));

/** 场景试运行：以当前草稿（或最新版本）单次执行，不入库运行事实，供编辑器即时反馈。 */
automationRouter.post('/scenarios/:id/run', requireRole(['admin', 'member']), route('automation', async (ctx: AppContext) => {
  ctx.body = await automation.runScenarioPreviewForActor(ctx.state.user!, Number(ctx.params.id), bodyOf(ctx));
}));

/* —————————————————————————————— 用例软链接 —————————————————————————————— */

automationRouter.get('/scenarios/:id/cases', route('automation', async (ctx: AppContext) => {
  ctx.body = await automation.listScenarioCases(ctx.state.user!, Number(ctx.params.id));
}));

automationRouter.post('/scenarios/:id/cases', route('automation', async (ctx: AppContext) => {
  reply(ctx, 201, await automation.addScenarioCase(ctx.state.user!, Number(ctx.params.id), bodyOf(ctx)));
}));

automationRouter.delete('/scenarios/:id/cases/:caseId', route('automation', async (ctx: AppContext) => {
  ctx.body = await automation.removeScenarioCase(
    ctx.state.user!,
    Number(ctx.params.id),
    Number(ctx.params.caseId),
  );
}));

/** 用例视角的关联场景列表（用例详情/编辑页使用）。 */
automationRouter.get('/cases/:caseId/scenarios', route('automation', async (ctx: AppContext) => {
  ctx.body = await automation.listCaseScenarios(ctx.state.user!, Number(ctx.params.caseId));
}));

/* —————————————————————————————— 场景运行记录（页签用） —————————————————————————————— */

automationRouter.get('/scenarios/:id/runs', route('automation', async (ctx: AppContext) => {
  ctx.body = await automation.listScenarioRunsForTab(ctx.state.user!, Number(ctx.params.id));
}));

/* —————————————————————————————— 运行中心 —————————————————————————————— */

/** 批量与单独执行同一端点：scenario_ids 为空数组是 400，单条即单独执行。 */
automationRouter.post('/runs', requireRole(['admin', 'member']), route('automation', async (ctx: AppContext) => {
  const projectId = Number(bodyOf(ctx)?.project_id);
  if (!projectId) return;
  reply(ctx, 202, await automation.startRun(ctx.state.user!, bodyOf(ctx)));
}));

automationRouter.get('/runs', route('automation', async (ctx: AppContext) => {
  const projectId = Number(ctx.query.project_id);
  if (!projectId) return;
  ctx.body = await automation.listRuns(ctx.state.user!, projectId);
}));

automationRouter.get('/runs/:id', route('automation', async (ctx: AppContext) => {
  ctx.body = await automation.getRun(ctx.state.user!, Number(ctx.params.id));
}));

automationRouter.get('/runs/:id/items', route('automation', async (ctx: AppContext) => {
  ctx.body = await automation.listRunItems(ctx.state.user!, Number(ctx.params.id));
}));

automationRouter.post('/runs/:id/cancel', requireRole(['admin', 'member']), route('automation', async (ctx: AppContext) => {
  ctx.body = await automation.cancelRun(ctx.state.user!, Number(ctx.params.id));
}));

/** 只重跑失败项：沿用原运行的冻结快照与环境，仅携带失败/错误的场景。 */
automationRouter.post('/runs/:id/retry-failed', requireRole(['admin', 'member']), route('automation', async (ctx: AppContext) => {
  reply(ctx, 202, await automation.retryFailedRun(ctx.state.user!, Number(ctx.params.id)));
}));

/* —————————————————————————————— 定时任务 —————————————————————————————— */

automationRouter.get('/schedules', route('automation', async (ctx: AppContext) => {
  const projectId = Number(ctx.query.project_id);
  if (!projectId) return;
  ctx.body = await automation.listSchedules(ctx.state.user!, projectId);
}));

automationRouter.post('/schedules', requireRole(['admin', 'member']), route('automation', async (ctx: AppContext) => {
  const projectId = Number(bodyOf(ctx)?.project_id);
  if (!projectId) return;
  reply(ctx, 201, await automation.createSchedule(ctx.state.user!, bodyOf(ctx)));
}));

automationRouter.put('/schedules/:id', requireRole(['admin', 'member']), route('automation', async (ctx: AppContext) => {
  ctx.body = await automation.updateScheduleForActor(ctx.state.user!, Number(ctx.params.id), bodyOf(ctx));
}));

automationRouter.post('/schedules/:id/toggle', requireRole(['admin', 'member']), route('automation', async (ctx: AppContext) => {
  ctx.body = await automation.toggleSchedule(ctx.state.user!, Number(ctx.params.id));
}));

/** 立即执行一次：trigger_type=batch 且不写 schedule_id（不占用定时节拍，照 qualityDigest manual 语义）。 */
automationRouter.post('/schedules/:id/run-now', requireRole(['admin', 'member']), route('automation', async (ctx: AppContext) => {
  reply(ctx, 202, await automation.runScheduleNow(ctx.state.user!, Number(ctx.params.id)));
}));

automationRouter.delete('/schedules/:id', requireRole(['admin', 'member']), route('automation', async (ctx: AppContext) => {
  ctx.body = await automation.deleteScheduleForActor(ctx.state.user!, Number(ctx.params.id));
}));

/** 预览未来 3 次执行时间：表单即时反馈，避免保存后才发现节奏配错。 */
automationRouter.post('/schedules/preview', requireRole(['admin', 'member']), route('automation', async (ctx: AppContext) => {
  const projectId = Number(bodyOf(ctx)?.project_id);
  if (!projectId) return;
  ctx.body = await automation.previewSchedule(ctx.state.user!, bodyOf(ctx));
}));

/* —————————————————————————————— 环境 / 登录态 / 设置（沿用旧域） —————————————————————————————— */

automationRouter.get('/environments', route('automation', async (ctx: AppContext) => {
  ctx.body = await automation.listEnvironments(ctx.state.user!, Number(ctx.query.project_id));
}));

automationRouter.post('/environments', requireRole(['admin', 'member']), route('automation', async (ctx: AppContext) => {
  ctx.body = await automation.createEnvironment(ctx.state.user!, bodyOf(ctx));
}));

automationRouter.get('/environments/:id', requireRole(['admin', 'member']), route('automation', async (ctx: AppContext) => {
  ctx.body = await automation.getEnvironment(ctx.state.user!, Number(ctx.params.id));
}));

automationRouter.put('/environments/:id', requireRole(['admin', 'member']), route('automation', async (ctx: AppContext) => {
  ctx.body = await automation.updateEnvironment(ctx.state.user!, Number(ctx.params.id), bodyOf(ctx));
}));

automationRouter.delete('/environments/:id', requireRole(['admin', 'member']), route('automation', async (ctx: AppContext) => {
  ctx.body = await automation.deleteEnvironmentForActor(ctx.state.user!, Number(ctx.params.id));
}));

automationRouter.get('/projects/:projectId/settings', route('automation', async (ctx: AppContext) => {
  ctx.body = await automation.getProjectSettings(ctx.state.user!, Number(ctx.params.projectId));
}));

automationRouter.put('/projects/:projectId/settings', requireRole(['admin']), route('automation', async (ctx: AppContext) => {
  ctx.body = await automation.saveProjectSettings(
    ctx.state.user!,
    Number(ctx.params.projectId),
    bodyOf(ctx),
  );
}));

/** 登录态资产：脚本内 session.save(name) 写入，运行时按项目默认会话注入 newContext。 */
automationRouter.get('/sessions', route('automation', async (ctx: AppContext) => {
  ctx.body = await automation.listSessions(ctx.state.user!, Number(ctx.query.project_id));
}));

automationRouter.delete('/sessions/:name', requireRole(['admin']), route('automation', async (ctx: AppContext) => {
  ctx.body = await automation.deleteSession(
    ctx.state.user!,
    Number(ctx.query.project_id),
    String(ctx.params.name || ''),
  );
}));

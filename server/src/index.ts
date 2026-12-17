/** 服务端入口：注册中间件、REST 路由、前端静态资源、健康检查和自动备份。 */
import Koa from 'koa';
import compress from 'koa-compress';
import cors from '@koa/cors';
import { authRouter } from './auth.js';
import { asyncDb, DATABASE_DRIVER } from './db.js';
import { runInPermissionScope } from './rbac.js';
import { runInPermissionScopeAsync } from './services/permissionRequestCache.js';
import { appendSlowRequest } from './services/slowRequestLog.js';
import { startOpsHealthScan } from './services/opsHealthScan.js';
import { startRoundScheduleScan } from './services/roundSchedule.js';
import { startPrototypeAutoSync } from './modules/prototypes/index.js';
import { projectsRouter } from './routes/projects.js';
import { casesRouter } from './modules/cases/routes.js';
import { importRouter, defectImportRouter } from './routes/import.js';
import { versionsRouter } from './routes/versions.js';
import { executionRouter } from './modules/execution/routes.js';
import { statsRouter } from './routes/stats.js';
import { aiRouter } from './modules/ai/routes.js';
import { skillsRouter } from './modules/skills/routes.js';
import { mcpRouter } from './modules/mcp/routes.js';
import { openApiRouter } from './routes/openapi.js';
import mcpServerRouter from './mcpServer/index.js';
import { mcpOauthRouter, mcpWellKnownRouter } from './mcpServer/oauth.js';
import { settingsRouter } from './modules/settings/routes.js';
import { apitestDefinitionsRouter } from './modules/apitest/routes/definitions.js';
import { apitestRouter } from './modules/apitest/routes.js';
import { mockRouter } from './routes/mock.js';
import { mockInvokeRouter } from './routes/mockInvoke.js';
import { performanceRouter, recoverPerformanceOnBoot } from './routes/performance.js';
import { organizationsRouter } from './modules/organizations/routes.js';
import { requirementsRouter } from './modules/requirements/routes.js';
import { prototypesRouter } from './modules/prototypes/routes.js';
import { testpointsRouter } from './routes/testpoints.js';
import { reportsRouter } from './routes/reports.js';
import { defectsRouter } from './modules/defects/routes.js';
import { notificationsRouter } from './modules/notifications/routes.js';
import { automationRouter } from './modules/automation/routes.js';
import { recoverInterruptedScenarioRuns, startAutomationScheduleScheduler } from './modules/automation/index.js';
import { collaborationRouter } from './modules/collaboration/routes.js';
import { feishuRouter } from './routes/feishu.js';
import { ensureFeishuBotStarted } from './feishu/bot.js';
import { startFeishuDispatcher } from './feishu/dispatch.js';
import { wecomRouter } from './routes/wecom.js';
import { startWecomDispatcher } from './wecom/dispatch.js';
import { startAutoBackup, startQualityDigestScheduler } from './modules/settings/index.js';
import { startNotificationRetentionScheduler } from './modules/notifications/public.js';
import { startAiUsageRetention } from './modules/ai/index.js';
import { gitlabRouter } from './routes/gitlab.js';
import { coverageRouter } from './routes/coverage.js';
import { gitlabWebhookRouter } from './routes/gitlabWebhook.js';
import { startGitLabSyncScheduler } from './services/gitlab/sync.js';
import workspaceRouter from './routes/workspace.js';
import { caseReviewsRouter } from './routes/caseReviews.js';
import { serveWeb } from './web.js';
import { backfillIdentifierCodes, backfillCaseIdentifiers } from './modules/cases/public.js';
import { resumeRunningCaseGenerationTasks } from './modules/tasks/index.js';
import { errorHandler } from './http/error.js';
import { jsonBody } from './http/body.js';

// 让历史数据和导入数据符合仅使用英文的标识约定。两个回填都是幂等的，数据已正确时不写库。
const backfillStart = Date.now();
// 顺序执行：用例标识依赖项目/模块标识已回填
const codeChanges = await backfillIdentifierCodes();
const identifierChanges = await backfillCaseIdentifiers();
console.log(`[server] 标识回填 ${Date.now() - backfillStart}ms，更新 ${codeChanges + identifierChanges} 行`);

// 内存队列不跨重启：把上次进程遗留的 queued/running 场景运行落为 failed 终态。
const recoveredRuns = await recoverInterruptedScenarioRuns();
if (recoveredRuns) console.log(`[server] 回收服务重启遗留的自动化场景运行 ${recoveredRuns} 个`);

// 接口用例生成任务无断点语义：重启后把孤儿 running 收敛为 failed（通知用户重发）。
try {
  const { recoverStaleApiCaseGenerationTasks } = await import('./modules/apitest/index.js');
  const recoveredApiTasks = await recoverStaleApiCaseGenerationTasks();
  if (recoveredApiTasks) console.log(`[server] 收敛服务重启遗留的接口用例生成任务 ${recoveredApiTasks} 个`);
} catch (error) {
  console.error('[server] 回收接口用例生成任务失败：', error);
}

// 性能压测无断点语义：重启后把孤儿 running 收敛为 error（对齐自动化场景的启动回收）。
try {
  await recoverPerformanceOnBoot();
} catch (error) {
  console.error('[server] 回收性能压测运行失败：', error);
}

// 用例生成任务有批次断点：重启后自动续跑，已成功批次直接复用，不从头重新计费。
try {
  const resumedGenerationTasks = await resumeRunningCaseGenerationTasks();
  if (resumedGenerationTasks) console.log(`[server] 续跑服务重启遗留的用例生成任务 ${resumedGenerationTasks} 个`);
} catch (error) {
  // 恢复失败不能阻断整个服务启动：任务仍可在任务中心看到并按失败/重新发起处理
  console.error('[server] 恢复用例生成任务失败：', error);
}

const app = new Koa();
const PORT = Number(process.env.PORT || 3001);

// 进程级兜底：任何遗漏的 async 拒绝只记日志不退出——单个请求的失败不允许杀死整个服务。
process.on('unhandledRejection', (reason) => {
  console.error('[server] 未处理的 Promise 拒绝：', reason);
});

// 全局异常出口必须最外层：body 解析、鉴权、路由处理器抛出的异常统一在这里分类写响应。
app.use(errorHandler());
app.use(cors());
// 预压缩过的静态资源自带 Content-Encoding，koa-compress 会自动跳过；这里主要覆盖 API JSON 响应。
app.use(compress());
app.use(jsonBody('50mb'));

// 慢请求观测（页面加载性能专项）：响应发送前注入 Server-Timing 供 DevTools 直接核对，
// >500ms 打 warn 留痕并落盘（按天轮转，见 services/slowRequestLog.ts），用于定位并长期
// 守住「页面 2s 内」标准。Koa 在整条中间件链结束后才写出响应，覆写 res.end 仍能测到完整耗时。
const SLOW_REQUEST_MS = 500;
app.use(async (ctx, next) => {
  if (ctx.path === '/health') return next();
  const startedAt = process.hrtime.bigint();
  // headersSent 兜底覆盖流式响应已提前发送的场景，绝不让观测逻辑击杀请求。
  const originalEnd = ctx.res.end.bind(ctx.res) as typeof ctx.res.end;
  ctx.res.end = function endWithTiming(...args: Parameters<typeof ctx.res.end>) {
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
    if (!ctx.res.headersSent) {
      ctx.res.setHeader('Server-Timing', `app;dur=${durationMs.toFixed(1)}`);
    }
    if (durationMs > SLOW_REQUEST_MS) {
      console.warn(`[slow-request] ${ctx.method} ${ctx.originalUrl} -> ${ctx.res.statusCode} ${durationMs.toFixed(0)}ms`);
      appendSlowRequest(ctx.method, ctx.originalUrl, ctx.res.statusCode, durationMs);
    }
    return originalEnd(...args);
  } as typeof ctx.res.end;
  await next();
});

// 权限判定单请求缓存作用域：SQLite 同步函数与 MySQL 异步函数共用同一请求生命周期，
// 请求结束缓存即消亡，任何跨请求的角色/成员变更天然下一请求生效。
app.use(async (_ctx, next) => {
  await runInPermissionScopeAsync(() => runInPermissionScope(() => next()), asyncDb);
});

// 路由实例自带挂载前缀；数组顺序即匹配顺序，未命中的请求继续交给后续路由。
const apiRouters = [
  authRouter,
  projectsRouter,
  casesRouter,
  importRouter,
  defectImportRouter,
  versionsRouter,
  executionRouter,
  statsRouter,
  aiRouter,
  skillsRouter,
  mcpRouter,
  // 开放 API（X-API-Key 鉴权）与对外 MCP Server / OAuth 授权独立于会话路由入口
  openApiRouter,
  mcpServerRouter,
  mcpOauthRouter,
  // OAuth 发现端点必须走站点根路径（客户端按规范探测）
  mcpWellKnownRouter,
  settingsRouter,
  apitestRouter,
  // 接口定义库与用例集合同前缀，但路径不重叠
  apitestDefinitionsRouter,
  requirementsRouter,
  prototypesRouter,
  testpointsRouter,
  reportsRouter,
  defectsRouter,
  notificationsRouter,
  automationRouter,
  performanceRouter,
  organizationsRouter,
  mockRouter,
  gitlabRouter,
  coverageRouter,
  // webhook 无 JWT（GitLab 服务端调用），靠 Secret Token 头校验
  gitlabWebhookRouter,
  collaborationRouter,
  feishuRouter,
  wecomRouter,
  workspaceRouter,
  caseReviewsRouter,
  // Mock 数据面（免 JWT，token 即凭据）必须在 serveWeb 之前
  mockInvokeRouter,
];
for (const router of apiRouters) app.use(router.routes());

app.use(async (ctx, next) => {
  if (ctx.path === '/health') {
    ctx.body = { ok: true };
    return;
  }
  await next();
});

// 前端静态资源与 SPA 回退：注册在 REST 路由之后，避免吞掉 /api 请求。
app.use(serveWeb());

// 未命中的 API 统一 JSON 404：前端拦截器按 JSON 解析，避免拿到 Koa 默认文本 404。
app.use(async (ctx) => {
  if (ctx.path.startsWith('/api/')) {
    ctx.status = 404;
    ctx.body = { error: 'not_found' };
  }
});

app.on('error', (error) => {
  console.error('[server] 未捕获异常：', error);
});

app.listen(PORT, () => {
  console.log(`[server] Test Case Manager API 运行于 http://localhost:${PORT}`);
  if (DATABASE_DRIVER === 'sqlite') {
  startAutoBackup();
} else {
  console.log('[backup] MySQL 驱动：已停用 SQLite 文件级自动备份，请使用 mysqldump/物理备份');
}
  startRoundScheduleScan();
  startPrototypeAutoSync();
  startFeishuDispatcher();
  startWecomDispatcher();
  startQualityDigestScheduler();
  startAutomationScheduleScheduler();
  startNotificationRetentionScheduler();
  startAiUsageRetention();
  startGitLabSyncScheduler();
  startOpsHealthScan();
  void ensureFeishuBotStarted();
});

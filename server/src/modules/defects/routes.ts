/**
 * 缺陷域 HTTP 适配：只做路由注册、鉴权、参数读取与响应赋值。
 * 业务规则、权限校验、审计与事务在 services/defects.ts，数据访问在 repositories/defects.ts。
 */
import Router from '@koa/router';
import type { AppContext } from '../../http/context.js';
import { authRequired } from '../../auth.js';
import { route } from '../../http/route.js';
import { reply } from '../../http/reply.js';
import * as defects from './services/index.js';
import { guardBug } from './routes/helpers.js';
import { attachmentUploadGuard } from '../../http/attachmentUpload.js';
import { registerDefectQueryRoutes } from './routes/query.js';
import { registerPublicDefectShareRoutes } from './routes/share.js';
import { registerDefectLinkRoutes } from './routes/links.js';
import { registerDefectCommentRoutes } from './routes/comments.js';
import { registerDefectAiRoutes } from './routes/ai.js';
import { registerDefectQualityRoutes } from './routes/quality.js';
import { registerZentaoRoutes } from './routes/zentao.js';
import { registerDefectShareCommandRoutes } from './routes/shareCommands.js';

const ACTIVE_ROLES = ['admin', 'member'];

export const defectsRouter = new Router({ prefix: '/api/defects' });
registerPublicDefectShareRoutes(defectsRouter);

defectsRouter.use(authRequired);
registerDefectQueryRoutes(defectsRouter);
registerDefectLinkRoutes(defectsRouter);
registerDefectCommentRoutes(defectsRouter);
registerDefectAiRoutes(defectsRouter);
registerDefectQualityRoutes(defectsRouter);
registerZentaoRoutes(defectsRouter);
registerDefectShareCommandRoutes(defectsRouter);

defectsRouter.post('/', route('defects', async (ctx: AppContext) => {
  const body = ctx.request.body || {};
  // 手工建单的项目级权限：authRequired 只校验项目可见性，bug.create 必须显式校验。
  if (!(await guardBug(ctx, 'bug.create', Number(body.project_id)))) return;
  ctx.body = await defects.createDefect(body, ctx.state.user);
}));

defectsRouter.get('/from-execution/:id', route('defects', async (ctx: AppContext) => {
  ctx.body = await defects.getDefectFromExecutionPreview(ctx.state.user, Number(ctx.params.id));
}));

defectsRouter.post('/from-execution', route('defects', async (ctx: AppContext) => {
  ctx.body = await defects.createDefectFromExecution(ctx.state.user, ctx.request.body || {});
}));

defectsRouter.get('/:id/link-options', route('defects', async (ctx: AppContext) => {
  ctx.body = await defects.getDefectLinkOptions(ctx.state.user, Number(ctx.params.id));
}));

defectsRouter.patch('/batch', route('defects', async (ctx: AppContext) => {
  ctx.body = await defects.batchUpdateDefects(ctx.state.user, ctx.request.body || {});
}));

defectsRouter.post('/batch/transition', route('defects', async (ctx: AppContext) => {
  ctx.body = await defects.batchTransitionDefects(ctx.state.user, ctx.request.body || {});
}));

defectsRouter.post('/:id/merge', route('defects', async (ctx: AppContext) => {
  ctx.body = await defects.mergeDefects(ctx.state.user, Number(ctx.params.id), ctx.request.body || {});
}));

defectsRouter.post('/:id/subscribers', route('defects', async (ctx: AppContext) => {
  ctx.body = await defects.addDefectSubscribers(ctx.state.user, Number(ctx.params.id), ctx.request.body || {});
}));

defectsRouter.get('/quality-gate', route('defects', async (ctx: AppContext) => {
  ctx.body = await defects.getQualityGate(ctx.state.user, ctx.query.project_id);
}));

defectsRouter.get('/:id/sla', route('defects', async (ctx: AppContext) => {
  ctx.body = await defects.getDefectSla(ctx.state.user, Number(ctx.params.id));
}));

defectsRouter.get('/:id/audit', route('defects', async (ctx: AppContext) => {
  ctx.body = await defects.getDefectAudit(ctx.state.user, Number(ctx.params.id));
}));

/** Workflow timeline used by the detail workspace and integrations. */
defectsRouter.get('/:id/flow', route('defects', async (ctx: AppContext) => {
  ctx.body = await defects.getDefectFlow(ctx.state.user, Number(ctx.params.id));
}));

defectsRouter.get('/export', route('defects', async (ctx: AppContext) => {
  const result = await defects.exportDefects(ctx.state.user, ctx.query as Record<string, any>);
  ctx.set('Content-Type', result.contentType);
  ctx.set('Content-Disposition', result.contentDisposition);
  ctx.body = result.body;
}));

defectsRouter.get('/:id/watchers', route('defects', async (ctx: AppContext) => {
  ctx.body = await defects.getDefectWatchers(ctx.state.user, Number(ctx.params.id));
}));

defectsRouter.post('/:id/watchers', route('defects', async (ctx: AppContext) => {
  ctx.body = await defects.addDefectWatcher(ctx.state.user, Number(ctx.params.id), ctx.request.body || {});
}));

defectsRouter.delete('/:id/watchers/:userId', route('defects', async (ctx: AppContext) => {
  ctx.body = await defects.removeDefectWatcher(ctx.state.user, Number(ctx.params.id), Number(ctx.params.userId));
}));

// 缺陷软删除（仅平台管理员）：编号不回收、关联数据与附件全部保留，可随时恢复。
// 项目成员的误建数据请走「无效 / 重复」关闭流程，删除是平台兜底手段。
defectsRouter.delete('/:id', route('defects', async (ctx: AppContext) => {
  ctx.body = await defects.deleteDefect(ctx.state.user, Number(ctx.params.id));
}));

defectsRouter.post('/:id/restore', route('defects', async (ctx: AppContext) => {
  ctx.body = await defects.restoreDefect(ctx.state.user, Number(ctx.params.id));
}));

defectsRouter.get('/:id', route('defects', async (ctx: AppContext) => {
  ctx.body = await defects.getDefectForActor(ctx.state.user, Number(ctx.params.id));
}));

defectsRouter.get('/:id/neighbors', route('defects', async (ctx: AppContext) => {
  ctx.body = await defects.getDefectNeighbors(ctx.state.user, Number(ctx.params.id));
}));

defectsRouter.post('/:id/attachments', attachmentUploadGuard, route('defects', async (ctx: AppContext) => {
  if (!ctx.request.file) return reply(ctx, 400, { error: '上传失败' });
  ctx.body = await defects.uploadDefectAttachment(ctx.state.user, Number(ctx.params.id), {
    originalName: ctx.request.file.originalname,
    storageKey: ctx.request.file.filename,
    mime: ctx.request.file.mimetype || null,
    size: ctx.request.file.size ?? null,
  });
}));

defectsRouter.delete('/:id/attachments/:attachmentId', route('defects', async (ctx: AppContext) => {
  ctx.body = await defects.deleteDefectAttachment(ctx.state.user, Number(ctx.params.id), Number(ctx.params.attachmentId));
}));

defectsRouter.post('/:id/transitions', route('defects', async (ctx: AppContext) => {
  ctx.body = await defects.transitionDefectRoute(ctx.state.user, Number(ctx.params.id), ctx.request.body || {});
}));

/* ---------------- 缺陷回归验证联动（P0） ---------------- */

/** 发起回归可用的关联用例（生效状态），供前端弹窗预览。 */
defectsRouter.get('/:id/regression/cases', route('defects', async (ctx: AppContext) => {
  ctx.body = await defects.getDefectRegressionCases(ctx.state.user, Number(ctx.params.id));
}));

/** 从缺陷发起回归验证：关联用例固化为 scope_source='regression' 轮次（execution.write 门禁）。 */
defectsRouter.post('/:id/regression', route('defects', async (ctx: AppContext) => {
  ctx.body = await defects.createDefectRegression(ctx.state.user, Number(ctx.params.id), ctx.request.body || {});
}));

/** 该缺陷发起过的回归轮次列表（详情页展示）。 */
defectsRouter.get('/:id/regression/rounds', route('defects', async (ctx: AppContext) => {
  ctx.body = await defects.getDefectRegressionRounds(ctx.state.user, Number(ctx.params.id));
}));

defectsRouter.patch('/:id', route('defects', async (ctx: AppContext) => {
  ctx.body = await defects.patchDefect(ctx.state.user, Number(ctx.params.id), ctx.request.body || {});
}));

/** 既有服务端调用方（MCP/AI/Bot）继续从路由模块导入这两个用例入口。 */
export { createDefect, transitionDefect } from './services/index.js';
export type { DefectInput } from './services/index.js';

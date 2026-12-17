/** Requirement route composition. */
import Router from '@koa/router';
import type { AppContext } from '../../http/context.js';
import type { Next } from 'koa';
import { authRequired } from '../../auth.js';
import { registerRequirementAnalysisRoutes } from './routes/analysis.js';
import { registerRequirementAnnotationRoutes } from './routes/annotations.js';
import { registerRequirementAuditRoutes } from './routes/audit.js';
import { registerRequirementCommentRoutes } from './routes/comments.js';
import { registerRequirementDocumentRoutes } from './routes/documents.js';
import { registerRequirementFixPlanRoutes } from './routes/fixplan.js';
import { registerRequirementPointRoutes } from './routes/points.js';
import { registerRequirementPointQualityRoutes } from './routes/quality.js';
import { registerRequirementPolishRoutes } from './routes/polish.js';
import { registerRequirementScenarioRoutes } from './routes/scenarios.js';
import { registerRequirementTransferRoutes } from './routes/transfer.js';
import { route } from '../../http/route.js';
import * as requirements from './services/documents.js';

export const requirementsRouter = new Router({ prefix: '/api/requirements' });
requirementsRouter.use(authRequired);
// 以需求文档 id 寻址的子路由统一走成员守卫：文档存在但访问者非成员时按 404 处理（不泄露存在性）；
// 文档不存在时放行给子路由自身的 404 分支，保持既有错误契约。
requirementsRouter.use('/:id', async (ctx: AppContext, next: Next) => {
  await requirements.assertRequirementVisible(ctx.state.user!.id, Number(ctx.params.id));
  await next();
});
registerRequirementAnalysisRoutes(requirementsRouter);
registerRequirementDocumentRoutes(requirementsRouter);
registerRequirementPointRoutes(requirementsRouter);
registerRequirementPointQualityRoutes(requirementsRouter);
registerRequirementPolishRoutes(requirementsRouter);
registerRequirementScenarioRoutes(requirementsRouter);
registerRequirementCommentRoutes(requirementsRouter);
registerRequirementAnnotationRoutes(requirementsRouter);
registerRequirementAuditRoutes(requirementsRouter);
registerRequirementFixPlanRoutes(requirementsRouter);
registerRequirementTransferRoutes(requirementsRouter);

// 文档详情（lite 列表不下发 raw_content，前端选中文档后按需取此端点补齐原文）。
// 必须注册在全部子路径模块之后：/:id 是单段通配，若先注册会把 /points-all、/scenarios-overview 等静态前缀当成文档 id 截获（曾致用例库页弹「需求文档不存在」）。
// 与列表完整模式同口径（r.* + 端名），守卫与非成员 404 同形（不泄露存在性）。
requirementsRouter.get('/:id', route('requirements', async (ctx: AppContext) => {
  ctx.body = await requirements.getRequirementDetail(ctx.state.user!.id, Number(ctx.params.id));
}));

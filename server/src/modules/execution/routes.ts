/**
 * 执行轮次、结果提交、历史记录和附件处理：HTTP 适配层。
 * 只做参数读取、错误负载映射与响应赋值；业务规则在 services/execution.ts，
 * SQL 在 repositories/execution.ts。子路由注册顺序保持原样。
 */
import Router from '@koa/router';
import type { AppContext } from '../../http/context.js';
import { route } from '../../http/route.js';
import { authRequired } from '../../auth.js';
import { reply } from '../../http/reply.js';
import { RoundWriteError } from './services/roundWrite.js';
import { ExecutionRecordError, type RecordExecutionInput } from './services/index.js';
import * as execution from './services/index.js';
import { registerExecutionAttachmentRoutes } from './routes/attachments.js';
import { attachmentFileReferenced, unlinkAttachmentFile } from './services/attachmentFiles.js';
import { registerExecutionCaseMaintenanceRoutes } from './routes/caseMaintenance.js';
import { registerExecutionCaseAiMaintainRoutes } from './routes/caseAiMaintain.js';
import { registerExecutionCaseDefectRoutes } from './routes/caseDefect.js';
import { registerExecutionBackfillRoutes } from './routes/backfill.js';
import { registerExecutionQueryRoutes } from './routes/query.js';

export const executionRouter = new Router({ prefix: '/api/execution' });

executionRouter.use(authRequired);
registerExecutionQueryRoutes(executionRouter);
registerExecutionAttachmentRoutes(executionRouter);
registerExecutionCaseMaintenanceRoutes(executionRouter);
registerExecutionCaseAiMaintainRoutes(executionRouter);
registerExecutionCaseDefectRoutes(executionRouter);
registerExecutionBackfillRoutes(executionRouter);

executionRouter.post('/rounds', route('execution', async (ctx: AppContext) => {
  ctx.body = await execution.createRound(ctx.state.user, ctx.request.body || {});
}));

executionRouter.get('/rounds/:id', route('execution', async (ctx: AppContext) => {
  ctx.body = await execution.getRoundDetail(ctx.state.user, Number(ctx.params.id));
}));

executionRouter.patch('/rounds/:id', route('execution', async (ctx: AppContext) => {
  try {
    ctx.body = await execution.updateRoundPlan(ctx.state.user!, Number(ctx.params.id), ctx.request.body || {});
  } catch (error) {
    if (error instanceof RoundWriteError) {
      reply(ctx, error.status, error.payload);
      return;
    }
    throw error;
  }
}));

executionRouter.get('/rounds/:id/drafts/:caseId', route('execution', async (ctx: AppContext) => {
  ctx.body = await execution.getDraft(ctx.state.user, Number(ctx.params.id), Number(ctx.params.caseId));
}));

executionRouter.put('/rounds/:id/drafts/:caseId', route('execution', async (ctx: AppContext) => {
  ctx.body = await execution.saveDraft(
    ctx.state.user,
    Number(ctx.params.id),
    Number(ctx.params.caseId),
    ctx.request.body || {},
  );
}));

executionRouter.delete('/rounds/:id/drafts/:caseId', route('execution', async (ctx: AppContext) => {
  ctx.body = await execution.removeDraft(ctx.state.user, Number(ctx.params.id), Number(ctx.params.caseId));
}));

executionRouter.get('/rounds/:id/summary', route('execution', async (ctx: AppContext) => {
  ctx.body = await execution.getRoundSummary(ctx.state.user, Number(ctx.params.id));
}));

executionRouter.get('/rounds/:id/records/:caseId', route('execution', async (ctx: AppContext) => {
  ctx.body = await execution.getLatestCaseRecord(
    ctx.state.user,
    Number(ctx.params.id),
    Number(ctx.params.caseId),
    ctx.query.endpoint_id,
  );
}));

executionRouter.get('/cases/:caseId/history', route('execution', async (ctx: AppContext) => {
  ctx.body = await execution.getCaseHistory(
    ctx.state.user,
    Number(ctx.params.caseId),
    ctx.query.endpoint_id,
  );
}));

executionRouter.delete('/records/:id', route('execution', async (ctx: AppContext) => {
  const outcome = await execution.deleteRecord(ctx.state.user, Number(ctx.params.id));
  for (const attachment of outcome.attachments) {
    const stored = String(attachment.stored_name || '');
    if (!stored) continue;
    // 记录先标记删除，再按引用计数决定是否物理删除——缺陷附件仍引用同一文件时保留。
    if (await attachmentFileReferenced(stored)) continue;
    unlinkAttachmentFile(stored);
  }
  ctx.body = {
    ok: true,
    case_id: outcome.case_id,
    round_id: outcome.round_id,
    removed_files: outcome.attachments.length,
  };
}));

executionRouter.post('/records', route('execution', async (ctx: AppContext) => {
  // 落库内核在 services/executionRecordWrite：手动提交与 AI 回填草稿「应用」共用同一套校验与状态机
  try {
    ctx.body = await execution.submitRecord(ctx.state.user!, (ctx.request.body || {}) as RecordExecutionInput);
  } catch (error) {
    if (error instanceof ExecutionRecordError) {
      reply(ctx, error.status, error.payload);
      return;
    }
    throw error;
  }
}));

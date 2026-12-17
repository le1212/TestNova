/**
 * AI 执行回填草稿 REST 路由：执行页审核卡的数据源与人审入口。
 *
 * AI 提议走 MCP（propose_execution_backfill 工具）；这里只提供人工侧动作：
 * 列表（execution.read）与应用/拒绝（execution.write），权限校验在服务内同源执行。
 */
import Router from '@koa/router';
import type { AppContext } from '../../../http/context.js';
import { canAccessProjectAsync, hasPermissionAsync } from '../../../rbac.js';
import { findRoundWithProject } from '../services/access.js';
import { logAudit } from '../../platform/public.js';
import {
  applyBackfillDraft,
  applyPendingBackfillDrafts,
  rejectBackfillDraft,
  rejectPendingBackfillDrafts,
  listBackfillDrafts,
  BackfillDraftError,
} from '../services/index.js';
import { reply } from '../../../http/reply.js';

export function registerExecutionBackfillRoutes(router: Router): void {
  /** 服务层 BackfillDraftError → HTTP（code 与文案服务内定，路由只做映射）。 */
  const mapError = (error: unknown, ctx: AppContext): boolean => {
    if (error instanceof BackfillDraftError) {
      reply(ctx, error.status, { error: error.code, message: error.message });
      return true;
    }
    return false;
  };

  /** 捕获异步异常统一兜底，避免悬死请求（守卫门禁历史教训）。 */
  const guarded = (handler: (ctx: AppContext) => void | Promise<void>) =>
    async (ctx: AppContext) => {
      try {
        await handler(ctx);
      } catch (error) {
        if (!mapError(error, ctx)) throw error;
      }
    };

  /** 轮次级权限守卫：不存在与非成员同形 404（不泄露存在性），本项目内缺权限码才 403。 */
  const roundAllowed = async (
    ctx: AppContext,
    roundId: number,
    permission: 'execution.read' | 'execution.write',
  ): Promise<boolean> => {
    const round = await findRoundWithProject(roundId);
    if (!round || !(await canAccessProjectAsync(ctx.state.user!.id, round.project_id))) {
      reply(ctx, 404, { error: 'round_not_found', message: '轮次不存在' });
      return false;
    }
    if (!(await hasPermissionAsync(ctx.state.user!.id, permission, round.project_id))) {
      reply(ctx, 403, { error: 'permission_denied', message: `缺少权限：${permission}` });
      return false;
    }
    return true;
  };

  router.get('/backfill-drafts', guarded(async (ctx: AppContext) => {
    const roundId = Number(ctx.query.round_id);
    if (!roundId) {
      reply(ctx, 400, { error: '缺少轮次 ID' });
      return;
    }
    // 读门禁：草稿含用例标题与判定理由，必须与执行页同口径（execution.read + 项目成员）
    if (!await roundAllowed(ctx, roundId, 'execution.read')) return;
    const drafts = await listBackfillDrafts(roundId, { status: ctx.query.status ? String(ctx.query.status) : undefined });
    ctx.body = { drafts };
  }));

  router.post('/backfill-drafts/apply-pending', guarded(async (ctx: AppContext) => {
    const roundId = Number((ctx.request.body || {}).round_id);
    if (!roundId) {
      reply(ctx, 400, { error: 'round_required', message: '缺少轮次 ID' });
      return;
    }
    if (!await roundAllowed(ctx, roundId, 'execution.write')) return;
    const outcome = await applyPendingBackfillDrafts(roundId, ctx.state.user!);
    logAudit(ctx.state.user!.display_name || ctx.state.user!.username, 'backfill_draft_apply_all', `round:${roundId}`, `批量应用 AI 回填草稿：成功 ${outcome.applied}/${outcome.total} 条`);
    ctx.body = outcome;
  }));

  router.post('/backfill-drafts/reject-pending', guarded(async (ctx: AppContext) => {
    const body = (ctx.request.body || {}) as { round_id?: number; reason?: string };
    const roundId = Number(body.round_id);
    if (!roundId) {
      reply(ctx, 400, { error: 'round_required', message: '缺少轮次 ID' });
      return;
    }
    if (!await roundAllowed(ctx, roundId, 'execution.write')) return;
    const outcome = await rejectPendingBackfillDrafts(roundId, ctx.state.user!, String(body.reason || '').trim());
    logAudit(ctx.state.user!.display_name || ctx.state.user!.username, 'backfill_draft_reject_all', `round:${roundId}`, `批量拒绝 AI 回填草稿：${outcome.rejected}/${outcome.total} 条`);
    ctx.body = outcome;
  }));

  router.post('/backfill-drafts/:id/apply', guarded(async (ctx: AppContext) => {
    const draftId = Number(ctx.params.id);
    if (!draftId) {
      reply(ctx, 400, { error: 'draft_not_found', message: '回填草稿不存在' });
      return;
    }
    const body = (ctx.request.body || {}) as { expected_version_no?: number; note?: string };
    const outcome = await applyBackfillDraft(draftId, ctx.state.user!, {
      ...(body.expected_version_no !== undefined ? { expected_version_no: Number(body.expected_version_no) } : {}),
      ...(body.note ? { note: String(body.note) } : {}),
    });
    logAudit(ctx.state.user!.display_name || ctx.state.user!.username, 'backfill_draft_apply', `draft:${draftId}`, `应用 AI 回填草稿为执行记录 ${outcome.recordId}`);
    ctx.body = { id: outcome.recordId, current_state: outcome.state, record: outcome.record };
  }));

  router.post('/backfill-drafts/:id/reject', guarded(async (ctx: AppContext) => {
    const draftId = Number(ctx.params.id);
    if (!draftId) {
      reply(ctx, 400, { error: 'draft_not_found', message: '回填草稿不存在' });
      return;
    }
    const rejectReason = String((ctx.request.body || {}).reason || '').trim();
    await rejectBackfillDraft(draftId, ctx.state.user!, rejectReason);
    logAudit(ctx.state.user!.display_name || ctx.state.user!.username, 'backfill_draft_reject', `draft:${draftId}`, rejectReason ? `拒绝 AI 回填草稿：${rejectReason}` : '拒绝 AI 回填草稿');
    ctx.body = { ok: true };
  }));

}

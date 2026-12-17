/**
 * 执行期间维护用例内容：更新用例库，并按需同步当前轮次未执行快照。
 * 权限：execution.write（执行中操作）+ case.write 且为用例负责人/管理员（内容修改）。
 */
import Router from '@koa/router';
import type { AppContext } from '../../../http/context.js';
import { logAudit } from '../../platform/public.js';
import { scheduleProjectIndex } from '../../../ai/rag.js';
import {
  ExecutionCaseMaintenanceError,
  getMaintenanceStatusForRoute,
  maintainExecutionCaseForRoute,
  undoExecutionCaseMaintenanceForRoute,
} from '../services/index.js';
import { logCaseAction, toCaseFieldChanges } from '../../../modules/cases/index.js';
import { guardMaintenanceTarget, parseMaintenanceIds } from './maintenanceAccess.js';
import { reply } from '../../../http/reply.js';

export function registerExecutionCaseMaintenanceRoutes(router: Router): void {
  router.put('/rounds/:roundId/cases/:caseId/content', async (ctx: AppContext) => {
    const ids = parseMaintenanceIds(ctx);
    if (!ids) return;
    const { roundId, caseId } = ids;
    const target = await guardMaintenanceTarget(ctx, roundId, caseId);
    if (!target) return;
    const { user, version } = target;
    const rawSuggestionId = ctx.request.body?.suggestion_id;
    const suggestionId = rawSuggestionId === null || rawSuggestionId === undefined || rawSuggestionId === ''
      ? null
      : Number(rawSuggestionId);
    if (suggestionId !== null && (!Number.isInteger(suggestionId) || suggestionId <= 0)) {
      reply(ctx, 400, { error: 'AI 改进稿 ID 非法' });
      return;
    }

    try {
      const result = await maintainExecutionCaseForRoute({
        roundId,
        caseId,
        title: ctx.request.body?.title,
        precondition: ctx.request.body?.precondition,
        steps: ctx.request.body?.steps,
        expected: ctx.request.body?.expected,
        syncRoundSnapshot: ctx.request.body?.sync_round_snapshot === true,
        expectedUpdatedAt: ctx.request.body?.expected_updated_at ? String(ctx.request.body.expected_updated_at) : null,
        suggestionId,
        appliedByUserId: user.id,
        userName: user.display_name || user.username,
      });
      const changes = toCaseFieldChanges(result.changes);
      const labels = changes.map((change) => change.label).join('、');
      if (changes.length) {
        await logCaseAction(
          caseId,
          user,
          'execution_maintain',
          `执行中维护了 ${labels}${result.snapshot_synced ? '（同步本轮未执行快照）' : ''}`,
          changes
        );
      }
      logAudit(
        user.display_name || user.username,
        'execution_case_maintain',
        `case:${caseId}`,
        `在第 #${roundId} 轮执行中维护用例${changes.length ? `：${labels}` : '：同步轮次快照'}` +
          `${result.snapshot_synced ? '；已同步本轮未执行快照' : '；仅更新用例库'}` +
          `${result.suggestion_applied ? '；已应用 AI 一键维护稿' : ''}`
      );
      scheduleProjectIndex(version.project_id);
      ctx.body = { ok: true, ...result, changes };
    } catch (error: unknown) {
      if (error instanceof ExecutionCaseMaintenanceError) {
        const status = error.code === 'round_not_found' || error.code === 'case_not_found'
          ? 404
          : error.code === 'invalid' || error.code === 'case_not_in_round'
            ? 400
            : 409;
        reply(ctx, status, { error: error.message, code: error.code, ...error.details });
        return;
      }
      console.error(`[execution-case-maintain] 轮次 ${roundId} 用例 ${caseId} 保存失败：`, error);
      reply(ctx, 500, { error: '保存用例失败，请稍后重试' });
    }
  });

  router.get('/rounds/:roundId/cases/:caseId/maintenance-status', async (ctx: AppContext) => {
    const ids = parseMaintenanceIds(ctx);
    if (!ids) return;
    const { roundId, caseId } = ids;
    if (!(await guardMaintenanceTarget(ctx, roundId, caseId))) return;
    ctx.body = await getMaintenanceStatusForRoute(roundId, caseId);
  });

  router.post('/rounds/:roundId/cases/:caseId/undo-maintenance', async (ctx: AppContext) => {
    const ids = parseMaintenanceIds(ctx);
    if (!ids) return;
    const { roundId, caseId } = ids;
    const target = await guardMaintenanceTarget(ctx, roundId, caseId);
    if (!target) return;
    const { user, version } = target;
    try {
      const result = await undoExecutionCaseMaintenanceForRoute({
        roundId,
        caseId,
        userId: user.id,
        userName: user.display_name || user.username,
      });
      const changes = toCaseFieldChanges(result.changes);
      if (changes.length) {
        await logCaseAction(
          caseId,
          user,
          'execution_maintain_undo',
          `撤销上次维护${result.snapshot_restored ? '（含轮次快照）' : ''}`,
          changes
        );
      }
      logAudit(
        user.display_name || user.username,
        'execution_case_maintain_undo',
        `case:${caseId}`,
        `在第 #${roundId} 轮撤销上次维护${result.snapshot_restored ? '；已恢复轮次快照' : '；仅恢复用例库'}`
      );
      scheduleProjectIndex(version.project_id);
      ctx.body = { ok: true, ...result, changes };
    } catch (error: unknown) {
      if (error instanceof ExecutionCaseMaintenanceError) {
        const status = error.code === 'no_maintenance' || error.code === 'round_not_found' || error.code === 'case_not_found'
          ? 404
          : error.code === 'invalid'
            ? 400
            : 409;
        reply(ctx, status, { error: error.message, code: error.code });
        return;
      }
      console.error(`[execution-case-maintain] 轮次 ${roundId} 用例 ${caseId} 撤销失败：`, error);
      reply(ctx, 500, { error: '撤销维护失败，请稍后重试' });
    }
  });
}

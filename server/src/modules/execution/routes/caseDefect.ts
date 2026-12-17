/**
 * 执行页「疑似缺陷」一键建缺陷：复用缺陷创建的完整关联逻辑
 * （用例、执行记录、版本、需求点），负责人默认当前维护人。
 */
import Router from '@koa/router';
import type { AppContext } from '../../../http/context.js';
import { hasPermissionAsync } from '../../../rbac.js';
import { logAudit } from '../../platform/public.js';
import { findExecutionRecordInRound } from '../services/access.js';
import { createDefect } from '../../../modules/defects/index.js';
import { guardMaintenanceTarget, parseMaintenanceIds } from './maintenanceAccess.js';
import { reply } from '../../../http/reply.js';

const SEVERITIES = ['low', 'medium', 'high', 'critical'];
const PRIORITIES = ['P0', 'P1', 'P2', 'P3'];
const MAX_TITLE_CHARS = 500;
const MAX_DESCRIPTION_CHARS = 20_000;

export function registerExecutionCaseDefectRoutes(router: Router): void {
  router.post('/rounds/:roundId/cases/:caseId/defect', async (ctx: AppContext) => {
    const ids = parseMaintenanceIds(ctx);
    if (!ids) return;
    const { roundId, caseId } = ids;
    const target = await guardMaintenanceTarget(ctx, roundId, caseId);
    if (!target) return;
    const { user, round, version, caseRow } = target;
    if (!await hasPermissionAsync(user.id, 'bug.create', version.project_id)) {
      reply(ctx, 403, { error: 'permission_denied', permission: 'bug.create' });
      return;
    }

    const title = String(ctx.request.body?.title || '').trim();
    if (!title) {
      reply(ctx, 400, { error: '缺陷标题不能为空' });
      return;
    }
    if (title.length > MAX_TITLE_CHARS) {
      reply(ctx, 400, { error: `缺陷标题最多 ${MAX_TITLE_CHARS} 字` });
      return;
    }
    const description = String(ctx.request.body?.description || '');
    if (description.length > MAX_DESCRIPTION_CHARS) {
      reply(ctx, 400, { error: `缺陷描述最多 ${MAX_DESCRIPTION_CHARS} 字` });
      return;
    }
    const severity = SEVERITIES.includes(String(ctx.request.body?.severity)) ? String(ctx.request.body.severity) : 'medium';
    const priority = PRIORITIES.includes(String(ctx.request.body?.priority)) ? String(ctx.request.body.priority) : 'P2';

    const rawRecordId = ctx.request.body?.record_id;
    const recordId = rawRecordId === null || rawRecordId === undefined || rawRecordId === ''
      ? null
      : Number(rawRecordId);
    if (recordId !== null) {
      if (!Number.isInteger(recordId) || recordId <= 0) {
        reply(ctx, 400, { error: '执行记录 ID 非法' });
        return;
      }
      const record = await findExecutionRecordInRound(recordId, caseId, roundId);
      if (!record) {
        reply(ctx, 400, { error: '执行记录不属于该用例或当前轮次' });
        return;
      }
    }

    const aiNotes = Array.isArray(ctx.request.body?.ai_notes)
      ? ctx.request.body.ai_notes.map((note: unknown) => String(note || '').trim()).filter(Boolean).slice(0, 10)
      : [];
    const instruction = String(ctx.request.body?.instruction || '').trim().slice(0, 2000);

    try {
      const detail = await createDefect({
        project_id: version.project_id,
        title,
        description,
        severity,
        priority,
        defect_type: 'functional',
        environment: [version.name, round.name].filter(Boolean).join(' / ') || null,
        assignee_user_id: user.id,
        case_ids: [caseId],
        exec_record_ids: recordId ? [recordId] : [],
        version_ids: [version.id],
        requirement_point_id: caseRow.requirement_point_id || null,
        relation_type: 'found_by',
        found_in_version_id: version.id,
        snapshot: {
          round_id: roundId,
          case_id: caseId,
          case_title: caseRow.title,
          instruction,
          ai_notes: aiNotes,
        },
      }, user, 'execution');
      logAudit(
        user.display_name || user.username,
        'execution_case_defect_create',
        `case:${caseId}`,
        `执行页创建缺陷 ${detail?.defect_no || detail?.id}${recordId ? `（关联执行记录 #${recordId}）` : ''}`
      );
      ctx.body = { ok: true, id: detail?.id, defect_no: detail?.defect_no, title: detail?.title };
    } catch (error: unknown) {
      console.error(`[execution-case-defect] 轮次 ${roundId} 用例 ${caseId} 创建缺陷失败：`, error);
      reply(ctx, 400, { error: error instanceof Error ? error.message : '创建缺陷失败' });
    }
  });
}

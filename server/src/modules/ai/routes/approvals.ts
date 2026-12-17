/** 高风险工具的审批接口：流式对话中的审批卡片据此回传决定。 */
import Router from '@koa/router';
import type { AppContext } from '../../../http/context.js';
import { requireRole } from '../../../auth.js';
import { decideApproval, getApproval } from '../../../ai/approvals.js';
import { reply } from '../../../http/reply.js';

const NORMALIZE_ROLES = ['admin', 'member'];
/** 审批 ID 由 randomUUID 生成；先做格式校验，避免把任意字符串带进查询。 */
const APPROVAL_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function registerAiApprovalRoutes(router: Router): void {
  router.get('/approvals/:id', async (ctx: AppContext) => {
    const id = String(ctx.params.id || '');
    if (!APPROVAL_ID_RE.test(id)) {
      reply(ctx, 400, { error: '审批 ID 格式不正确' });
      return;
    }
    const row = await getApproval(id, ctx.state.user?.id);
    if (!row) {
      reply(ctx, 404, { error: '审批记录不存在或无权查看' });
      return;
    }
    ctx.body = {
      id: row.id,
      tool_name: row.tool_name,
      risk: row.risk,
      status: row.status,
      reason: row.reason,
      created_at: row.created_at,
      decided_at: row.decided_at,
    };
  });

  router.post('/approvals/:id/decision', requireRole(NORMALIZE_ROLES), async (ctx: AppContext) => {
    const id = String(ctx.params.id || '');
    if (!APPROVAL_ID_RE.test(id)) {
      reply(ctx, 400, { error: '审批 ID 格式不正确' });
      return;
    }
    if (typeof ctx.request.body?.approved !== 'boolean') {
      reply(ctx, 400, { error: '缺少审批结论' });
      return;
    }
    const reason = typeof ctx.request.body?.reason === 'string' ? ctx.request.body.reason.slice(0, 500) : '';
    const result = await decideApproval(
      id,
      ctx.state.user?.id,
      ctx.request.body.approved,
      reason,
      ctx.state.user?.display_name || ctx.state.user?.username || '',
    );
    if (!result.ok) {
      if (result.error === 'not_found') {
        reply(ctx, 404, { error: '审批记录不存在' });
        return;
      }
      if (result.error === 'forbidden') {
        reply(ctx, 403, { error: '只能处理自己发起的审批' });
        return;
      }
      reply(ctx, 409, { error: result.status === 'expired' ? '审批已超时，操作未执行' : '该审批已处理，请勿重复提交', status: result.status });
      return;
    }
    ctx.body = { ok: true, status: result.status };
  });
}

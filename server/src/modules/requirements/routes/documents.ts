/** Requirement document routes. */
import Router from '@koa/router';
import type { AppContext } from '../../../http/context.js';
import { requireRole } from '../../../auth.js';
import { ApiError } from '../../../errors.js';
import { applyRequirementOutline } from '../services/outline.js';
import {
  outlineSummary,
  rawContentInput,
  rawContentLimitError,
  createRequirementDocumentForRoute,
  updateRequirementDocumentForRoute,
  RequirementWriteError,
} from '../services/writeApi.js';
import {
  findRequirementContext,
  generateRequirementRawFromPoints,
  listRequirementDocuments,
  requirementEndpointConflicts,
  requirementEndpointReview,
} from '../services/documents.js';
import {
  deleteRequirementDocumentById,
  requirementDeleteImpactById,
} from '../services/documentDeletion.js';
import {
  auditRequirementPrototypesForProject,
  previewRequirementPrototypeRepair,
  repairRequirementPrototype,
} from '../services/mixedDocs.js';
import { reply } from '../../../http/reply.js';
import { route } from '../../../http/route.js';

export function registerRequirementDocumentRoutes(router: Router): void {
  router.get('/', route('requirements', async (ctx: AppContext) => {
    const pid = Number(ctx.query.project_id);
    ctx.body = await listRequirementDocuments(ctx.state.user!.id, pid, ctx.query.lite === '1');
  }));

  /**
   * 端归属待确认清单：文档尚未标端时，给出可解释的建议（文档名命中最优先，其次该文档下用例覆盖的端）。
   * 一份文档一次确认，避免逐点维护。
   */
  router.get('/endpoint-review', route('requirements', async (ctx: AppContext) => {
    const pid = Number(ctx.query.project_id);
    if (!pid) { reply(ctx, 400, { error: '缺少项目 ID' }); return; }
    ctx.body = await requirementEndpointReview(ctx.state.user!.id, pid);
  }));

  /** 端冲突清单：文档已标端，但该文档下的需求点用例覆盖了「不含文档端」的其他端。 */
  router.get('/endpoint-conflicts', route('requirements', async (ctx: AppContext) => {
    const pid = Number(ctx.query.project_id);
    if (!pid) { reply(ctx, 400, { error: '缺少项目 ID' }); return; }
    ctx.body = await requirementEndpointConflicts(ctx.state.user!.id, pid);
  }));

  /** 混装文档审计：一份文档绑定了多个原型时必须清理，否则外来原型的正文会被当作本端需求提取/生成。 */
  router.get('/prototype-integrity', route('requirements', async (ctx: AppContext) => {
    const pid = Number(ctx.query.project_id);
    if (!pid) { reply(ctx, 400, { error: '缺少项目 ID' }); return; }
    try {
      ctx.body = await auditRequirementPrototypesForProject(ctx.state.user!.id, pid);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      reply(ctx, 500, { error: error instanceof Error ? error.message : '混装文档审计失败' });
    }
  }));

  /** 混装清理预检：只读，返回将删除的外来章节、需重新生成的共享章节与拦截原因。 */
  router.post('/:id/prototype-repair/preview', requireRole(['admin', 'member']), route('requirements', async (ctx: AppContext) => {
    const doc = await findRequirementContext(Number(ctx.params.id));
    if (!doc) { reply(ctx, 404, { error: '需求文档不存在' }); return; }
    const keepPrototypeId = Number(ctx.request.body?.keep_prototype_id);
    if (!Number.isInteger(keepPrototypeId) || keepPrototypeId <= 0) {
      reply(ctx, 400, { error: '请选择要保留的原型' });
      return;
    }
    try {
      ctx.body = await previewRequirementPrototypeRepair(ctx.state.user!.id, doc.project_id, doc.id, keepPrototypeId);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      reply(ctx, 400, { error: error instanceof Error ? error.message : '清理预检失败' });
    }
  }));

  /** 混装清理执行：必须 preview 后显式 confirm，删除范围与预检完全一致。 */
  router.post('/:id/prototype-repair', requireRole(['admin', 'member']), route('requirements', async (ctx: AppContext) => {
    const doc = await findRequirementContext(Number(ctx.params.id));
    if (!doc) { reply(ctx, 404, { error: '需求文档不存在' }); return; }
    if (ctx.request.body?.confirm !== true) {
      reply(ctx, 400, { error: '请先预览并确认清理范围' });
      return;
    }
    const keepPrototypeId = Number(ctx.request.body?.keep_prototype_id);
    if (!Number.isInteger(keepPrototypeId) || keepPrototypeId <= 0) {
      reply(ctx, 400, { error: '请选择要保留的原型' });
      return;
    }
    try {
      ctx.body = await repairRequirementPrototype(ctx.state.user!.id, doc.project_id, doc.id, keepPrototypeId, ctx.state.user);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      reply(ctx, 400, { error: error instanceof Error ? error.message : '清理失败' });
    }
  }));

  router.post('/raw-outline-preview', route('requirements', (ctx: AppContext) => {
    const rawInput = rawContentInput(ctx.request.body?.raw_content);
    const rawLimitError = rawContentLimitError(rawInput);
    if (rawLimitError) {
      reply(ctx, 400, { error: rawLimitError });
      return;
    }
    const outline = applyRequirementOutline(rawInput ?? '');
    // 不回传整理后的全文：预览只需要章节清单，回传全文会让弹窗请求体随原文线性增长
    ctx.body = {
      ...outlineSummary(outline),
      headings: outline.headings,
      headings_truncated: outline.headings_truncated,
      chars: outline.text.length,
    };
  }));

  router.post('/', requireRole(['admin', 'member']), route('requirements', async (ctx: AppContext) => {
    try {
      ctx.body = await createRequirementDocumentForRoute(ctx.request.body || {}, ctx.state.user!);
    } catch (error) {
      if (error instanceof RequirementWriteError) {
        reply(ctx, error.status, error.payload);
        return;
      }
      throw error;
    }
  }));

  router.put('/:id', requireRole(['admin', 'member']), route('requirements', async (ctx: AppContext) => {
    try {
      const result = await updateRequirementDocumentForRoute(Number(ctx.params.id), ctx.request.body || {}, ctx.state.user!);
      ctx.body = { ok: true, ...result };
    } catch (error) {
      if (error instanceof RequirementWriteError) {
        reply(ctx, error.status, error.payload);
        return;
      }
      throw error;
    }
  }));

  /**
   * 从需求点生成原文：手动创建的文档没有原文时，用已录入的需求点合成一份可阅读的原文，
   * 让「查看原文 / 原文定位 / 批注」不再依赖导入。生成是一次性快照。
   */
  router.post('/:id/raw-from-points', requireRole(['admin', 'member']), route('requirements', async (ctx: AppContext) => {
    ctx.body = await generateRequirementRawFromPoints(Number(ctx.params.id), ctx.state.user);
  }));

  /**
   * 删除影响预检：确认框据此说清「删什么、留什么、留多少」。
   * 与 DELETE 共用 documentDeletion 服务的统计，避免展示数量与实际删除数量漂移。
   */
  router.get('/:id/delete-impact', route('requirements', async (ctx: AppContext) => {
    const docId = Number(ctx.params.id);
    if (!Number.isInteger(docId) || docId <= 0) {
      reply(ctx, 404, { error: '需求文档不存在' });
      return;
    }
    const impact = await requirementDeleteImpactById(ctx.state.user!.id, docId);
    if (!impact) {
      reply(ctx, 404, { error: '需求文档不存在' });
      return;
    }
    ctx.body = impact;
  }));

  /**
   * 删除需求文档：默认保留关联用例，只解除它们与需求点的来源关联；
   * 只有 delete_cases=1 时才把这批活跃用例一并软删除（进用例回收站，可恢复）。
   */
  router.delete('/:id', requireRole(['admin', 'member']), route('requirements', async (ctx: AppContext) => {
    const deleteCases = ctx.query.delete_cases === '1' || ctx.request.body?.delete_cases === true;
    const result = await deleteRequirementDocumentById(Number(ctx.params.id), { deleteCases }, ctx.state.user);
    if (!result) {
      reply(ctx, 404, { error: '需求文档不存在' });
      return;
    }
    ctx.body = { ok: true, ...result };
  }));
}

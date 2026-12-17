/** 需求点覆盖治理路由（P0）：覆盖报告、存量归属预览/应用、零覆盖点 AI 补齐。 */
import Router from '@koa/router';
import type { AppContext } from '../http/context.js';
import { authRequired, requireRole } from '../auth.js';
import { canAccessProjectAsync, hasPermissionAsync } from '../rbac.js';
import { readPageSize } from '../http/pagination.js';
import { route } from '../http/route.js';
import { reply } from '../http/reply.js';
import {
  applyCoverageLinks,
  generateCasesForUncoveredPoints,
  getCoverageLinkPreview,
  getCoverageSummary,
  getUncoveredPoints,
  setCoverageDisposition,
} from '../services/coverage.js';

export const coverageRouter = new Router({ prefix: '/api/coverage' });
coverageRouter.use(authRequired);

async function guardProject(ctx: AppContext, projectId: number | null, permission?: string): Promise<boolean> {
  if (!projectId) {
    reply(ctx, 400, { error: '缺少项目 ID' });
    return false;
  }
  if (!ctx.state.user || !(await canAccessProjectAsync(ctx.state.user.id, projectId))) {
    reply(ctx, 404, { error: 'project_not_found', message: '项目不存在或无权访问' });
    return false;
  }
  if (permission && !(await hasPermissionAsync(ctx.state.user.id, permission, projectId))) {
    reply(ctx, 403, { error: 'permission_denied', permission });
    return false;
  }
  return true;
}

/**
 * 覆盖对账人工处置：把某条原文片段标记为非测试内容，或人工关联到某个测试点。
 * 处置按「归一化片段文本哈希」落库，重新分段后同一段文本仍能命中；文档内容变化后旧处置自然失效。
 */
coverageRouter.post('/dispositions', requireRole(['admin', 'member']), route('coverage', async (ctx: AppContext) => {
  const projectId = Number(ctx.request.body?.project_id);
  if (!(await guardProject(ctx, projectId, 'case.write'))) return;
  const requirementId = Number(ctx.request.body?.requirement_id);
  if (!Number.isInteger(requirementId) || requirementId <= 0) {
    reply(ctx, 400, { error: '缺少需求文档 ID' });
    return;
  }
  const segmentText = String(ctx.request.body?.segment_text || '').trim();
  if (!segmentText) {
    reply(ctx, 400, { error: '缺少原文片段' });
    return;
  }
  const status = String(ctx.request.body?.status || '').trim();
  const testPointId = Number(ctx.request.body?.test_point_id);
  const segmentNo = Number(ctx.request.body?.segment_no);
  const result = await setCoverageDisposition({
    projectId,
    requirementId,
    segmentText,
    status,
    testPointId: Number.isInteger(testPointId) && testPointId > 0 ? testPointId : null,
    segmentNo: Number.isInteger(segmentNo) && segmentNo > 0 ? segmentNo : 0,
    note: String(ctx.request.body?.note || '').trim().slice(0, 500) || null,
    userId: ctx.state.user?.id ?? null,
    actorName: ctx.state.user?.display_name || ctx.state.user?.username || '',
  });
  reply(ctx, result.status, result.body);
}));

coverageRouter.get('/summary', async (ctx: AppContext) => {
  const projectId = Number(ctx.query.project_id);
  if (!(await guardProject(ctx, projectId))) return;
  ctx.body = await getCoverageSummary(projectId);
});

coverageRouter.get('/uncovered-points', async (ctx: AppContext) => {
  const projectId = Number(ctx.query.project_id);
  if (!(await guardProject(ctx, projectId))) return;
  const limit = readPageSize(ctx.query.limit, { fallback: 200, max: 2000 });
  ctx.body = await getUncoveredPoints(projectId, limit);
});

coverageRouter.get('/link-preview', async (ctx: AppContext) => {
  const projectId = Number(ctx.query.project_id);
  if (!(await guardProject(ctx, projectId))) return;
  const limit = readPageSize(ctx.query.limit, { fallback: 300, max: 500 });
  const minSimilarity = Number(ctx.query.min_similarity) || 0.5;
  ctx.body = await getCoverageLinkPreview(projectId, limit, minSimilarity);
});

coverageRouter.post('/apply-links', requireRole(['admin', 'member']), async (ctx: AppContext) => {
  const projectId = Number(ctx.request.body?.project_id);
  if (!(await guardProject(ctx, projectId, 'case.write'))) return;
  const links: Array<{ case_id: number; point_id: number }> = Array.isArray(ctx.request.body?.links) ? ctx.request.body.links : [];
  if (!links.length) {
    reply(ctx, 400, { error: '请提供归属建议' });
    return;
  }
  if (links.length > 500) {
    reply(ctx, 400, { error: '单次最多应用 500 条归属' });
    return;
  }
  ctx.body = await applyCoverageLinks(projectId, links, ctx.state.user?.display_name || ctx.state.user?.username || '');
});

/** 零覆盖需求点 AI 补齐：复用 generateCases 管线，生成的用例带 requirement_point_id（生成即落链）。 */
coverageRouter.post('/generate-for-points', requireRole(['admin', 'member']), route('coverage', async (ctx: AppContext) => {
  const projectId = Number(ctx.request.body?.project_id);
  if (!(await guardProject(ctx, projectId, 'case.import'))) return;
  const requested: number[] = [...new Set<number>((Array.isArray(ctx.request.body?.point_ids) ? ctx.request.body.point_ids : []).map(Number).filter((id: number) => Number.isInteger(id) && id > 0))];
  if (!requested.length || requested.length > 50) {
    reply(ctx, 400, { error: '每次最多为 50 个需求点生成用例' });
    return;
  }
  const result = await generateCasesForUncoveredPoints(projectId, requested, ctx.state.user?.display_name || ctx.state.user?.username || '');
  reply(ctx, result.status, result.body);
}));

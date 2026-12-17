/**
 * 接口定义库路由（接口测试一期，对标 MeterSphere「接口定义/接口用例」分离模型）。
 *
 * 挂载在 /api/apitest 下（index.ts 中与 apitestRouter 并列），职责：
 * - 定义 CRUD：api_definitions（method+path 项目内唯一，folder 沿用 api_case_folders 路径树）
 * - 定义树/定义目录注册表：与用例集合树同构的路径式目录（同一张 api_case_folders 表承载）
 * - spawn-case：从定义拷贝请求要素创建接口用例，并回填 definition_id（一定义多用例）
 * - OpenAPI/Swagger 导入：paths → 定义列表（summary 作名、operationId 兜底），交互对齐 Postman 导入
 *
 * 权限与守卫对齐 apitest.ts 惯例：authRequired + requireRole 写守卫 + 404 同形。
 */
import Router from '@koa/router';
import type { AppContext } from '../../../http/context.js';
import { route } from '../../../http/route.js';
import { authRequired, requireRole } from '../../../auth.js';
import { guardApiProjectView, guardApiProjectWrite } from './guards.js';
import {
  createApiDefinition, updateApiDefinition, spawnApiCaseFromDefinition,
  syncApiCaseFromDefinition, ApiWriteError,
} from '../services/caseWrite.js';
import {
  getApiDefinition,
  importOpenApiDefinitions,
  listApiDefinitionCases,
  listApiDefinitionHistory,
  listApiDefinitionReferences,
  listApiDefinitions,
  retireApiDefinitionWithCases,
} from '../services/definitions.js';
import { reply } from '../../../http/reply.js';

export { collectDefinitionIds, parseOpenApiDocument } from '../services/definitions.js';

export const apitestDefinitionsRouter = new Router({ prefix: '/api/apitest' });
// router 级鉴权：GET /definitions 读 req.user 判定项目访问权，匿名请求必须先挡在 401（上轮遗留缺陷修复）
apitestDefinitionsRouter.use(authRequired);

/** 按定义 ID 寻址的端点共用：与「定义不存在」同形的 404 体（守卫失败也回它，不泄露存在性）。 */
const DEFINITION_NOT_FOUND = { error: 'definition_not_found', message: '接口定义不存在或无权访问' };

/* ---------- 定义 CRUD ---------- */

apitestDefinitionsRouter.get('/definitions', route('apitestDefinitions', async (ctx: AppContext) => {
  const projectId = Number(ctx.query.project_id);
  if (!projectId) {
    ctx.body = { definitions: [], folders: [] };
    return;
  }
  // 守卫已写过响应（404/403）时直接返回，不能再写第二次
  if (!(await guardApiProjectView(ctx, projectId))) return;
  ctx.body = await listApiDefinitions(projectId, String(ctx.query.keyword || '').trim());
}));

apitestDefinitionsRouter.post('/definitions', requireRole(['admin', 'member']), async (ctx: AppContext) => {
  const projectId = Number(ctx.request.body?.project_id);
  if (!(await guardApiProjectWrite(ctx, projectId))) return;
  try {
    const definition = await createApiDefinition(projectId, ctx.request.body || {}, ctx.state.user!.display_name || ctx.state.user!.username);
    ctx.body = { definition };
  } catch (error) {
    if (!(error instanceof ApiWriteError)) {
      // 未知异常（DB 故障等）= 服务端错误，不伪装成客户端输入错误
      console.error('[apitestDefinitions] 创建接口定义失败', error);
      reply(ctx, 500, { error: 'server_error', message: '创建接口定义失败' });
      return;
    }
    const status = error.code === 'duplicate_definition' ? 409 : 400;
    // 冲突时回带既有定义 ID（服务层按归一后的 method/path 命中，前端可就地跳转）
    reply(ctx, status, {
      error: error.code,
      message: error.message,
      ...(error.detail.definitionId ? { definition_id: error.detail.definitionId } : {}),
    });
  }
});

apitestDefinitionsRouter.put('/definitions/:id', requireRole(['admin', 'member']), route('apitestDefinitions', async (ctx: AppContext) => {
  const definition = await getApiDefinition(Number(ctx.params.id));
  if (!definition) {
    reply(ctx, 404, DEFINITION_NOT_FOUND);
    return;
  }
  if (!(await guardApiProjectWrite(ctx, definition.project_id, DEFINITION_NOT_FOUND))) return;
  try {
    const updated = await updateApiDefinition(Number(ctx.params.id), definition.project_id, ctx.request.body || {}, ctx.state.user!.display_name || ctx.state.user!.username);
    ctx.body = { definition: updated };
  } catch (error) {
    if (!(error instanceof ApiWriteError)) {
      console.error('[apitestDefinitions] 更新接口定义失败', error);
      reply(ctx, 500, { error: 'server_error', message: '更新接口定义失败' });
      return;
    }
    const status = error.code === 'duplicate_definition' ? 409 : error.code === 'definition_not_found' ? 404 : 400;
    // 冲突时回带既有定义 ID（service 已在 message 里说明软删状态）
    reply(ctx, status, {
      error: error.code,
      message: error.message,
      ...(error.detail.definitionId ? { definition_id: error.detail.definitionId } : {}),
    });
  }
}));

apitestDefinitionsRouter.delete('/definitions/:id', requireRole(['admin', 'member']), route('apitestDefinitions', async (ctx: AppContext) => {
  const definition = await getApiDefinition(Number(ctx.params.id));
  if (!definition) {
    reply(ctx, 404, DEFINITION_NOT_FOUND);
    return;
  }
  if (!(await guardApiProjectWrite(ctx, definition.project_id, DEFINITION_NOT_FOUND))) return;
  const result = await retireApiDefinitionWithCases(definition, ctx.state.user!.display_name || ctx.state.user!.username);
  ctx.body = { ok: true, unlinked_cases: result.unlinked_cases };
}));

/* ---------- 定义 → 用例（spawn） ---------- */

apitestDefinitionsRouter.post('/definitions/:id/spawn-case', requireRole(['admin', 'member']), route('apitestDefinitions', async (ctx: AppContext) => {
  const definition = await getApiDefinition(Number(ctx.params.id));
  if (!definition) {
    reply(ctx, 404, DEFINITION_NOT_FOUND);
    return;
  }
  if (!(await guardApiProjectWrite(ctx, definition.project_id, DEFINITION_NOT_FOUND))) return;
  try {
    const created = await spawnApiCaseFromDefinition(Number(ctx.params.id), definition.project_id,
      ctx.request.body?.name ? String(ctx.request.body.name) : undefined, ctx.state.user!.display_name || ctx.state.user!.username);
    ctx.body = { case: created };
  } catch (error) {
    if (!(error instanceof ApiWriteError)) {
      console.error('[apitestDefinitions] 派生接口用例失败', error);
      reply(ctx, 500, { error: 'server_error', message: '派生用例失败' });
      return;
    }
    reply(ctx, error.code === 'definition_not_found' ? 404 : 400, { error: error.code, message: error.message });
  }
}));

apitestDefinitionsRouter.get('/definitions/:id/cases', route('apitestDefinitions', async (ctx: AppContext) => {
  const definition = await getApiDefinition(Number(ctx.params.id));
  if (!definition) {
    reply(ctx, 404, DEFINITION_NOT_FOUND);
    return;
  }
  if (!(await guardApiProjectView(ctx, definition.project_id, DEFINITION_NOT_FOUND))) return;
  ctx.body = await listApiDefinitionCases(definition);
}));

/* ---------- 定义 → 用例同步（对标 MeterSphere「接口与用例差异对比 → 同步」） ---------- */

apitestDefinitionsRouter.post('/definitions/:id/sync-case', requireRole(['admin', 'member']), route('apitestDefinitions', async (ctx: AppContext) => {
  const definition = await getApiDefinition(Number(ctx.params.id));
  if (!definition) {
    reply(ctx, 404, DEFINITION_NOT_FOUND);
    return;
  }
  if (!(await guardApiProjectWrite(ctx, definition.project_id, DEFINITION_NOT_FOUND))) return;
  try {
    const updated = await syncApiCaseFromDefinition(Number(ctx.params.id), definition.project_id, Number(ctx.request.body?.case_id), ctx.state.user!.display_name || ctx.state.user!.username);
    ctx.body = { case: updated };
  } catch (error) {
    if (!(error instanceof ApiWriteError)) {
      console.error('[apitestDefinitions] 同步接口用例失败', error);
      reply(ctx, 500, { error: 'server_error', message: '同步失败' });
      return;
    }
    const code = error.code;
    // 错误码语义与重构前一致：不存在=404，未挂接/无快照=409（冲突）
    const status = code === 'definition_not_found' || code === 'case_not_found' ? 404 : code === 'case_not_linked' || code === 'no_snapshot' ? 409 : 400;
    reply(ctx, status, { error: code, message: error.message });
  }
}));

/* ---------- 引用关系（对标 MeterSphere API/CASE 详情「引用关系」） ---------- */

apitestDefinitionsRouter.get('/definitions/:id/references', route('apitestDefinitions', async (ctx: AppContext) => {
  const definition = await getApiDefinition(Number(ctx.params.id));
  if (!definition) {
    reply(ctx, 404, DEFINITION_NOT_FOUND);
    return;
  }
  if (!(await guardApiProjectView(ctx, definition.project_id, DEFINITION_NOT_FOUND))) return;
  ctx.body = await listApiDefinitionReferences(definition);
}));

/* ---------- 执行历史聚合（对标 MeterSphere CASE 执行历史） ---------- */

apitestDefinitionsRouter.get('/definitions/:id/history', route('apitestDefinitions', async (ctx: AppContext) => {
  const definition = await getApiDefinition(Number(ctx.params.id));
  if (!definition) {
    reply(ctx, 404, DEFINITION_NOT_FOUND);
    return;
  }
  if (!(await guardApiProjectView(ctx, definition.project_id, DEFINITION_NOT_FOUND))) return;
  const limit = Math.min(Math.max(Number(ctx.query.limit) || 50, 1), 200);
  ctx.body = await listApiDefinitionHistory(definition, limit);
}));

/* ---------- OpenAPI / Swagger 导入 ---------- */

apitestDefinitionsRouter.post('/import/openapi', requireRole(['admin', 'member']), route('apitestDefinitions', async (ctx: AppContext) => {
  const projectId = Number(ctx.request.body?.project_id);
  if (!(await guardApiProjectWrite(ctx, projectId))) return;
  const raw = String(ctx.request.body?.content || '');
  if (!raw.trim()) {
    reply(ctx, 400, { error: 'invalid_body', message: 'OpenAPI/Swagger 文档内容必填' });
    return;
  }
  if (Buffer.byteLength(raw, 'utf8') > 8 * 1024 * 1024) {
    reply(ctx, 400, { error: 'invalid_body', message: '文档过大（上限 8MB）' });
    return;
  }
  const result = await importOpenApiDefinitions(
    projectId,
    raw,
    Boolean(ctx.request.body?.overwrite),
    ctx.state.user!.display_name || ctx.state.user!.username,
  );
  reply(ctx, result.status, result.body);
}));

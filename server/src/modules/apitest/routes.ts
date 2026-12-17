/**
 * 接口测试模块：
 * - POST /send：后端代理发送请求（解决浏览器跨域），支持项目环境变量插值与断言判定，记录历史与审计
 * - 用例 CRUD：api_cases（方法/URL/Headers/Body/断言 完整保存）
 * - 历史查询：api_history（含通过/失败结果与断言摘要）
 */
import Router from '@koa/router';
import type { AppContext } from '../../http/context.js';
import { authRequired, requireRole } from '../../auth.js';
import { createApiCase, updateApiCase, normalizeFolder as normalizeFolderPath, apiCaseById, ApiWriteError } from './services/caseWrite.js';
import { guardApiProjectView, guardApiProjectWrite } from './routes/guards.js';
import { route } from '../../http/route.js';
import { reply } from '../../http/reply.js';
import { sendApiTestRequest } from './services/send.js';
import {
  createApiTestFolder,
  deleteApiTestHistory,
  deleteApiTestCase,
  getApiEnvironmentVariables,
  getApiTestHistory,
  importPostmanCollections,
  listApiTestCases,
  listApiTestFolders,
  listApiTestHistory,
  renameApiTestFolder,
} from './services/cases.js';

export {
  collectPostmanRequests,
  isPostmanCollection,
  isPostmanEnvironment,
  parsePostmanEnvironment,
  parsePostmanRequestBody,
  parsePostmanTestScript,
  postmanScripts,
  postmanUrlRaw,
} from './services/postman.js';

export const apitestRouter = new Router({ prefix: '/api/apitest' });
apitestRouter.use(authRequired);

/* ---------- 请求代理 ---------- */

apitestRouter.post('/send', requireRole(['admin', 'member']), route('apitest', async (ctx: AppContext) => {
  const body = ctx.request.body || {};
  const result = await sendApiTestRequest({
    projectId: Number(body.project_id) || null,
    method: body.method,
    url: body.url,
    headers: body.headers,
    body: body.body,
    bodyType: body.body_type,
    saveHistory: body.save_history,
    caseId: body.case_id,
    name: body.name,
    environment: body.environment,
    assertions: body.assertions,
    scripts: body.scripts,
    actorName: ctx.state.user?.display_name || ctx.state.user?.username || '',
  });
  reply(ctx, result.status, result.body);
}));

/* ---------- 用例 CRUD ---------- */

apitestRouter.get('/cases', async (ctx: AppContext) => {
  ctx.body = await listApiTestCases(Number(ctx.query.project_id), String(ctx.query.keyword || '').trim());
});

apitestRouter.post('/cases', requireRole(['admin', 'member']), async (ctx: AppContext) => {
  const b = ctx.request.body || {};
  const projectId = Number(b.project_id);
  if (!projectId || !b.name?.trim() || !b.url?.trim()) {
    reply(ctx, 400, { error: '项目、名称与地址必填' });
    return;
  }
  // 项目权限校验：与 MCP 侧同码（case.write）——只读项目角色（project_guest 等）不得写用例
  if (!(await guardApiProjectWrite(ctx, projectId))) return;
  try {
    const created = await createApiCase(projectId, b, ctx.state.user?.display_name || ctx.state.user?.username || '');
    ctx.body = { id: Number(created.id) };
  } catch (error) {
    if (!(error instanceof ApiWriteError)) {
      // 未知异常（DB 故障等）= 服务端错误，不伪装成客户端输入错误，也不外泄内部细节
      console.error('[apitest] 创建接口用例失败', error);
      reply(ctx, 500, { error: 'server_error', message: '创建接口用例失败' });
      return;
    }
    reply(ctx, 400, { error: error.code, message: error.message });
  }
});

apitestRouter.put('/cases/:id', requireRole(['admin', 'member']), async (ctx: AppContext) => {
  // 归属校验：只能改本项目内的用例（服务层按用例自身 project_id 收敛写入）
  const owned = await apiCaseById(Number(ctx.params.id));
  if (!owned) {
    reply(ctx, 404, { error: 'case_not_found', message: '接口用例不存在或无权访问' });
    return;
  }
  // 归属 + 项目权限双校验：跨项目访问与用例不存在同形（404），只读项目角色不能改（403）
  if (!(await guardApiProjectWrite(ctx, Number(owned.project_id), { error: 'case_not_found', message: '接口用例不存在或无权访问' }))) return;
  try {
    // REST 是全量表单提交（未传字段按默认值落库），MCP 走 partial 语义
    void updateApiCase(Number(ctx.params.id), ctx.request.body || {}, ctx.state.user?.display_name || ctx.state.user?.username || '', { partial: false });
    ctx.body = { ok: true };
  } catch (error) {
    if (!(error instanceof ApiWriteError)) {
      console.error('[apitest] 更新接口用例失败', error);
      reply(ctx, 500, { error: 'server_error', message: '更新接口用例失败' });
      return;
    }
    const status = error.code === 'case_not_found' ? 404 : 400;
    reply(ctx, status, { error: error.code, message: error.message });
  }
});

apitestRouter.delete('/cases/:id', requireRole(['admin', 'member']), async (ctx: AppContext) => {
  // 归属 + 项目权限双校验：跨项目访问与用例不存在同形（404），只读项目角色不能删（403）
  const owned = await apiCaseById(Number(ctx.params.id));
  if (!owned) {
    reply(ctx, 404, { error: 'case_not_found', message: '接口用例不存在或无权访问' });
    return;
  }
  if (!(await guardApiProjectWrite(ctx, Number(owned.project_id), { error: 'case_not_found', message: '接口用例不存在或无权访问' }))) return;
  await deleteApiTestCase(Number(ctx.params.id), ctx.state.user?.display_name || ctx.state.user?.username || '');
  ctx.body = { ok: true };
});

/* ---------- 文件夹 ---------- */

apitestRouter.get('/folders', async (ctx: AppContext) => {
  const projectId = Number(ctx.query.project_id);
  if (!projectId) {
    ctx.body = { folders: [] };
    return;
  }
  ctx.body = { folders: await listApiTestFolders(projectId) };
});

apitestRouter.post('/folders', requireRole(['admin', 'member']), async (ctx: AppContext) => {
  const projectId = Number(ctx.request.body?.project_id);
  const folder = normalizeFolderPath(ctx.request.body?.folder);
  if (!projectId || !folder) {
    reply(ctx, 400, { error: '项目与文件夹名称必填' });
    return;
  }
  if (!(await guardApiProjectWrite(ctx, projectId))) return;
  await createApiTestFolder(projectId, folder);
  ctx.body = { ok: true, folder };
});

apitestRouter.put('/folders', requireRole(['admin', 'member']), async (ctx: AppContext) => {
  const projectId = Number(ctx.request.body?.project_id);
  const from = normalizeFolderPath(ctx.request.body?.from);
  const to = normalizeFolderPath(ctx.request.body?.to);
  if (!projectId || !from || from === to) {
    reply(ctx, 400, { error: '项目、原文件夹与新名称必填' });
    return;
  }
  if (!(await guardApiProjectWrite(ctx, projectId))) return;
  await renameApiTestFolder(projectId, from, to);
  ctx.body = { ok: true };
});

/* ---------- 历史 ---------- */

apitestRouter.get('/history', async (ctx: AppContext) => {
  ctx.body = await listApiTestHistory(Number(ctx.query.project_id), Number(ctx.query.case_id));
});

apitestRouter.get('/history/:id', async (ctx: AppContext) => {
  // 历史详情含请求/响应正文，跨项目读取按不存在处理（同形 404，不泄露存在性）
  const row = await getApiTestHistory(Number(ctx.params.id));
  if (!row) {
    reply(ctx, 404, { error: '历史记录不存在' });
    return;
  }
  if (!(await guardApiProjectView(ctx, Number(row.project_id), { error: '历史记录不存在' }))) return;
  ctx.body = row;
});

apitestRouter.delete('/history/:id', requireRole(['admin', 'member']), async (ctx: AppContext) => {
  const row = await getApiTestHistory(Number(ctx.params.id));
  if (!row) {
    reply(ctx, 404, { error: 'history_not_found', message: '历史记录不存在或无权访问' });
    return;
  }
  if (!(await guardApiProjectWrite(ctx, Number(row.project_id), { error: 'history_not_found', message: '历史记录不存在或无权访问' }))) return;
  await deleteApiTestHistory(Number(ctx.params.id));
  ctx.body = { ok: true };
});

/* ---------- 环境变量面板（Postman Variables in request 对应） ---------- */

apitestRouter.get('/env-vars', async (ctx: AppContext) => {
  const projectId = Number(ctx.query.project_id);
  const name = String(ctx.query.environment || '').trim();
  if (!projectId || !name) {
    ctx.body = { name: '', base_url: '', variables: {} };
    return;
  }
  ctx.body = await getApiEnvironmentVariables(projectId, name);
});

/* ---------- Postman 导入 ---------- */

apitestRouter.post('/import/postman', requireRole(['admin', 'member']), async (ctx: AppContext) => {
  const projectId = Number(ctx.request.body?.project_id);
  const allFiles = Array.isArray(ctx.request.body?.files) ? ctx.request.body.files : [];
  const overwrite = ctx.request.body?.overwrite === true;
  if (!projectId || !allFiles.length) {
    reply(ctx, 400, { error: '项目与导入文件必填' });
    return;
  }
  // 导入会批量写入 api_cases：与其它写端点同码校验（case.write）
  if (!(await guardApiProjectWrite(ctx, projectId))) return;
  ctx.body = await importPostmanCollections(
    projectId,
    allFiles,
    overwrite,
    ctx.state.user?.display_name || ctx.state.user?.username || '',
  );
});

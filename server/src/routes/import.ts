/** 用例导入：会话式三阶段（上传解析 → 试算校验 → 确认提交）、批次撤销、模板下载与导出。
 *  缺陷导入（禅道格式）复用同一会话/批次/撤销基础设施，路由挂在 /defect-import 子路由。 */
import Router from '@koa/router';
import type { AppContext } from '../http/context.js';
import multer from '@koa/multer';
import { existsSync, readFileSync } from 'node:fs';
import { authRequired } from '../auth.js';
import { hasPermissionAsync, isSystemAdminAsync } from '../rbac.js';
import { route } from '../http/route.js';
import { reply } from '../http/reply.js';
import { ApiError } from '../errors.js';
import { guardUpload } from '../http/upload.js';
import { buildDefectTemplate } from '../modules/defects/index.js';
import {
  commitDefectSessionRow,
  commitImportSessionRow,
  createImportSession,
  importTestStatus,
  listDefectBatches,
  loadDefectSession,
  loadImportSession,
  previewImportStatus,
  undoImportBatchById,
  validateDefectSessionRow,
  validateImportSessionRow,
} from '../services/importRoutes.js';
import {
  buildCaseExport,
  buildCaseImportIssueReport,
  buildCaseImportTemplate,
  buildDefectImportIssueReport,
  parseExportProjectId,
  resolveExportFilePath,
} from '../services/importReport.js';

function permissionDeniedBody(permission: string): Record<string, unknown> {
  return { error: 'permission_denied', permission, message: `缺少权限：${permission}` };
}

/** 用例/缺陷导入文件上限。 */
const IMPORT_UPLOAD_MAX_MB = 20;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: IMPORT_UPLOAD_MAX_MB * 1024 * 1024 },
});
const uploadGuard = guardUpload(upload.single('file'), (error) => {
  const detail = error.code === 'LIMIT_FILE_SIZE' ? `文件超过 ${IMPORT_UPLOAD_MAX_MB}MB 限制` : error.message;
  return new ApiError(400, `上传失败：${detail}`);
});

export const importRouter = new Router({ prefix: '/api/import' });
importRouter.use(authRequired);

/** 缺陷导入子路由：挂在 /api/import/defect-import，复用同一会话/批次基础设施与守卫 */
export const defectImportRouter = new Router({ prefix: '/api/import/defect-import' });
defectImportRouter.use(authRequired);

function sendFile(ctx: AppContext, file: { filename: string; contentType: string; body: Buffer | string }): void {
  const fallback = file.filename.replace(/[^\x20-\x7e]/g, '_');
  ctx.set('Content-Type', file.contentType);
  ctx.set('Content-Disposition', `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(file.filename)}`);
  ctx.body = file.body;
}

function sessionIdOf(ctx: AppContext): string {
  return String(ctx.params.id);
}

/** 会话类端点的项目权限守卫：会话自身带 project_id，loadImportSession 的归属校验之后叠权限码。 */
async function requireImportPermission(ctx: AppContext, projectId: number, permission: string): Promise<boolean> {
  if (await hasPermissionAsync(ctx.state.user!.id, permission, projectId)) return true;
  reply(ctx, 403, permissionDeniedBody(permission));
  return false;
}

async function requireSessionPermission(ctx: AppContext, sessionProjectId: unknown, permission: string): Promise<boolean> {
  return requireImportPermission(ctx, Number(sessionProjectId), permission);
}

importRouter.post('/sessions', uploadGuard, route('import', async (ctx: AppContext) => {
  if (!ctx.request.file) {
    reply(ctx, 400, { error: '请上传文件' });
    return;
  }
  const projectId = Number(ctx.request.body.project_id);
  if (!projectId) {
    reply(ctx, 400, { error: '缺少项目 ID' });
    return;
  }
  // kind=defect 走缺陷解析器（禅道格式识别缺陷表），默认 case 走用例解析器
  const kind = String(ctx.request.body.kind || 'case') === 'defect' ? 'defect' : 'case';
  const permission = kind === 'defect' ? 'bug.create' : 'case.import';
  if (!(await requireImportPermission(ctx, projectId, permission))) return;
  const result = await createImportSession({
    projectId,
    kind,
    filename: ctx.request.file.originalname,
    buffer: ctx.request.file.buffer,
    userId: ctx.state.user?.id ?? null,
  });
  reply(ctx, result.status, result.body);
}));

/** 试算：跑完整管线但不写库，返回逐行结果、问题清单与新增 / 覆盖 / 跳过预估 */
importRouter.post('/sessions/:id/validate', route('import', async (ctx: AppContext) => {
  const loaded = await loadImportSession(sessionIdOf(ctx), ctx.state.user);
  if ('status' in loaded) return reply(ctx, loaded.status, loaded.body);
  if (!(await requireSessionPermission(ctx, loaded.session.project_id, 'case.import'))) return;
  const result = await validateImportSessionRow(loaded.session, ctx.request.body);
  reply(ctx, result.status, result.body);
}));

/** 提交：服务端用同一管线重新校验后落库，错误行不写入并计入 failed */
importRouter.post('/sessions/:id/commit', route('import', async (ctx: AppContext) => {
  const loaded = await loadImportSession(sessionIdOf(ctx), ctx.state.user);
  if ('status' in loaded) return reply(ctx, loaded.status, loaded.body);
  if (!(await requireSessionPermission(ctx, loaded.session.project_id, 'case.import'))) return;
  const result = await commitImportSessionRow(loaded.session, ctx.request.body, ctx.state.user);
  reply(ctx, result.status, result.body);
}));

/** 问题报告：把行级问题与清洗后数据导出成 xlsx，便于发给用例编写者修数 */
importRouter.post('/sessions/:id/report', route('import', async (ctx: AppContext) => {
  const loaded = await loadImportSession(sessionIdOf(ctx), ctx.state.user);
  if ('status' in loaded) return reply(ctx, loaded.status, loaded.body);
  if (!(await requireSessionPermission(ctx, loaded.session.project_id, 'case.import'))) return;
  sendFile(ctx, await buildCaseImportIssueReport(loaded.session, ctx.request.body));
}));

/** 撤销导入批次：删除本批新增、恢复被覆盖用例、清理本批创建的空模块 */
importRouter.post('/batches/:id/undo', route('import', async (ctx: AppContext) => {
  const result = await undoImportBatchById(Number(ctx.params.id), ctx.state.user);
  reply(ctx, result.status, result.body);
}));

importRouter.get('/templates/:format', route('import', (ctx: AppContext) => {
  sendFile(ctx, buildCaseImportTemplate(ctx.params.format));
}));

importRouter.post('/export', route('import', async (ctx: AppContext) => {
  const { project_id, version_id, format, include_exec } = ctx.request.body || {};
  const projectId = Number(project_id);
  if (!projectId) {
    reply(ctx, 400, { error: '缺少项目 ID' });
    return;
  }
  if (!(await requireImportPermission(ctx, projectId, 'case.export'))) return;
  sendFile(ctx, await buildCaseExport({
    projectId,
    versionId: version_id ? Number(version_id) : undefined,
    format: String(format || ''),
    includeExec: Boolean(include_exec),
  }));
}));

/** 导出下载按扩展名分发的二进制类型；未命中按 Markdown 文本发送。 */
const DOWNLOAD_BINARY_TYPES: Record<string, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
  zip: 'application/zip',
};

importRouter.get('/download/:file', route('import', async (ctx: AppContext) => {
  const name = String(ctx.params.file || '');
  // 导出文件名由服务端生成，允许中文/空格；只拦路径穿越与控制字符
  if (!name || name.includes('..') || /[\\/:*?"<>|\u0000-\u001f]/.test(name)) {
    reply(ctx, 400, { error: '非法文件名' });
    return;
  }
  // 防文件名可猜导致跨用户/跨项目下载：新报告文件名内嵌 `_p<projectId>_` 签名，按项目校验 report.export；
  // 无签名文件只剩旧命名的历史报告（无法定位归属），仅系统管理员可下载，避免登录用户凭猜测拿到他人报告。
  const signedProjectId = parseExportProjectId(name);
  if (signedProjectId !== null) {
    if (!(await hasPermissionAsync(ctx.state.user!.id, 'report.export', signedProjectId))) {
      // 与文件不存在同形，不泄露签名项目内文件的存在性
      reply(ctx, 404, { error: '文件不存在或已过期' });
      return;
    }
  } else if (!(await isSystemAdminAsync(ctx.state.user!.id))) {
    reply(ctx, 404, { error: '文件不存在或已过期' });
    return;
  }
  const file = resolveExportFilePath(name);
  if (!existsSync(file)) {
    reply(ctx, 404, { error: '文件不存在或已过期' });
    return;
  }
  // Node header 只接受 latin1：中文名走 RFC 5987，ASCII 回退名保留扩展名
  const fallback = name.replace(/[^\x20-\x7e]/g, '_');
  // 二进制导出（docx 报告等）必须按 Buffer 发送，避免 UTF-8 读写损坏文件
  const binaryType = DOWNLOAD_BINARY_TYPES[name.split('.').pop()?.toLowerCase() || ''];
  ctx.set('Content-Type', binaryType || 'text/markdown; charset=utf-8');
  ctx.set('Content-Disposition', `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`);
  ctx.body = binaryType ? readFileSync(file) : readFileSync(file, 'utf-8');
}));

importRouter.get('/projects/:projectId/import-status-preview', route('import', async (ctx: AppContext) => {
  const projectId = Number(ctx.params.projectId);
  if (!(await requireImportPermission(ctx, projectId, 'case.read'))) return;
  const versionId = ctx.query.version_id ? Number(ctx.query.version_id) : null;
  const preview = await previewImportStatus(projectId, versionId);
  ctx.body = { ...preview, version_id: versionId };
}));

importRouter.post('/import-status', route('import', async (ctx: AppContext) => {
  const { project_id, version_id, round_name } = ctx.request.body || {};
  const projectId = Number(project_id);
  // 状态导入会写执行记录（插轮次+逐条执行记录），语义是执行写入：execution.write
  if (!(await requireImportPermission(ctx, projectId, 'execution.write'))) return;
  const result = await importTestStatus({
    projectId,
    versionId: Number(version_id),
    roundName: round_name,
    user: ctx.state.user,
  });
  reply(ctx, result.status, result.body);
}));

/* ================================================================ 缺陷导入（禅道格式） ================================================================ */

defectImportRouter.post('/sessions/:id/validate', route('import', async (ctx: AppContext) => {
  const loaded = await loadDefectSession(sessionIdOf(ctx), ctx.state.user);
  if ('status' in loaded) return reply(ctx, loaded.status, loaded.body);
  if (!(await requireSessionPermission(ctx, loaded.session.project_id, 'bug.create'))) return;
  const result = await validateDefectSessionRow(loaded.session, ctx.request.body);
  reply(ctx, result.status, result.body);
}));

/** 提交缺陷导入：服务端用同一管线重新校验后落库，错误行不写入并计入 failed */
defectImportRouter.post('/sessions/:id/commit', route('import', async (ctx: AppContext) => {
  const loaded = await loadDefectSession(sessionIdOf(ctx), ctx.state.user);
  if ('status' in loaded) return reply(ctx, loaded.status, loaded.body);
  if (!(await requireSessionPermission(ctx, loaded.session.project_id, 'bug.create'))) return;
  const result = await commitDefectSessionRow(loaded.session, ctx.request.body, ctx.state.user);
  reply(ctx, result.status, result.body);
}));

/** 缺陷导入问题报告 xlsx：行级问题 + 数据预览，便于发给缺陷录入者修数 */
defectImportRouter.post('/sessions/:id/report', route('import', async (ctx: AppContext) => {
  const loaded = await loadDefectSession(sessionIdOf(ctx), ctx.state.user);
  if ('status' in loaded) return reply(ctx, loaded.status, loaded.body);
  if (!(await requireSessionPermission(ctx, loaded.session.project_id, 'bug.create'))) return;
  sendFile(ctx, await buildDefectImportIssueReport(loaded.session, ctx.request.body));
}));

/** 缺陷导入模板下载：xlsx（含填写说明）/ yaml / json / csv */
defectImportRouter.get('/templates/:format', route('import', (ctx: AppContext) => {
  const format = ['xlsx', 'yaml', 'json', 'csv'].includes(String(ctx.params.format)) ? (String(ctx.params.format) as 'xlsx' | 'yaml' | 'json' | 'csv') : 'xlsx';
  const template = buildDefectTemplate(format);
  const fallback = template.filename.replace(/[^\x20-\x7e]/g, '_');
  ctx.set('Content-Type', template.contentType);
  ctx.set('Content-Disposition', `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(template.filename)}`);
  ctx.body = template.body;
}));

/** 缺陷导入批次列表（最近 20 条）：撤销入口与历史留痕 */
defectImportRouter.get('/batches', route('import', async (ctx: AppContext) => {
  const projectId = Number(ctx.query.project_id);
  if (!projectId) { reply(ctx, 400, { error: '缺少项目 ID' }); return; }
  if (!(await requireImportPermission(ctx, projectId, 'bug.read'))) return;
  ctx.body = await listDefectBatches(projectId);
}));

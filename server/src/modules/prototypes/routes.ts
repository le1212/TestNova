/**
 * 原型图管理 HTTP 适配：上传（XDpacks 包 / 散图）、在线链接登记、管理员目录导入、
 * 画板图片鉴权读取、版本更替与「需求章节 ↔ 画板」绑定。
 * 业务规则、权限校验、审计与事务编排在 services/prototypes.ts，数据访问在 repositories/prototypes.ts。
 * 图片请求与附件路由同口径：token 查询参数（img 标签无法携带请求头）+ 私有长缓存 + ETag 304。
 */
import { createReadStream, mkdirSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import Router from '@koa/router';
import type { AppContext, AppState } from '../../http/context.js';
import type { Middleware } from 'koa';
import type { Next } from 'koa';
import jwt from 'jsonwebtoken';
import multer from '@koa/multer';
import { PROTOTYPE_DIR } from '../../db.js';
import { authRequired, requireRole } from '../../auth.js';
import { decodeUploadName } from '../../http/attachmentUpload.js';
import { ApiError } from '../../errors.js';
import { guardUpload } from '../../http/upload.js';
import { route } from '../../http/route.js';
import { reply, replyEmpty } from '../../http/reply.js';
import * as prototypes from './index.js';

const JWT_SECRET = process.env.JWT_SECRET || 'tcm-local-secret';
const MAX_UPLOAD_MB = 200;

export const prototypesRouter = new Router({ prefix: '/api/prototypes' });
prototypesRouter.use(authRequired);

/** 上传落盘走原型专属临时目录，文件名全局唯一；导入完成后由服务层清理。 */
const uploadTmpDir = join(PROTOTYPE_DIR, '.tmp', 'uploads');
const uploadStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    mkdirSync(uploadTmpDir, { recursive: true });
    cb(null, uploadTmpDir);
  },
  filename: (_req, _file, cb) => cb(null, `${Date.now()}_${randomUUID().slice(0, 8)}`),
});
const upload = multer({
  storage: uploadStorage,
  limits: { fileSize: MAX_UPLOAD_MB * 1024 * 1024, files: 100 },
});

/** 上传拒收错误：超限/超量转成明确的 400 文案，其余异常交给全局处理器。 */
function prototypesUpload(middleware: Middleware<AppState, AppContext>): Middleware<AppState, AppContext> {
  return guardUpload(middleware, (error) => {
    let detail: string;
    if (error.code === 'LIMIT_FILE_SIZE') detail = `文件超过 ${MAX_UPLOAD_MB}MB 限制，请压缩后重试`;
    else if (error.code === 'LIMIT_FILE_COUNT') detail = '单次最多上传 100 张图片';
    else detail = error.message;
    return new ApiError(400, `上传失败：${detail}`);
  });
}

function bodyOf(ctx: AppContext): Record<string, unknown> | undefined {
  return ctx.request.body as Record<string, unknown> | undefined;
}

function cleanupUploadFiles(ctx: AppContext): void {
  const files = ctx.request.file
    ? [ctx.request.file]
    : [
      ...((ctx.request.files as Record<string, multer.File[]> | undefined)?.['file'] || []),
      ...((ctx.request.files as Record<string, multer.File[]> | undefined)?.['images'] || []),
    ];
  for (const file of files) {
    try { unlinkSync(file.path); } catch { /* 已被清理 */ }
  }
}

/* ---------- 原型列表 / 上传 / 登记 / 导入 ---------- */

prototypesRouter.get('/', route('prototypes', async (ctx: AppContext) => {
  const projectId = bodyOf(ctx)?.project_id || ctx.query.project_id;
  ctx.body = await prototypes.listPrototypes(ctx.state.user!, projectId);
}));

prototypesRouter.post('/upload', requireRole(['admin', 'member']), prototypesUpload(upload.fields([
  { name: 'file', maxCount: 1 },
  { name: 'images', maxCount: 100 },
])), route('prototypes', async (ctx: AppContext) => {
  const files = ctx.request.files as Record<string, multer.File[]> | undefined;
  const zipFile = files?.['file']?.[0];
  const imageFiles = files?.['images'] || [];
  try {
    ctx.body = await prototypes.uploadPrototype(ctx.state.user!, bodyOf(ctx)?.project_id || ctx.query.project_id, {
      name: String(bodyOf(ctx)?.name || '').trim(),
      versionLabel: String(bodyOf(ctx)?.version_label || '').trim(),
      zipFile: zipFile ? { path: zipFile.path, originalName: decodeUploadName(zipFile.originalname) } : null,
      imageFiles: imageFiles.map((file) => ({ path: file.path, originalName: decodeUploadName(file.originalname) })),
    });
  } finally {
    cleanupUploadFiles(ctx);
  }
}));

prototypesRouter.post('/link', requireRole(['admin', 'member']), route('prototypes', async (ctx: AppContext) => {
  ctx.body = await prototypes.createLinkPrototype(
    ctx.state.user!,
    bodyOf(ctx)?.project_id || ctx.query.project_id,
    bodyOf(ctx),
  );
}));

/** 管理员通道：Figma 连接器导入。文件画板导出为图片集后走统一归一化管道，支持一键同步。 */
prototypesRouter.post('/import-figma', requireRole(['admin']), route('prototypes', async (ctx: AppContext) => {
  ctx.body = await prototypes.importFigma(ctx.state.user!, bodyOf(ctx)?.project_id || ctx.query.project_id, bodyOf(ctx));
}));

/** 管理员通道：从服务端可达的本地/共享目录（如 \\nas\share\...）直接导入，免去先下载 zip。 */
prototypesRouter.post('/import-dir', requireRole(['admin']), route('prototypes', async (ctx: AppContext) => {
  ctx.body = await prototypes.importDirectory(ctx.state.user!, bodyOf(ctx)?.project_id || ctx.query.project_id, bodyOf(ctx));
}));

/* ---------- 原型详情 / 修改 / 删除 ---------- */

prototypesRouter.get('/:id', route('prototypes', async (ctx: AppContext, next: Next) => {
  // /links、/consistency-walk 等静态段不能被 :id 吞掉：非数字 id 继续匹配后续路由。
  if (!/^\d+$/.test(String(ctx.params.id || ''))) {
    await next();
    return;
  }
  ctx.body = await prototypes.getPrototype(ctx.state.user!, Number(ctx.params.id));
}));

/** 修改名称/备注/版本标签/适用端。适用端变更会传播到单原型文档与需求点（混装文档跳过并计数）。 */
prototypesRouter.patch('/:id', requireRole(['admin', 'member']), route('prototypes', async (ctx: AppContext) => {
  ctx.body = await prototypes.updatePrototype(ctx.state.user!, Number(ctx.params.id), bodyOf(ctx));
}));

prototypesRouter.delete('/:id', requireRole(['admin', 'member']), route('prototypes', async (ctx: AppContext) => {
  ctx.body = await prototypes.deletePrototype(ctx.state.user!, Number(ctx.params.id));
}));

prototypesRouter.post('/:id/version', requireRole(['admin', 'member']), prototypesUpload(upload.single('file')), route('prototypes', async (ctx: AppContext) => {
  try {
    ctx.body = await prototypes.reimportVersionFromZip(ctx.state.user!, Number(ctx.params.id), {
      filePath: ctx.request.file?.path || null,
      versionLabel: String(bodyOf(ctx)?.version_label || '').trim(),
    });
  } finally {
    if (ctx.request.file) { try { unlinkSync(ctx.request.file.path); } catch { /* 已被清理 */ } }
  }
}));

/** 目录通道版本更新：从服务端可达的本地/共享目录拉取新画板集，同时把该路径记为同步来源。 */
prototypesRouter.post('/:id/version-dir', requireRole(['admin']), route('prototypes', async (ctx: AppContext) => {
  ctx.body = await prototypes.reimportVersionFromDirectory(ctx.state.user!, Number(ctx.params.id), bodyOf(ctx));
}));

/** 一键同步：从记录的同步来源目录重新拉取画板集（仅目录导入/目录通道更新过的原型可用）。 */
prototypesRouter.post('/:id/sync', requireRole(['admin']), route('prototypes', async (ctx: AppContext) => {
  ctx.body = await prototypes.syncPrototype(ctx.state.user!, Number(ctx.params.id));
}));

/* ---------- AI 视觉服务：测试点提取 + 需求草稿 + 一致性走查 ---------- */

prototypesRouter.post('/extract-points/async', requireRole(['admin', 'member']), route('prototypes', async (ctx: AppContext) => {
  ctx.body = await prototypes.extractPoints(ctx.state.user!, bodyOf(ctx));
}));

prototypesRouter.post('/draft-requirement/async', requireRole(['admin', 'member']), route('prototypes', async (ctx: AppContext) => {
  ctx.body = await prototypes.draftRequirement(
    ctx.state.user!,
    bodyOf(ctx)?.project_id || ctx.query.project_id,
    bodyOf(ctx),
  );
}));

/** 最近一次草稿任务（弹窗重开恢复进度/结果；限定当前项目与当前用户） */
prototypesRouter.get('/draft-requirement/latest', requireRole(['admin', 'member']), route('prototypes', async (ctx: AppContext) => {
  ctx.body = await prototypes.latestDraftTask(ctx.state.user!, ctx.query.project_id);
}));

prototypesRouter.post('/draft-requirement/plan', requireRole(['admin', 'member']), route('prototypes', async (ctx: AppContext) => {
  ctx.body = await prototypes.planDraftRequirement(
    ctx.state.user!,
    bodyOf(ctx)?.project_id || ctx.query.project_id,
    bodyOf(ctx),
  );
}));

prototypesRouter.post('/draft-requirement/confirm', requireRole(['admin', 'member']), route('prototypes', async (ctx: AppContext) => {
  ctx.body = await prototypes.confirmDraftRequirement(
    ctx.state.user!,
    bodyOf(ctx)?.project_id || ctx.query.project_id,
    bodyOf(ctx),
  );
}));

prototypesRouter.post('/consistency-walk', requireRole(['admin', 'member']), route('prototypes', async (ctx: AppContext) => {
  ctx.body = await prototypes.walkConsistency(ctx.state.user!, bodyOf(ctx));
}));

/** 最近一次走查结果（按需求 + 原型取行）：画板图鉴权同口径，页面打开时恢复展示。 */
prototypesRouter.get('/consistency-walk', requireRole(['admin', 'member']), route('prototypes', async (ctx: AppContext) => {
  ctx.body = await prototypes.latestConsistencyWalk(
    ctx.state.user!,
    ctx.query.requirement_id,
    ctx.query.prototype_id,
  );
}));

/* ---------- 画板图片鉴权读取 ---------- */

/** 画板图片鉴权读取：img 标签通过 token 查询参数携带令牌（与附件路由同口径）。 */
function verifyImageToken(ctx: AppContext): void {
  const header = ctx.get('authorization');
  const token = header.startsWith('Bearer ') ? header.slice(7) : String(ctx.query.token || '') || null;
  if (!token) throw new ApiError(403, '没有访问该项目的权限');
  try { jwt.verify(token, JWT_SECRET); } catch { throw new ApiError(403, '没有访问该项目的权限'); }
}

interface BoardFileRow {
  id: number;
  image_path: string;
  thumb_path: string;
  storage_path: string;
}

function serveBoardFile(ctx: AppContext, board: BoardFileRow, kind: 'image' | 'thumb'): void {
  const relative = kind === 'thumb' ? (board.thumb_path || board.image_path) : board.image_path;
  const file = prototypes.resolveBoardFile(board.storage_path, relative);
  if (!file) { reply(ctx, 404, { error: '画板图片不存在' }); return; }
  const stats = statSync(file);
  const etag = `"proto${board.id}-${stats.size}-${stats.mtimeMs}"`;
  ctx.set('Content-Type', prototypes.contentTypeOf(file));
  // 画板图按版本替换（board id 变化），可私有长缓存；ETag 兜底 304。
  ctx.set('Cache-Control', 'private, max-age=31536000, immutable');
  ctx.set('ETag', etag);
  ctx.set('Content-Length', String(stats.size));
  if (ctx.get('if-none-match') === etag) { replyEmpty(ctx, 304); return; }
  ctx.body = createReadStream(file);
}

for (const kind of ['image', 'thumb'] as const) {
  prototypesRouter.get(`/:id/boards/:boardId/${kind}`, route('prototypes', async (ctx: AppContext) => {
    verifyImageToken(ctx);
    const board = await prototypes.getBoardForImage(ctx.state.user!, Number(ctx.params.id), Number(ctx.params.boardId));
    serveBoardFile(ctx, board, kind);
  }));
}

/* ---------- 需求章节 ↔ 画板绑定 ---------- */

function boardFileUrl(prototypeId: number, boardId: number, path2: string, token: string, kind: 'image' | 'thumb'): string | null {
  if (!path2) return null;
  return `/api/prototypes/${prototypeId}/boards/${boardId}/${kind}?token=${encodeURIComponent(token)}`;
}

/** 把库内相对路径转成带 token 的可访问 URL（token 取当前请求方）。 */
function decorateLink(row: Record<string, any>, token: string): Record<string, any> {
  if (row.board_id && row.board_image_path) {
    row.image_url = boardFileUrl(row.pid, row.board_id, row.board_image_path, token, 'image');
    row.thumb_url = boardFileUrl(row.pid, row.board_id, row.board_thumb_path || row.board_image_path, token, 'thumb');
  }
  delete row.pid;
  delete row.storage_path;
  delete row.board_image_path;
  delete row.board_thumb_path;
  return row;
}

function currentToken(ctx: AppContext): string {
  const header = ctx.get('authorization');
  return header.startsWith('Bearer ') ? header.slice(7) : String(ctx.query.token || '');
}

prototypesRouter.get('/links', route('prototypes', async (ctx: AppContext) => {
  const token = currentToken(ctx);
  const rows = await prototypes.listLinks(ctx.state.user!, {
    requirementId: ctx.query.requirement_id,
    boardId: ctx.query.board_id,
    projectId: ctx.query.project_id,
  });
  ctx.body = rows.map((row) => decorateLink(row as Record<string, any>, token));
}));

prototypesRouter.post('/links', requireRole(['admin', 'member']), route('prototypes', async (ctx: AppContext) => {
  const row = await prototypes.createLink(ctx.state.user!, bodyOf(ctx));
  ctx.body = decorateLink(row as Record<string, any>, currentToken(ctx));
}));

/** 修复漂移：原文变更后由前端比对新章节标题，确认后回写快照。 */
prototypesRouter.patch('/links/:id', requireRole(['admin', 'member']), route('prototypes', async (ctx: AppContext) => {
  const row = await prototypes.updateLink(ctx.state.user!, Number(ctx.params.id), bodyOf(ctx));
  ctx.body = decorateLink(row as Record<string, any>, currentToken(ctx));
}));

prototypesRouter.delete('/links/:id', requireRole(['admin', 'member']), route('prototypes', async (ctx: AppContext) => {
  ctx.body = await prototypes.deleteLink(ctx.state.user!, Number(ctx.params.id));
}));

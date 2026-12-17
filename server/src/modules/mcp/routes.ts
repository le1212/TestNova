/** MCP 配置增删改查和能力刷新接口：HTTP 适配层，业务/数据在 services/mcp.ts、repositories/mcp.ts。 */
import Router from '@koa/router';
import type { AppContext } from '../../http/context.js';
import multer from '@koa/multer';
import { authRequired, requireRole } from '../../auth.js';
import { route } from '../../http/route.js';
import { reply } from '../../http/reply.js';
import { ApiError } from '../../errors.js';
import { guardUpload } from '../../http/upload.js';
import * as mcp from './services/mcp.js';

export const mcpRouter = new Router({ prefix: '/api/mcp' });
mcpRouter.use(authRequired);
mcpRouter.use(requireRole(['admin']));

/** MCP 配置文件导入上限。 */
const MCP_IMPORT_MAX_MB = 2;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MCP_IMPORT_MAX_MB * 1024 * 1024 } });
const uploadGuard = guardUpload(upload.single('file'), (error) => {
  const detail = error.code === 'LIMIT_FILE_SIZE' ? `文件超过 ${MCP_IMPORT_MAX_MB}MB 限制` : error.message;
  return new ApiError(400, `上传失败：${detail}`);
});

mcpRouter.get('/', route('mcp', async (ctx: AppContext) => {
  ctx.body = await mcp.listConfigs();
}));

mcpRouter.post('/', requireRole(['admin', 'member']), route('mcp', async (ctx: AppContext) => {
  ctx.body = await mcp.createConfig(ctx.request.body);
}));

mcpRouter.put('/:id', requireRole(['admin', 'member']), route('mcp', async (ctx: AppContext) => {
  ctx.body = await mcp.updateConfig(Number(ctx.params.id), ctx.request.body);
}));

mcpRouter.delete('/:id', requireRole(['admin', 'member']), route('mcp', async (ctx: AppContext) => {
  ctx.body = await mcp.deleteConfig(Number(ctx.params.id));
}));

mcpRouter.patch('/:id/toggle', requireRole(['admin', 'member']), route('mcp', async (ctx: AppContext) => {
  ctx.body = await mcp.toggleConfig(Number(ctx.params.id), ctx.request.body?.enabled === true);
}));

mcpRouter.post('/:id/reconnect', requireRole(['admin', 'member']), route('mcp', async (ctx: AppContext) => {
  ctx.body = await mcp.reconnect(Number(ctx.params.id));
}));

mcpRouter.post('/refresh', requireRole(['admin', 'member']), route('mcp', async (ctx: AppContext) => {
  ctx.body = { servers: await mcp.refreshAll() };
}));

mcpRouter.post('/import', requireRole(['admin', 'member']), uploadGuard, route('mcp', async (ctx: AppContext) => {
  if (!ctx.request.file) {
    reply(ctx, 400, { error: '请上传 .mcp.json 文件' });
    return;
  }
  ctx.body = await mcp.importConfigs(ctx.request.file);
}));

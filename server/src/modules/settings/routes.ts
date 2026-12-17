/**
 * 系统设置域 HTTP 适配：只做参数读取、路由级角色门禁、multipart/流式下载与响应赋值。
 * 业务规则、校验、审计与事务在 services/settings.ts，数据访问在 repositories/settings.ts。
 */
import Router from '@koa/router';
import type { AppContext } from '../../http/context.js';
import { PassThrough } from 'node:stream';
import multer from '@koa/multer';
import { route } from '../../http/route.js';
import { reply } from '../../http/reply.js';
import { ApiError } from '../../errors.js';
import { guardUpload } from '../../http/upload.js';
import { authRequired, requireRole } from '../../auth.js';
import { readPage, readPageSize } from '../../http/pagination.js';
import * as settings from './services/settings.js';
import { bodyOf, requireProjectMemberManagement } from './helpers.js';

export const settingsRouter = new Router({ prefix: '/api/settings' });
settingsRouter.use(authRequired);

/* ---------- AI 配置 ---------- */

settingsRouter.get('/ai', requireRole(['admin']), route('settings', async (ctx: AppContext) => {
  ctx.body = await settings.getAiSettings();
}));

settingsRouter.put('/ai', requireRole(['admin']), route('settings', async (ctx: AppContext) => {
  ctx.body = await settings.saveAiSettings(bodyOf(ctx));
}));

/** AI 用量汇总（近 N 天）：设置页 AI 配置 tab 的用量卡数据源。 */
settingsRouter.get('/ai/usage', requireRole(['admin']), route('settings', async (ctx: AppContext) => {
  ctx.body = await settings.getAiUsageSummary(Number(ctx.query.days) || 7);
}));

/* ---------- 质量摘要定时推送：配置、立即推送 ---------- */

settingsRouter.get('/digest', requireRole(['admin']), route('settings', async (ctx: AppContext) => {
  ctx.body = await settings.getDigestSettings();
}));

settingsRouter.put('/digest', requireRole(['admin']), route('settings', async (ctx: AppContext) => {
  ctx.body = await settings.saveDigestSettings(ctx.state.user!, bodyOf(ctx));
}));

/** 立即推送一次（配置页验证通道用）：不改变定时任务的「今天已推送」状态。 */
settingsRouter.post('/digest/send', requireRole(['admin']), route('settings', async (ctx: AppContext) => {
  ctx.body = await settings.sendDigest(ctx.state.user!);
}));

/* ---------- 用例生成模板（对标 MeterSphere 用例模板/设计方法配置） ---------- */

settingsRouter.get('/case-generation-template', requireRole(['admin', 'member']), route('settings', async (ctx: AppContext) => {
  ctx.body = settings.getCaseGenerationTemplateConfig();
}));

settingsRouter.put('/case-generation-template', requireRole(['admin']), route('settings', async (ctx: AppContext) => {
  ctx.body = await settings.updateCaseGenerationTemplate(ctx.state.user!, bodyOf(ctx));
}));

/* ---------- 通知留存策略：只清理已读通知 ---------- */

settingsRouter.get('/notifications', requireRole(['admin']), route('settings', async (ctx: AppContext) => {
  ctx.body = await settings.getNotificationSettings();
}));

settingsRouter.put('/notifications', requireRole(['admin']), route('settings', async (ctx: AppContext) => {
  ctx.body = await settings.saveNotificationSettings(ctx.state.user!, ctx.request.body?.retention_days);
}));

/* ---------- Figma 连接器配置：PAT 凭证管理与连通性测试 ---------- */

settingsRouter.get('/figma', requireRole(['admin']), route('settings', async (ctx: AppContext) => {
  ctx.body = await settings.getFigmaSettings();
}));

settingsRouter.put('/figma', requireRole(['admin']), route('settings', async (ctx: AppContext) => {
  ctx.body = await settings.saveFigmaSettings(ctx.state.user!, ctx.request.body?.pat);
}));

/** 原型自动同步间隔（小时，0 = 关闭）：监视模式原型按此周期自动检查新包 */
settingsRouter.get('/proto-autosync', requireRole(['admin']), route('settings', async (ctx: AppContext) => {
  ctx.body = settings.getProtoAutoSync();
}));

settingsRouter.put('/proto-autosync', requireRole(['admin']), route('settings', async (ctx: AppContext) => {
  ctx.body = await settings.saveProtoAutoSync(ctx.state.user!, ctx.request.body?.hours);
}));

/** 连通性测试：调 Figma /v1/me 验证令牌，不发任何业务数据。 */
settingsRouter.post('/figma/test', requireRole(['admin']), route('settings', async (ctx: AppContext) => {
  ctx.body = await settings.testFigmaConnection();
}));

/* ---------- 个人中心 ---------- */

/** 个人中心档案：当前登录用户的账号、角色、参与项目数与创建时间。 */
settingsRouter.get('/profile', route('settings', async (ctx: AppContext) => {
  ctx.body = await settings.getProfile(ctx.state.user!.id);
}));

/** 个人信息：所有登录用户可改自己的显示名。 */
settingsRouter.put('/profile', route('settings', async (ctx: AppContext) => {
  ctx.body = await settings.updateProfile(ctx.state.user!, bodyOf(ctx));
}));

/** 个人信息：改自己的密码，需验证原密码；当前会话保持有效。 */
settingsRouter.put('/profile/password', route('settings', async (ctx: AppContext) => {
  ctx.body = await settings.changePassword(ctx.state.user!, bodyOf(ctx));
}));

/* ---------- 用户与角色管理 ---------- */

settingsRouter.get('/users', requireRole(['admin']), route('settings', async (ctx: AppContext) => {
  ctx.body = await settings.listUsers();
}));

settingsRouter.get('/roles', requireRole(['admin']), route('settings', async (ctx: AppContext) => {
  ctx.body = await settings.listRoles();
}));

settingsRouter.post('/roles', requireRole(['admin']), route('settings', async (ctx: AppContext) => {
  reply(ctx, 201, await settings.createRole(ctx.state.user!, bodyOf(ctx)));
}));

settingsRouter.put('/roles/:id', requireRole(['admin']), route('settings', async (ctx: AppContext) => {
  ctx.body = await settings.updateRole(ctx.state.user!, ctx.params.id, bodyOf(ctx));
}));

settingsRouter.put('/users/:id/status', requireRole(['admin']), route('settings', async (ctx: AppContext) => {
  ctx.body = await settings.setUserStatus(ctx.state.user!, ctx.params.id, bodyOf(ctx));
}));

/** 管理员重置用户密码：立即失效该用户已有会话（session_version + 1）。 */
settingsRouter.put('/users/:id/password', requireRole(['admin']), route('settings', async (ctx: AppContext) => {
  ctx.body = await settings.resetUserPassword(ctx.state.user!, ctx.params.id, bodyOf(ctx));
}));

/* ---------- 项目成员管理 ---------- */

settingsRouter.get('/projects/:projectId/members', requireProjectMemberManagement, route('settings', async (ctx: AppContext) => {
  ctx.body = await settings.listProjectMembers(Number(ctx.params.projectId));
}));

settingsRouter.put('/projects/:projectId/members/:userId', requireProjectMemberManagement, route('settings', async (ctx: AppContext) => {
  ctx.body = await settings.setProjectMemberRoles(
    ctx.state.user!,
    Number(ctx.params.projectId),
    Number(ctx.params.userId),
    bodyOf(ctx),
  );
}));

settingsRouter.delete('/projects/:projectId/members/:userId', requireProjectMemberManagement, route('settings', async (ctx: AppContext) => {
  ctx.body = await settings.removeProjectMember(
    ctx.state.user!,
    Number(ctx.params.projectId),
    Number(ctx.params.userId),
  );
}));

settingsRouter.post('/users', requireRole(['admin']), route('settings', async (ctx: AppContext) => {
  ctx.body = await settings.createUser(ctx.state.user!, bodyOf(ctx));
}));

settingsRouter.delete('/users/:id', requireRole(['admin']), route('settings', async (ctx: AppContext) => {
  ctx.body = await settings.deleteUser(ctx.state.user!, ctx.params.id);
}));

/* ---------- JSON 备份导出 / 恢复 ---------- */

/** JSON 备份上传上限：大备份超出全局 JSON body 上限（50MB），改走文件上传。 */
const BACKUP_UPLOAD_MB = 128;
const backupUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: BACKUP_UPLOAD_MB * 1024 * 1024, files: 1 } });
/** 恢复上传的拒收错误：超限/字段不符转成 invalid_backup，其余异常交给全局处理器。 */
const restoreUpload = guardUpload(backupUpload.single('file'), (error) => {
  const detail = error.code === 'LIMIT_FILE_SIZE' ? `备份文件超过 ${BACKUP_UPLOAD_MB}MB 限制` : error.message;
  const message = `恢复失败：${detail}`;
  return new ApiError(400, message, { error: 'invalid_backup', message });
});

settingsRouter.get('/backup', requireRole(['admin']), (ctx: AppContext) => {
  ctx.set('Content-Type', 'application/json; charset=utf-8');
  ctx.set('Content-Disposition', `attachment; filename=backup_${new Date().toISOString().slice(0, 10)}.json`);
  // 通过可写流交给 Koa：响应自带背压与压缩，且路由处理器立即返回，不会把整库缓冲到内存。
  const stream = new PassThrough();
  ctx.body = stream;
  // 写满缓冲区时等待 drain，避免慢客户端把整库堆在内存里；客户端断开则中止导出。
  const write = (chunk: string): Promise<void> => new Promise((resolve, reject) => {
    if (stream.destroyed || ctx.res.destroyed) {
      reject(new Error('客户端已断开，导出中止'));
      return;
    }
    if (stream.write(chunk)) {
      resolve();
      return;
    }
    const onDrain = () => { ctx.res.off('close', onClose); resolve(); };
    const onClose = () => { stream.off('drain', onDrain); reject(new Error('客户端已断开，导出中止')); };
    stream.once('drain', onDrain);
    ctx.res.once('close', onClose);
  });
  void settings.exportBackup(write)
    .then(() => { if (!stream.destroyed) stream.end(); })
    .catch((error: unknown) => {
      // 响应头已发出，无法再改状态码：断开连接，避免半截文件被当成有效备份
      console.error('[settings] JSON 备份导出失败', error);
      stream.destroy(error instanceof Error ? error : undefined);
    });
});

/** 读取恢复入参：优先取上传文件，同时兼容历史 JSON body 调用方。 */
function readRestorePayload(ctx: AppContext): { data: Record<string, unknown> } | { message: string } {
  let raw: unknown = ctx.request.body;
  if (ctx.request.file) {
    try {
      raw = JSON.parse(ctx.request.file.buffer.toString('utf8'));
    } catch {
      return { message: '备份文件不是合法的 JSON' };
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { message: 'Backup payload must be an object' };
  return { data: raw as Record<string, unknown> };
}

settingsRouter.post('/restore', requireRole(['admin']), restoreUpload, route('settings', async (ctx: AppContext) => {
  const payload = readRestorePayload(ctx);
  if ('message' in payload) {
    reply(ctx, 400, { error: 'invalid_backup', message: payload.message });
    return;
  }
  ctx.body = await settings.restoreBackup(ctx.state.user!, payload.data);
}));

/* ---------- 备份文件管理 ---------- */

settingsRouter.get('/backups', requireRole(['admin']), route('settings', async (ctx: AppContext) => {
  ctx.body = settings.getBackupList();
}));

settingsRouter.post('/backups/now', requireRole(['admin']), route('settings', async (ctx: AppContext) => {
  ctx.body = settings.createBackupNow(ctx.state.user!);
}));

settingsRouter.get('/backups/:name', requireRole(['admin']), route('settings', async (ctx: AppContext) => {
  const archive = settings.readBackupArchive(ctx.params.name);
  ctx.set('Content-Type', 'application/octet-stream');
  ctx.set('Content-Disposition', `attachment; filename=${ctx.params.name}.tar`);
  ctx.body = archive;
}));

settingsRouter.delete('/backups/:name', requireRole(['admin']), route('settings', async (ctx: AppContext) => {
  ctx.body = settings.deleteBackup(ctx.state.user!, ctx.params.name);
}));

/* ---------- 审计日志 ---------- */

settingsRouter.get('/audit-logs', requireRole(['admin']), route('settings', async (ctx: AppContext) => {
  const action = ctx.query.action == null ? undefined : String(ctx.query.action);
  const user = ctx.query.user == null ? undefined : String(ctx.query.user);
  ctx.body = await settings.listAuditLogs({
    action,
    user,
    page: readPage(ctx.query.page),
    pageSize: readPageSize(ctx.query.page_size, { fallback: 50, max: 200 }),
  });
}));

/* ---------- 开放 API 密钥管理（CI 触发凭据） ---------- */

settingsRouter.get('/api-keys', requireRole(['admin']), route('settings', async (ctx: AppContext) => {
  ctx.body = await settings.listApiKeys(ctx.query.project_id);
}));

settingsRouter.post('/api-keys', requireRole(['admin']), route('settings', async (ctx: AppContext) => {
  reply(ctx, 201, await settings.createApiKey(ctx.state.user!, bodyOf(ctx)));
}));

settingsRouter.delete('/api-keys/:id', requireRole(['admin']), route('settings', async (ctx: AppContext) => {
  ctx.body = await settings.revokeApiKey(ctx.state.user!, ctx.query.project_id, ctx.params.id);
}));

/* ---------- 外发消息模板（企微/飞书群机器人文案） ---------- */

settingsRouter.get('/notification-templates', requireRole(['admin']), route('settings', async (ctx: AppContext) => {
  ctx.body = settings.getNotificationTemplates();
}));

settingsRouter.put('/notification-templates', requireRole(['admin']), route('settings', async (ctx: AppContext) => {
  ctx.body = await settings.saveNotificationTemplates(ctx.state.user!, bodyOf(ctx));
}));

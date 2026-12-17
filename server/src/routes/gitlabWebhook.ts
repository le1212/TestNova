/** GitLab webhook 接收（push 事件实时同步）：密钥校验 → 定位仓库 → 复用同步链落事实 → 异步 AI 分析。 */
import Router from '@koa/router';
import type { AppContext } from '../http/context.js';
import { authRequired } from '../auth.js';
import { isSystemAdminAsync } from '../rbac.js';
import { reply, replyEmpty } from '../http/reply.js';
import { handleGitlabWebhook, listWebhookSecretConnections, rotateWebhookSecret } from '../services/gitlabWebhook.js';

export const gitlabWebhookRouter = new Router({ prefix: '/api' });

gitlabWebhookRouter.post('/gitlab-webhook', async (ctx: AppContext) => {
  const result = await handleGitlabWebhook(ctx.get('x-gitlab-token'), ctx.request.body);
  if (result.empty) {
    replyEmpty(ctx, 204);
    return;
  }
  reply(ctx, result.status, result.body || {});
});

/**
 * Webhook Secret 管理（系统管理员）：生成/查看/重置各连接的 Secret Token。
 * 本路由整体挂载于 /api 且不挂全局 authRequired（ingest 要接受 GitLab 服务端免 JWT 调用），
 * 管理接口按路由单独挂 authRequired 注入 ctx.state.user；前端调用路径为 /api/gitlab-webhook/webhook-secrets。
 */
gitlabWebhookRouter.get('/gitlab-webhook/webhook-secrets', authRequired, async (ctx: AppContext) => {
  if (!await isSystemAdminAsync(ctx.state.user!.id)) {
    reply(ctx, 403, { error: '只有系统管理员可以管理 Webhook 密钥' });
    return;
  }
  ctx.body = await listWebhookSecretConnections();
});

gitlabWebhookRouter.post('/gitlab-webhook/webhook-secrets/:connectionId/rotate', authRequired, async (ctx: AppContext) => {
  if (!await isSystemAdminAsync(ctx.state.user!.id)) {
    reply(ctx, 403, { error: '只有系统管理员可以管理 Webhook 密钥' });
    return;
  }
  const result = await rotateWebhookSecret(Number(ctx.params.connectionId));
  reply(ctx, result.status, result.body || {});
});

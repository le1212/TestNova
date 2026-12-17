/**
 * 通知域 HTTP 适配：只做参数读取、鉴权与响应赋值。
 * 业务规则、事务与数据访问分别在 services/notifications.ts、repositories/notifications.ts。
 */
import Router from '@koa/router';
import type { AppContext } from '../../http/context.js';
import { route } from '../../http/route.js';
import { authRequired } from '../../auth.js';
import { readPage, readPageSize } from '../../http/pagination.js';
import * as notifications from './services/notifications.js';
import { loadNotificationPreferencesAsync, updateNotificationPreferencesAsync } from './services/notificationPreferences.js';

export const notificationsRouter = new Router({ prefix: '/api/notifications' });
notificationsRouter.use(authRequired);

type NotificationCategory = 'all' | 'unread' | 'defect' | 'collab' | 'system';

function readCategory(value: unknown): NotificationCategory {
  return value === 'unread' || value === 'defect' || value === 'collab' || value === 'system' ? value : 'all';
}

function readKeyword(value: unknown): string {
  return String(value ?? '').trim().slice(0, 100);
}

function readBeforeId(value: unknown): number | null {
  const requested = Number(value);
  return Number.isInteger(requested) && requested > 0 ? requested : null;
}

function preferencesBody(ctx: AppContext): { toast_enabled?: unknown; muted_types?: unknown; muted_project_ids?: unknown } {
  return (ctx.request.body || {}) as { toast_enabled?: unknown; muted_types?: unknown; muted_project_ids?: unknown };
}

notificationsRouter.get('/preferences', route('notifications', async (ctx: AppContext) => {
  ctx.body = await loadNotificationPreferencesAsync(ctx.state.user!.id);
}));

notificationsRouter.put('/preferences', route('notifications', async (ctx: AppContext) => {
  ctx.body = await updateNotificationPreferencesAsync(ctx.state.user!.id, preferencesBody(ctx));
}));

notificationsRouter.get('/', route('notifications', async (ctx: AppContext) => {
  ctx.body = await notifications.listNotifications(ctx.state.user!.id, {
    page: readPage(ctx.query.page),
    pageSize: readPageSize(ctx.query.page_size, { fallback: 30, max: 100 }),
    category: readCategory(ctx.query.category),
    keyword: readKeyword(ctx.query.keyword),
    beforeId: readBeforeId(ctx.query.before_id),
  });
}));

// 实时推送轮询端点：返回未读数、分类计数与 after_id 之后的新通知。
notificationsRouter.get('/poll', route('notifications', async (ctx: AppContext) => {
  const afterId = Math.max(0, Number(ctx.query.after_id) || 0);
  ctx.body = await notifications.pollNotifications(ctx.state.user!.id, afterId);
}));

notificationsRouter.patch('/:id/read', route('notifications', async (ctx: AppContext) => {
  await notifications.markNotificationRead(ctx.state.user!.id, Number(ctx.params.id));
  ctx.body = { ok: true };
}));

notificationsRouter.post('/:id/unread', route('notifications', async (ctx: AppContext) => {
  await notifications.markNotificationUnread(ctx.state.user!.id, Number(ctx.params.id));
  ctx.body = { ok: true };
}));

notificationsRouter.delete('/:id', route('notifications', async (ctx: AppContext) => {
  await notifications.deleteNotification(ctx.state.user!.id, Number(ctx.params.id));
  ctx.body = { ok: true };
}));

notificationsRouter.post('/clear-read', route('notifications', async (ctx: AppContext) => {
  ctx.body = { ok: true, count: await notifications.clearReadNotifications(ctx.state.user!.id) };
}));

notificationsRouter.post('/read-all', route('notifications', async (ctx: AppContext) => {
  ctx.body = { ok: true, count: await notifications.markAllNotificationsRead(ctx.state.user!.id) };
}));

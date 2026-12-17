import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import { deleteReadNotificationsBefore } from '../repositories/notifications.js';
import { pruneReminderDismissals } from './notifications.js';
import { findSettingValue, upsertSettingValue } from '../../settings/public.js';

export const NOTIFICATION_RETENTION_KEY = 'notification.retention_days';
export const DEFAULT_NOTIFICATION_RETENTION_DAYS = 90;
const MAX_NOTIFICATION_RETENTION_DAYS = 3650;

export async function getNotificationRetentionDays(database: AsyncQueryable = asyncDb): Promise<number> {
  const raw = await findSettingValue(NOTIFICATION_RETENTION_KEY, database);
  if (raw == null || raw.trim() === '') return DEFAULT_NOTIFICATION_RETENTION_DAYS;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) return DEFAULT_NOTIFICATION_RETENTION_DAYS;
  return Math.min(Math.trunc(value), MAX_NOTIFICATION_RETENTION_DAYS);
}

export async function saveNotificationRetentionDays(days: number, database: AsyncQueryable = asyncDb): Promise<number> {
  const value = Math.trunc(Number(days));
  if (!Number.isFinite(value) || value < 0 || value > MAX_NOTIFICATION_RETENTION_DAYS) {
    throw new Error(`通知保留天数需在 0-${MAX_NOTIFICATION_RETENTION_DAYS} 之间`);
  }
  await upsertSettingValue(NOTIFICATION_RETENTION_KEY, String(value), database);
  return value;
}

/** 只清理已读通知：未读通知无论多旧都保留，避免用户没看到就消失。0 表示不自动清理。 */
export async function runNotificationRetention(database: AsyncQueryable = asyncDb): Promise<number> {
  const days = await getNotificationRetentionDays(database);
  if (days <= 0) return 0;
  const removed = await deleteReadNotificationsBefore(`-${days} day`, database);
  await pruneReminderDismissals(database);
  return removed;
}

let timer: ReturnType<typeof setInterval> | null = null;
let running = false;

/** 启动 30 秒后清一次，之后每 6 小时清一次；失败只告警，不影响主进程。 */
export function startNotificationRetentionScheduler(): void {
  if (timer) return;
  // 内部已 try/catch/finally 兜住，返回的 Promise 不会 reject，可直接交给定时器。
  const run = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      const removed = await runNotificationRetention();
      if (removed > 0) console.log(`[notification-retention] 已清理 ${removed} 条过期已读通知`);
    } catch (error) {
      console.warn(`[notification-retention] 清理失败：${error instanceof Error ? error.message : error}`);
    } finally {
      running = false;
    }
  };
  setTimeout(run, 30_000).unref?.();
  timer = setInterval(run, 6 * 60 * 60 * 1000);
  timer.unref?.();
}

/**
 * 用户级站内通知偏好：解析/校验偏好值并组合仓储异步函数，自身不包含 SQL。
 * 免打扰只影响站内收件箱、角标与实时弹窗；项目群机器人推送仍由项目级机器人配置决定。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import { ApiError } from '../../../errors.js';
import { canAccessProjectAsync } from '../../../rbac.js';
import * as repository from '../repositories/notificationPreferences.js';
import { NOTIFICATION_TYPES } from '../repositories/notifications.js';
import { invalidateNotificationCounts } from './notificationCounts.js';

export interface NotificationPreferences {
  toast_enabled: boolean;
  muted_types: string[];
  muted_project_ids: number[];
}

const ALLOWED_TYPES = new Set<string>(NOTIFICATION_TYPES);
const DEFAULT_PREFERENCES: NotificationPreferences = { toast_enabled: true, muted_types: [], muted_project_ids: [] };

function parseStringArray(value: unknown): string[] {
  try {
    const parsed = JSON.parse(String(value || '[]'));
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function parseNumberArray(value: unknown): number[] {
  try {
    const parsed = JSON.parse(String(value || '[]'));
    return Array.isArray(parsed)
      ? parsed.map(Number).filter((item) => Number.isInteger(item) && item > 0)
      : [];
  } catch {
    return [];
  }
}

/** 异步偏好读取（MySQL 通用）：只在异步调用链使用；同步入口已移除。 */
export async function loadNotificationPreferencesAsync(
  userId: number,
  database: AsyncQueryable = asyncDb,
): Promise<NotificationPreferences> {
  const row = await repository.findNotificationPreferences(userId, database);
  return preferencesFromRow(row);
}

function preferencesFromRow(row: repository.NotificationPreferenceRow | undefined): NotificationPreferences {
  if (!row) return { ...DEFAULT_PREFERENCES };
  return {
    toast_enabled: Number(row.toast_enabled) !== 0,
    muted_types: [...new Set(parseStringArray(row.muted_types))].filter((type) => ALLOWED_TYPES.has(type)),
    muted_project_ids: [...new Set(parseNumberArray(row.muted_project_ids))],
  };
}

/** 异步保存偏好并同步静音范围（MySQL 通用）。 */
export async function updateNotificationPreferencesAsync(
  userId: number,
  input: { toast_enabled?: unknown; muted_types?: unknown; muted_project_ids?: unknown },
  database: AsyncQueryable = asyncDb,
): Promise<NotificationPreferences> {
  const projectIds: number[] = Array.isArray(input.muted_project_ids)
    ? input.muted_project_ids.map((value: unknown) => Number(value))
    : [];
  const requestedProjects = [...new Set<number>(projectIds.filter((id: number) => Number.isInteger(id) && id > 0))];
  for (const id of requestedProjects) {
    if (!(await canAccessProjectAsync(userId, id, database))) {
      throw new ApiError(400, `无权设置项目 ${id} 的通知偏好`);
    }
  }
  const current = await loadNotificationPreferencesAsync(userId, database);
  const mutedTypes = Array.isArray(input.muted_types)
    ? [...new Set(input.muted_types.map(String))].filter((type) => ALLOWED_TYPES.has(type))
    : current.muted_types;
  const mutedProjects = Array.isArray(input.muted_project_ids)
    ? [...new Set(input.muted_project_ids.map(Number))].filter((id) => Number.isInteger(id) && id > 0)
    : current.muted_project_ids;
  const toastEnabled = input.toast_enabled === undefined ? current.toast_enabled : Boolean(input.toast_enabled);
  await repository.upsertNotificationPreferences(userId, {
    toastEnabled,
    mutedTypes,
    mutedProjectIds: mutedProjects,
  }, database);
  await repository.markMutedNotificationsRead(userId, mutedTypes, mutedProjects, database);
  invalidateNotificationCounts(userId);
  return { toast_enabled: toastEnabled, muted_types: mutedTypes, muted_project_ids: mutedProjects };
}

/** 异步静音标记（兼容旧调用方）；已加载偏好的调用方应使用下方重载，避免重复查询。 */
export async function markMutedNotificationsReadAsync(
  userId: number,
  database?: AsyncQueryable,
): Promise<void>;
export async function markMutedNotificationsReadAsync(
  userId: number,
  preferences: Pick<NotificationPreferences, 'muted_types' | 'muted_project_ids'>,
  database?: AsyncQueryable,
): Promise<void>;
export async function markMutedNotificationsReadAsync(
  userId: number,
  preferencesOrDatabase: Pick<NotificationPreferences, 'muted_types' | 'muted_project_ids'> | AsyncQueryable = asyncDb,
  database?: AsyncQueryable,
): Promise<void> {
  const preferences = 'muted_types' in preferencesOrDatabase
    ? preferencesOrDatabase
    : await loadNotificationPreferencesAsync(userId, preferencesOrDatabase);
  if (!preferences.muted_types.length && !preferences.muted_project_ids.length) return;
  await repository.markMutedNotificationsRead(userId, preferences.muted_types, preferences.muted_project_ids, database);
  invalidateNotificationCounts(userId);
}

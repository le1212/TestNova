/**
 * 通知偏好数据访问：偏好读取/写入与被静音通知的已读标记（同步 + 异步过渡）。
 * 从 notifications 仓储拆出，避免通知本体与偏好两类变更原因混在一个文件里。
 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export interface NotificationPreferenceRow {
  toast_enabled: number;
  muted_types: string;
  muted_project_ids: string;
}

const NOTIFICATION_PREFERENCES_SQL = `SELECT toast_enabled, muted_types, muted_project_ids FROM notification_preferences WHERE user_id = ?`;

export async function findNotificationPreferences(
  userId: number, database: AsyncQueryable = asyncDb,
): Promise<NotificationPreferenceRow | undefined> {
  return database.get<NotificationPreferenceRow>(NOTIFICATION_PREFERENCES_SQL, [userId]);
}

/** 异步偏好写入（MySQL 通用）：ON CONFLICT 由方言层翻译。 */
export async function upsertNotificationPreferences(
  userId: number,
  input: { toastEnabled: boolean; mutedTypes: string[]; mutedProjectIds: number[] },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`
    INSERT INTO notification_preferences (user_id, toast_enabled, muted_types, muted_project_ids, updated_at)
    VALUES (?, ?, ?, ?, datetime('now','localtime'))
    ON CONFLICT(user_id) DO UPDATE SET
      toast_enabled = excluded.toast_enabled,
      muted_types = excluded.muted_types,
      muted_project_ids = excluded.muted_project_ids,
      updated_at = excluded.updated_at
  `, [userId, input.toastEnabled ? 1 : 0, JSON.stringify(input.mutedTypes), JSON.stringify(input.mutedProjectIds)]);
}

/** 异步静音标记（MySQL 通用）。 */
export async function markMutedNotificationsRead(
  userId: number, mutedTypes: string[], mutedProjectIds: number[], database: AsyncQueryable = asyncDb,
): Promise<void> {
  const clauses: string[] = [];
  const params: Array<string | number> = [];
  if (mutedTypes.length) {
    clauses.push(`type IN (${mutedTypes.map(() => '?').join(',')})`);
    params.push(...mutedTypes);
  }
  if (mutedProjectIds.length) {
    clauses.push(`project_id IN (${mutedProjectIds.map(() => '?').join(',')})`);
    params.push(...mutedProjectIds);
  }
  if (!clauses.length) return;
  await database.run(`
    UPDATE notifications
    SET read_at = COALESCE(read_at, datetime('now','localtime'))
    WHERE user_id = ? AND read_at IS NULL AND (${clauses.join(' OR ')})
  `, [userId, ...params]);
}

/** 把当前偏好下被静音的通知标为已读，避免它们隐藏后永远占着未读位、也便于留存策略清理。 */

// 偏好过滤与类型清单仍由通知主仓储维护；拆分期从这里统一出口，避免服务层直接依赖两个模块。
export { NOTIFICATION_TYPES, buildNotificationPreferenceFilter } from './notifications.js';

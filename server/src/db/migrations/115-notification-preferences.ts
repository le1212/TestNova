import type { Migration } from './types.js';

/**
 * 通知 P2：
 * - notification_preferences：每个用户的站内通知偏好（实时弹窗开关、免打扰类型/项目）；
 * - 已读通知留存清理按 (read_at, created_at) 扫描，补全局索引。
 */
export const notificationPreferences: Migration = {
  version: 115,
  name: 'notification-preferences',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS notification_preferences (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        toast_enabled INTEGER NOT NULL DEFAULT 1,
        muted_types TEXT NOT NULL DEFAULT '[]',
        muted_project_ids TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
      CREATE INDEX IF NOT EXISTS idx_notifications_retention
        ON notifications(read_at, created_at);
    `);
  },
};

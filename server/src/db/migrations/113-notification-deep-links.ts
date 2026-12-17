import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

/**
 * 通知体系补齐：
 * - 批注/轮次/版本通知补深链外键列，通知中心可直接定位到业务对象；
 * - 到期提醒的「当天忽略」墓碑表：删除或清空已读后，当天不再被轮询重新生成；
 * - 轮询与分页共用 (user_id, id DESC) 索引。
 */
export const notificationDeepLinks: Migration = {
  version: 113,
  name: 'notification-deep-links',
  up(db) {
    ensureColumns(db, 'notifications', [
      { name: 'annotation_id', definition: 'INTEGER REFERENCES requirement_annotations(id) ON DELETE SET NULL' },
      { name: 'version_id', definition: 'INTEGER REFERENCES versions(id) ON DELETE SET NULL' },
      { name: 'round_id', definition: 'INTEGER REFERENCES rounds(id) ON DELETE SET NULL' },
    ]);
    // 历史缺陷提醒可能把「无关联」写成 0，外键开启时这是非法值；统一收敛为空。
    db.exec(`UPDATE notifications SET defect_id = NULL WHERE defect_id = 0`);
    db.exec(`
      CREATE TABLE IF NOT EXISTS notification_reminder_dismissals (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        defect_id INTEGER NOT NULL REFERENCES defects(id) ON DELETE CASCADE,
        type TEXT NOT NULL,
        dismissed_on TEXT NOT NULL,
        PRIMARY KEY (user_id, defect_id, type, dismissed_on)
      );
      CREATE INDEX IF NOT EXISTS idx_notification_reminder_dismissed_on
        ON notification_reminder_dismissals(dismissed_on);
      CREATE INDEX IF NOT EXISTS idx_notifications_user_id
        ON notifications(user_id, id DESC);
    `);
  },
};

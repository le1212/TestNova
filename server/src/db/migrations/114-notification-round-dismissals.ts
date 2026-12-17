import type { Migration } from './types.js';

/**
 * 轮次到期提醒的「当天忽略」墓碑：与缺陷提醒（113）分开存储，
 * 因为轮次提醒只关联 round_id，没有 defect_id。删除/清空已读后当天不再被 6 小时扫描重建。
 */
export const notificationRoundDismissals: Migration = {
  version: 114,
  name: 'notification-round-dismissals',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS notification_round_dismissals (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        round_id INTEGER NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
        type TEXT NOT NULL,
        dismissed_on TEXT NOT NULL,
        PRIMARY KEY (user_id, round_id, type, dismissed_on)
      );
      CREATE INDEX IF NOT EXISTS idx_notification_round_dismissed_on
        ON notification_round_dismissals(dismissed_on);
    `);
  },
};

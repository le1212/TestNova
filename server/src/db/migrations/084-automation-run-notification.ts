import type { Migration } from './types.js';

/** 自动化运行完成通知：notifications 增加 automation_run_id 深链列（跳转运行中心详情）。 */
export const automationRunNotification: Migration = {
  version: 84,
  name: 'automation-run-notification-link',
  up(db) {
    const notifCols = (db.prepare(`PRAGMA table_info(notifications)`).all() as Array<{ name: string }>).map((row) => row.name);
    if (!notifCols.includes('automation_run_id')) {
      db.exec(`ALTER TABLE notifications ADD COLUMN automation_run_id INTEGER`);
    }
  },
};

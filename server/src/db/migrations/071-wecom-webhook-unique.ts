import type { Migration } from './types.js';

/**
 * 企业微信机器人 webhook 唯一约束：同一个 webhook 添加两次 = 同一群重复收同一条通知
 * （每个机器人是独立投递目标，系统不感知群身份），直接在入口挡住。
 */
const WECOM_UNIQUE_SQL = `
CREATE UNIQUE INDEX IF NOT EXISTS idx_wecom_robots_webhook ON wecom_robots(webhook_url);
`;

export const wecomWebhookUnique: Migration = {
  version: 71,
  name: 'wecom-webhook-unique',
  up(db) {
    db.exec(WECOM_UNIQUE_SQL);
  },
};

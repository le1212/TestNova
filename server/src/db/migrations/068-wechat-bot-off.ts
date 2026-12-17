import type { Migration } from './types.js';

/**
 * 下线个人微信机器人（用户拍板：不稳定且已被飞书通道替代），仅保留飞书通道。
 *
 * - 删除微信专用四表与 notifications 触发器（trg_wechat_event_insert）；
 *   迁移文件本身按 append-only 规则保留（063/064/065/066 不回改）。
 * - 审计流水 wechat_bot_messages 更名为 bot_messages：它是微信/飞书共用的机器人审计表，
 *   历史数据（含 channel='wechat' 的旧流水）完整保留，仅表名归位。
 * - 清理 settings 里的 wechat.bot 配置。
 */
const WECHAT_OFF_SQL = `
DROP TRIGGER IF EXISTS trg_wechat_event_insert;
DROP TABLE IF EXISTS wechat_outbox;
DROP TABLE IF EXISTS wechat_events;
DROP TABLE IF EXISTS wechat_binding_projects;
DROP TABLE IF EXISTS wechat_bindings;
ALTER TABLE wechat_bot_messages RENAME TO bot_messages;
DELETE FROM settings WHERE key = 'wechat.bot';
`;

export const wechatBotOff: Migration = {
  version: 68,
  name: 'wechat-bot-off',
  up(db) {
    db.exec(WECHAT_OFF_SQL);
  },
};

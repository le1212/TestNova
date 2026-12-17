import type { Migration } from './types.js';

/**
 * 出站水位改为「绑定粒度」。
 *
 * 原实现用全局游标（settings: wechat.outbound_cursor），在「先积累事件、后配置网关」的场景下，
 * 首次派发会把游标直接对齐到当前最大事件 id，这批事件从此永不投递（冒烟测试实测复现）。
 *
 * 改为每个绑定记录起始事件 id：绑定生效时刻之前的通知不投递（不打扰历史消息），
 * 绑定生效之后产生的事件（含网关离线期间积累的）都会正常补投。
 * 存量绑定按当前最大事件 id 回填，避免升级瞬间把历史通知灌进群。
 */
export const wechatBindingWatermark: Migration = {
  version: 64,
  name: 'wechat-binding-watermark',
  up(db) {
    db.exec(`
      ALTER TABLE wechat_bindings ADD COLUMN from_event_id INTEGER NOT NULL DEFAULT 0;
      UPDATE wechat_bindings SET from_event_id = (SELECT IFNULL(MAX(id), 0) FROM wechat_events);
      DELETE FROM settings WHERE key = 'wechat.outbound_cursor';
    `);
  },
};

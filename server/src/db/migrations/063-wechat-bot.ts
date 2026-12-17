import type { Migration } from './types.js';

/**
 * 微信机器人（个人微信小号 · WeChatFerry 网关）数据结构。
 *
 * 设计要点：
 * - wechat_bindings：会话（群 / 私聊）↔ 项目绑定，是权限与通知路由的唯一事实来源。
 *   群即访问边界——只读问答的作用域由绑定项目限定，因此无需再维护 wxid → 系统用户映射。
 * - wechat_events：出站通知事件。由 notifications 的 INSERT 触发器写入，触发条件为
 *   「项目存在 + 该项目至少有一个启用绑定」，并按 dedup_key 做 120 秒去重窗口——
 *   同一缺陷事件会分别给多个接收人写 notifications，去重后群内只推一条。
 * - wechat_outbox：事件 × 会话的投递行，由派发器按当前绑定惰性物化（UNIQUE(event_id, chat_id)）。
 *   惰性物化的意义：绑定新增在后的事件也能补投，且每个会话各自持有重试状态与错误信息。
 * - wechat_bot_messages：入站提问与机器人回复的审计流水（含拒绝、限流、异常），供排障与风控复盘。
 *
 * 触发器带「项目仍存在」守卫：notifications 对 projects 是级联删除，删项目时会先删父行，
 * 若无守卫，向带 FK 的 wechat_events 插入会直接让删项目失败（与 044 迁移踩过的坑一致）。
 */
const WECHAT_BOT_SQL = `
CREATE TABLE IF NOT EXISTS wechat_bindings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  chat_type TEXT NOT NULL DEFAULT 'group',
  chat_id TEXT NOT NULL UNIQUE,
  chat_name TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  ai_qa_enabled INTEGER NOT NULL DEFAULT 1,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_wechat_bindings_project ON wechat_bindings(project_id, enabled);

CREATE TABLE IF NOT EXISTS wechat_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  notification_id INTEGER,
  dedup_key TEXT NOT NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  defect_id INTEGER,
  case_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_wechat_events_dedup ON wechat_events(dedup_key, created_at);
CREATE INDEX IF NOT EXISTS idx_wechat_events_project ON wechat_events(project_id, id);

CREATE TABLE IF NOT EXISTS wechat_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES wechat_events(id) ON DELETE CASCADE,
  project_id INTEGER NOT NULL,
  chat_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_retry_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  sent_at TEXT,
  UNIQUE (event_id, chat_id)
);
CREATE INDEX IF NOT EXISTS idx_wechat_outbox_pending ON wechat_outbox(status, next_retry_at, id);
CREATE INDEX IF NOT EXISTS idx_wechat_outbox_recent ON wechat_outbox(id DESC);

CREATE TABLE IF NOT EXISTS wechat_bot_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  direction TEXT NOT NULL,
  chat_type TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  sender_wxid TEXT NOT NULL DEFAULT '',
  sender_name TEXT NOT NULL DEFAULT '',
  project_id INTEGER,
  kind TEXT NOT NULL DEFAULT 'qa',
  content TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'ok',
  detail TEXT NOT NULL DEFAULT '',
  latency_ms INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_wechat_bot_messages_chat ON wechat_bot_messages(chat_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_wechat_bot_messages_recent ON wechat_bot_messages(id DESC);

CREATE TRIGGER IF NOT EXISTS trg_wechat_event_insert AFTER INSERT ON notifications BEGIN
  INSERT INTO wechat_events (project_id, notification_id, dedup_key, type, title, content, defect_id, case_id)
  SELECT NEW.project_id, NEW.id,
         NEW.project_id || '|' || NEW.type || '|' || IFNULL(NEW.defect_id, 0) || '|' || IFNULL(NEW.case_id, 0) || '|' || NEW.title || '|' || NEW.content,
         NEW.type, NEW.title, NEW.content, NEW.defect_id, NEW.case_id
  WHERE NEW.project_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM projects WHERE id = NEW.project_id)
    AND EXISTS (SELECT 1 FROM wechat_bindings b WHERE b.project_id = NEW.project_id AND b.enabled = 1)
    AND NOT EXISTS (
      SELECT 1 FROM wechat_events e
      WHERE e.dedup_key = NEW.project_id || '|' || NEW.type || '|' || IFNULL(NEW.defect_id, 0) || '|' || IFNULL(NEW.case_id, 0) || '|' || NEW.title || '|' || NEW.content
        AND e.created_at >= datetime('now','localtime','-120 seconds')
    );
END;
`;

export const wechatBot: Migration = {
  version: 63,
  name: 'wechat-bot',
  up(db) {
    db.exec(WECHAT_BOT_SQL);
  },
};

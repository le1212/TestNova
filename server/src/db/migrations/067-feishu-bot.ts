import type { Migration } from './types.js';

/**
 * 飞书机器人（官方自建应用 + WebSocket 长连接，无需公网地址）。
 *
 * 结构与微信通道镜像（单一职责分域，复用同一套通知事件语义）：
 * - feishu_bindings / feishu_binding_projects：会话级绑定（scope = 'project' | 'multi' | 'all'），
 *   from_event_id 为该会话的出站水位——绑定之前的历史事件不补投。
 * - feishu_events / feishu_outbox：由 notifications 的 INSERT 触发器写入，条件为
 *   「项目存在 + 至少一个启用的飞书绑定覆盖该项目」，按 dedup_key 做 120 秒去重窗口。
 * - 审计复用 wechat_bot_messages（新增 channel 列，'wechat' | 'feishu'），避免第二套审计流水。
 *
 * 触发器带「项目仍存在」守卫（notifications 级联删项目时防止 FK 插入失败，见 063 的教训）；
 * 先 DROP TRIGGER 再动表（065 的教训）。
 */
const FEISHU_BOT_SQL = `
ALTER TABLE wechat_bot_messages ADD COLUMN channel TEXT NOT NULL DEFAULT 'wechat';
CREATE INDEX IF NOT EXISTS idx_wechat_bot_messages_channel ON wechat_bot_messages(channel, id DESC);

CREATE TABLE IF NOT EXISTS feishu_bindings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scope TEXT NOT NULL DEFAULT 'project',
  project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
  chat_type TEXT NOT NULL DEFAULT 'group',
  chat_id TEXT NOT NULL UNIQUE,
  chat_name TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  ai_qa_enabled INTEGER NOT NULL DEFAULT 1,
  from_event_id INTEGER NOT NULL DEFAULT 0,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_feishu_bindings_project ON feishu_bindings(project_id, enabled);

CREATE TABLE IF NOT EXISTS feishu_binding_projects (
  binding_id INTEGER NOT NULL REFERENCES feishu_bindings(id) ON DELETE CASCADE,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  PRIMARY KEY (binding_id, project_id)
);
CREATE INDEX IF NOT EXISTS idx_feishu_binding_projects_project ON feishu_binding_projects(project_id);

CREATE TABLE IF NOT EXISTS feishu_events (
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
CREATE INDEX IF NOT EXISTS idx_feishu_events_dedup ON feishu_events(dedup_key, created_at);
CREATE INDEX IF NOT EXISTS idx_feishu_events_project ON feishu_events(project_id, id);

CREATE TABLE IF NOT EXISTS feishu_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES feishu_events(id) ON DELETE CASCADE,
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
CREATE INDEX IF NOT EXISTS idx_feishu_outbox_pending ON feishu_outbox(status, next_retry_at, id);
CREATE INDEX IF NOT EXISTS idx_feishu_outbox_recent ON feishu_outbox(id DESC);

CREATE TRIGGER IF NOT EXISTS trg_feishu_event_insert AFTER INSERT ON notifications BEGIN
  INSERT INTO feishu_events (project_id, notification_id, dedup_key, type, title, content, defect_id, case_id)
  SELECT NEW.project_id, NEW.id,
         NEW.project_id || '|' || NEW.type || '|' || IFNULL(NEW.defect_id, 0) || '|' || IFNULL(NEW.case_id, 0) || '|' || NEW.title || '|' || NEW.content,
         NEW.type, NEW.title, NEW.content, NEW.defect_id, NEW.case_id
  WHERE NEW.project_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM projects WHERE id = NEW.project_id)
    AND EXISTS (
      SELECT 1 FROM feishu_bindings b
      WHERE b.enabled = 1 AND (
        b.scope = 'all'
        OR b.project_id = NEW.project_id
        OR EXISTS (SELECT 1 FROM feishu_binding_projects bp WHERE bp.binding_id = b.id AND bp.project_id = NEW.project_id)
      )
    )
    AND NOT EXISTS (
      SELECT 1 FROM feishu_events e
      WHERE e.dedup_key = NEW.project_id || '|' || NEW.type || '|' || IFNULL(NEW.defect_id, 0) || '|' || IFNULL(NEW.case_id, 0) || '|' || NEW.title || '|' || NEW.content
        AND e.created_at >= datetime('now','localtime','-120 seconds')
    );
END;
`;

export const feishuBot: Migration = {
  version: 67,
  name: 'feishu-bot',
  up(db) {
    db.exec(FEISHU_BOT_SQL);
  },
};

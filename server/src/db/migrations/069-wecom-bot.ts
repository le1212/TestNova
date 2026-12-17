import type { Migration } from './types.js';

/**
 * 企业微信群机器人（出站通知，send-only）。
 *
 * 群机器人 webhook 只能发消息不能收，故没有入站问答；通知语义与飞书通道镜像：
 * - wecom_robots：机器人列表（webhook 地址 + 项目范围 scope='project'|'all' + 出站水位）。
 * - wecom_events / wecom_outbox：notifications 的 INSERT 触发器写入（120 秒窗口去重，
 *   守卫=项目存在 + 至少一个启用机器人覆盖该项目），派发器惰性物化投递行并按行重试。
 * 机器人粒度水位：新绑定的机器人不补投历史通知。
 */
const WECOM_BOT_SQL = `
CREATE TABLE IF NOT EXISTS wecom_robots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL DEFAULT '',
  webhook_url TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'project',
  project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 1,
  from_event_id INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_wecom_robots_project ON wecom_robots(project_id, enabled);

CREATE TABLE IF NOT EXISTS wecom_events (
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
CREATE INDEX IF NOT EXISTS idx_wecom_events_dedup ON wecom_events(dedup_key, created_at);
CREATE INDEX IF NOT EXISTS idx_wecom_events_project ON wecom_events(project_id, id);

CREATE TABLE IF NOT EXISTS wecom_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES wecom_events(id) ON DELETE CASCADE,
  project_id INTEGER NOT NULL,
  robot_id INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_retry_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  sent_at TEXT,
  UNIQUE (event_id, robot_id)
);
CREATE INDEX IF NOT EXISTS idx_wecom_outbox_pending ON wecom_outbox(status, next_retry_at, id);
CREATE INDEX IF NOT EXISTS idx_wecom_outbox_recent ON wecom_outbox(id DESC);

CREATE TRIGGER IF NOT EXISTS trg_wecom_event_insert AFTER INSERT ON notifications BEGIN
  INSERT INTO wecom_events (project_id, notification_id, dedup_key, type, title, content, defect_id, case_id)
  SELECT NEW.project_id, NEW.id,
         NEW.project_id || '|' || NEW.type || '|' || IFNULL(NEW.defect_id, 0) || '|' || IFNULL(NEW.case_id, 0) || '|' || NEW.title || '|' || NEW.content,
         NEW.type, NEW.title, NEW.content, NEW.defect_id, NEW.case_id
  WHERE NEW.project_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM projects WHERE id = NEW.project_id)
    AND EXISTS (
      SELECT 1 FROM wecom_robots r
      WHERE r.enabled = 1 AND (r.scope = 'all' OR r.project_id = NEW.project_id)
    )
    AND NOT EXISTS (
      SELECT 1 FROM wecom_events e
      WHERE e.dedup_key = NEW.project_id || '|' || NEW.type || '|' || IFNULL(NEW.defect_id, 0) || '|' || IFNULL(NEW.case_id, 0) || '|' || NEW.title || '|' || NEW.content
        AND e.created_at >= datetime('now','localtime','-120 seconds')
    );
END;
`;

export const wecomBot: Migration = {
  version: 69,
  name: 'wecom-bot',
  up(db) {
    db.exec(WECOM_BOT_SQL);
  },
};

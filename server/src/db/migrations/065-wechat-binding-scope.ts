import type { Migration } from './types.js';

/**
 * 绑定语义扩展：scope = 'project'（原有，绑定单项目）| 'all'（通配：接收全部项目的通知推送）。
 *
 * 背景：群绑定原本只影响通知路由，但问答也因此被限制在绑定项目内，用户要求问答默认覆盖全部项目、
 * 群可选「绑定所有项目」只为了收全部通知。实现选择：
 *  - 绑定表加 scope 列（project_id 允许 NULL，all 绑定不指向任何项目）；
 *  - 重建表（SQLite 不支持修改列约束）；
 *  - 通知事件触发器（063 版把事件入队与「该项目存在启用绑定」耦合）改为只要存在任一启用绑定
 *    （含 all 通配）就入队，具体投递范围由派发器的物化 JOIN 决定；
 *  - 知识库问答与绑定解耦：默认跨全部项目检索（见 wechat/qa.ts 与 inbound.ts）。
 */

const WECHAT_SCOPE_SQL = `
DROP TRIGGER IF EXISTS trg_wechat_event_insert;

CREATE TABLE wechat_bindings_new (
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

INSERT INTO wechat_bindings_new
  (scope, project_id, chat_type, chat_id, chat_name, enabled, ai_qa_enabled, from_event_id, created_by_user_id, created_at, updated_at)
SELECT 'project', project_id, chat_type, chat_id, chat_name, enabled, ai_qa_enabled, from_event_id, created_by_user_id, created_at, updated_at
FROM wechat_bindings;

DROP TABLE wechat_bindings;
ALTER TABLE wechat_bindings_new RENAME TO wechat_bindings;

CREATE INDEX IF NOT EXISTS idx_wechat_bindings_project ON wechat_bindings(project_id, enabled);
CREATE INDEX IF NOT EXISTS idx_wechat_bindings_all ON wechat_bindings(scope, enabled);

DROP TRIGGER IF EXISTS trg_wechat_event_insert;
CREATE TRIGGER trg_wechat_event_insert AFTER INSERT ON notifications BEGIN
  INSERT INTO wechat_events (project_id, notification_id, dedup_key, type, title, content, defect_id, case_id)
  SELECT NEW.project_id, NEW.id,
         NEW.project_id || '|' || NEW.type || '|' || IFNULL(NEW.defect_id, 0) || '|' || IFNULL(NEW.case_id, 0) || '|' || NEW.title || '|' || NEW.content,
         NEW.type, NEW.title, NEW.content, NEW.defect_id, NEW.case_id
  WHERE NEW.project_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM projects WHERE id = NEW.project_id)
    AND EXISTS (
      SELECT 1 FROM wechat_bindings b
      WHERE b.enabled = 1 AND (b.scope = 'all' OR b.project_id = NEW.project_id)
    )
    AND NOT EXISTS (
      SELECT 1 FROM wechat_events e
      WHERE e.dedup_key = NEW.project_id || '|' || NEW.type || '|' || IFNULL(NEW.defect_id, 0) || '|' || IFNULL(NEW.case_id, 0) || '|' || NEW.title || '|' || NEW.content
        AND e.created_at >= datetime('now','localtime','-120 seconds')
    );
END;
`;

export const wechatBindingScope: Migration = {
  version: 65,
  name: 'wechat-binding-scope',
  up(db) {
    db.exec(WECHAT_SCOPE_SQL);
  },
};

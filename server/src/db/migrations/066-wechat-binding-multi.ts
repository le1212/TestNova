import type { Migration } from './types.js';

/**
 * 绑定支持多项目：wechat_binding_projects 子表存一个绑定对应的项目集合
 * （scope = 'project' 单项目 | 'multi' 多项目（子表） | 'all' 通配全部）。
 * 通知事件触发器同步覆盖三种形态；先 DROP TRIGGER 再动表结构（065 的教训）。
 */
const WECHAT_MULTI_SQL = `
CREATE TABLE IF NOT EXISTS wechat_binding_projects (
  binding_id INTEGER NOT NULL REFERENCES wechat_bindings(id) ON DELETE CASCADE,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  PRIMARY KEY (binding_id, project_id)
);
CREATE INDEX IF NOT EXISTS idx_wechat_binding_projects_project ON wechat_binding_projects(project_id);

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
      WHERE b.enabled = 1 AND (
        b.scope = 'all'
        OR b.project_id = NEW.project_id
        OR EXISTS (SELECT 1 FROM wechat_binding_projects bp WHERE bp.binding_id = b.id AND bp.project_id = NEW.project_id)
      )
    )
    AND NOT EXISTS (
      SELECT 1 FROM wechat_events e
      WHERE e.dedup_key = NEW.project_id || '|' || NEW.type || '|' || IFNULL(NEW.defect_id, 0) || '|' || IFNULL(NEW.case_id, 0) || '|' || NEW.title || '|' || NEW.content
        AND e.created_at >= datetime('now','localtime','-120 seconds')
    );
END;
`;

export const wechatBindingMulti: Migration = {
  version: 66,
  name: 'wechat-binding-multi',
  up(db) {
    db.exec(WECHAT_MULTI_SQL);
  },
};

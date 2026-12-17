import type { Migration } from './types.js';

/**
 * 企业微信机器人支持多项目：wecom_robot_projects 子表存一个机器人对应的项目集合
 * （scope = 'project' 单项目 | 'multi' 多项目（子表） | 'all' 通配全部），与飞书绑定语义对齐。
 * 触发器同步覆盖三种形态；先 DROP TRIGGER 再动表（065 的教训）。
 */
const WECOM_MULTI_SQL = `
CREATE TABLE IF NOT EXISTS wecom_robot_projects (
  robot_id INTEGER NOT NULL REFERENCES wecom_robots(id) ON DELETE CASCADE,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  PRIMARY KEY (robot_id, project_id)
);
CREATE INDEX IF NOT EXISTS idx_wecom_robot_projects_project ON wecom_robot_projects(project_id);

DROP TRIGGER IF EXISTS trg_wecom_event_insert;
CREATE TRIGGER trg_wecom_event_insert AFTER INSERT ON notifications BEGIN
  INSERT INTO wecom_events (project_id, notification_id, dedup_key, type, title, content, defect_id, case_id)
  SELECT NEW.project_id, NEW.id,
         NEW.project_id || '|' || NEW.type || '|' || IFNULL(NEW.defect_id, 0) || '|' || IFNULL(NEW.case_id, 0) || '|' || NEW.title || '|' || NEW.content,
         NEW.type, NEW.title, NEW.content, NEW.defect_id, NEW.case_id
  WHERE NEW.project_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM projects WHERE id = NEW.project_id)
    AND EXISTS (
      SELECT 1 FROM wecom_robots r
      WHERE r.enabled = 1 AND (
        r.scope = 'all'
        OR r.project_id = NEW.project_id
        OR EXISTS (SELECT 1 FROM wecom_robot_projects rp WHERE rp.robot_id = r.id AND rp.project_id = NEW.project_id)
      )
    )
    AND NOT EXISTS (
      SELECT 1 FROM wecom_events e
      WHERE e.dedup_key = NEW.project_id || '|' || NEW.type || '|' || IFNULL(NEW.defect_id, 0) || '|' || IFNULL(NEW.case_id, 0) || '|' || NEW.title || '|' || NEW.content
        AND e.created_at >= datetime('now','localtime','-120 seconds')
    );
END;
`;

export const wecomMulti: Migration = {
  version: 70,
  name: 'wecom-multi-projects',
  up(db) {
    db.exec(WECOM_MULTI_SQL);
  },
};

-- MySQL 8.0 触发器（由 server/scripts/generate-mysql-triggers.mjs 从 SQLite 触发器生成，勿手改）
-- 共 21 个；每条 CREATE TRIGGER 是完整语句（内含分号），执行时不要按分号拆分
-- 执行顺序：数据迁移完成后再应用，避免导入历史数据时触发脏队列/历史通知事件

DROP TRIGGER IF EXISTS `trg_ai_dirty_analysis_delete`;

DROP TRIGGER IF EXISTS `trg_ai_dirty_analysis_insert`;

DROP TRIGGER IF EXISTS `trg_ai_dirty_analysis_update`;

DROP TRIGGER IF EXISTS `trg_ai_dirty_api_case_delete`;

DROP TRIGGER IF EXISTS `trg_ai_dirty_api_case_insert`;

DROP TRIGGER IF EXISTS `trg_ai_dirty_api_case_update`;

DROP TRIGGER IF EXISTS `trg_ai_dirty_case_delete`;

DROP TRIGGER IF EXISTS `trg_ai_dirty_case_insert`;

DROP TRIGGER IF EXISTS `trg_ai_dirty_case_update`;

DROP TRIGGER IF EXISTS `trg_ai_dirty_module_delete`;

DROP TRIGGER IF EXISTS `trg_ai_dirty_module_rename`;

DROP TRIGGER IF EXISTS `trg_ai_dirty_point_delete`;

DROP TRIGGER IF EXISTS `trg_ai_dirty_point_insert`;

DROP TRIGGER IF EXISTS `trg_ai_dirty_point_title`;

DROP TRIGGER IF EXISTS `trg_ai_dirty_point_update`;

DROP TRIGGER IF EXISTS `trg_ai_dirty_requirement_delete`;

DROP TRIGGER IF EXISTS `trg_ai_dirty_requirement_insert`;

DROP TRIGGER IF EXISTS `trg_ai_dirty_requirement_rename`;

DROP TRIGGER IF EXISTS `trg_ai_dirty_requirement_update`;

DROP TRIGGER IF EXISTS `trg_feishu_event_insert`;

DROP TRIGGER IF EXISTS `trg_wecom_event_insert`;

CREATE TRIGGER `trg_ai_dirty_analysis_delete` AFTER DELETE ON `requirement_point_ai_analysis` FOR EACH ROW
BEGIN
  INSERT IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
        SELECT OLD.project_id, 'requirement_point_analysis', OLD.requirement_point_id
        WHERE EXISTS (SELECT 1 FROM projects WHERE id = OLD.project_id);
END;

CREATE TRIGGER `trg_ai_dirty_analysis_insert` AFTER INSERT ON `requirement_point_ai_analysis` FOR EACH ROW
BEGIN
  INSERT IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  VALUES (NEW.project_id, 'requirement_point_analysis', NEW.requirement_point_id);
END;

CREATE TRIGGER `trg_ai_dirty_analysis_update` AFTER UPDATE ON `requirement_point_ai_analysis` FOR EACH ROW
BEGIN
  IF NOT (OLD.`status` <=> NEW.`status` AND OLD.`content_json` <=> NEW.`content_json` AND OLD.`code` <=> NEW.`code` AND OLD.`analysis_type` <=> NEW.`analysis_type` AND OLD.`category` <=> NEW.`category` AND OLD.`requirement_point_id` <=> NEW.`requirement_point_id`) THEN
  INSERT IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  VALUES (NEW.project_id, 'requirement_point_analysis', NEW.requirement_point_id);
  END IF;
END;

CREATE TRIGGER `trg_ai_dirty_api_case_delete` AFTER DELETE ON `api_cases` FOR EACH ROW
BEGIN
  INSERT IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  SELECT OLD.project_id, 'api_case', OLD.id WHERE EXISTS (SELECT 1 FROM projects WHERE id = OLD.project_id);
END;

CREATE TRIGGER `trg_ai_dirty_api_case_insert` AFTER INSERT ON `api_cases` FOR EACH ROW
BEGIN
  INSERT IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  VALUES (NEW.project_id, 'api_case', NEW.id);
END;

CREATE TRIGGER `trg_ai_dirty_api_case_update` AFTER UPDATE ON `api_cases` FOR EACH ROW
BEGIN
  IF NOT (OLD.`name` <=> NEW.`name` AND OLD.`method` <=> NEW.`method` AND OLD.`url` <=> NEW.`url` AND OLD.`folder` <=> NEW.`folder` AND OLD.`description` <=> NEW.`description`) THEN
  INSERT IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  VALUES (NEW.project_id, 'api_case', NEW.id);
  END IF;
END;

CREATE TRIGGER `trg_ai_dirty_case_delete` AFTER DELETE ON `cases` FOR EACH ROW
BEGIN
  INSERT INTO ai_chunk_dirty(project_id, source_type, source_id)
        SELECT OLD.project_id, 'case', OLD.id
        WHERE EXISTS (SELECT 1 FROM projects WHERE id = OLD.project_id)
          AND NOT EXISTS (
            SELECT 1 FROM ai_chunk_dirty d
            WHERE d.project_id = OLD.project_id AND d.source_type = 'case' AND d.source_id = OLD.id
          );
END;

CREATE TRIGGER `trg_ai_dirty_case_insert` AFTER INSERT ON `cases` FOR EACH ROW
BEGIN
  INSERT INTO ai_chunk_dirty(project_id, source_type, source_id)
        SELECT NEW.project_id, 'case', NEW.id
        WHERE NOT EXISTS (
          SELECT 1 FROM ai_chunk_dirty d
          WHERE d.project_id = NEW.project_id AND d.source_type = 'case' AND d.source_id = NEW.id
        );
END;

CREATE TRIGGER `trg_ai_dirty_case_update` AFTER UPDATE ON `cases` FOR EACH ROW
BEGIN
  IF NOT (OLD.`title` <=> NEW.`title` AND OLD.`priority` <=> NEW.`priority` AND OLD.`type` <=> NEW.`type` AND OLD.`tags` <=> NEW.`tags` AND OLD.`precondition` <=> NEW.`precondition` AND OLD.`steps` <=> NEW.`steps` AND OLD.`expected` <=> NEW.`expected` AND OLD.`status` <=> NEW.`status` AND OLD.`module_id` <=> NEW.`module_id` AND OLD.`deleted_at` <=> NEW.`deleted_at`) THEN
  INSERT INTO ai_chunk_dirty(project_id, source_type, source_id)
        SELECT NEW.project_id, 'case', NEW.id
        WHERE NOT EXISTS (
          SELECT 1 FROM ai_chunk_dirty d
          WHERE d.project_id = NEW.project_id AND d.source_type = 'case' AND d.source_id = NEW.id
        );
  END IF;
END;

CREATE TRIGGER `trg_ai_dirty_module_delete` BEFORE DELETE ON `modules` FOR EACH ROW
BEGIN
  INSERT INTO ai_chunk_dirty(project_id, source_type, source_id)
        SELECT c.project_id, 'case', c.id
        FROM cases c
        WHERE c.module_id = OLD.id AND c.deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM projects WHERE id = OLD.project_id)
          AND NOT EXISTS (
            SELECT 1 FROM ai_chunk_dirty d
            WHERE d.project_id = c.project_id AND d.source_type = 'case' AND d.source_id = c.id
          );
END;

CREATE TRIGGER `trg_ai_dirty_module_rename` AFTER UPDATE ON `modules` FOR EACH ROW
BEGIN
  IF NOT (OLD.`name` <=> NEW.`name`) THEN
  INSERT INTO ai_chunk_dirty(project_id, source_type, source_id)
        SELECT c.project_id, 'case', c.id
        FROM cases c
        WHERE c.module_id = NEW.id AND c.deleted_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM ai_chunk_dirty d
            WHERE d.project_id = c.project_id AND d.source_type = 'case' AND d.source_id = c.id
          );
  END IF;
END;

CREATE TRIGGER `trg_ai_dirty_point_delete` AFTER DELETE ON `requirement_points` FOR EACH ROW
BEGIN
  INSERT IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
        SELECT r.project_id, 'requirement_point', OLD.id FROM requirements r
        WHERE r.id = OLD.requirement_id AND EXISTS (SELECT 1 FROM projects WHERE id = r.project_id);
END;

CREATE TRIGGER `trg_ai_dirty_point_insert` AFTER INSERT ON `requirement_points` FOR EACH ROW
BEGIN
  INSERT IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  SELECT r.project_id, 'requirement_point', NEW.id FROM requirements r WHERE r.id = NEW.requirement_id;
END;

CREATE TRIGGER `trg_ai_dirty_point_title` AFTER UPDATE ON `requirement_points` FOR EACH ROW
BEGIN
  IF NOT (OLD.`title` <=> NEW.`title`) THEN
  INSERT IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  SELECT r.project_id, 'requirement_point_analysis', NEW.id FROM requirements r WHERE r.id = NEW.requirement_id;
  END IF;
END;

CREATE TRIGGER `trg_ai_dirty_point_update` AFTER UPDATE ON `requirement_points` FOR EACH ROW
BEGIN
  IF NOT (OLD.`title` <=> NEW.`title` AND OLD.`description` <=> NEW.`description` AND OLD.`category` <=> NEW.`category` AND OLD.`priority` <=> NEW.`priority` AND OLD.`status` <=> NEW.`status` AND OLD.`requirement_id` <=> NEW.`requirement_id`) THEN
  INSERT IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  SELECT r.project_id, 'requirement_point', NEW.id FROM requirements r WHERE r.id = NEW.requirement_id;
  INSERT IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  SELECT r.project_id, 'requirement_point', OLD.id FROM requirements r WHERE r.id = OLD.requirement_id;
  END IF;
END;

CREATE TRIGGER `trg_ai_dirty_requirement_delete` BEFORE DELETE ON `requirements` FOR EACH ROW
BEGIN
  INSERT IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
        SELECT OLD.project_id, 'requirement', OLD.id WHERE EXISTS (SELECT 1 FROM projects WHERE id = OLD.project_id);
  INSERT IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
        SELECT OLD.project_id, 'requirement_point', id FROM requirement_points
        WHERE requirement_id = OLD.id AND EXISTS (SELECT 1 FROM projects WHERE id = OLD.project_id);
  INSERT IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
        SELECT OLD.project_id, 'requirement_point_analysis', requirement_point_id FROM requirement_point_ai_analysis
        WHERE requirement_id = OLD.id AND EXISTS (SELECT 1 FROM projects WHERE id = OLD.project_id);
END;

CREATE TRIGGER `trg_ai_dirty_requirement_insert` AFTER INSERT ON `requirements` FOR EACH ROW
BEGIN
  INSERT IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  VALUES (NEW.project_id, 'requirement', NEW.id);
END;

CREATE TRIGGER `trg_ai_dirty_requirement_rename` AFTER UPDATE ON `requirements` FOR EACH ROW
BEGIN
  IF NOT (OLD.`name` <=> NEW.`name`) THEN
  INSERT IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  SELECT NEW.project_id, 'requirement_point', id FROM requirement_points WHERE requirement_id = NEW.id;
  INSERT IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  SELECT NEW.project_id, 'requirement_point_analysis', requirement_point_id
  FROM requirement_point_ai_analysis WHERE requirement_id = NEW.id;
  END IF;
END;

CREATE TRIGGER `trg_ai_dirty_requirement_update` AFTER UPDATE ON `requirements` FOR EACH ROW
BEGIN
  IF NOT (OLD.`name` <=> NEW.`name` AND OLD.`version` <=> NEW.`version` AND OLD.`description` <=> NEW.`description` AND OLD.`raw_content` <=> NEW.`raw_content`) THEN
  INSERT IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  VALUES (NEW.project_id, 'requirement', NEW.id);
  END IF;
END;

CREATE TRIGGER `trg_feishu_event_insert` AFTER INSERT ON `notifications` FOR EACH ROW
BEGIN
  INSERT INTO feishu_events (project_id, notification_id, dedup_key, type, title, content, defect_id, case_id)
  SELECT NEW.project_id, NEW.id,
         CONCAT(NEW.project_id, '|', NEW.type, '|', IFNULL(NEW.defect_id, 0), '|', IFNULL(NEW.case_id, 0), '|', NEW.title, '|', NEW.content),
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
      WHERE e.dedup_key = CONCAT(NEW.project_id, '|', NEW.type, '|', IFNULL(NEW.defect_id, 0), '|', IFNULL(NEW.case_id, 0), '|', NEW.title, '|', NEW.content)
        AND e.created_at >= (NOW() - INTERVAL 120 SECOND)
    );
END;

CREATE TRIGGER `trg_wecom_event_insert` AFTER INSERT ON `notifications` FOR EACH ROW
BEGIN
  INSERT INTO wecom_events (project_id, notification_id, dedup_key, type, title, content, defect_id, case_id)
  SELECT NEW.project_id, NEW.id,
         CONCAT(NEW.project_id, '|', NEW.type, '|', IFNULL(NEW.defect_id, 0), '|', IFNULL(NEW.case_id, 0), '|', NEW.title, '|', NEW.content),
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
      WHERE e.dedup_key = CONCAT(NEW.project_id, '|', NEW.type, '|', IFNULL(NEW.defect_id, 0), '|', IFNULL(NEW.case_id, 0), '|', NEW.title, '|', NEW.content)
        AND e.created_at >= (NOW() - INTERVAL 120 SECOND)
    );
END
;

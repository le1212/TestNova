import type { Migration } from './types.js';

/**
 * 知识源变更队列：触发器只标注「哪个源发生了变化」，真正的重新分块由 ai/rag.ts
 * 的 drainDirtySources 按源完成（单源增量），取代原先每次保存都重扫全项目分块的写法。
 *
 * 各源的索引正文依赖如下，改动下列列即置脏：
 *   requirement                ← requirements.name/version/description/raw_content
 *   requirement_point          ← requirement_points.title/description/category/priority/status + 所属需求名
 *   requirement_point_analysis ← 分析正文 + 需求点名 + 需求名
 *   case                       ← cases.title/priority/type/tags/precondition/steps/expected/status + 模块名
 * 因此外键级联（删需求带走需求点与分析、删模块置空 cases.module_id）必须在删除前置脏，
 * 否则分块会残留在 ai_chunks 中继续被检索到。
 *
 * delete 系触发器都带「所属项目仍存在」守卫：删除项目时 SQLite 先删父行再跑级联动作，
 * 此时若仍往 ai_chunk_dirty 插入该项目就会撞 FK（实测会让删项目直接失败）。
 */
const DIRTY_QUEUE_SQL = `
CREATE TABLE IF NOT EXISTS ai_chunk_dirty (
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL,
  source_id INTEGER NOT NULL,
  PRIMARY KEY (project_id, source_type, source_id)
) WITHOUT ROWID;

/* ---- 用例 ---- */
CREATE TRIGGER IF NOT EXISTS trg_ai_dirty_case_insert AFTER INSERT ON cases BEGIN
  INSERT OR IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  VALUES (NEW.project_id, 'case', NEW.id);
END;
CREATE TRIGGER IF NOT EXISTS trg_ai_dirty_case_update
AFTER UPDATE OF title, priority, type, tags, precondition, steps, expected, status, module_id, deleted_at ON cases BEGIN
  INSERT OR IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  VALUES (NEW.project_id, 'case', NEW.id);
END;
CREATE TRIGGER IF NOT EXISTS trg_ai_dirty_case_delete AFTER DELETE ON cases BEGIN
  INSERT OR IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  SELECT OLD.project_id, 'case', OLD.id WHERE EXISTS (SELECT 1 FROM projects WHERE id = OLD.project_id);
END;

/* ---- 模块：改名影响所属用例正文里的模块名；删除时外键会置空 module_id，故须在删除前置脏 ---- */
CREATE TRIGGER IF NOT EXISTS trg_ai_dirty_module_rename AFTER UPDATE OF name ON modules BEGIN
  INSERT OR IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  SELECT project_id, 'case', id FROM cases WHERE module_id = NEW.id AND deleted_at IS NULL;
END;
CREATE TRIGGER IF NOT EXISTS trg_ai_dirty_module_delete BEFORE DELETE ON modules BEGIN
  INSERT OR IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  SELECT project_id, 'case', id FROM cases
  WHERE module_id = OLD.id AND deleted_at IS NULL AND EXISTS (SELECT 1 FROM projects WHERE id = OLD.project_id);
END;

/* ---- 需求文档 ---- */
CREATE TRIGGER IF NOT EXISTS trg_ai_dirty_requirement_insert AFTER INSERT ON requirements BEGIN
  INSERT OR IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  VALUES (NEW.project_id, 'requirement', NEW.id);
END;
CREATE TRIGGER IF NOT EXISTS trg_ai_dirty_requirement_update
AFTER UPDATE OF name, version, description, raw_content ON requirements BEGIN
  INSERT OR IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  VALUES (NEW.project_id, 'requirement', NEW.id);
END;
/* 需求名进入需求点与分析结果的正文，改名要连带置脏它们的源 */
CREATE TRIGGER IF NOT EXISTS trg_ai_dirty_requirement_rename AFTER UPDATE OF name ON requirements BEGIN
  INSERT OR IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  SELECT NEW.project_id, 'requirement_point', id FROM requirement_points WHERE requirement_id = NEW.id;
  INSERT OR IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  SELECT NEW.project_id, 'requirement_point_analysis', requirement_point_id
  FROM requirement_point_ai_analysis WHERE requirement_id = NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS trg_ai_dirty_requirement_delete BEFORE DELETE ON requirements BEGIN
  INSERT OR IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  SELECT OLD.project_id, 'requirement', OLD.id WHERE EXISTS (SELECT 1 FROM projects WHERE id = OLD.project_id);
  INSERT OR IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  SELECT OLD.project_id, 'requirement_point', id FROM requirement_points
  WHERE requirement_id = OLD.id AND EXISTS (SELECT 1 FROM projects WHERE id = OLD.project_id);
  INSERT OR IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  SELECT OLD.project_id, 'requirement_point_analysis', requirement_point_id FROM requirement_point_ai_analysis
  WHERE requirement_id = OLD.id AND EXISTS (SELECT 1 FROM projects WHERE id = OLD.project_id);
END;

/* ---- 需求点：requirement_points 无 project_id，经所属需求取 ---- */
CREATE TRIGGER IF NOT EXISTS trg_ai_dirty_point_insert AFTER INSERT ON requirement_points BEGIN
  INSERT OR IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  SELECT r.project_id, 'requirement_point', NEW.id FROM requirements r WHERE r.id = NEW.requirement_id;
END;
CREATE TRIGGER IF NOT EXISTS trg_ai_dirty_point_update
AFTER UPDATE OF title, description, category, priority, status, requirement_id ON requirement_points BEGIN
  INSERT OR IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  SELECT r.project_id, 'requirement_point', NEW.id FROM requirements r WHERE r.id = NEW.requirement_id;
  INSERT OR IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  SELECT r.project_id, 'requirement_point', OLD.id FROM requirements r WHERE r.id = OLD.requirement_id;
END;
CREATE TRIGGER IF NOT EXISTS trg_ai_dirty_point_title AFTER UPDATE OF title ON requirement_points BEGIN
  INSERT OR IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  SELECT r.project_id, 'requirement_point_analysis', NEW.id FROM requirements r WHERE r.id = NEW.requirement_id;
END;
CREATE TRIGGER IF NOT EXISTS trg_ai_dirty_point_delete AFTER DELETE ON requirement_points BEGIN
  INSERT OR IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  SELECT r.project_id, 'requirement_point', OLD.id FROM requirements r
  WHERE r.id = OLD.requirement_id AND EXISTS (SELECT 1 FROM projects WHERE id = r.project_id);
END;

/* ---- AI 分析结果 ---- */
CREATE TRIGGER IF NOT EXISTS trg_ai_dirty_analysis_insert AFTER INSERT ON requirement_point_ai_analysis BEGIN
  INSERT OR IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  VALUES (NEW.project_id, 'requirement_point_analysis', NEW.requirement_point_id);
END;
CREATE TRIGGER IF NOT EXISTS trg_ai_dirty_analysis_update
AFTER UPDATE OF status, content_json, code, analysis_type, category, requirement_point_id ON requirement_point_ai_analysis BEGIN
  INSERT OR IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  VALUES (NEW.project_id, 'requirement_point_analysis', NEW.requirement_point_id);
END;
CREATE TRIGGER IF NOT EXISTS trg_ai_dirty_analysis_delete AFTER DELETE ON requirement_point_ai_analysis BEGIN
  INSERT OR IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  SELECT OLD.project_id, 'requirement_point_analysis', OLD.requirement_point_id
  WHERE EXISTS (SELECT 1 FROM projects WHERE id = OLD.project_id);
END;
`;

export const aiChunkDirtyQueue: Migration = {
  version: 44,
  name: 'ai-chunk-dirty-queue',
  up(db) {
    db.exec(DIRTY_QUEUE_SQL);
  },
};

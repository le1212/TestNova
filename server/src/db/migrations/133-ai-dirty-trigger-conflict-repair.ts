import type { Migration } from './types.js';

/**
 * RAG 脏队列触发器冲突修复（删模块时撞 ai_chunk_dirty 主键）。
 *
 * 现象：模块删除依赖 cases.module_id 的 ON DELETE SET NULL 级联；级联 UPDATE 触发的
 * trg_ai_dirty_case_update 在「该用例已在脏队列里」时抛
 * UNIQUE constraint failed: ai_chunk_dirty.project_id, source_type, source_id。
 * 根因：触发器体内的 `INSERT OR IGNORE` 在外部语句（FK 级联动作）的冲突策略下不会生效，
 * SQLite 按外部 ABORT 处理，导致「先插入过脏队列、再删模块」必失败（HTTP 删模块同样命中）。
 *
 * 修复：用例相关触发器改为 `INSERT ... SELECT ... WHERE NOT EXISTS`，冲突行直接不插入，
 * 不再依赖 OR IGNORE 的冲突策略。只重建触发器，不改数据、不改表结构。
 */
export const aiDirtyTriggerConflictRepair: Migration = {
  version: 133,
  name: 'ai-dirty-trigger-conflict-repair',
  up(db) {
    db.exec(`
      DROP TRIGGER IF EXISTS trg_ai_dirty_case_insert;
      CREATE TRIGGER trg_ai_dirty_case_insert AFTER INSERT ON cases BEGIN
        INSERT INTO ai_chunk_dirty(project_id, source_type, source_id)
        SELECT NEW.project_id, 'case', NEW.id
        WHERE NOT EXISTS (
          SELECT 1 FROM ai_chunk_dirty d
          WHERE d.project_id = NEW.project_id AND d.source_type = 'case' AND d.source_id = NEW.id
        );
      END;

      DROP TRIGGER IF EXISTS trg_ai_dirty_case_update;
      CREATE TRIGGER trg_ai_dirty_case_update
      AFTER UPDATE OF title, priority, type, tags, precondition, steps, expected, status, module_id, deleted_at ON cases BEGIN
        INSERT INTO ai_chunk_dirty(project_id, source_type, source_id)
        SELECT NEW.project_id, 'case', NEW.id
        WHERE NOT EXISTS (
          SELECT 1 FROM ai_chunk_dirty d
          WHERE d.project_id = NEW.project_id AND d.source_type = 'case' AND d.source_id = NEW.id
        );
      END;

      DROP TRIGGER IF EXISTS trg_ai_dirty_case_delete;
      CREATE TRIGGER trg_ai_dirty_case_delete AFTER DELETE ON cases BEGIN
        INSERT INTO ai_chunk_dirty(project_id, source_type, source_id)
        SELECT OLD.project_id, 'case', OLD.id
        WHERE EXISTS (SELECT 1 FROM projects WHERE id = OLD.project_id)
          AND NOT EXISTS (
            SELECT 1 FROM ai_chunk_dirty d
            WHERE d.project_id = OLD.project_id AND d.source_type = 'case' AND d.source_id = OLD.id
          );
      END;

      DROP TRIGGER IF EXISTS trg_ai_dirty_module_rename;
      CREATE TRIGGER trg_ai_dirty_module_rename AFTER UPDATE OF name ON modules BEGIN
        INSERT INTO ai_chunk_dirty(project_id, source_type, source_id)
        SELECT c.project_id, 'case', c.id
        FROM cases c
        WHERE c.module_id = NEW.id AND c.deleted_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM ai_chunk_dirty d
            WHERE d.project_id = c.project_id AND d.source_type = 'case' AND d.source_id = c.id
          );
      END;

      DROP TRIGGER IF EXISTS trg_ai_dirty_module_delete;
      CREATE TRIGGER trg_ai_dirty_module_delete BEFORE DELETE ON modules BEGIN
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
    `);
  },
};

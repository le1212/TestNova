import type { Migration } from './types.js';

/**
 * RAG 脏队列：需求/需求点/分析删除触发器补「项目仍存在」守卫。
 *
 * 背景：ai_chunk_dirty.project_id REFERENCES projects(id) ON DELETE CASCADE。删项目时子表按级联
 * 删除，触发器仍会尝试写入已删项目的脏行；MySQL 在级联顺序下会因此报 1452（外键约束）让整个
 * 删除失败。133 已给用例/模块触发器补了守卫，本迁移把同类守卫补齐到需求三兄弟。
 *
 * 守卫语义：项目存在时才置脏；项目正在被删时 ai_chunk_dirty 自己的级联会清理脏行，无需再写。
 * 放在 SQLite 触发器里而不是手改生成物，保证 generate-mysql-triggers 重跑不会丢守卫。
 */
export const aiDirtyProjectDeleteGuards: Migration = {
  version: 134,
  name: 'ai-dirty-project-delete-guards',
  up(db) {
    db.exec(`
      DROP TRIGGER IF EXISTS trg_ai_dirty_analysis_delete;
      CREATE TRIGGER trg_ai_dirty_analysis_delete AFTER DELETE ON requirement_point_ai_analysis BEGIN
        INSERT OR IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
        SELECT OLD.project_id, 'requirement_point_analysis', OLD.requirement_point_id
        WHERE EXISTS (SELECT 1 FROM projects WHERE id = OLD.project_id);
      END;

      DROP TRIGGER IF EXISTS trg_ai_dirty_point_delete;
      CREATE TRIGGER trg_ai_dirty_point_delete AFTER DELETE ON requirement_points BEGIN
        INSERT OR IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
        SELECT r.project_id, 'requirement_point', OLD.id FROM requirements r
        WHERE r.id = OLD.requirement_id AND EXISTS (SELECT 1 FROM projects WHERE id = r.project_id);
      END;

      DROP TRIGGER IF EXISTS trg_ai_dirty_requirement_delete;
      CREATE TRIGGER trg_ai_dirty_requirement_delete BEFORE DELETE ON requirements BEGIN
        INSERT OR IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
        SELECT OLD.project_id, 'requirement', OLD.id WHERE EXISTS (SELECT 1 FROM projects WHERE id = OLD.project_id);
        INSERT OR IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
        SELECT OLD.project_id, 'requirement_point', id FROM requirement_points
        WHERE requirement_id = OLD.id AND EXISTS (SELECT 1 FROM projects WHERE id = OLD.project_id);
        INSERT OR IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
        SELECT OLD.project_id, 'requirement_point_analysis', requirement_point_id FROM requirement_point_ai_analysis
        WHERE requirement_id = OLD.id AND EXISTS (SELECT 1 FROM projects WHERE id = OLD.project_id);
      END;
    `);
  },
};

import type { Migration } from './types.js';

/**
 * 接口用例（api_cases）纳入知识库索引。
 *
 * 只标注进入索引正文的列：name/method/url/folder/description。
 * 刻意不含 headers/body/assertions/scripts —— 那些是大段 JSON 与脚本，语义检索里是噪音，
 * 且会让分块体积与向量成本翻倍。
 *
 * delete 触发器同样带「所属项目仍存在」守卫：删除项目时父行已先删，
 * 无守卫会往已删项目插脏行撞 FK，让删项目直接失败（同迁移 044）。
 */
const API_CASE_DIRTY_SQL = `
CREATE TRIGGER IF NOT EXISTS trg_ai_dirty_api_case_insert AFTER INSERT ON api_cases BEGIN
  INSERT OR IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  VALUES (NEW.project_id, 'api_case', NEW.id);
END;
CREATE TRIGGER IF NOT EXISTS trg_ai_dirty_api_case_update
AFTER UPDATE OF name, method, url, folder, description ON api_cases BEGIN
  INSERT OR IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  VALUES (NEW.project_id, 'api_case', NEW.id);
END;
CREATE TRIGGER IF NOT EXISTS trg_ai_dirty_api_case_delete AFTER DELETE ON api_cases BEGIN
  INSERT OR IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
  SELECT OLD.project_id, 'api_case', OLD.id WHERE EXISTS (SELECT 1 FROM projects WHERE id = OLD.project_id);
END;
`;

export const apiCaseKnowledgeSource: Migration = {
  version: 46,
  name: 'api-case-knowledge-source',
  up(db) {
    db.exec(API_CASE_DIRTY_SQL);
  },
};

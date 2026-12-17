import type { Migration } from './types.js';

/**
 * 迁移 046 只装了触发器，触发器对「已存在」的接口用例不产生变更事件，
 * 因此存量接口用例不会被纳入索引。这里把它们整体投入脏队列，
 * 由下次 drain 或索引重建纳入知识库；重跑不会产生重复行（脏队列主键去重）。
 */
export const apiCaseKnowledgeBackfill: Migration = {
  version: 47,
  name: 'api-case-knowledge-backfill',
  up(db) {
    db.exec(`
      INSERT OR IGNORE INTO ai_chunk_dirty(project_id, source_type, source_id)
      SELECT project_id, 'api_case', id FROM api_cases;
    `);
  },
};

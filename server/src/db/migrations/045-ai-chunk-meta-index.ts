import type { Migration } from './types.js';
import { ensureIndex } from '../migrationUtils.js';

/**
 * 索引增量对账要扫描全项目的元数据指纹（标题/内容哈希/模型/状态）。
 * 原有的 idx_ai_chunks_lookup 不含这些列，于是每次对账都要回表读取带大字段的行
 * （实测 4796 个分块 99ms）；补一个覆盖索引后变为 index-only 扫描（26ms），索引仅 0.8MB。
 */
export const aiChunkMetaIndex: Migration = {
  version: 45,
  name: 'ai-chunk-meta-index',
  up(db) {
    ensureIndex(
      db,
      `CREATE INDEX IF NOT EXISTS idx_ai_chunks_meta ON ai_chunks(project_id, title, content_hash, embedding_model, embedding_status);`,
    );
  },
};

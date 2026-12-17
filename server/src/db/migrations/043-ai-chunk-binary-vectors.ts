import type { Migration } from './types.js';
import { ensureColumns, ensureIndex } from '../migrationUtils.js';

/**
 * 向量改二进制存储：ai_chunks 增加 embedding_vec BLOB（Float32 小端）。
 * 只加列与部分索引，不在此处搬运数据——存量 JSON 向量的转换由 rag 的
 * backfillBinaryVectors 分批幂等完成，避免迁移事务里解析上百 MB JSON 阻塞启动。
 */
export const aiChunkBinaryVectors: Migration = {
  version: 43,
  name: 'ai-chunk-binary-vectors',
  up(db) {
    ensureColumns(db, 'ai_chunks', [
      { name: 'embedding_vec', definition: 'BLOB' },
    ]);
    // 部分索引：让「是否还有待转换的分块」与分批搬运的查询都只扫待处理行
    ensureIndex(db, `CREATE INDEX IF NOT EXISTS idx_ai_chunks_vec_backfill ON ai_chunks(id) WHERE embedding IS NOT NULL AND embedding_vec IS NULL;`);
  },
};

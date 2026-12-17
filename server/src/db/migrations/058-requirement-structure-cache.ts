import type { Migration } from './types.js';

/**
 * AI 纠偏的结构化结果缓存：同一文档原文未变时重复构建不再重复调模型（省 token、秒出），
 * 键 =（requirement_id, 原文 sha1, 结构化提示词版本），提示词升级后旧缓存自然失效。
 */
export const requirementStructureCache: Migration = {
  version: 58,
  name: 'requirement-structure-cache',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS requirement_structure_cache (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        requirement_id INTEGER NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
        content_hash TEXT NOT NULL,
        prompt_version INTEGER NOT NULL,
        points TEXT NOT NULL,
        warnings TEXT NOT NULL DEFAULT '[]',
        shard_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        UNIQUE(requirement_id, content_hash, prompt_version)
      );
    `);
  },
};

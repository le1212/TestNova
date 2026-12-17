import type { Migration } from './types.js';

/**
 * AI 纠偏计划级缓存：结构化结果之外，把语义配对与字段 diff 的整份计划按
 * （requirement_id, 原文哈希, 需求点指纹, 计划版本）缓存——抽屉重复打开时
 * 模型、向量请求与 O(N×M) 配对全部跳过，秒级返回零计费。
 * 需求点任一字段（含确认状态）或原文变化即指纹失效自动重建；每文档只保留最新指纹行。
 */
export const requirementFixPlanCache: Migration = {
  version: 59,
  name: 'requirement-fixplan-cache',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS requirement_fixplan_cache (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        requirement_id INTEGER NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
        content_hash TEXT NOT NULL,
        points_hash TEXT NOT NULL,
        plan_version INTEGER NOT NULL,
        ops TEXT NOT NULL,
        summary TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        UNIQUE(requirement_id, content_hash, points_hash, plan_version)
      );
    `);
  },
};

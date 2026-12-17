import type { Migration } from './types.js';

/**
 * AI 模型调用用量账本：每次模型请求（非流式/流式）成功后记一行，支撑用量面板。
 *
 * - 供应商返回 usage 时按实际 token 记账（estimated=0）；
 * - 网关不返回 usage 时按本地估算记账并标记 estimated=1，面板明确标注「估算」，不冒充精确值；
 * - source 记录调用来源（chat/json/stream/显式传入的能力名），不绑定具体业务外键，避免删任务连账本一起丢。
 */
export const aiUsageLog: Migration = {
  version: 112,
  name: 'ai-usage-log',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS ai_usage_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL DEFAULT '',
        kind TEXT NOT NULL DEFAULT 'nonstream',
        prompt_tokens INTEGER NOT NULL DEFAULT 0,
        completion_tokens INTEGER NOT NULL DEFAULT 0,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        estimated INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
      CREATE INDEX IF NOT EXISTS idx_ai_usage_created ON ai_usage_log(created_at);
      CREATE INDEX IF NOT EXISTS idx_ai_usage_model ON ai_usage_log(model, created_at);
    `);
  },
};

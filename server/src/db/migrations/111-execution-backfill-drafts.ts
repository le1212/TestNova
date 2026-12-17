import type { Migration } from './types.js';

/**
 * AI 执行回填草稿：AI（经 MCP）提议的执行结果先落草稿，人工在执行页确认后才真正写执行记录。
 *
 * - endpoint_id 以 0 表示「不分端」实例（沿用 COALESCE(endpoint_id,0) 口径但存为非空，便于唯一索引）。
 * - 同一轮次同一执行实例只允许一条待审核草稿（部分唯一索引），AI 重复提议走更新而不是堆积。
 * - 草稿不写 exec_records/round_case_execution：应用（人工确认）时经 recordExecution 走与手动
 *   提交完全相同的校验与状态机，拒绝时仅置状态留痕。
 */
export const executionBackfillDrafts: Migration = {
  version: 111,
  name: 'execution-backfill-drafts',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS execution_backfill_drafts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        round_id INTEGER NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
        case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
        endpoint_id INTEGER NOT NULL DEFAULT 0,
        proposed_result TEXT NOT NULL,
        reason TEXT NOT NULL,
        evidence TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'pending',
        mcp_client TEXT,
        created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        decided_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        decided_at TEXT,
        applied_record_id INTEGER,
        reject_reason TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_backfill_draft_pending ON execution_backfill_drafts(round_id, case_id, endpoint_id) WHERE status = 'pending';
      CREATE INDEX IF NOT EXISTS idx_backfill_draft_round ON execution_backfill_drafts(round_id, status);
    `);
  },
};

import { ensureColumns } from '../migrationUtils.js';
import type { Migration } from './types.js';

/**
 * 覆盖对账人工处置（迁移 104）：
 * 对账结果里的「非测试内容」与「人工关联测试点」需要落库，重跑时按原文片段哈希回放；
 * 否则用户每次重新对账都要重新处理同一批片段。哈希基于归一化后的片段文本，
 * 文档内容变化后旧处置自然失效（不会把旧结论套到新文本上）。
 */
export const requirementCoverageDispositions: Migration = {
  version: 104,
  name: 'requirement-coverage-dispositions',
  up(db) {
    // 103 已建表；本迁移只补三级对账新增的结果列，避免改已应用迁移。
    ensureColumns(db, 'requirement_coverage_audits', [
      { name: 'point_gaps_json', definition: `TEXT NOT NULL DEFAULT '[]'` },
      { name: 'case_gaps_json', definition: `TEXT NOT NULL DEFAULT '[]'` },
    ]);
    db.exec(`
      CREATE TABLE IF NOT EXISTS requirement_coverage_dispositions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        requirement_id INTEGER NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
        segment_hash TEXT NOT NULL,
        segment_no INTEGER NOT NULL DEFAULT 0,
        segment_text TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL,
        test_point_id INTEGER REFERENCES test_points(id) ON DELETE SET NULL,
        note TEXT,
        created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        UNIQUE(requirement_id, segment_hash)
      );
      CREATE INDEX IF NOT EXISTS idx_coverage_dispositions_requirement
        ON requirement_coverage_dispositions(requirement_id);
    `);
  },
};

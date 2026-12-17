import type { Migration } from './types.js';

/**
 * 需求覆盖对账缓存（迁移 103）：
 * 每份需求文档保留最近一次「原文逐段 ↔ 测试点」对账结果；
 * 文档正文/需求点/测试点任一变化（source_hash 失效）后重跑覆盖。
 */
export const requirementCoverageAudit: Migration = {
  version: 103,
  name: 'requirement-coverage-audit',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS requirement_coverage_audits (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        requirement_id INTEGER NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
        project_id INTEGER NOT NULL,
        source_hash TEXT NOT NULL DEFAULT '',
        summary_json TEXT NOT NULL DEFAULT '{}',
        segments_json TEXT NOT NULL DEFAULT '[]',
        created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        UNIQUE(requirement_id)
      );
    `);
  },
};

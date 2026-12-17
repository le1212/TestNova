import type { Migration } from './types.js';

/**
 * 文档级 AI 理解摘要：一份需求文档一份摘要，作为下游 AI 功能（测试点提取、用例生成、纠偏）
 * 的共享理解口径（加速层）——事实源仍是需求点 + 人工确认。
 * 失效判定为派生式：source_hash 覆盖文档名/版本/简介/原文，文档任何变更都会使摘要显示为
 * 「待更新」，无需在每个编辑入口埋失效钩子。
 */
const DOC_SUMMARY_SQL = `
CREATE TABLE IF NOT EXISTS requirement_doc_summaries (
  requirement_id INTEGER PRIMARY KEY REFERENCES requirements(id) ON DELETE CASCADE,
  content_json TEXT NOT NULL DEFAULT '{}',
  schema_version INTEGER NOT NULL DEFAULT 1,
  source_hash TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'stale',
  model TEXT NOT NULL DEFAULT '',
  tokens INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
`;

export const docSummary: Migration = {
  version: 72,
  name: 'doc-summary',
  up(db) {
    db.exec(DOC_SUMMARY_SQL);
  },
};

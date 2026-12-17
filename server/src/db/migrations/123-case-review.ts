import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

/**
 * 用例评审工作流（对标 MeterSphere「用例评审」）：
 * - case_reviews：评审单（发起人 + 状态机 pending→finished/cancelled）。
 * - case_reviewers：评审人名单（仅评审人可写本人负责项的结论）。
 * - case_review_items：逐条结论（UNIQUE(review_id, case_id) 防重复挂接）。
 * - notifications.review_id 深链列：通知直达评审工作台（ensureColumns 幂等）。
 * 状态联动约定：结论「通过」仅将 draft 用例单向联动为 reviewed，不拉回 active/retired。
 */
export const caseReview: Migration = {
  version: 123,
  name: 'case-review',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS case_reviews (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'finished', 'cancelled')),
        created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        finished_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_case_reviews_project ON case_reviews(project_id, status);

      CREATE TABLE IF NOT EXISTS case_reviewers (
        review_id INTEGER NOT NULL REFERENCES case_reviews(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        PRIMARY KEY(review_id, user_id)
      );

      CREATE TABLE IF NOT EXISTS case_review_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        review_id INTEGER NOT NULL REFERENCES case_reviews(id) ON DELETE CASCADE,
        case_id INTEGER REFERENCES cases(id) ON DELETE SET NULL,
        conclusion TEXT NOT NULL DEFAULT '待评审' CHECK (conclusion IN ('待评审', '通过', '不通过')),
        reviewer_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        comment TEXT NOT NULL DEFAULT '',
        reviewed_at TEXT,
        UNIQUE(review_id, case_id)
      );
      CREATE INDEX IF NOT EXISTS idx_case_review_items_case ON case_review_items(case_id);
    `);
    ensureColumns(db, 'notifications', [
      { name: 'review_id', definition: 'INTEGER REFERENCES case_reviews(id) ON DELETE SET NULL' },
    ]);
  },
};

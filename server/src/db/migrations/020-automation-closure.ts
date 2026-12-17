import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

export const automationClosure: Migration = {
  version: 20,
  name: 'add-automation-retries-ci-attempts-and-artifacts',
  up(db) {
    ensureColumns(db, 'automation_runs', [
      { name: 'trigger_source', definition: "TEXT NOT NULL DEFAULT 'manual'" },
    ]);
    db.exec(`
      CREATE TABLE IF NOT EXISTS project_automation_settings (
        project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        retry_count INTEGER NOT NULL DEFAULT 1 CHECK(retry_count BETWEEN 0 AND 3),
        updated_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
      CREATE TABLE IF NOT EXISTS automation_ci_tokens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        token_prefix TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        revoked_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        UNIQUE(project_id, name)
      );
      CREATE TABLE IF NOT EXISTS automation_run_item_attempts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_item_id INTEGER NOT NULL REFERENCES automation_run_items(id) ON DELETE CASCADE,
        attempt_no INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'running' CHECK(status IN ('running','completed','error')),
        result TEXT CHECK(result IN ('passed','failed')),
        duration_ms INTEGER NOT NULL DEFAULT 0,
        error_message TEXT NOT NULL DEFAULT '',
        log_text TEXT NOT NULL DEFAULT '',
        started_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        finished_at TEXT,
        UNIQUE(run_item_id, attempt_no)
      );
      CREATE TABLE IF NOT EXISTS automation_artifacts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        attempt_id INTEGER NOT NULL REFERENCES automation_run_item_attempts(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK(kind IN ('screenshot','trace')),
        stored_name TEXT NOT NULL UNIQUE,
        filename TEXT NOT NULL,
        mime TEXT NOT NULL,
        size INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
      CREATE INDEX IF NOT EXISTS idx_automation_ci_tokens_project ON automation_ci_tokens(project_id, revoked_at);
      CREATE INDEX IF NOT EXISTS idx_automation_attempts_item ON automation_run_item_attempts(run_item_id, attempt_no);
      CREATE INDEX IF NOT EXISTS idx_automation_artifacts_attempt ON automation_artifacts(attempt_id, id);
    `);
  },
};

import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

export const executionWorkbench: Migration = {
  version: 10,
  name: 'add-execution-workbench-state-drafts-events',
  up(db) {
    ensureColumns(db, 'rounds', [
      { name: 'close_reason', definition: 'TEXT' },
      { name: 'closed_at', definition: 'TEXT' },
    ]);
    db.exec(`
      CREATE TABLE IF NOT EXISTS round_case_execution (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        round_id INTEGER NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
        case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
        result TEXT NOT NULL DEFAULT 'unexecuted',
        source TEXT NOT NULL DEFAULT 'manual',
        executor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        actual_result TEXT NOT NULL DEFAULT '',
        reason TEXT NOT NULL DEFAULT '',
        defect_id INTEGER REFERENCES defects(id) ON DELETE SET NULL,
        latest_record_id INTEGER REFERENCES exec_records(id) ON DELETE SET NULL,
        version_no INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        UNIQUE(round_id, case_id)
      );
      CREATE INDEX IF NOT EXISTS idx_round_case_execution_round ON round_case_execution(round_id, result, case_id);
      CREATE INDEX IF NOT EXISTS idx_round_case_execution_executor ON round_case_execution(round_id, executor_user_id, result);

      CREATE TABLE IF NOT EXISTS execution_drafts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        round_id INTEGER NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
        case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        note TEXT NOT NULL DEFAULT '',
        defect_url TEXT NOT NULL DEFAULT '',
        actual_result TEXT NOT NULL DEFAULT '',
        attachments TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        UNIQUE(round_id, case_id, user_id)
      );
      CREATE INDEX IF NOT EXISTS idx_execution_drafts_user ON execution_drafts(user_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS execution_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        round_id INTEGER NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
        case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
        record_id INTEGER REFERENCES exec_records(id) ON DELETE SET NULL,
        event_type TEXT NOT NULL,
        before_json TEXT NOT NULL DEFAULT '{}',
        after_json TEXT NOT NULL DEFAULT '{}',
        actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
      CREATE INDEX IF NOT EXISTS idx_execution_events_case ON execution_events(round_id, case_id, id DESC);

      CREATE TABLE IF NOT EXISTS execution_attachments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        round_id INTEGER REFERENCES rounds(id) ON DELETE CASCADE,
        case_id INTEGER REFERENCES cases(id) ON DELETE CASCADE,
        record_id INTEGER REFERENCES exec_records(id) ON DELETE SET NULL,
        temp_token TEXT NOT NULL UNIQUE,
        storage_key TEXT NOT NULL UNIQUE,
        filename TEXT NOT NULL,
        mime TEXT NOT NULL DEFAULT 'application/octet-stream',
        size INTEGER NOT NULL DEFAULT 0,
        created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        bound_at TEXT,
        deleted_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
      CREATE INDEX IF NOT EXISTS idx_execution_attachments_record ON execution_attachments(record_id, deleted_at);
      CREATE INDEX IF NOT EXISTS idx_execution_attachments_temp ON execution_attachments(created_at, bound_at, deleted_at);

      INSERT OR IGNORE INTO round_case_execution (round_id, case_id, result, source, latest_record_id, updated_at)
      SELECT er.round_id, er.case_id, er.result,
        CASE WHEN er.execution_mode = 'automation' THEN 'automation' ELSE 'manual' END,
        er.id, er.executed_at
      FROM exec_records er
      WHERE er.round_id IS NOT NULL
        AND er.id = (SELECT MAX(newer.id) FROM exec_records newer WHERE newer.round_id = er.round_id AND newer.case_id = er.case_id);
    `);
  },
};

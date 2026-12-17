import type { Migration } from './types.js';

export const automationWriteback: Migration = {
  version: 11,
  name: 'separate-automation-outcomes-from-execution-state',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS round_automation_policy (
        round_id INTEGER PRIMARY KEY REFERENCES rounds(id) ON DELETE CASCADE,
        policy TEXT NOT NULL DEFAULT 'suggestion' CHECK(policy IN ('suggestion','auto_apply','manual_override')),
        version_no INTEGER NOT NULL DEFAULT 1,
        updated_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        reason TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );

      CREATE TABLE IF NOT EXISTS automation_run_policy_snapshots (
        run_id INTEGER PRIMARY KEY REFERENCES automation_runs(id) ON DELETE CASCADE,
        round_id INTEGER REFERENCES rounds(id) ON DELETE SET NULL,
        policy TEXT NOT NULL DEFAULT 'suggestion',
        policy_version INTEGER NOT NULL DEFAULT 1,
        environment TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );

      CREATE TABLE IF NOT EXISTS automation_outcomes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_item_id INTEGER NOT NULL UNIQUE REFERENCES automation_run_items(id) ON DELETE CASCADE,
        run_id INTEGER NOT NULL REFERENCES automation_runs(id) ON DELETE CASCADE,
        round_id INTEGER REFERENCES rounds(id) ON DELETE SET NULL,
        case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
        record_id INTEGER REFERENCES exec_records(id) ON DELETE SET NULL,
        result TEXT NOT NULL DEFAULT 'no_result' CHECK(result IN ('passed','failed','no_result')),
        outcome_kind TEXT NOT NULL CHECK(outcome_kind IN ('completed','error','cancelled','skipped')),
        summary TEXT NOT NULL DEFAULT '',
        artifacts TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
      CREATE INDEX IF NOT EXISTS idx_automation_outcomes_round_case ON automation_outcomes(round_id, case_id, id DESC);

      CREATE TABLE IF NOT EXISTS automation_writeback_decisions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        outcome_id INTEGER NOT NULL REFERENCES automation_outcomes(id) ON DELETE CASCADE,
        decision TEXT NOT NULL CHECK(decision IN ('suggested','auto_applied','blocked_by_manual','awaiting_review','manually_applied','manually_rejected','superseded')),
        reason TEXT NOT NULL DEFAULT '',
        policy TEXT NOT NULL DEFAULT 'suggestion',
        before_json TEXT NOT NULL DEFAULT '{}',
        after_json TEXT NOT NULL DEFAULT '{}',
        decided_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
      CREATE INDEX IF NOT EXISTS idx_automation_decisions_outcome ON automation_writeback_decisions(outcome_id, id DESC);
    `);
  },
};

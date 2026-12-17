import { ensureColumns } from '../migrationUtils.js';
import type { Migration } from './types.js';

export const defectExecutionColumns: Migration = {
  version: 4,
  name: 'add-defect-and-execution-columns',
  up(db) {
    ensureColumns(db, 'defects', [
      { name: 'verifier_user_id', definition: 'INTEGER REFERENCES users(id) ON DELETE SET NULL' },
      { name: 'found_in_version_id', definition: 'INTEGER REFERENCES versions(id) ON DELETE SET NULL' },
      { name: 'fixed_in_version_id', definition: 'INTEGER REFERENCES versions(id) ON DELETE SET NULL' },
      { name: 'target_fix_date', definition: 'TEXT' },
      { name: 'resolution_type', definition: 'TEXT' },
      { name: 'duplicate_of_defect_id', definition: 'INTEGER REFERENCES defects(id) ON DELETE SET NULL' },
      { name: 'labels', definition: "TEXT NOT NULL DEFAULT '[]'" },
      { name: 'verification_note', definition: 'TEXT' },
      { name: 'verified_at', definition: 'TEXT' },
      { name: 'first_response_at', definition: 'TEXT' },
      { name: 'in_progress_at', definition: 'TEXT' },
      { name: 'verification_cycle', definition: 'INTEGER NOT NULL DEFAULT 0' },
      { name: 'reopened_at', definition: 'TEXT' },
      { name: 'reopen_reason', definition: 'TEXT' },
      { name: 'sla_paused_seconds', definition: 'INTEGER NOT NULL DEFAULT 0' },
      { name: 'sla_paused_at', definition: 'TEXT' },
    ]);
    ensureColumns(db, 'exec_records', [
      { name: 'defect_id', definition: 'INTEGER REFERENCES defects(id) ON DELETE SET NULL' },
      { name: 'execution_mode', definition: "TEXT NOT NULL DEFAULT 'manual'" },
      { name: 'automation_run_id', definition: 'INTEGER REFERENCES automation_runs(id) ON DELETE SET NULL' },
      { name: 'status_detail', definition: 'TEXT' },
      { name: 'artifacts', definition: "TEXT NOT NULL DEFAULT '[]'" },
    ]);
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_defects_target_date ON defects(project_id, target_fix_date, status);
      CREATE INDEX IF NOT EXISTS idx_defects_verifier ON defects(verifier_user_id, status);
      CREATE INDEX IF NOT EXISTS idx_defects_duplicate ON defects(duplicate_of_defect_id);
      CREATE INDEX IF NOT EXISTS idx_defects_cycle ON defects(project_id, verification_cycle, status);
      CREATE INDEX IF NOT EXISTS idx_exec_records_defect ON exec_records(defect_id, executed_at DESC);
      CREATE INDEX IF NOT EXISTS idx_exec_records_automation ON exec_records(automation_run_id, executed_at DESC);
    `);
  },
};

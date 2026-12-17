import { ensureColumns } from '../migrationUtils.js';
import type { Migration } from './types.js';

export const requirementAnalysisColumns: Migration = {
  version: 3,
  name: 'add-requirement-analysis-state',
  up(db) {
    ensureColumns(db, 'requirement_point_ai_analysis', [
      { name: 'status', definition: "TEXT NOT NULL DEFAULT 'completed'" },
      { name: 'last_error', definition: 'TEXT' },
      { name: 'attempts', definition: 'INTEGER NOT NULL DEFAULT 0' },
      { name: 'locked_at', definition: 'TEXT' },
    ]);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_req_point_ai_status ON requirement_point_ai_analysis(project_id, status, updated_at DESC)`);
  },
};

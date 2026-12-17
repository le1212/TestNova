import { ensureColumns } from '../migrationUtils.js';
import type { Migration } from './types.js';

export const coreColumns: Migration = {
  version: 2,
  name: 'add-core-compatibility-columns',
  up(db) {
    ensureColumns(db, 'modules', [
      { name: 'code', definition: 'TEXT' },
      { name: 'parent_id', definition: 'INTEGER REFERENCES modules(id) ON DELETE CASCADE' },
    ]);
    ensureColumns(db, 'exec_records', [
      { name: 'defect_url', definition: 'TEXT' },
    ]);
    ensureColumns(db, 'ai_work_tasks', [
      { name: 'artifact_data', definition: "TEXT NOT NULL DEFAULT '{}'" },
    ]);
  },
};

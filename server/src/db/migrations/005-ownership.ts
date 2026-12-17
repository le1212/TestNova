import { ensureColumns } from '../migrationUtils.js';
import type { Migration } from './types.js';

export const ownershipColumns: Migration = {
  version: 5,
  name: 'add-owner-identifiers-and-backfill',
  up(db) {
    ensureColumns(db, 'versions', [
      { name: 'created_by_user_id', definition: 'INTEGER REFERENCES users(id) ON DELETE SET NULL' },
    ]);
    ensureColumns(db, 'filter_views', [
      { name: 'owner_user_id', definition: 'INTEGER REFERENCES users(id) ON DELETE CASCADE' },
      { name: 'entity', definition: "TEXT NOT NULL DEFAULT 'cases'" },
    ]);
    ensureColumns(db, 'ai_memory', [
      { name: 'owner_user_id', definition: 'INTEGER REFERENCES users(id) ON DELETE CASCADE' },
    ]);
    ensureColumns(db, 'ai_todos', [
      { name: 'owner_user_id', definition: 'INTEGER REFERENCES users(id) ON DELETE CASCADE' },
    ]);
    ensureColumns(db, 'ai_tasks', [
      { name: 'owner_user_id', definition: 'INTEGER REFERENCES users(id) ON DELETE CASCADE' },
    ]);
    ensureColumns(db, 'ai_work_tasks', [
      { name: 'owner_user_id', definition: 'INTEGER REFERENCES users(id) ON DELETE CASCADE' },
    ]);
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_ai_memory_owner ON ai_memory(project_id, owner_user_id, id);
      CREATE INDEX IF NOT EXISTS idx_ai_work_tasks_owner ON ai_work_tasks(project_id, owner_user_id, id DESC);
      UPDATE versions SET created_by_user_id = (
        SELECT u.id FROM users u WHERE u.username = versions.owner OR u.display_name = versions.owner LIMIT 1
      ) WHERE created_by_user_id IS NULL AND owner IS NOT NULL AND owner != '';
      UPDATE filter_views SET owner_user_id = (
        SELECT u.id FROM users u WHERE u.username = filter_views.created_by OR u.display_name = filter_views.created_by LIMIT 1
      ) WHERE owner_user_id IS NULL AND scope = 'private';
      UPDATE ai_tasks SET owner_user_id = (
        SELECT u.id FROM users u WHERE u.username = ai_tasks.created_by OR u.display_name = ai_tasks.created_by LIMIT 1
      ) WHERE owner_user_id IS NULL AND created_by IS NOT NULL;
      UPDATE ai_work_tasks SET owner_user_id = (
        SELECT u.id FROM users u WHERE u.username = ai_work_tasks.created_by OR u.display_name = ai_work_tasks.created_by LIMIT 1
      ) WHERE owner_user_id IS NULL AND created_by IS NOT NULL;
      DELETE FROM ai_chunks WHERE source_type = 'memory';
    `);
  },
};

import type { Migration } from './types.js';

export const dataIntegrity: Migration = {
  version: 9,
  name: 'enforce-data-integrity-constraints',
  up(db) {
    db.exec(`
      DELETE FROM defect_requirements
      WHERE rowid NOT IN (
        SELECT MIN(rowid)
        FROM defect_requirements
        GROUP BY defect_id, COALESCE(requirement_id, 0), COALESCE(requirement_point_id, 0)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_defect_requirements_unique_link
        ON defect_requirements(defect_id, COALESCE(requirement_id, 0), COALESCE(requirement_point_id, 0));

      DELETE FROM api_history
      WHERE project_id NOT IN (SELECT id FROM projects);
      CREATE TABLE api_history_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        case_id INTEGER REFERENCES api_cases(id) ON DELETE SET NULL,
        name TEXT,
        method TEXT NOT NULL,
        url TEXT NOT NULL,
        status INTEGER,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        response_size INTEGER NOT NULL DEFAULT 0,
        response_preview TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
      INSERT INTO api_history_new
        (id, project_id, case_id, name, method, url, status, duration_ms, response_size, response_preview, created_at)
      SELECT
        id, project_id, case_id, name, method, url, status, duration_ms, response_size, response_preview, created_at
      FROM api_history;
      DROP TABLE api_history;
      ALTER TABLE api_history_new RENAME TO api_history;
      CREATE INDEX idx_api_history_project ON api_history(project_id, id);
    `);
  },
};

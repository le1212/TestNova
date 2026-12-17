import type { Migration } from './types.js';

/** Durable hand-off records for the defect workflow. */
export const defectNodeAssignments: Migration = {
  version: 15,
  name: '缺陷流程节点指派记录',
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS defect_node_assignments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        defect_id INTEGER NOT NULL REFERENCES defects(id) ON DELETE CASCADE,
        from_status TEXT,
        to_status TEXT NOT NULL,
        assigned_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        assigned_to_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        input_json TEXT NOT NULL DEFAULT '{}',
        entered_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        completed_at TEXT,
        completion_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
      CREATE INDEX IF NOT EXISTS idx_defect_node_assignments_defect ON defect_node_assignments(defect_id, id DESC);
      CREATE INDEX IF NOT EXISTS idx_defect_node_assignments_assignee ON defect_node_assignments(assigned_to_user_id, to_status, completed_at);
      INSERT INTO defect_node_assignments (defect_id, from_status, to_status, assigned_to_user_id, input_json, entered_at, completed_at, completion_json)
      SELECT d.id, NULL, d.status,
        CASE WHEN d.status = 'resolved' THEN d.verifier_user_id ELSE d.assignee_user_id END,
        '{"migrated":true}', d.created_at,
        CASE WHEN d.status IN ('closed','invalid','duplicate') THEN d.updated_at ELSE NULL END,
        CASE WHEN d.status IN ('closed','invalid','duplicate') THEN '{"migrated":true}' ELSE '{}' END
      FROM defects d
      WHERE NOT EXISTS (SELECT 1 FROM defect_node_assignments a WHERE a.defect_id = d.id);
    `);
  },
};

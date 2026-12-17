import type { Migration } from './types.js';

/** Backfill records for databases that already had defects before workflow rollout. */
export const defectNodeAssignmentBackfill: Migration = {
  version: 16,
  name: '缺陷流程节点历史记录回填',
  up(db) {
    db.exec(`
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

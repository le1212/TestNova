import type { Migration } from './types.js';

/** Normalize legacy workflow values while preserving the confirmation and verification stages. */
export const standardizeDefectWorkflow: Migration = {
  version: 19,
  name: 'standardize defect workflow',
  up(db) {
    db.exec(`
      UPDATE defects SET status = 'pending_confirmation', resolution = NULL, resolution_type = NULL
      WHERE status IN ('pending_confirmation', 'confirmed');
      UPDATE defects SET status = 'resolved', resolution = COALESCE(resolution, 'Postponed'), resolution_type = COALESCE(resolution_type, 'postponed')
      WHERE status = 'deferred';
      UPDATE defects SET status = 'resolved', resolution = COALESCE(resolution, 'Cannot Reproduce'), resolution_type = COALESCE(resolution_type, 'cannot_reproduce')
      WHERE status = 'invalid';
      UPDATE defects SET status = 'resolved', resolution = COALESCE(resolution, 'Duplicate'), resolution_type = COALESCE(resolution_type, 'duplicate')
      WHERE status = 'duplicate';
      UPDATE defects SET status = 'pending_verification'
      WHERE status = 'pending_verification';

      UPDATE defect_node_assignments SET from_status = CASE from_status
        WHEN 'pending_confirmation' THEN 'pending_confirmation' WHEN 'confirmed' THEN 'pending_confirmation'
        WHEN 'deferred' THEN 'resolved' WHEN 'pending_verification' THEN 'pending_verification'
        WHEN 'invalid' THEN 'resolved' WHEN 'duplicate' THEN 'resolved' ELSE from_status END,
        to_status = CASE to_status
        WHEN 'pending_confirmation' THEN 'pending_confirmation' WHEN 'confirmed' THEN 'pending_confirmation'
        WHEN 'deferred' THEN 'resolved' WHEN 'pending_verification' THEN 'pending_verification'
        WHEN 'invalid' THEN 'resolved' WHEN 'duplicate' THEN 'resolved' ELSE to_status END;
    `);
  },
};

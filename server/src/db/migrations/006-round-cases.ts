import type { Migration } from './types.js';

export const roundCases: Migration = {
  version: 6,
  name: 'backfill-round-case-snapshots',
  up(db) {
    db.exec(`
      INSERT OR IGNORE INTO round_cases (round_id, case_id, sort, snapshot)
      SELECT r.id, vc.case_id, vc.id, '{}'
      FROM rounds r JOIN version_cases vc ON vc.version_id = r.version_id;
      INSERT OR IGNORE INTO round_cases (round_id, case_id, sort, snapshot)
      SELECT er.round_id, er.case_id, er.id, COALESCE(er.snapshot, '{}')
      FROM exec_records er WHERE er.round_id IS NOT NULL;
    `);
  },
};

import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

export const automationEnvironmentSnapshot: Migration = {
  version: 13,
  name: 'freeze-automation-environment-on-run',
  up(db) {
    ensureColumns(db, 'automation_run_policy_snapshots', [
      { name: 'environment_base_url', definition: "TEXT NOT NULL DEFAULT ''" },
      { name: 'environment_variables', definition: "TEXT NOT NULL DEFAULT ''" },
    ]);
  },
};

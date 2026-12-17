import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

export const automationEnvironmentBaseUrl: Migration = {
  version: 12,
  name: 'add-base-url-to-automation-environments',
  up(db) {
    ensureColumns(db, 'automation_environments', [
      { name: 'base_url', definition: "TEXT NOT NULL DEFAULT ''" },
    ]);
  },
};

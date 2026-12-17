import type { Database } from '../migrationUtils.js';

export type Migration = {
  version: number;
  name: string;
  up(db: Database): void;
};

/** 自动化环境快照读取：自动化模块与 automationShared 共用，避免跨模块环。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export interface EnvironmentSnapshotRow {
  id: number;
  project_id: number;
  name: string;
  base_url: string;
  variables: string;
  created_at: string;
  updated_at: string;
  [_key: string]: unknown;
}

export async function findEnvironmentByName(
  projectId: number,
  name: string,
  database: AsyncQueryable = asyncDb,
): Promise<EnvironmentSnapshotRow | undefined> {
  return database.get<EnvironmentSnapshotRow>(
    `SELECT id, project_id, name, base_url, variables, created_at, updated_at FROM automation_environments WHERE project_id=? AND name=?`,
    [projectId, name],
  );
}

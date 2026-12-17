import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

/**
 * 研发任务的端维度：与用例的「适用端」对齐（执行按用例×端实例化），
 * 任务需要表达"做哪个端的功能"；需求点自带的端为空时，可由所选需求点/其关联用例推导后带入。
 */
export const devTaskEndpoint: Migration = {
  version: 39,
  name: 'dev-task-endpoint',
  up(db) {
    ensureColumns(db, 'dev_tasks', [
      { name: 'endpoint_id', definition: 'INTEGER REFERENCES project_endpoints(id) ON DELETE SET NULL' },
    ]);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_dev_tasks_endpoint ON dev_tasks(endpoint_id);`);
  },
};

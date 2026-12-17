import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

/**
 * 研发任务关联需求点：dev_tasks.requirement_id 只能挂整份需求文档，
 * 与用例的追溯粒度（cases.requirement_point_id）不一致（一份文档可能上百个需求点）。
 * 补 requirement_point_id 作为精确关联；requirement_id 保留为冗余上游文档，由服务端派生。
 */
export const devTaskRequirementPoint: Migration = {
  version: 38,
  name: 'dev-task-requirement-point',
  up(db) {
    ensureColumns(db, 'dev_tasks', [
      { name: 'requirement_point_id', definition: 'INTEGER REFERENCES requirement_points(id) ON DELETE SET NULL' },
    ]);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_dev_tasks_requirement_point ON dev_tasks(requirement_point_id);`);
  },
};

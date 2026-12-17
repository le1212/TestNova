import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

/** 执行草稿：记录已选中的内部缺陷，避免提交前丢失模糊搜索的选择。 */
export const executionDraftDefect: Migration = {
  version: 25,
  name: 'execution-draft-defect',
  up(db) {
    ensureColumns(db, 'execution_drafts', [
      { name: 'defect_id', definition: 'INTEGER REFERENCES defects(id) ON DELETE SET NULL' },
    ]);
  },
};

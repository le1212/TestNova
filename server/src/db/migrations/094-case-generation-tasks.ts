import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

/**
 * 用例生成后台任务：复用 requirement_extraction_tasks（kind='case_generation'，requirement_id=0 表示 AI 工作台来源），
 * 新增 progress_json 记录批次进度；通知新增 case_task_id 供点击回到生成结果。
 */
export const caseGenerationTasks: Migration = {
  version: 94,
  name: 'case-generation-tasks',
  up(db) {
    ensureColumns(db, 'requirement_extraction_tasks', [
      { name: 'progress_json', definition: 'TEXT' },
    ]);
    ensureColumns(db, 'notifications', [
      { name: 'case_task_id', definition: 'INTEGER' },
    ]);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_req_extract_tasks_case_gen ON requirement_extraction_tasks(kind, created_by_user_id, id DESC)`);
  },
};

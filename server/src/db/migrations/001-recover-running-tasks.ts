import type { Migration } from './types.js';

export const recoverRunningTasks: Migration = {
  version: 1,
  name: 'recover-running-ai-tasks',
  up(db) {
    db.prepare(
      `UPDATE ai_tasks
       SET status = 'failed',
           error = COALESCE(error, '服务重启，任务已中断'),
           finished_at = datetime('now','localtime')
       WHERE status = 'running'`
    ).run();
  },
};

import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

/**
 * Agent 运行时的三项持久化能力：
 * - ai_work_tasks.context_state：上下文压缩摘要与压缩边界（按会话保存，刷新后继续生效）；
 * - ai_tasks.profile / meta_json：后台子任务的能力档位与运行统计；
 * - ai_tool_approvals：高风险工具的审批记录（超时/重启后按失效处理）。
 */
export const aiRuntimeControls: Migration = {
  version: 101,
  name: 'ai-runtime-controls',
  up(db) {
    ensureColumns(db, 'ai_work_tasks', [
      { name: 'context_state', definition: 'TEXT' },
    ]);
    ensureColumns(db, 'ai_tasks', [
      { name: 'profile', definition: "TEXT NOT NULL DEFAULT 'general'" },
      { name: 'meta_json', definition: "TEXT NOT NULL DEFAULT '{}'" },
    ]);
    db.exec(`
      CREATE TABLE IF NOT EXISTS ai_tool_approvals (
        id TEXT PRIMARY KEY,
        project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
        task_id INTEGER REFERENCES ai_work_tasks(id) ON DELETE SET NULL,
        owner_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        owner_name TEXT NOT NULL DEFAULT '',
        tool_name TEXT NOT NULL,
        tool_input TEXT NOT NULL DEFAULT '{}',
        risk TEXT NOT NULL DEFAULT 'write',
        status TEXT NOT NULL DEFAULT 'pending',
        reason TEXT NOT NULL DEFAULT '',
        decided_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        decided_by_name TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        decided_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_ai_tool_approvals_owner
        ON ai_tool_approvals(owner_user_id, status, id);
      CREATE INDEX IF NOT EXISTS idx_ai_tool_approvals_project
        ON ai_tool_approvals(project_id, id DESC);
    `);
  },
};

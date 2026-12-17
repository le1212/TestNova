import type { Migration } from './types.js';
import { ensureColumns } from '../migrationUtils.js';

/**
 * 待办升级为协作任务：
 * - kind 区分 AI 执行步骤（step，折叠展示）与需要用户处理的事项（action，突出展示）；
 * - ref 指向产物类型（test_points / gen_cases / analysis / report），产物写入成功后自动闭环对应待办；
 * - updated_by 记录最后一次变更来源（ai / user），用户的手动状态不被 AI 重排静默覆盖。
 */
export const aiTodoCollaboration: Migration = {
  version: 28,
  name: 'ai-todo-collaboration',
  up(db) {
    ensureColumns(db, 'ai_todos', [
      { name: 'kind', definition: "TEXT NOT NULL DEFAULT 'step'" },
      { name: 'ref', definition: 'TEXT' },
      { name: 'updated_by', definition: "TEXT NOT NULL DEFAULT 'ai'" },
    ]);
  },
};

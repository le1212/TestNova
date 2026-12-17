import type { Migration } from './types.js';
import { ensureColumns, ensureIndex } from '../migrationUtils.js';

/**
 * 批量生成用例（跨需求文档）与生成溯源：
 * - 任务表补 request_key（客户端幂等键）、origin（入口来源）、model/prompt_version（生成时快照）；
 * - 用例表补生成任务/模型/提示词版本/生成时间，支持审计与「哪些 AI 用例来自哪次任务」回溯；
 * - 索引只建在新列上（initializeSchema 先于迁移执行，不能在 schema.ts 基线建）。
 */
export const caseGenerationBatch: Migration = {
  version: 95,
  name: 'case-generation-batch',
  up(db) {
    ensureColumns(db, 'requirement_extraction_tasks', [
      { name: 'request_key', definition: 'TEXT' },
      { name: 'origin', definition: 'TEXT' },
      { name: 'model', definition: 'TEXT' },
      { name: 'prompt_version', definition: 'TEXT' },
    ]);
    ensureIndex(
      db,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_req_extract_tasks_request_key
       ON requirement_extraction_tasks(request_key) WHERE request_key IS NOT NULL`
    );
    ensureIndex(
      db,
      `CREATE INDEX IF NOT EXISTS idx_req_extract_tasks_origin
       ON requirement_extraction_tasks(kind, origin, created_by_user_id, id DESC)`
    );

    ensureColumns(db, 'cases', [
      { name: 'generation_task_id', definition: 'INTEGER' },
      { name: 'generation_model', definition: 'TEXT' },
      { name: 'generation_prompt_version', definition: 'TEXT' },
      { name: 'generated_at', definition: 'TEXT' },
    ]);
    ensureIndex(db, `CREATE INDEX IF NOT EXISTS idx_cases_generation_task ON cases(generation_task_id)`);
  },
};

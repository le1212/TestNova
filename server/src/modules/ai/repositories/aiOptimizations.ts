/** 用例 AI 优化缓存：case_ai_optimizations 读写。只含 SQL 与行映射。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';

export async function findCaseAiOptimizationResult(
  requestKey: string,
  database: AsyncQueryable = asyncDb,
): Promise<{ result_json: string } | undefined> {
  return database.get<{ result_json: string }>(
    `SELECT result_json FROM case_ai_optimizations WHERE request_key = ?`,
    [requestKey],
  );
}

export async function upsertCaseAiOptimization(
  input: {
    requestKey: string;
    projectId: number;
    caseId: number | null;
    inputHash: string;
    sourceHash: string;
    resultJson: string;
    model: string;
    createdByUserId: number | null;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT OR REPLACE INTO case_ai_optimizations (request_key, project_id, case_id, input_hash, source_hash, result_json, model, created_by_user_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now','localtime'))`,
    [
      input.requestKey,
      input.projectId,
      input.caseId,
      input.inputHash,
      input.sourceHash,
      input.resultJson,
      input.model,
      input.createdByUserId,
    ],
  );
}

/** AI 用量账本数据访问：只含 SQL 与行映射。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable } from '../../../db/async.js';
import { cutoffFromSqliteModifier, wallClockNow } from '../../../db/time.js';

export async function insertUsage(
  input: {
    source: string;
    model: string;
    kind: string;
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    estimated: number;
  },
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `INSERT INTO ai_usage_log (source, model, kind, prompt_tokens, completion_tokens, total_tokens, estimated)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [input.source, input.model, input.kind, input.promptTokens, input.completionTokens, input.totalTokens, input.estimated],
  );
}

export async function deleteUsageBefore(
  modifier: string,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const result = await database.run(
    `DELETE FROM ai_usage_log WHERE created_at < ?`,
    [cutoffFromSqliteModifier(modifier)],
  );
  return result.changes;
}

export async function sumUsage(
  sinceDays: number,
  database: AsyncQueryable = asyncDb,
): Promise<Record<string, unknown> | undefined> {
  return database.get<Record<string, unknown>>(
    `SELECT COUNT(*) AS calls,
       COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
       COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
       COALESCE(SUM(total_tokens), 0) AS total_tokens,
       COALESCE(SUM(estimated), 0) AS estimated_calls
     FROM ai_usage_log WHERE created_at >= ?`,
    [wallClockNow(-sinceDays * 86_400_000)],
  );
}

export async function groupUsageByModel(
  sinceDays: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<Record<string, unknown>>> {
  return database.all<Record<string, unknown>>(
    `SELECT model, COUNT(*) AS calls, COALESCE(SUM(total_tokens), 0) AS total_tokens
     FROM ai_usage_log WHERE created_at >= ?
     GROUP BY model ORDER BY total_tokens DESC, calls DESC LIMIT 10`,
    [wallClockNow(-sinceDays * 86_400_000)],
  );
}

export async function groupUsageByDay(
  sinceDays: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<Record<string, unknown>>> {
  return database.all<Record<string, unknown>>(
    `SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS calls, COALESCE(SUM(total_tokens), 0) AS total_tokens
     FROM ai_usage_log WHERE created_at >= ?
     GROUP BY day ORDER BY day`,
    [wallClockNow(-sinceDays * 86_400_000)],
  );
}

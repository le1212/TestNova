/** AI 向量索引任务数据访问：分块嵌入状态、向量任务与历史向量搬运。只含 SQL 与行映射。 */
import { asyncDb } from '../../../db.js';
import type { AsyncQueryable, SqlParam } from '../../../db/async.js';
import type { SourceType } from './aiRag.js';

export interface AiChunkRow {
  id: number;
  project_id: number;
  source_type: SourceType;
  source_id: number;
  title: string;
  content: string;
  chunk_index: number;
  embedding: string | null;
  embedding_vec: Uint8Array | null;
  embedding_model: string | null;
  embedding_status: string;
}

export interface AiVectorJobRow {
  id: number;
  project_id: number;
  status: string;
  total: number;
  completed: number;
  error: string | null;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
}

export interface AiChunkEmbeddingResetOptions {
  force: boolean;
  model?: string;
  sourceType?: SourceType;
}

/** 把待嵌入分块重置为 pending：force 全部重建；否则只修正卡住或模型变更的分块。 */
export async function resetAiChunkEmbeddings(
  projectId: number,
  options: AiChunkEmbeddingResetOptions,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const where = ['project_id = ?'];
  const params: SqlParam[] = [projectId];
  if (options.sourceType) {
    where.push('source_type = ?');
    params.push(options.sourceType);
  }
  if (!options.force) {
    // 仅修正卡住或模型变更的分块；embedding 失败（error）的等待手动重建，避免每次保存把失败块全部重新排队。
    // NULL 安全比较用 COALESCE：MySQL 不支持 `col IS NOT ?`（SQLite 可用）。
    where.push(`(embedding_status = 'processing' OR (embedding_status = 'ready' AND COALESCE(embedding_model, '') <> COALESCE(?, '')))`);
    params.push(options.model ?? null);
  }
  const setClause = options.force
    ? `SET embedding = NULL, embedding_vec = NULL, embedding_model = NULL, embedding_status = 'pending', embedding_error = NULL, updated_at = datetime('now','localtime')`
    : `SET embedding_status = 'pending', embedding_error = NULL, updated_at = datetime('now','localtime')`;
  const result = await database.run(`UPDATE ai_chunks ${setClause} WHERE ${where.join(' AND ')}`, params);
  return Number(result.changes);
}

export async function countPendingAiChunks(
  projectId: number,
  sourceType?: SourceType,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const row = await database.get<{ count: number }>(
    `SELECT COUNT(*) AS count FROM ai_chunks WHERE project_id = ? AND embedding_status = 'pending'${sourceType ? ' AND source_type = ?' : ''}`,
    sourceType ? [projectId, sourceType] : [projectId],
  );
  return Number(row?.count || 0);
}

export async function countQueuedAiChunks(
  projectId: number,
  sourceType?: SourceType,
  database: AsyncQueryable = asyncDb,
): Promise<number> {
  const row = await database.get<{ count: number }>(
    `SELECT COUNT(*) AS count FROM ai_chunks WHERE project_id = ?${sourceType ? ' AND source_type = ?' : ''} AND embedding_status IN ('pending', 'processing')`,
    sourceType ? [projectId, sourceType] : [projectId],
  );
  return Number(row?.count || 0);
}

export async function insertAiVectorJob(projectId: number, total: number, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = await database.run(`INSERT INTO ai_vector_jobs (project_id, status, total) VALUES (?, 'queued', ?)`, [projectId, total]);
  return Number(result.lastInsertRowid);
}

export async function deleteFailedAiVectorJobsExcept(
  projectId: number,
  jobId: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`DELETE FROM ai_vector_jobs WHERE project_id = ? AND status = 'failed' AND id != ?`, [projectId, jobId]);
}

export async function markAiVectorJobRunning(jobId: number, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(`UPDATE ai_vector_jobs SET status = 'running', updated_at = datetime('now','localtime') WHERE id = ?`, [jobId]);
}

export async function markAiVectorJobFailed(
  jobId: number,
  error: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE ai_vector_jobs SET status = 'failed', error = ?, updated_at = datetime('now','localtime'), finished_at = datetime('now','localtime') WHERE id = ?`,
    [error, jobId],
  );
}

/** 手动重试：沿用原实现，不改 updated_at（只落失败终态与原因）。 */
export async function markAiVectorJobFailedForRetry(
  jobId: number,
  error: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE ai_vector_jobs SET status = 'failed', error = ?, finished_at = datetime('now','localtime') WHERE id = ?`,
    [error, jobId],
  );
}

export async function markAiVectorJobProgress(
  jobId: number,
  completed: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(`UPDATE ai_vector_jobs SET completed = ?, updated_at = datetime('now','localtime') WHERE id = ?`, [completed, jobId]);
}

export async function markAiVectorJobCompleted(
  jobId: number,
  completed: number,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE ai_vector_jobs SET status = 'completed', completed = ?, updated_at = datetime('now','localtime'), finished_at = datetime('now','localtime') WHERE id = ?`,
    [completed, jobId],
  );
}

export async function resetInterruptedAiVectorJobs(reason: string, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = await database.run(
    `UPDATE ai_vector_jobs SET status = 'failed', error = ?, finished_at = datetime('now','localtime') WHERE status IN ('running', 'queued')`,
    [reason],
  );
  return Number(result.changes);
}

export async function listAiVectorJobs(projectId: number, limit: number, database: AsyncQueryable = asyncDb): Promise<AiVectorJobRow[]> {
  return database.all<AiVectorJobRow>(
    `SELECT id, project_id, status, total, completed, error, created_at, updated_at, finished_at
     FROM ai_vector_jobs WHERE project_id = ? ORDER BY id DESC LIMIT ?`,
    [projectId, limit],
  );
}

export async function findAiVectorJob(jobId: number, database: AsyncQueryable = asyncDb): Promise<AiVectorJobRow | undefined> {
  return database.get<AiVectorJobRow>(`SELECT * FROM ai_vector_jobs WHERE id = ?`, [jobId]);
}

export async function findLatestAiVectorJob(projectId: number, database: AsyncQueryable = asyncDb): Promise<AiVectorJobRow | undefined> {
  return database.get<AiVectorJobRow>(`SELECT * FROM ai_vector_jobs WHERE project_id = ? ORDER BY id DESC LIMIT 1`, [projectId]);
}

export async function deleteAiVectorJob(jobId: number, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(`DELETE FROM ai_vector_jobs WHERE id = ?`, [jobId]);
}

export async function listPendingAiChunks(
  projectId: number,
  limit: number,
  sourceType?: SourceType,
  database: AsyncQueryable = asyncDb,
): Promise<AiChunkRow[]> {
  return database.all<AiChunkRow>(
    `SELECT * FROM ai_chunks WHERE project_id = ? AND embedding_status = 'pending'${sourceType ? ' AND source_type = ?' : ''} ORDER BY id LIMIT ?`,
    sourceType ? [projectId, sourceType, limit] : [projectId, limit],
  );
}

export async function setAiChunksEmbeddingStatus(
  ids: readonly number[],
  status: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  if (!ids.length) return;
  await database.run(
    `UPDATE ai_chunks SET embedding_status = ?, updated_at = datetime('now','localtime') WHERE id IN (${ids.map(() => '?').join(',')})`,
    [status, ...ids],
  );
}

export async function setAiChunkEmbeddingReady(
  id: number,
  vector: Buffer,
  model: string,
  database: AsyncQueryable = asyncDb,
): Promise<void> {
  await database.run(
    `UPDATE ai_chunks SET embedding_vec = ?, embedding = NULL, embedding_model = ?, embedding_status = 'ready', embedding_error = NULL, updated_at = datetime('now','localtime') WHERE id = ?`,
    [vector, model, id],
  );
}

export async function setAiChunkEmbeddingError(id: number, error: string, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(
    `UPDATE ai_chunks SET embedding_status = 'error', embedding_error = ?, updated_at = datetime('now','localtime') WHERE id = ?`,
    [error, id],
  );
}

export async function requeueErrorAiChunks(projectId: number, database: AsyncQueryable = asyncDb): Promise<number> {
  const result = await database.run(
    `UPDATE ai_chunks SET embedding_status = 'pending', embedding_error = NULL, updated_at = datetime('now','localtime') WHERE project_id = ? AND embedding_status IN ('error', 'processing')`,
    [projectId],
  );
  return Number(result.changes);
}

export async function listLegacyJsonVectorChunks(
  limit: number,
  database: AsyncQueryable = asyncDb,
): Promise<Array<{ id: number; project_id: number; embedding: string }>> {
  return database.all<{ id: number; project_id: number; embedding: string }>(
    `SELECT id, project_id, embedding FROM ai_chunks WHERE embedding IS NOT NULL AND embedding_vec IS NULL LIMIT ?`,
    [limit],
  );
}

export async function clearCorruptAiChunkEmbedding(id: number, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(
    `UPDATE ai_chunks SET embedding = NULL, embedding_status = 'error', embedding_error = '历史向量数据损坏，请重建索引', updated_at = datetime('now','localtime') WHERE id = ?`,
    [id],
  );
}

export async function setAiChunkBinaryVector(id: number, vector: Buffer, database: AsyncQueryable = asyncDb): Promise<void> {
  await database.run(`UPDATE ai_chunks SET embedding_vec = ?, embedding = NULL WHERE id = ?`, [vector, id]);
}

export async function getAiChunkStatusCounts(
  projectId: number,
  database: AsyncQueryable = asyncDb,
): Promise<{ total: number | null; ready: number | null; pending: number | null; failed: number | null }> {
  const row = await database.get<{ total: number | null; ready: number | null; pending: number | null; failed: number | null }>(
    `SELECT COUNT(*) AS total, SUM(CASE WHEN embedding_status = 'ready' THEN 1 ELSE 0 END) AS ready,
      SUM(CASE WHEN embedding_status IN ('pending', 'processing') THEN 1 ELSE 0 END) AS pending,
      SUM(CASE WHEN embedding_status = 'error' THEN 1 ELSE 0 END) AS failed FROM ai_chunks WHERE project_id = ?`,
    [projectId],
  );
  return row ?? { total: 0, ready: 0, pending: 0, failed: 0 };
}

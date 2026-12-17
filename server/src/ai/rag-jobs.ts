/** 知识库检索：jobs。 */
import { syncProjectKnowledge, drainDirtySourcesAsync, queueVectorJob } from './rag-sync.js';
import { encodeVector, invalidateProjectIndex } from './rag-search.js';
import { parseJson, endpointBreakerCooldownMs, endpointBreaker, isEndpointCoolingDown, resetEndpointFailure } from './rag-core.js';
import { asyncDb } from '../db.js';
import { clearCorruptAiChunkEmbedding, countQueuedAiChunks, deleteAiVectorJob, findAiVectorJob, listAiVectorJobs, listLegacyJsonVectorChunks, markAiVectorJobFailedForRetry, requeueErrorAiChunks, resetInterruptedAiVectorJobs, setAiChunkBinaryVector } from '../modules/ai/index.js';


export async function resetInterruptedVectorJobs(reason = '服务重启，任务已中断'): Promise<number> {
  return resetInterruptedAiVectorJobs(reason);
}

// 启动清理：与 ai_tasks 的恢复策略一致。
// 不能顶层 await：本模块可能被事务内的动态 import 加载，等待 asyncDb 串行队列会与事务互锁。
void resetInterruptedVectorJobs().catch((error) => console.error('[rag] 启动清理失败', error));

export const VECTOR_BACKFILL_BATCH = 200;

/**
 * 一次性把历史 JSON 向量搬进 embedding_vec（Float32 小端 BLOB）：幂等、分批、可中断续跑。
 * 分批之间让出事件循环，避免搬运上百 MB JSON 时长时间阻塞请求；损坏的 JSON 标记为需重建，
 * 否则同一批行会被反复取出形成死循环。搬运不改变向量数值，因此无需让检索索引失效。
 */
export async function backfillBinaryVectors(batchSize = VECTOR_BACKFILL_BATCH): Promise<number> {
  let converted = 0;
  for (;;) {
    const rows = await listLegacyJsonVectorChunks(batchSize);
    if (!rows.length) return converted;
    const staleProjects = new Set<number>();
    await asyncDb.tx(async () => {
      for (const row of rows) {
        const parsed = parseJson(row.embedding, null);
        if (!Array.isArray(parsed) || !parsed.length) {
          await clearCorruptAiChunkEmbedding(row.id);
          staleProjects.add(row.project_id);
          continue;
        }
        await setAiChunkBinaryVector(row.id, encodeVector(parsed));
        converted++;
      }
    });
    // 丢弃损坏向量会改变该分块的检索结果，需让内存索引失效
    for (const projectId of staleProjects) invalidateProjectIndex(projectId);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

// 启动后台搬运，不阻塞服务启动；搬运完成后每次启动只多一次空查询
setTimeout(() => {
  void backfillBinaryVectors()
    .then((converted) => { if (converted) console.log(`[rag] 已将 ${converted} 条历史向量转为二进制存储`); })
    .catch((error) => console.error('[rag] 向量二进制化失败', error));
}, 0);

export async function listVectorJobs(projectId: number, limit = 15): Promise<any[]> {
  return listAiVectorJobs(projectId, limit);
}

export function getVectorBreakerState(): { paused: boolean; streak: number; resumeInMs: number } {
  const resumeInMs = Math.max(0, endpointBreakerCooldownMs() - (Date.now() - endpointBreaker.lastFailureAt));
  return { paused: isEndpointCoolingDown(), streak: endpointBreaker.streak, resumeInMs };
}

export async function getVectorJob(jobId: number): Promise<any> {
  return findAiVectorJob(jobId);
}

export async function retryVectorJob(jobId: number): Promise<{ started: boolean }> {
  const job = await getVectorJob(jobId) as any;
  if (!job) return { started: false };
  if (job.status === 'completed') return { started: false };
  await markAiVectorJobFailedForRetry(jobId, '已手动重试，重新排队');
  resetEndpointFailure();
  // 重试即重建：把上一轮失败烧成 error 的分块重新排队；ready 的不动，不产生重复计费
  const requeued = await requeueErrorAiChunks(Number(job.project_id));
  if (requeued > 0) invalidateProjectIndex(Number(job.project_id));
  const result = await startProjectIndex(Number(job.project_id), false);
  return { started: result.jobId !== null };
}

export async function deleteVectorJob(jobId: number): Promise<void> {
  await deleteAiVectorJob(jobId);
}

export async function startProjectIndex(projectId: number, force = false): Promise<{ jobId: number | null; queued: number }> {
  // 先把知识源变更落成分块再统计排队量；批量变更时分批让出事件循环，不阻塞并发请求
  if (force) await syncProjectKnowledge(projectId);
  else await drainDirtySourcesAsync(projectId);
  const jobId = await queueVectorJob(projectId, force);
  const queued = await countQueuedAiChunks(projectId);
  return { jobId, queued };
}

export const indexingProjects = new Set<number>();
export const rescanRequested = new Set<number>();

/** 串行消费某项目的变更队列；期间再次调度只登记重扫，本轮收尾前补跑一轮，保证不漏 */
export async function runScheduledIndex(projectId: number): Promise<void> {
  try {
    do {
      rescanRequested.delete(projectId);
      await drainDirtySourcesAsync(projectId);
      await queueVectorJob(projectId);
    } while (rescanRequested.has(projectId));
  } catch (error) {
    console.error('[rag] failed to schedule project index', projectId, error);
  } finally {
    indexingProjects.delete(projectId);
  }
}

export function scheduleProjectIndex(projectId: number): void {
  // 增删改查和导入请求不应等待文档扫描或向量生成完成，延迟到下一轮事件循环再启动；
  // 已在进行的索引先跑完，期间新到的变更登记重扫，避免并发重复消费。
  if (indexingProjects.has(projectId)) {
    rescanRequested.add(projectId);
    return;
  }
  indexingProjects.add(projectId);
  setTimeout(() => void runScheduledIndex(projectId), 0);
}

export async function startRequirementPointAnalysisIndex(projectId: number): Promise<{ jobId: number | null; queued: number }> {
  const jobId = await queueVectorJob(projectId, false, 'requirement_point_analysis');
  const queued = await countQueuedAiChunks(projectId, 'requirement_point_analysis');
  return { jobId, queued };
}

export function scheduleRequirementPointAnalysisIndex(projectId: number): void {
  setTimeout(() => {
    void queueVectorJob(projectId, false, 'requirement_point_analysis').catch((error) => console.error('[rag] failed to index analysis', projectId, error));
  }, 0);
}

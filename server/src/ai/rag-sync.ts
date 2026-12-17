/** 知识库检索：sync。 */
import { invalidateProjectIndex, encodeVector } from './rag-search.js';
import { type SourceDocument, type ChunkFingerprint, sourceUnchanged, replaceSource, RESYNC_YIELD_EVERY, removeMissingSources, sourceFingerprints, isEndpointCoolingDown, runningProjects, noteEndpointFailure, resetEndpointFailure } from './rag-core.js';
import { asyncDb } from '../db.js';
import { getAiConfig, getEmbeddings, getEmbeddingLastError, getEmbeddingModel } from './client.js';
import { findCaseProjectId } from '../modules/cases/index.js';
import { findRequirementProjectId } from '../modules/requirements/public.js';
import { countProjectAiChunks, deleteAiChunks, deleteDirtyAiSource, findKnowledgeSource, listAnalysisKnowledgeSources, listDirtyAiSources, listProjectAiChunkFingerprints, listProjectKnowledgeSources, type SourceType, countPendingAiChunks, deleteFailedAiVectorJobsExcept, insertAiVectorJob, listPendingAiChunks, markAiVectorJobCompleted, markAiVectorJobFailed, markAiVectorJobProgress, markAiVectorJobRunning, resetAiChunkEmbeddings, setAiChunkEmbeddingError, setAiChunkEmbeddingReady, setAiChunksEmbeddingStatus } from '../modules/ai/index.js';



export async function syncProjectKnowledge(projectId: number): Promise<number> {
  // 只重建当前项目的知识源，不影响其他项目。
  const sources = await listProjectKnowledgeSources(projectId);
  const groups: Array<[SourceType, SourceDocument[]]> = [
    ['requirement', sources.requirement],
    ['requirement_point', sources.requirement_point],
    ['requirement_point_analysis', sources.requirement_point_analysis],
    ['case', sources.case],
    ['api_case', sources.api_case],
  ];
  const existing = new Map<string, Map<string, ChunkFingerprint>>();
  (await listProjectAiChunkFingerprints(projectId)).forEach((row) => {
    const groupKey = `${row.source_type}:${row.source_id}`;
    let group = existing.get(groupKey);
    if (!group) {
      group = new Map();
      existing.set(groupKey, group);
    }
    group.set(row.source_key, { hash: row.content_hash, title: row.title });
  });
  for (const [type, typeSources] of groups) {
    for (let index = 0; index < typeSources.length; index++) {
      const source = typeSources[index];
      if (sourceUnchanged(source, existing.get(`${type}:${source.sourceId}`))) continue;
      await replaceSource(source);
      if ((index + 1) % RESYNC_YIELD_EVERY === 0) await yieldToEventLoop();
    }
    await removeMissingSources(projectId, type, typeSources.map((source) => source.sourceId));
    await yieldToEventLoop();
  }
  return countProjectAiChunks(projectId);
}

export async function syncRequirementPointAnalysisKnowledge(projectId: number, pointId?: number): Promise<number> {
  const sources = await listAnalysisKnowledgeSources(projectId, pointId);
  for (const source of sources) await replaceSource(source);
  if (pointId === undefined) await removeMissingSources(projectId, 'requirement_point_analysis', sources.map((source) => source.sourceId));
  return sources.length;
}

export async function syncMemoryKnowledge(projectId: number): Promise<number> {
// AI 记忆属于个人数据，由 memorySystemContext 按账号注入，不能进入项目级向量索引。
  const changes = await deleteAiChunks(projectId, 'memory');
  if (changes > 0) invalidateProjectIndex(projectId);
  return changes;
}

/** 按源增量同步：只重新分块这一个源，替代整项目重扫；内容未变化则整体跳过（批量保存会置脏大量未变源）。 */
export async function syncSingleSource(projectId: number, sourceType: SourceType, sourceId: number, options: { inTransaction?: boolean; invalidateIndex?: boolean } = {}): Promise<void> {
  // memory 永不进入项目级索引，必须在此早退：否则 loadSource 返回 null 会走到下面的清理分支
  if (sourceType === 'memory') return;
  const source = await findKnowledgeSource(projectId, sourceType, sourceId);
  if (!source) {
    // 源已删除：清掉残留分块，否则被删内容仍会被检索到
    const changes = await deleteAiChunks(projectId, sourceType, { sourceId });
    if (changes > 0 && options.invalidateIndex !== false) invalidateProjectIndex(projectId);
    return;
  }
  if (sourceUnchanged(source, await sourceFingerprints(projectId, sourceType, sourceId))) return;
  await replaceSource(source, options);
}

/** 让出事件循环：批量落块/重建期间按批穿插处理 HTTP 请求，避免长时间无响应 */
export function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** 每批消费这么多脏源后让出一次事件循环；单批一个事务，控制单次阻塞在几十毫秒内 */
export const DIRTY_DRAIN_BATCH = 50;

export const drainingProjects = new Set<number>();

/**
 * 消费知识源变更队列。触发器只标注「哪个源变了」，这里才按源重新分块，
 * 于是每次保存的代价取决于改了几条，而不是项目总量。
 * 分批让出事件循环，批量删除/导入置脏上千源时其他请求仍可穿插响应。
 */
export async function drainDirtySourcesAsync(projectId: number): Promise<number> {
  if (drainingProjects.has(projectId)) return 0;
  drainingProjects.add(projectId);
  // 处理成功才出队：整批放进一个事务，单个源失败时该批变更随事务回滚留在队列里，下次继续补
  let processed = 0;
  try {
    for (;;) {
      const rows = await listDirtyAiSources(projectId, DIRTY_DRAIN_BATCH);
      if (!rows.length) return processed;
      await asyncDb.tx(async () => {
        for (const row of rows) {
          await syncSingleSource(projectId, row.source_type, row.source_id, { inTransaction: true, invalidateIndex: false });
          await deleteDirtyAiSource(projectId, row.source_type, row.source_id);
        }
      });
      // 索引失效必须等事务提交后：MySQL 连接池下提前失效会被并发读重建出未提交前的旧数据
      invalidateProjectIndex(projectId);
      processed += rows.length;
      await yieldToEventLoop();
    }
  } finally {
    drainingProjects.delete(projectId);
  }
}

export async function syncRequirementKnowledge(requirementId: number): Promise<number | null> {
  const row = await findRequirementProjectId(requirementId);
  if (!row) return null;
  await syncSingleSource(row.project_id, 'requirement', requirementId);
  return row.project_id;
}

export async function syncCaseKnowledge(caseId: number): Promise<number | null> {
  const row = await findCaseProjectId(caseId);
  if (!row) return null;
  await syncSingleSource(row.project_id, 'case', caseId);
  return row.project_id;
}

export async function queueVectorJob(projectId: number, force = false, sourceType?: SourceType): Promise<number | null> {
  // 知识源变更的落块由调用方先行完成（drainDirtySourcesAsync / syncProjectKnowledge），这里只把待嵌入的分块排进任务
  const model = getEmbeddingModel();
  if (!getAiConfig().api_key || !model) return null;
  if (!force && isEndpointCoolingDown()) return null;
  const resetChanges = await resetAiChunkEmbeddings(projectId, { force, model, sourceType });
  if (resetChanges > 0) invalidateProjectIndex(projectId);
  const total = await countPendingAiChunks(projectId, sourceType);
  if (!total) return null;
// 已运行的 worker 会继续处理当前项目中新加入的分块；重复创建任务会留下误导性的排队记录。
  if (runningProjects.has(projectId)) return null;
  const jobId = await insertAiVectorJob(projectId, total);
  // 新任务已接管该项目，清掉历史失败记录，避免失败列表越积越多、把「任务数」误读成「失败分块数」
  await deleteFailedAiVectorJobsExcept(projectId, jobId);
  void runVectorJob(projectId, jobId, model, sourceType);
  return jobId;
}

export async function runVectorJob(projectId: number, jobId: number, model: string, sourceType?: SourceType): Promise<void> {
  if (runningProjects.has(projectId)) return;
  runningProjects.add(projectId);
  try {
    if (!getAiConfig().api_key || !model) {
      await markAiVectorJobFailed(jobId, 'Embedding is not configured');
      return;
    }
    await markAiVectorJobRunning(jobId);
    let completed = 0;
    for (;;) {
      const rows = await listPendingAiChunks(projectId, 32, sourceType);
      if (!rows.length) break;
      await asyncDb.tx(async () => {
        await setAiChunksEmbeddingStatus(rows.map((row) => row.id), 'processing');
      });
      const vectors = await getEmbeddings(rows.map((row) => row.content));
      if (!vectors.some(Boolean)) {
        // 整批无向量 = 端点级故障：批次退回 pending 等熔断窗口过后随保存自动恢复，
        // 携带真实失败原因立即中止，而不是把分块逐批烧成 error
        await asyncDb.tx(async () => {
          await setAiChunksEmbeddingStatus(rows.map((row) => row.id), 'pending');
        });
        invalidateProjectIndex(projectId);
        noteEndpointFailure();
        await markAiVectorJobFailed(jobId, getEmbeddingLastError() || 'Embedding 请求失败且未返回原因');
        return;
      }
      // 部分缺失通常是单条内容问题（过长/被过滤），标记 error 等待手动重试；completed 只计成功，进度如实反映
      const batchError = getEmbeddingLastError() || 'Embedding 返回缺少部分向量';
      await asyncDb.tx(async () => {
        for (const [index, row] of rows.entries()) {
          const vector = vectors[index];
          if (vector) {
            await setAiChunkEmbeddingReady(row.id, encodeVector(vector), model);
            completed++;
          } else {
            await setAiChunkEmbeddingError(row.id, batchError);
          }
        }
      });
      invalidateProjectIndex(projectId);
      await markAiVectorJobProgress(jobId, completed);
    }
    resetEndpointFailure();
    await markAiVectorJobCompleted(jobId, completed);
  } catch (error: any) {
    await markAiVectorJobFailed(jobId, String(error?.message || error));
  } finally {
    runningProjects.delete(projectId);
  }
}

/**
 * 把遗留的 running/queued 向量任务落为失败终态。
 * 任务进度只存在于进程内存，进程重启与数据恢复后这些任务都不再有 worker 执行。
 */

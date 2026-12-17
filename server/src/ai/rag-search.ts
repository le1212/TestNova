/** 知识库检索：search。 */
/** 轻量级混合检索：结合关键词评分和可选的向量相似度。 */
import { scheduleProjectIndex } from './rag-jobs.js';
import { drainDirtySourcesAsync, syncProjectKnowledge } from './rag-sync.js';
import { type RagHit, parseJson, queryEmbeddingCache, QUERY_CACHE_TTL_MS } from './rag-core.js';
import { getSetting } from '../db.js';
import { getEmbedding, getEmbeddingModel } from './client.js';
import { findIndexedAiChunk, hasProjectAiChunks, listEndpointKnowledgeSourceIds, listProjectAiChunkMetas, listProjectIndexedChunks, type IndexedAiChunkRow, type SourceType, findLatestAiVectorJob, getAiChunkStatusCounts } from '../modules/ai/index.js';



export function tokenize(text: string): string[] {
  const out = new Set<string>();
  const raw = String(text || '').toLowerCase();
  (raw.match(/[a-z0-9_]+/g) || []).forEach((word) => out.add(word));
  const chinese = raw.replace(/[^\u4e00-\u9fff]/g, '');
  for (let i = 0; i < chinese.length; i++) {
    for (let size = 2; size <= 4 && i + size <= chinese.length; size++) out.add(chinese.slice(i, i + size));
  }
  return [...out];
}

/** 关键词打分：入参需为已小写的文本（索引里的 haystack 已预处理），避免每次检索重复小写化整块内容 */
export function keywordScore(tokens: string[], haystack: string): number {
  return tokens.reduce((score, token) => {
    const index = haystack.indexOf(token);
    if (index < 0) return score;
    return score + (token.length >= 3 ? 2 : 1) + (index === 0 ? 1 : 0);
  }, 0);
}

export interface RagSearchScope { sourceType?: SourceType; sourceId?: number; endpointId?: number }

/* ---------- 内存检索索引 ----------
 * 原实现每次检索都全量读取该项目所有分块并 JSON.parse 每条 embedding（4589 条约 100MB JSON），
 * 单次检索约 2 秒，且 better-sqlite3 与 JSON.parse 均为同步调用，会阻塞整个事件循环。
 * 这里把分块文本与「已归一化向量」常驻内存：点积即余弦相似度，检索退化为纯内存计算。
 * 索引失效由下方写路径显式触发（ai_chunks 的全部写入都在本文件内）。
 * 失效后不再整表重建：先只读元数据列比对差异，再按 id 定向取回变化分块的正文与向量。 */

export const INDEX_SYNC_MIN_INTERVAL_MS = 1_000;
export const MAX_INDEXED_PROJECTS = 3;
export const SEARCH_RESULT_TTL_MS = 60_000;
export const MAX_CACHED_SEARCHES = 64;

export interface IndexedChunk {
  id: number;
  sourceType: SourceType;
  sourceId: number;
  title: string;
  content: string;
  /** 已小写的 title+content，关键词打分直接复用 */
  haystack: string;
  /** 已归一化的向量（零向量保留全 0），与查询向量做点积即余弦相似度 */
  vector: Float32Array | null;
  /**
   * 元数据指纹：只需「正文哈希 + 标题 + 模型 + 状态」即可判断分块是否需要重新读取。
   * 刻意不含向量长度：读 BLOB 长度会迫使扫描回表，而向量变化必然伴随正文哈希或状态/模型变化
   * （同一模型下强制重建得到的向量等价），因此用这几个列就能覆盖全部需要重建的情形。
   */
  contentHash: string;
  embeddingStatus: string;
  embeddingModel: string;
}

export interface ProjectIndex {
  model: string;
  builtAt: number;
  stale: boolean;
  chunks: IndexedChunk[];
  /** chunkId → chunks 下标；增量同步就地替换/删除，避免整表重建 */
  byId: Map<number, number>;
}

export const indexCache = new Map<number, ProjectIndex>();
export const searchResultCache = new Map<string, { projectId: number; expiresAt: number; hits: RagHit[] }>();

/** 分块内容/向量变更后调用：标记索引过期，下次检索重建（重建节流见 getProjectIndex）。 */
export function invalidateProjectIndex(projectId: number): void {
  const entry = indexCache.get(projectId);
  if (entry) entry.stale = true;
  for (const [key, cached] of searchResultCache) {
    if (cached.projectId === projectId) searchResultCache.delete(key);
  }
}

/**
 * 整库级变更（如 JSON 备份恢复）后调用：内存里的分块正文与检索结果都不再可信，
 * 全部丢弃，由下一次检索按当前库内容重建。
 */
export function invalidateAllProjectIndexes(): void {
  for (const projectId of indexCache.keys()) invalidateProjectIndex(projectId);
  searchResultCache.clear();
}

export function normalizeVector(raw: unknown): Float32Array | null {
  // 同时接受 JSON 解析出的普通数组与 BLOB 解码出的 Float32Array
  if (!Array.isArray(raw) && !ArrayBuffer.isView(raw)) return null;
  const source = raw as ArrayLike<number>;
  if (!source.length) return null;
  const out = new Float32Array(source.length);
  let norm = 0;
  for (let i = 0; i < source.length; i++) {
    const value = Number(source[i]) || 0;
    out[i] = value;
    norm += value * value;
  }
  if (!norm) return out;
  const scale = 1 / Math.sqrt(norm);
  for (let i = 0; i < out.length; i++) out[i] *= scale;
  return out;
}

/** 向量编码为 Float32 小端 BLOB：体积约为 JSON 文本的 1/5，读取也无需 JSON.parse。 */
export function encodeVector(vector: ArrayLike<number>): Buffer {
  const buffer = Buffer.allocUnsafe(vector.length * 4);
  for (let i = 0; i < vector.length; i++) buffer.writeFloatLE(Number(vector[i]) || 0, i * 4);
  return buffer;
}

/** 解码 Float32 小端 BLOB；长度非法返回 null，由调用方降级。 */
export function decodeVector(blob: unknown): Float32Array | null {
  const bytes = ArrayBuffer.isView(blob) ? (blob as Uint8Array) : null;
  if (!bytes || !bytes.byteLength || bytes.byteLength % 4 !== 0) return null;
  const out = new Float32Array(bytes.byteLength / 4);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < out.length; i++) out[i] = view.getFloat32(i * 4, true);
  return out;
}

/** 已归一化向量的余弦相似度即点积；维度不一致按 0 处理（与旧实现 cosineSimilarity 的降级结果一致） */
export function cosineOfNormalized(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

/** 已就绪且模型匹配的分块才有向量；二进制列优先，未转换的历史分块回退 JSON，保证迁移期间检索不中断 */
export function chunkVector(row: IndexedAiChunkRow, model: string): Float32Array | null {
  if (row.embedding_status !== 'ready' || row.embedding_model !== model) return null;
  return normalizeVector(decodeVector(row.embedding_vec) ?? parseJson(row.embedding, null));
}

export function toIndexedChunk(row: IndexedAiChunkRow, model: string): IndexedChunk {
  const title = row.title || '';
  const content = row.content || '';
  return {
    id: row.id,
    sourceType: row.source_type,
    sourceId: row.source_id,
    title,
    content,
    haystack: `${title}\n${content}`.toLowerCase(),
    vector: chunkVector(row, model),
    contentHash: row.content_hash,
    embeddingStatus: row.embedding_status,
    embeddingModel: row.embedding_model || '',
  };
}

export async function buildProjectIndex(projectId: number, model: string): Promise<ProjectIndex> {
  const rows = await listProjectIndexedChunks(projectId);
  const chunks = rows.map((row) => toIndexedChunk(row, model));
  return { model, builtAt: Date.now(), stale: false, chunks, byId: new Map(chunks.map((chunk, position) => [chunk.id, position])) };
}

/** 就地删除：与末尾元素交换后弹出，保持 byId 下标有效（检索顺序由得分与 id 决定，不依赖数组顺序） */
export function removeIndexedChunk(index: ProjectIndex, chunkId: number): void {
  const position = index.byId.get(chunkId);
  if (position === undefined) return;
  const last = index.chunks.pop() as IndexedChunk;
  if (last.id !== chunkId) {
    index.chunks[position] = last;
    index.byId.set(last.id, position);
  }
  index.byId.delete(chunkId);
}

export function putIndexedChunk(index: ProjectIndex, chunk: IndexedChunk): void {
  const position = index.byId.get(chunk.id);
  if (position === undefined) {
    index.byId.set(chunk.id, index.chunks.length);
    index.chunks.push(chunk);
  } else {
    index.chunks[position] = chunk;
  }
}

/**
 * 增量对账：先只读元数据列找出新增/变化/删除的分块，再按 id 定向取回这些分块的正文与向量。
 * 无变化时只有一次不含向量的元数据查询，取代旧实现「每次失效都读回上百 MB 向量并全量解析」。
 */
export async function syncProjectIndex(projectId: number, index: ProjectIndex, model: string): Promise<void> {
  const metas = await listProjectAiChunkMetas(projectId);
  const alive = new Set<number>();
  const changedIds: number[] = [];
  for (const meta of metas) {
    alive.add(meta.id);
    const position = index.byId.get(meta.id);
    const cached = position === undefined ? undefined : index.chunks[position];
    if (!cached
      || cached.contentHash !== meta.content_hash
      || cached.title !== (meta.title || '')
      || cached.embeddingStatus !== meta.embedding_status
      || cached.embeddingModel !== (meta.embedding_model || '')) {
      changedIds.push(meta.id);
    }
  }
  // 已从库中消失的分块先摘掉；就地删除会改变数组顺序，故先收集再删
  const removedIds: number[] = [];
  for (const chunk of index.chunks) if (!alive.has(chunk.id)) removedIds.push(chunk.id);
  for (const chunkId of removedIds) removeIndexedChunk(index, chunkId);
  for (const chunkId of changedIds) {
    const row = await findIndexedAiChunk(chunkId);
    if (row) putIndexedChunk(index, toIndexedChunk(row, model));
    else removeIndexedChunk(index, chunkId);
  }
  index.builtAt = Date.now();
  index.stale = false;
}

export async function getProjectIndex(projectId: number, model: string): Promise<ProjectIndex> {
  const cached = indexCache.get(projectId);
  if (cached?.model === model) {
    if (!cached.stale) return cached;
    // 索引任务运行期间写路径会持续置脏；节流避免同一批写入期间反复对账
    if (Date.now() - cached.builtAt < INDEX_SYNC_MIN_INTERVAL_MS) return cached;
    await syncProjectIndex(projectId, cached, model);
    return cached;
  }
  const built = await buildProjectIndex(projectId, model);
  indexCache.set(projectId, built);
  if (indexCache.size > MAX_INDEXED_PROJECTS) {
    const oldest = [...indexCache.entries()]
      .filter(([id]) => id !== projectId)
      .sort((a, b) => a[1].builtAt - b[1].builtAt)[0];
    if (oldest) indexCache.delete(oldest[0]);
  }
  return built;
}

/** 查询向量：原始向量按 query 缓存（Embedding 请求较贵），取出后归一化供点积使用。 */
export async function getQueryVector(projectId: number, scope: RagSearchScope, query: string, model: string): Promise<Float32Array | null> {
  const cacheKey = `${model}|${projectId}|${scope.sourceType || ''}|${scope.sourceId ?? ''}|${query.trim()}`;
  const cached = queryEmbeddingCache.get(cacheKey);
  let raw: number[] | null;
  if (cached && cached.expiresAt > Date.now()) raw = cached.vector;
  else {
    raw = await getEmbedding(query);
    queryEmbeddingCache.set(cacheKey, { vector: raw, expiresAt: Date.now() + QUERY_CACHE_TTL_MS });
    if (queryEmbeddingCache.size > 256) queryEmbeddingCache.delete(queryEmbeddingCache.keys().next().value as string);
  }
  return raw ? normalizeVector(raw) : null;
}

export interface EndpointKnowledgeSources {
  cases: Set<number>;
  points: Set<number>;
  requirements: Set<number>;
}

/**
 * 端隔离的允许集合：用例按 case_endpoints，需求点按「点级端 → 文档端」兜底。
 * 未标端的源一并放行——历史数据不能因为缺端就整段检索不到；真正属于其他端的源才排除。
 */
export async function endpointKnowledgeSources(projectId: number, endpointId: number): Promise<EndpointKnowledgeSources> {
  const ids = await listEndpointKnowledgeSourceIds(projectId, endpointId);
  return {
    cases: new Set(ids.cases),
    points: new Set(ids.points),
    requirements: new Set(ids.requirements),
  };
}

export function chunkAllowedForEndpoint(chunk: IndexedChunk, allowed: EndpointKnowledgeSources): boolean {
  if (chunk.sourceType === 'case') return allowed.cases.has(chunk.sourceId);
  // 分析结果与需求点共用 sourceId（= 需求点 id）
  if (chunk.sourceType === 'requirement_point' || chunk.sourceType === 'requirement_point_analysis') {
    return allowed.points.has(chunk.sourceId);
  }
  if (chunk.sourceType === 'requirement') return allowed.requirements.has(chunk.sourceId);
  // memory / api_case 没有端维度：保持原检索语义
  return true;
}

export async function searchRag(projectId: number, query: string, limit = 8, scope: RagSearchScope = {}): Promise<RagHit[]> {
  // 先把待同步的知识源变更落到分块，保证本次检索读到的是最新内容（批量变更时分批让出事件循环）
  await drainDirtySourcesAsync(projectId);
  // 向量服务不可用时，自动退化为仅使用关键词排序。
  if (!(await hasProjectAiChunks(projectId))) {
    await syncProjectKnowledge(projectId);
    scheduleProjectIndex(projectId);
  }
  const model = getEmbeddingModel();
  const resultLimit = Math.min(20, Math.max(1, limit));
  const trimmedQuery = query.trim();
  const cacheKey = `${model}|${projectId}|${scope.sourceType || ''}|${scope.sourceId ?? ''}|${scope.endpointId ?? ''}|${resultLimit}|${trimmedQuery}`;
  const cachedResult = searchResultCache.get(cacheKey);
  if (cachedResult && cachedResult.expiresAt > Date.now()) return cachedResult.hits;

  const index = await getProjectIndex(projectId, model);
  // 默认检索不混入接口用例：接口描述讲的是「怎么测这个接口」，被需求分析当成需求依据引用会污染结论。
  // 需要接口用例时显式限定 scope.sourceType = 'api_case'。
  const unscoped = scope.sourceType === undefined && scope.sourceId === undefined;
  const scoped = unscoped
    ? index.chunks.filter((chunk) => chunk.sourceType !== 'api_case')
    : index.chunks.filter((chunk) =>
        (scope.sourceType === undefined || chunk.sourceType === scope.sourceType) &&
        (scope.sourceId === undefined || chunk.sourceId === scope.sourceId));
  // 端隔离：管理端生成不参考小程序案例/需求点，反之亦然；未标端的源（历史数据）仍可被检索。
  const allowed = scope.endpointId ? await endpointKnowledgeSources(projectId, scope.endpointId) : null;
  const filtered = allowed ? scoped.filter((chunk) => chunkAllowedForEndpoint(chunk, allowed)) : scoped;
  if (!filtered.length) return [];

  const tokens = tokenize(query);
  const queryVector = await getQueryVector(projectId, scope, query, model);
  const hits = filtered
    .map((chunk) => {
      const keyword = Math.min(1, keywordScore(tokens, chunk.haystack) / 10);
      const vector = queryVector && chunk.vector
        ? Math.max(0, cosineOfNormalized(queryVector, chunk.vector))
        : null;
      const score = vector === null ? keyword : keyword ? vector * 0.72 + keyword * 0.28 : vector;
      return { chunk, keyword, vector, score };
    })
    .filter((item) => item.score > 0.05)
    // 增量同步会让索引数组顺序变化，用 chunkId 兜底，保证同分命中顺序稳定（检索结果有缓存）
    .sort((a, b) => b.score - a.score || a.chunk.id - b.chunk.id)
    .slice(0, resultLimit)
    .map(({ chunk, keyword, vector, score }): RagHit => ({
      chunkId: chunk.id,
      sourceType: chunk.sourceType,
      sourceId: chunk.sourceId,
      title: chunk.title,
      content: chunk.content,
      score: Math.round(score * 1000) / 1000,
      vectorScore: vector === null ? null : Math.round(vector * 1000) / 1000,
      keywordScore: Math.round(keyword * 1000) / 1000,
      match: vector === null ? 'keyword' : keyword ? 'hybrid' : 'vector',
    }));

  searchResultCache.set(cacheKey, { projectId, expiresAt: Date.now() + SEARCH_RESULT_TTL_MS, hits });
  if (searchResultCache.size > MAX_CACHED_SEARCHES) searchResultCache.delete(searchResultCache.keys().next().value as string);
  return hits;
}

export async function getRagStatus(projectId: number) {
  const counts = await getAiChunkStatusCounts(projectId);
  const job = await findLatestAiVectorJob(projectId);
  return {
    model: getSetting('ai.embedding_model') ?? getEmbeddingModel(),
    chunks: { total: counts.total || 0, ready: counts.ready || 0, pending: counts.pending || 0, failed: counts.failed || 0 },
    job: job ? { id: job.id, status: job.status, total: job.total, completed: job.completed, error: job.error, updated_at: job.updated_at } : null,
  };
}

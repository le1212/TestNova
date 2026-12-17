/** 知识库检索：core。 */
/** 轻量级混合检索：结合关键词评分和可选的向量相似度。 */
import { invalidateProjectIndex } from './rag-search.js';
import { createHash } from 'node:crypto';
import { asyncDb } from '../db.js';
import { resetEmbeddingEndpointState } from './client.js';
import { deleteAiChunks, listAiChunkFingerprints, upsertAiChunk, type AiSourceDocument, type SourceType } from '../modules/ai/index.js';


export type { SourceType };

export type SourceDocument = AiSourceDocument;

export interface RagHit {
  chunkId: number;
  sourceType: SourceType;
  sourceId: number;
  title: string;
  content: string;
  score: number;
  vectorScore: number | null;
  keywordScore: number;
  match: 'vector' | 'keyword' | 'hybrid';
}

export const CHUNK_SIZE = 1200;
export const CHUNK_OVERLAP = 160;
export const runningProjects = new Set<number>();
// 端点熔断器：Embedding 连续失败时暂停自动索引（指数退避），手动重试/强制重建可立即复位。
export const endpointBreaker = { streak: 0, lastFailureAt: 0 };
export const ENDPOINT_BREAKER_MAX_COOLDOWN_MS = 30 * 60_000;

export function endpointBreakerCooldownMs(): number {
  return Math.min(2 ** endpointBreaker.streak, ENDPOINT_BREAKER_MAX_COOLDOWN_MS / 60_000) * 60_000;
}

export function noteEndpointFailure(): void {
  endpointBreaker.streak += 1;
  endpointBreaker.lastFailureAt = Date.now();
}

export function resetEndpointFailure(): void {
  endpointBreaker.streak = 0;
  endpointBreaker.lastFailureAt = 0;
  // 一并解除 client 层的端点短路窗口，保证「修复配置后重试」能立即发出真实请求
  resetEmbeddingEndpointState();
}

/** 自动排队是否被熔断暂停（手动触发不受限）。 */
export function isEndpointCoolingDown(): boolean {
  return endpointBreaker.streak > 0 && Date.now() - endpointBreaker.lastFailureAt < endpointBreakerCooldownMs();
}
export const queryEmbeddingCache = new Map<string, { vector: number[] | null; expiresAt: number }>();
export const QUERY_CACHE_TTL_MS = 120_000;

export function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function parseJson(value: string | null | undefined, fallback: any): any {
  try {
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
}

export function splitText(text: string): string[] {
  // 分块保留重叠区，避免句子跨越边界时丢失上下文。
  const clean = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!clean) return [];
  const parts = clean.split(/\n{2,}/).map((part) => part.trim()).filter(Boolean);
  const chunks: string[] = [];
  let current = '';
  const push = () => {
    if (current.trim()) chunks.push(current.trim());
    current = '';
  };
  for (const part of parts) {
    if (part.length > CHUNK_SIZE) {
      push();
      for (let start = 0; start < part.length; start += CHUNK_SIZE - CHUNK_OVERLAP) {
        chunks.push(part.slice(start, start + CHUNK_SIZE).trim());
        if (start + CHUNK_SIZE >= part.length) break;
      }
      continue;
    }
    const next = current ? `${current}\n\n${part}` : part;
    if (next.length > CHUNK_SIZE) {
      push();
      current = part;
    } else {
      current = next;
    }
  }
  push();
  return chunks;
}

export function sourceKey(type: SourceType, id: number, index: number): string {
  return `${type}:${id}:${index}`;
}

export async function replaceSource(source: SourceDocument, options: { inTransaction?: boolean; invalidateIndex?: boolean } = {}): Promise<void> {
  const chunks = splitText(source.content);
  const keys = chunks.map((_chunk, index) => sourceKey(source.sourceType, source.sourceId, index));
  const write = async () => {
    for (const [index, content] of chunks.entries()) {
      await upsertAiChunk({
        projectId: source.projectId,
        sourceType: source.sourceType,
        sourceId: source.sourceId,
        sourceKey: keys[index],
        title: source.title,
        content,
        chunkIndex: index,
        contentHash: hash(content),
      });
    }
    // 带 project_id 才能命中 idx_ai_chunks_lookup；否则退化为全表扫描（实测 4796 分块 313ms）
    await deleteAiChunks(
      source.projectId,
      source.sourceType,
      chunks.length ? { sourceId: source.sourceId, keepKeys: keys } : { sourceId: source.sourceId },
    );
  };
  if (options.inTransaction) await write();
  else await asyncDb.tx(write);
  if (options.invalidateIndex !== false) invalidateProjectIndex(source.projectId);
}

export async function removeMissingSources(projectId: number, sourceType: SourceType, ids: number[]): Promise<void> {
  // 保存请求每次都会走到这里：只有真正删除了分块才让索引失效，避免无变更保存也触发全量重建
  const changes = await deleteAiChunks(projectId, sourceType, ids.length ? { keepSourceIds: ids } : {});
  if (changes > 0) invalidateProjectIndex(projectId);
}

export interface ChunkFingerprint {
  hash: string;
  title: string;
}

/**
 * 逐源指纹对比：分块数量、每块内容哈希、标题三者都一致才算未变化，整体跳过写事务。
 * 标题单独比对，因为它不在分块内容的哈希里（标题的改动同样要反映到索引用例/文档名上）。
 */
export function sourceUnchanged(source: SourceDocument, group: Map<string, ChunkFingerprint> | undefined): boolean {
  const chunks = splitText(source.content);
  if (!chunks.length) return !group || group.size === 0;
  if (!group || group.size !== chunks.length) return false;
  for (let index = 0; index < chunks.length; index++) {
    const fingerprint = group.get(sourceKey(source.sourceType, source.sourceId, index));
    if (!fingerprint || fingerprint.hash !== hash(chunks[index]) || fingerprint.title !== source.title) return false;
  }
  return true;
}

/** 某个源已落库的分块指纹；无分块时返回 undefined（等于「需要新建」） */
export async function sourceFingerprints(projectId: number, sourceType: SourceType, sourceId: number): Promise<Map<string, ChunkFingerprint> | undefined> {
  const rows = await listAiChunkFingerprints(projectId, sourceType, sourceId);
  if (!rows.length) return undefined;
  return new Map(rows.map((row) => [row.source_key, { hash: row.content_hash, title: row.title }]));
}

/** 全量重建时每处理这么多源让出一次事件循环 */
export const RESYNC_YIELD_EVERY = 200;

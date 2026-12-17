/** 模型客户端：embedding。 */
import { getAiConfig, type EmbeddingResponse, getErrorMessage } from './client-core.js';
import { getSetting } from '../db.js';

/* ---------- 文本向量（知识库检索用，服务不支持时降级为关键词检索） ---------- */

export const EMBEDDING_MODEL = 'text-embedding-3-small';
/** 向量缓存容量（LRU，命中续期、超容只淘汰最老一条）：纠偏计划一轮就要用上千条，整表 clear 会导致每次全量回源重新计费。 */
export const EMBED_CACHE_LIMIT = 4096;
export const embedCache = new Map<string, number[]>();

export function cacheEmbedding(key: string, vec: number[]): void {
  embedCache.delete(key);
  embedCache.set(key, vec);
  if (embedCache.size > EMBED_CACHE_LIMIT) {
    const oldest = embedCache.keys().next().value;
    if (oldest !== undefined) embedCache.delete(oldest);
  }
}
/** embedding 端点不可用（404/超时等）时的短路窗口：期间直接跳过请求，避免每次检索都先白等一通注定失败的调用 */
let embeddingEndpointDownUntil = 0;
export const EMBEDDING_RETRY_DELAY_MS = 10 * 60_000;
/** 最近一次 embedding 失败的具体原因（含 HTTP 状态与端点地址），供索引任务与诊断展示 */
let embeddingLastError: string | null = null;

export function getEmbeddingModel(): string {
  return getSetting('ai.embedding_model') ?? EMBEDDING_MODEL;
}

/** 向量服务独立配置：主服务商不提供 /embeddings 时可单独指定，留空跟随主服务。 */
export function getEmbeddingConfig(): { base_url: string; api_key: string } {
  const cfg = getAiConfig();
  return {
    base_url: (getSetting('ai.embedding_base_url') || '').trim().replace(/\/+$/, '') || cfg.base_url,
    api_key: (getSetting('ai.embedding_api_key') || '').trim() || cfg.api_key,
  };
}

export function getEmbeddingLastError(): string | null {
  return embeddingLastError;
}

/** 显式重试/修复配置后调用：清掉短路窗口与失败原因，让下一次请求真正发出。 */
export function resetEmbeddingEndpointState(): void {
  embeddingEndpointDownUntil = 0;
  embeddingLastError = null;
}

/**
 * 计算文本向量。服务端不支持 embedding 时返回 null（调用方降级）。
 * 设置项 ai.embedding_model 可覆盖模型名；空字符串表示禁用 embedding。
 * 失败不抛出：原因记入 embeddingLastError（可用 getEmbeddingLastError 读取）。
 */
export async function getEmbedding(text: string): Promise<number[] | null> {
  return (await getEmbeddings([text]))[0] || null;
}

export async function getEmbeddings(texts: string[]): Promise<(number[] | null)[]> {
  const model = getEmbeddingModel();
  const result: (number[] | null)[] = texts.map(() => null);
  if (!model || !texts.length) return result;
  const missing: { index: number; text: string; key: string }[] = [];
  texts.forEach((text, index) => {
    const key = `${model}:${text}`;
    const cached = embedCache.get(key);
    if (cached) {
      cacheEmbedding(key, cached);
      result[index] = cached;
    } else {
      missing.push({ index, text, key });
    }
  });
  if (!missing.length) return result;
  // 批内重复文本只发一次请求，结果按位回填：应用后的重复构建里配对成功点与 AI 点文本高度重复
  const firstOfKey = new Map<string, number>();
  const distinct = missing.filter((item) => {
    if (firstOfKey.has(item.key)) return false;
    firstOfKey.set(item.key, item.index);
    return true;
  });
  const cfg = getEmbeddingConfig();
  if (!cfg.api_key) return result;
  if (Date.now() < embeddingEndpointDownUntil) return result;
  const url = `${cfg.base_url.replace(/\/+$/, '')}/embeddings`;
  const post = (inputs: string[]) => fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.api_key}` },
    body: JSON.stringify({ model, input: inputs }),
  });
  // 服务商偶发过载/限流（503/429）是暂时性的：短暂退避后重试两次，避免整批向量直接降级为标题匹配
  const postWithRetry = async (inputs: string[]): Promise<Response> => {
    let res = await post(inputs);
    for (let attempt = 1; (res.status === 503 || res.status === 429) && attempt <= 2; attempt++) {
      await res.body?.cancel().catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, attempt * 1500));
      res = await post(inputs);
    }
    return res;
  };
  const noteFailure = (reason: string) => {
    embeddingLastError = `${reason}（${url}）`;
    console.error(`[ai] ${embeddingLastError}`);
    embeddingEndpointDownUntil = Date.now() + EMBEDDING_RETRY_DELAY_MS;
  };
  try {
    const inputs = distinct.map((item) => item.text.slice(0, 6000));
    let res = await postWithRetry(inputs);
    if (res.status === 400) {
      // 部分 Embedding 模型输入上限小（如 512 token），超长不自动截断而是整批 400：降长度重试一次
      await res.body?.cancel().catch(() => {});
      const shortened = inputs.map((text) => text.slice(0, 400));
      if (shortened.some((text, index) => text.length < inputs[index].length)) {
        console.warn(`[ai] Embedding 输入被 ${url} 以 400 拒绝，已按 400 字符截断重试（当前模型输入上限较小）`);
        res = await postWithRetry(shortened);
      }
    }
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 200);
      noteFailure(`Embedding 服务返回错误 (${res.status})${detail ? `: ${detail}` : ''}`);
      return result;
    }
    const j: EmbeddingResponse = (await res.json()) as EmbeddingResponse;
    const vectors = Array.isArray(j?.data) ? j.data : [];
    distinct.forEach((item, position) => {
      const vec = vectors[position]?.embedding;
      if (!Array.isArray(vec)) return;
      result[item.index] = vec;
      cacheEmbedding(item.key, vec);
    });
    // 首次出现失败的条目其重复项同样保持未命中；成功的按位回填
    for (const item of missing) {
      if (result[item.index] === null) result[item.index] = result[firstOfKey.get(item.key)!];
    }
    resetEmbeddingEndpointState();
    return result;
  } catch (e: unknown) {
    noteFailure(`无法连接 Embedding 服务: ${getErrorMessage(e)}`);
    return result;
  }
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (!a.length || a.length !== b.length) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

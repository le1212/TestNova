/**
 * 模型客户端：OpenAI 兼容 chat/completions 封装
 * - 流式（SSE）与非流式双通道
 * - 超时控制（AbortController）+ 瞬时错误自动重试（指数退避）
 * - 错误即消息（AiError 携带 HTTP status，路由层统一转换）
 * - jsonCompletion 对不支持 response_format 的服务自动降级重试
 */
import { getSetting } from '../db.js';

import { acquireAiSlot, AiGateError, estimateGateTokens, type AiGateLease, type AiLane } from './gate.js';
import type { ChatMessage, JsonObject, ToolDef, WireMessage } from './types.js';
import { recordAiUsage } from '../modules/ai/public.js';

export interface ProviderChoice {
  message?: ChatMessage;
  delta?: ProviderDelta;
  finish_reason?: string | null;
}

export interface ProviderDelta {
  content?: string;
  tool_calls?: Array<{
    index?: number;
    id?: string;
    function?: { name?: string; arguments?: string };
  }>;
}

export interface AiResponse {
  choices: ProviderChoice[];
  /** 供应商返回的用量（OpenAI 兼容字段）；部分网关会省略，调用侧按缺失处理。 */
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
}

export interface EmbeddingResponse {
  data?: Array<{ embedding?: number[] }>;
}

export interface ChatRequestBody {
  model: string;
  messages: WireMessage[];
  temperature: number;
  stream?: boolean;
  tools?: ToolDef[];
  max_tokens?: number;
  response_format?: JsonObject;
  thinking?: JsonObject;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function parseAiResponse(value: unknown): AiResponse {
  if (!isRecord(value) || !Array.isArray(value.choices)) return { choices: [] };
  return value as unknown as AiResponse;
}

export function contentToText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  return value.map((part) => {
    if (typeof part === 'string') return part;
    if (!isRecord(part)) return '';
    return String(part.text ?? '');
  }).join('');
}

export interface AiConfig {
  base_url: string;
  api_key: string;
  model: string;
  temperature: number;
}

export function getAiConfig(): AiConfig {
  return {
    base_url: getSetting('ai.base_url') || 'https://api.openai.com/v1',
    api_key: getSetting('ai.api_key') || '',
    model: getSetting('ai.model') || 'gpt-4o-mini',
    temperature: Number(getSetting('ai.temperature') || 0.3),
  };
}

/** 机器可路由的失败类别（参考 harness 的 LlmError code）：重试策略与用户文案据此分流 */
export type AiErrorCode = 'timeout' | 'transport' | 'rate_limit' | 'server' | 'auth' | 'truncated' | 'schema' | 'unknown';

export class AiError extends Error {
  status?: number;
  retryable?: boolean;
  code?: AiErrorCode;
  /** 截断/解析失败时模型返回的原始文本：调用方可从中抢救已闭合的结果，而不是整段作废 */
  raw?: string;
  constructor(message: string, opts?: { status?: number; retryable?: boolean; code?: AiErrorCode; raw?: string }) {
    super(message);
    this.status = opts?.status;
    this.retryable = opts?.retryable;
    this.code = opts?.code;
    this.raw = opts?.raw;
  }
}

export interface ChatOptions {
  messages: ChatMessage[];
  tools?: ToolDef[];
  temperature?: number;
  max_tokens?: number;
  response_format?: JsonObject;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** 闸门车道：交互式对话与后台批处理隔离，默认对话走 interactive、JSON 批处理走 batch */
  lane?: AiLane;
  /** 用量账本来源标记（默认按调用形态 chat/stream/json），用于用量面板按来源归类。 */
  usageSource?: string;
/** 兼容 DeepSeek 的推理模型可能把整个输出预算消耗在思考过程上。 */
  disableThinking?: boolean;
}

/** 从供应商响应里提取 usage 字段；缺失时返回 null（由调用侧走估算）。 */
export function usageFromPayload(payload: unknown): { prompt_tokens?: number; completion_tokens?: number } | null {
  if (!isRecord(payload) || !isRecord(payload.usage)) return null;
  const prompt = Number(payload.usage.prompt_tokens);
  const completion = Number(payload.usage.completion_tokens);
  if (!Number.isFinite(prompt) && !Number.isFinite(completion)) return null;
  return {
    ...(Number.isFinite(prompt) ? { prompt_tokens: prompt } : {}),
    ...(Number.isFinite(completion) ? { completion_tokens: completion } : {}),
  };
}

/** 非流式用量记账：有真实 usage 用真实值，否则估算并标记 estimated。 */
export async function logNonStreamUsage(cfg: AiConfig, opts: ChatOptions, messages: WireMessage[], payload: unknown): Promise<void> {
  const usage = usageFromPayload(payload);
  const content = isRecord(payload) && Array.isArray(payload.choices)
    ? contentToText((payload.choices[0] as { message?: { content?: unknown } } | undefined)?.message?.content)
    : '';
  await recordAiUsage({
    source: opts.usageSource || 'chat',
    model: cfg.model,
    kind: 'nonstream',
    promptTokens: usage?.prompt_tokens ?? estimateRequestTokens(messages, opts.max_tokens, opts.tools),
    completionTokens: usage?.completion_tokens ?? estimateGateTokens(content),
    estimated: !usage,
  });
}

export const DEFAULT_TIMEOUT_MS = 600_000;

export function buildUrl(cfg: AiConfig, stream: boolean) {
  const url = `${cfg.base_url.replace(/\/+$/, '')}/chat/completions`;
  return { url, stream };
}

/** 统一解析错误响应体：兼容 OpenAI 风格 {error:{message}} 与网关风格 {code,message,data:{retryAfterSeconds}} */
export async function describeErrorResponse(res: Response): Promise<{ detail: string; retryAfterSeconds?: number }> {
  const text = await res.text().catch(() => '');
  let detail = text;
  let retryAfterSeconds: number | undefined;
  try {
    const j: unknown = JSON.parse(text);
    if (isRecord(j)) {
      const msg =
        isRecord(j.error) && typeof j.error.message === 'string' ? j.error.message : typeof j.message === 'string' ? j.message : '';
      if (isRecord(j.data) && Number.isFinite(Number(j.data.retryAfterSeconds))) {
        retryAfterSeconds = Number(j.data.retryAfterSeconds);
      }
      detail = msg || text;
    }
  } catch {}
  return { detail: detail.slice(0, 500), retryAfterSeconds };
}

/** 限流报错文案：说清原因与建议等待时长，代替原始 JSON 透传 */
export function rateLimitMessage(detail: string, retryAfterSeconds?: number): string {
  const reason = detail || '请求过于频繁';
  const wait = retryAfterSeconds && retryAfterSeconds >= 0 ? Math.max(1, Math.ceil(retryAfterSeconds)) : 15;
  return `AI 服务限流（${reason}），请约 ${wait} 秒后再试；若频繁出现，请错开其他 AI 功能使用`;
}

/** 退避等待：优先遵循服务端限流提示的秒数，单次上限 20s，并加少量抖动打散并发重试 */
export function backoffDelay(retryAfterSeconds: number | undefined, attempt: number): number {
  const base = retryAfterSeconds !== undefined && retryAfterSeconds >= 0 ? retryAfterSeconds * 1000 : 600 * 2 ** (attempt - 1);
  return Math.min(20_000, base) + Math.floor(Math.random() * 400);
}

export function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

/** 可被外部 signal 打断的等待；返回 false 表示等待期间已中止 */
export function sleepCancellable(ms: number, signal?: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve(false);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function requestWithRetry<T>(fn: () => Promise<Response>, parse: (res: Response) => Promise<T>): Promise<T> {
  const maxAttempts = 3;
  let lastErr: unknown = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let res: Response;
    try {
      res = await fn();
    } catch (e: unknown) {
      lastErr = e;
      if (attempt < maxAttempts) {
        await sleep(backoffDelay(undefined, attempt));
        continue;
      }
      throw new AiError(`无法连接 AI 服务: ${getErrorMessage(e)}`, { code: 'transport', retryable: true });
    }
    if (res.ok) return await parse(res);
    const { detail, retryAfterSeconds } = await describeErrorResponse(res);
    const retryable = res.status === 429 || res.status >= 500;
    if (retryable && attempt < maxAttempts) {
      lastErr = new AiError(`AI 服务暂时不可用 (${res.status})`, { status: res.status, retryable: true, code: res.status === 429 ? 'rate_limit' : 'server' });
      await sleep(backoffDelay(retryAfterSeconds, attempt));
      continue;
    }
    const message = res.status === 429 ? rateLimitMessage(detail, retryAfterSeconds) : `AI 服务返回错误 (${res.status}): ${detail}`;
    throw new AiError(message, { status: res.status, retryable, code: res.status === 429 ? 'rate_limit' : res.status >= 500 ? 'server' : 'unknown' });
  }
  throw lastErr || new AiError('AI 服务调用失败');
}

export function timeoutSignal(signal?: AbortSignal, timeoutMs: number = DEFAULT_TIMEOUT_MS): { signal: AbortSignal; cancel: () => void } {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onOuterAbort = () => ctrl.abort();
  signal?.addEventListener('abort', onOuterAbort, { once: true });
  return {
    signal: ctrl.signal,
    cancel: () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onOuterAbort);
    },
  };
}

export function assertConfigured(cfg: AiConfig) {
  if (!cfg.api_key) throw new AiError('尚未配置 AI 服务的 API Key，请先在「设置 → AI 配置」中完成配置', { code: 'auth' });
}

/** 视觉模型不支持图片输入时的补充提示（仅在请求确实带图且 provider 返回 400 时追加）。 */
export const VISION_HINT = '；若当前模型不支持图片输入，请在「设置 → AI 配置」关闭图片理解或改用视觉模型';

export function withVisionHint(error: unknown, hasImages: boolean): unknown {
  if (hasImages && error instanceof AiError && error.status === 400 && !error.message.includes('图片')) {
    error.message = `${error.message}${VISION_HINT}`;
  }
  return error;
}

/** 请求 token 估算：图片按固定成本，避免 base64 体积把 TPM 闸门估算放大到失真。 */
export function estimateRequestTokens(messages: WireMessage[], maxTokens?: number, tools?: ToolDef[]): number {
  let total = 0;
  for (const message of messages) {
    if (typeof message.content === 'string') {
      total += estimateGateTokens(message.content);
    } else if (Array.isArray(message.content)) {
      for (const part of message.content) {
        if (part.type === 'text') total += estimateGateTokens(part.text);
        else total += 1_000;
      }
    }
    if (message.tool_calls?.length) total += estimateGateTokens(JSON.stringify(message.tool_calls));
  }
  if (tools?.length) total += estimateGateTokens(JSON.stringify(tools));
  return total + Math.max(0, maxTokens ?? 0);
}

/** 闸门排队失败转成统一的 AiError：取消/超时都不能伪装成网络错误让调用方重试。 */
export function gateErrorToAiError(error: unknown): AiError {
  if (error instanceof AiGateError) {
    return new AiError(error.message, { code: 'timeout', retryable: false });
  }
  return error instanceof AiError ? error : new AiError(getErrorMessage(error), { code: 'unknown' });
}

export async function acquireGate(opts: { lane: AiLane; messages: WireMessage[]; maxTokens?: number; tools?: ToolDef[]; signal?: AbortSignal }): Promise<AiGateLease> {
  try {
    return await acquireAiSlot({
      lane: opts.lane,
      estimatedTokens: estimateRequestTokens(opts.messages, opts.maxTokens, opts.tools),
      signal: opts.signal,
    });
  } catch (error) {
    throw gateErrorToAiError(error);
  }
}

/** 非流式调用，返回 assistant 消息 */

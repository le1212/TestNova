/** 模型客户端：stream。 */
import { AiError, type AiConfig, type ChatOptions, getAiConfig, assertConfigured, buildUrl, type ChatRequestBody, acquireGate, gateErrorToAiError, timeoutSignal, getErrorMessage, describeErrorResponse, rateLimitMessage, VISION_HINT, parseAiResponse, sleepCancellable, backoffDelay, isRecord, type ProviderChoice, estimateRequestTokens, contentToText } from './client-core.js';

import { estimateGateTokens, type AiGateLease } from './gate.js';
import { normalizeMessagesForAPI } from './images.js';
import type { ChatMessage, WireMessage } from './types.js';
import { recordAiUsage } from '../modules/ai/public.js';

export interface StreamDelta {
  content?: string;
  toolCalls?: { index: number; id?: string; name?: string; args?: string }[];
}

export interface StreamHandlers {
  onDelta?: (_d: StreamDelta) => void;
  onDone?: (msg: ChatMessage) => void;
  onError?: (e: AiError) => void;
}

export interface StreamResult {
  message: ChatMessage | null;
  aborted: boolean;
  /** 失败原因（message 为 null 时携带，文案已具体化） */
  error?: AiError;
  /** 尚未产生任何输出的瞬时失败（连接失败/429/5xx/流刚开就断），可安全整体重试 */
  retryable?: boolean;
  /** 429 时服务端建议的等待秒数（retryAfterSeconds / retry-after） */
  retryAfterSeconds?: number;
}

/** 部分供应商强制深度思考（400 REASONING_REQUIRED，如 glm-5.3）。按「服务+模型」记住一段时间，避免每轮重复报错；到期自动重探，切换供应商/模型后立即生效。 */
export const THINKING_LATCH_TTL_MS = 10 * 60_000;
export const thinkingDisableUnsupportedUntil = new Map<string, number>();

export function thinkingLatchKey(cfg: AiConfig): string {
  return `${cfg.base_url}|${cfg.model}`;
}

export function thinkingDisableBlocked(cfg: AiConfig): boolean {
  const until = thinkingDisableUnsupportedUntil.get(thinkingLatchKey(cfg));
  return until !== undefined && until > Date.now();
}

/** 400 报错是否属于「供应商强制思考」（拒绝关闭思考）；只有这类报错才写闩锁，避免掩盖真实配置错误 */
export function isMandatedThinkingError(detail: string): boolean {
  return /reasoning|think|思考/i.test(detail);
}

/** 流式调用：SSE 解析（兼容标准 OpenAI 流与整体 JSON 的兼容服务）。
 *  未产生任何输出的瞬时失败自动重试一次；流在正文已可用时中断则抢救已有内容。 */
export async function chatCompleteStreamInternal(opts: ChatOptions, handlers?: StreamHandlers): Promise<StreamResult> {
  const cfg = getAiConfig();
  assertConfigured(cfg);
  const { url } = buildUrl(cfg, true);
  const normalized = await normalizeMessagesForAPI(opts.messages);

  // retryWithoutThinking 防止「400 → 不带 thinking 重试」在非思考类 400（如模型不支持图片）时无限递归
  const attempt = async (retryWithoutThinking = false): Promise<StreamResult> => {
    const body: ChatRequestBody = {
      model: cfg.model,
      messages: normalized.messages,
      temperature: opts.temperature ?? cfg.temperature,
      stream: true,
    };
    if (opts.tools?.length) body.tools = opts.tools;
    if (opts.max_tokens) body.max_tokens = opts.max_tokens;
    if (opts.response_format) body.response_format = opts.response_format;
    if (opts.disableThinking && !retryWithoutThinking && !thinkingDisableBlocked(cfg)) body.thinking = { type: 'disabled' };
    // 先排队再起超时计时；闸门排队失败是终态，不进入“瞬时失败自动重试”，避免无限等待
    let lease: AiGateLease;
    try {
      lease = await acquireGate({
        lane: opts.lane ?? 'interactive',
        messages: normalized.messages,
        maxTokens: opts.max_tokens,
        tools: opts.tools,
        signal: opts.signal,
      });
    } catch (error) {
      if (opts.signal?.aborted) return { message: null, aborted: true };
      return {
        message: null,
        aborted: false,
        error: gateErrorToAiError(error),
        retryable: false,
      };
    }
    const t = timeoutSignal(opts.signal, opts.timeoutMs);
    try {
      let res: Response;
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.api_key}` },
          body: JSON.stringify(body),
          signal: t.signal,
        });
      } catch (e: unknown) {
        if (t.signal.aborted) return { message: null, aborted: true };
        return {
          message: null,
          aborted: false,
          error: new AiError(`无法连接 AI 服务: ${getErrorMessage(e)}`, { code: 'transport', retryable: true }),
          retryable: true,
        };
      }
      if (!res.ok) {
        const { detail, retryAfterSeconds } = await describeErrorResponse(res);
        if (body.thinking && res.status === 400) {
          // 明确的强制思考报错才写闩锁；其余 400 仅本次按默认模式重试，不掩盖真实配置错误
          if (isMandatedThinkingError(detail)) {
            thinkingDisableUnsupportedUntil.set(thinkingLatchKey(cfg), Date.now() + THINKING_LATCH_TTL_MS);
          }
          return attempt(true);
        }
        const retryable = res.status === 429 || res.status >= 500;
        let message = res.status === 429 ? rateLimitMessage(detail, retryAfterSeconds) : `AI 服务返回错误 (${res.status}): ${detail}`;
        if (normalized.hasImages && res.status === 400 && !message.includes('图片')) message += VISION_HINT;
        return {
          message: null,
          aborted: false,
          error: new AiError(message, { status: res.status, retryable, code: res.status === 429 ? 'rate_limit' : res.status >= 500 ? 'server' : 'unknown' }),
          retryable,
          retryAfterSeconds,
        };
      }
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('text/event-stream') && !contentType.includes('application/x-ndjson')) {
        // 兼容服务：非 SSE 响应（一次返回完整 JSON）
        const j = parseAiResponse(await res.json());
        const msg = j.choices[0]?.message;
        if (msg) {
          handlers?.onDelta?.({ content: msg.content || '', toolCalls: (msg.tool_calls || []).map((c, i) => ({ index: i, id: c.id, name: c.function?.name, args: c.function?.arguments })) });
          handlers?.onDone?.(msg);
        }
        return { message: msg ?? null, aborted: false };
      }
      return await parseSseStream(res, handlers, t.signal);
    } finally {
      t.cancel();
      lease.release();
    }
  };

  // 429/瞬时失败自动重试：等待遵循服务端限流提示（如 retryAfterSeconds:15），而不是固定短间隔撞限流窗口
  const maxStreamAttempts = 3;
  let result = await attempt();
  for (let retry = 1; retry < maxStreamAttempts && result.retryable && !result.aborted; retry++) {
    const completed = await sleepCancellable(backoffDelay(result.retryAfterSeconds, retry), opts.signal);
    if (!completed) {
      result = { message: null, aborted: true };
      break;
    }
    result = await attempt();
  }
  if (result.error?.status === 429 && !result.aborted) {
    result.error.message = `${result.error.message}（已自动重试仍被限流）`;
  }
  return result;
}

/** SSE 流解析（导出仅为便于测试）：断流时抢救完整正文，主动中止返回 aborted。
 *  空闲看门狗：连接建立后任意 90 秒（可调）没有收到任何字节即判定管道死亡，主动取消读取，
 *  避免 provider 停流/链路黑洞时 reader.read() 永久挂起拖死整个 agent 回合。 */
export const STREAM_IDLE_TIMEOUT_MS = 90_000;

export function clampIdleTimeout(ms: number | undefined): number {
  if (!Number.isFinite(ms) || (ms as number) <= 0) return STREAM_IDLE_TIMEOUT_MS;
  return Math.min(600_000, Math.max(50, ms as number));
}

export async function parseSseStream(
  res: Response,
  handlers?: StreamHandlers,
  signal?: AbortSignal,
  opts?: { idleTimeoutMs?: number }
): Promise<StreamResult> {
  const reader = res.body?.getReader();
  if (!reader) {
    return { message: null, aborted: false, error: new AiError('AI 服务未返回流式响应', { code: 'transport' }), retryable: true };
  }
  const idleTimeoutMs = clampIdleTimeout(opts?.idleTimeoutMs);
  const decoder = new TextDecoder();
  let buffer = '';
  const toolCalls: Record<number, { id?: string; name?: string; args: string }> = {};
  let content = '';
  let finishReason: string | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let idleTimedOut = false;

  const disarmIdleWatchdog = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = null;
  };
  // 每次读到字节（含心跳注释行）即重置；首次读取同时覆盖首字节超时（TTFB）
  const armIdleWatchdog = () => {
    disarmIdleWatchdog();
    idleTimer = setTimeout(() => {
      idleTimedOut = true;
      reader.cancel().catch(() => {});
    }, idleTimeoutMs);
  };

  const finalize = (): ChatMessage => {
    const calls = Object.entries(toolCalls)
      .sort(([a], [b]) => Number(a) - Number(b))
      .map(([index, c]) => ({
        id: c.id || `call_${index}`,
        type: 'function' as const,
        function: { name: c.name || '', arguments: c.args || '' },
      }));
    return {
      role: 'assistant',
      content: content || null,
      tool_calls: calls.length ? calls : undefined,
      finish_reason: finishReason,
    };
  };

  /** 空闲超时与断流同语义：正文完整即抢救；否则给出类型化超时错误（无输出时可整体重试） */
  const idleTimeoutResult = (): StreamResult => {
    const partial = finalize();
    if (partial.content && !partial.tool_calls?.length) {
      handlers?.onDone?.(partial);
      return { message: partial, aborted: false };
    }
    const noOutput = !content && !Object.keys(toolCalls).length;
    return {
      message: null,
      aborted: false,
      error: new AiError(`AI 服务流式响应空闲超时（${Math.round(idleTimeoutMs / 1000)} 秒无任何数据），已中断本次请求`, { code: 'timeout', retryable: noOutput }),
      retryable: noOutput,
    };
  };

  try {
    armIdleWatchdog();
    while (true) {
      const { done, value } = await reader.read();
      if (idleTimedOut) return idleTimeoutResult();
      if (done) break;
      armIdleWatchdog();
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const data = trimmed.slice(5).trim();
        if (data === '[DONE]') continue;
        let chunk: unknown;
        try {
          chunk = JSON.parse(data);
        } catch {
          continue;
        }
        if (!isRecord(chunk) || !Array.isArray(chunk.choices)) continue;
        const choice = chunk.choices[0] as ProviderChoice | undefined;
        if (!choice) continue;
        finishReason = choice.finish_reason ?? finishReason;
        const delta = choice.delta || {};
        if (delta.content) {
          content += delta.content;
          handlers?.onDelta?.({ content: delta.content });
        }
        if (Array.isArray(delta.tool_calls)) {
          for (const tc of delta.tool_calls) {
            const idx = tc.index ?? 0;
            const cur = (toolCalls[idx] = toolCalls[idx] || { args: '' });
            if (tc.id) cur.id = tc.id;
            if (tc.function?.name) cur.name = tc.function.name;
            if (tc.function?.arguments) {
              cur.args += tc.function.arguments;
              handlers?.onDelta?.({ toolCalls: [{ index: idx, args: tc.function.arguments }] });
            }
          }
        }
      }
    }
  } catch (e: unknown) {
    // 主动中止不算错误
    if (signal?.aborted) return { message: null, aborted: true };
    // 空闲看门狗触发（read 被 cancel 拒绝或完成的另一条路径）
    if (idleTimedOut) return idleTimeoutResult();
    // 正文已完整输出、只是连接在收尾时被掐断：抢救已有内容，避免整轮作废
    const partial = finalize();
    if (partial.content && !partial.tool_calls?.length) {
      handlers?.onDone?.(partial);
      return { message: partial, aborted: false };
    }
    return {
      message: null,
      aborted: false,
      error: new AiError(`流式响应中断: ${getErrorMessage(e)}`, { code: 'transport', retryable: true }),
      retryable: !content && !Object.keys(toolCalls).length,
    };
  } finally {
    disarmIdleWatchdog();
  }
  const msg = finalize();
  handlers?.onDone?.(msg);
  return { message: msg, aborted: false };
}

/** 流式调用入口：内部实现之上统一记一笔用量（流式响应通常不带 usage，按估算记账并标记）。 */
export async function chatCompleteStream(opts: ChatOptions, handlers?: StreamHandlers): Promise<StreamResult> {
  const result = await chatCompleteStreamInternal(opts, handlers);
  if (result.message) {
    await recordAiUsage({
      source: opts.usageSource || 'stream',
      model: getAiConfig().model,
      kind: 'stream',
      promptTokens: estimateRequestTokens(opts.messages as WireMessage[], opts.max_tokens, opts.tools),
      completionTokens: estimateGateTokens(contentToText(result.message.content)),
      estimated: true,
    });
  }
  return result;
}

/** 模型客户端：chat。 */
import { thinkingDisableBlocked, isMandatedThinkingError, thinkingDisableUnsupportedUntil, thinkingLatchKey, THINKING_LATCH_TTL_MS } from './client-stream.js';
import { type AiResponse, type ChatOptions, getAiConfig, assertConfigured, buildUrl, type ChatRequestBody, acquireGate, timeoutSignal, logNonStreamUsage, parseAiResponse, requestWithRetry, AiError, withVisionHint } from './client-core.js';
import { normalizeMessagesForAPI } from './images.js';

export async function chatComplete(opts: ChatOptions): Promise<AiResponse> {
  const cfg = getAiConfig();
  assertConfigured(cfg);
  const { url } = buildUrl(cfg, false);
  const normalized = await normalizeMessagesForAPI(opts.messages);
  const body: ChatRequestBody = {
    model: cfg.model,
    messages: normalized.messages,
    temperature: opts.temperature ?? cfg.temperature,
  };
  if (opts.tools?.length) body.tools = opts.tools;
  if (opts.max_tokens) body.max_tokens = opts.max_tokens;
  if (opts.response_format) body.response_format = opts.response_format;
  if (opts.disableThinking && !thinkingDisableBlocked(cfg)) body.thinking = { type: 'disabled' };
  // 先排队再起超时计时：排队等待不应吃掉模型请求本身的超时预算
  const lease = await acquireGate({
    lane: opts.lane ?? 'batch',
    messages: normalized.messages,
    maxTokens: opts.max_tokens,
    tools: opts.tools,
    signal: opts.signal,
  });
  const t = timeoutSignal(opts.signal, opts.timeoutMs);
  const send = () =>
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.api_key}` },
      body: JSON.stringify(body),
      signal: t.signal,
    });
  const parse = async (res: Response) => {
    const payload: unknown = await res.json();
    await logNonStreamUsage(cfg, opts, normalized.messages, payload);
    return parseAiResponse(payload);
  };
  try {
    try {
      return await requestWithRetry(send, parse);
    } catch (e) {
      // 供应商强制思考（拒绝 thinking:disabled）：写闩锁并立即去掉该参数重试，与流式路径同语义
      if (body.thinking && e instanceof AiError && e.status === 400 && isMandatedThinkingError(e.message)) {
        thinkingDisableUnsupportedUntil.set(thinkingLatchKey(cfg), Date.now() + THINKING_LATCH_TTL_MS);
        delete body.thinking;
        return await requestWithRetry(send, parse);
      }
      throw withVisionHint(e, normalized.hasImages);
    }
  } finally {
    t.cancel();
    lease.release();
  }
}

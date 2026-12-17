/** 模型客户端：json。 */
import { chatComplete } from './client-chat.js';
import { isRecord, type AiResponse, getAiConfig, AiError, contentToText } from './client-core.js';
import type { ChatMessage, JsonObject, JsonValue, WireContentPart } from './types.js';

/** 修复模型输出中常见的 JSON 缺陷：尾逗号、未加引号的键、单引号字符串 */
export function repairJsonText(s: string): string {
  return s
    .replace(/,\s*([}\]])/g, '$1')
    .replace(/([{,]\s*)([A-Za-z_$][\w$]*)\s*:/g, '$1"$2":')
    .replace(/:\s*'([^'\r\n]*)'\s*([,}])/g, ':"$1"$2');
}

/** 尝试解析文本为 JSON（直接解析 + 常见缺陷修复） */
export function isJsonValue(value: unknown): value is JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return true;
  if (Array.isArray(value)) return value.every(isJsonValue);
  return isRecord(value) && Object.values(value).every(isJsonValue);
}

export function tryParseJson(s: string): JsonValue | undefined {
  for (const c of [s, repairJsonText(s)]) {
    try {
      const value: unknown = JSON.parse(c);
      if (isJsonValue(value)) return value;
    } catch {}
  }
  return undefined;
}

/**
 * 从模型文本中稳健提取 JSON 对象/数组。
 * 容忍：markdown 代码块、前后说明文字、尾随逗号、截断后残留的半截文字等。
 * preferKeys：给出时期望命中顶层键的候选对象优先于"最长对象"（截断输出只能抢救出内层对象时，
 * 内层对象普遍比结果对象短，但前后杂讯对象可能更长，盲选最长会捡错）。
 * 返回 undefined 表示未能提取到合法 JSON。
 */
export function extractJsonFromText(text: string, preferKeys?: string[]): JsonValue | undefined {
  if (!text) return undefined;
  const direct = tryParseJson(text);
  if (direct !== undefined) return direct;
  // 1. 提取 markdown 代码块内容（```json ... ``` / ``` ... ```）
  for (const fence of text.matchAll(/```(?:json|JSON)?\s*([\s\S]*?)```/g)) {
    const r = tryParseJson(fence[1]);
    if (r !== undefined) return r;
  }
  // 2. 括号平衡扫描（单趟 O(n)，跳过字符串字面量）：收集所有可解析的 JSON 片段，优先返回最长的完整对象
  const stack: number[] = [];
  const found: { value: JsonValue; len: number }[] = [];
  let inStr = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') stack.push(i);
    else if (ch === '}') {
      const open = stack.pop();
      if (open === undefined) continue;
      const sub = text.slice(open, i + 1);
      const r = tryParseJson(sub);
      if (r !== undefined) found.push({ value: r, len: sub.length });
    }
  }
  if (found.length) {
    if (preferKeys?.length) {
      const matching = found.filter((f) => {
        const value = f.value;
        if (!isRecord(value)) return false;
        return preferKeys.some((key) => key in value);
      });
      const preferred = matching.sort((a, b) => b.len - a.len)[0];
      if (preferred) return preferred.value;
    }
    found.sort((a, b) => b.len - a.len);
    return found[0].value;
  }
  return undefined;
}

/**
 * 结构上是否像被截断：整体无法解析，且括号/字符串尚未闭合。
 * 部分中转服务在撞到 max_tokens 时不回 finish_reason=length，只看 finish_reason 会把截断误判成“非法 JSON”，
 * 既错过拆批/降预算重试，也错过从已闭合条目里抢救结果。
 */
export function looksTruncatedJson(text: string): boolean {
  const source = String(text || '').trim();
  if (!source || tryParseJson(source) !== undefined) return false;
  // 纯说明文字里可能恰好有未配对的引号，不能据此判成 JSON 截断。
  if (!source.includes('{') && !source.includes('[')) return false;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (const ch of source) {
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{' || ch === '[') depth += 1;
    else if ((ch === '}' || ch === ']') && depth > 0) depth -= 1;
  }
  return depth > 0 || inString || escaped;
}

/**
 * 从截断的 JSON 文本里抢救指定键的数组：只收集已完整闭合的对象元素，未闭合的尾部直接丢弃。
 * 用于模型输出撞到 max_tokens 时保住已产出的条目——截断文本整体无法解析，但已闭合元素仍是有效 JSON。
 */
export function salvageJsonArray(text: string, key: string): JsonValue[] {
  if (!text) return [];
  const keyIndex = text.indexOf(`"${key}"`);
  if (keyIndex < 0) return [];
  const arrayStart = text.indexOf('[', keyIndex);
  if (arrayStart < 0) return [];
  const values: JsonValue[] = [];
  let depth = 0;
  let inString = false;
  let escaped = false;
  let elementStart = -1;
  for (let i = arrayStart + 1; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) elementStart = i;
      depth += 1;
      continue;
    }
    if (ch === '}') {
      if (depth === 0) continue;
      depth -= 1;
      if (depth === 0 && elementStart >= 0) {
        const parsed = tryParseJson(text.slice(elementStart, i + 1));
        if (parsed !== undefined) values.push(parsed);
        elementStart = -1;
      }
      continue;
    }
    if (ch === ']' && depth === 0) break;
  }
  return values;
}

/** 按候选键依次抢救：模型偶发把数组放在 testPoints/test_points 等别名键下，不能只认单一键。 */
export function salvageJsonArrayByKeys(text: string, keys: readonly string[]): JsonValue[] {
  for (const key of keys) {
    const values = salvageJsonArray(text, key);
    if (values.length) return values;
  }
  return [];
}

/** 调用模型并请求 JSON 输出（优先 response_format，服务不支持则降级为普通输出） */
export async function requestJsonCompletion(
  messages: ChatMessage[],
  maxTokens?: number,
  callOpts?: { signal?: AbortSignal; timeoutMs?: number; keepThinking?: boolean; temperature?: number }
): Promise<AiResponse> {
  // DeepSeek 系模型支持关闭思考：中转站的 base_url 不含 deepseek，需连模型名一起判断（思考会耗尽 max_tokens 导致 JSON 截断）
  const cfg = getAiConfig();
  const isDeepSeek = /deepseek/i.test(`${cfg.base_url} ${cfg.model}`);
  const disableThinking = isDeepSeek && !callOpts?.keepThinking;
  try {
    return await chatComplete({
      messages,
      response_format: { type: 'json_object' },
      max_tokens: maxTokens,
      disableThinking,
      temperature: callOpts?.temperature,
      signal: callOpts?.signal,
      timeoutMs: callOpts?.timeoutMs,
      usageSource: 'json',
    });
  } catch (e: unknown) {
    // 部分服务（如 DeepSeek、Qwen、GLM 等）不支持或不接受 response_format 参数
    if (e instanceof AiError && (e.status === 400 || e.status === 404 || e.status === 422)) {
      return await chatComplete({ messages, max_tokens: maxTokens, disableThinking, temperature: callOpts?.temperature, signal: callOpts?.signal, timeoutMs: callOpts?.timeoutMs, usageSource: 'json' });
    }
    throw e;
  }
}

export interface JsonCompletionOptions {
  system?: string;
  max_tokens?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
  keepThinking?: boolean;
  temperature?: number;
  /** 期望的顶层键（任一命中即形状正确）：解析出对象但键全缺（典型是截断后只抢救出内层对象）时，
   *  带着期望键定向重试，而不是把残缺对象丢回调用方报"没有 XX 数组" */
  expectedKeys?: string[];
  /** 截断时是否允许"压缩字段/减少条数"的降级重试。结构化提取/生成必须关闭：
   *  调用方会拆小批次重跑，压缩重试会让详细度在无声中被压没。默认允许。 */
  allowCompressRetry?: boolean;
}

/** JSON 输出调用：优先 response_format，失败（不支持）时降级为普通输出；解析失败或期望键缺失时强化提示重试，
 *  截断（finish_reason=length）时跳过无谓的同预算重试、放宽上限并要求压缩输出再试（调低上限只会截得更狠）。
 *  keepThinking：保留思考过程（需自备足够 max_tokens 余量，思考 tokens 计入输出预算）；temperature 不传则跟随全局设置。 */
export async function jsonCompletion(prompt: string, opts?: JsonCompletionOptions): Promise<JsonObject> {
  const baseSystem = opts?.system ?? '你是专业的测试工程师助手，只输出合法的 JSON，不要输出任何其他内容。';
  const expectedKeys = opts?.expectedKeys ?? [];
  const callOpts = { signal: opts?.signal, timeoutMs: opts?.timeoutMs, keepThinking: opts?.keepThinking, temperature: opts?.temperature };
  const keyHint = expectedKeys.length ? `\n输出 JSON 对象的顶层必须包含键 ${expectedKeys.map((k) => `"${k}"`).join(' 或 ')}。` : '';
  const shapeOk = (value: JsonValue | undefined): value is JsonObject =>
    isRecord(value) && (!expectedKeys.length || expectedKeys.some((key) => key in value));
  const ask = async (system: string, user: string, maxTokens?: number, callOverride?: Partial<typeof callOpts>) => {
    const res = await requestJsonCompletion(
      [{ role: 'system', content: system }, { role: 'user', content: user }],
      maxTokens,
      { ...callOpts, ...callOverride }
    );
    const content = contentToText(res.choices?.[0]?.message?.content);
    return { content, finishReason: res.choices?.[0]?.finish_reason ?? '', parsed: extractJsonFromText(content, expectedKeys) };
  };

  const isTruncated = (body: string, reason: string): boolean => reason === 'length' || looksTruncatedJson(body);

  let { content, finishReason, parsed } = await ask(baseSystem, prompt, opts?.max_tokens);
  if (shapeOk(parsed)) return parsed;

  // 截断时"只输出 JSON"的强化提示救不了长度问题：同预算重发必然再截断，直接走放宽上限的压缩重试。
  // 结构未闭合同样按截断处理（部分网关不回 finish_reason=length，不能只信 finish_reason）。
  if (!isTruncated(content, finishReason)) {
    ({ content, finishReason, parsed } = await ask(
      `${baseSystem}\n直接输出一个合法的 JSON 对象：不要使用 markdown 代码块，不要输出任何解释、前言或后记，不要出现感叹号语气词。${keyHint}`.trim(),
      `${prompt}\n\n请直接输出 JSON 对象本身（{...}），不要附带任何其他文字。`,
      opts?.max_tokens
    ));
    if (shapeOk(parsed)) return parsed;
  }

  if (isTruncated(content, finishReason) && opts?.max_tokens && opts?.allowCompressRetry !== false) {
    const retryTokens = Math.min(16_000, opts.max_tokens * 2);
    ({ content, finishReason, parsed } = await ask(
      `${baseSystem}\n上一次输出因超长被截断。请在 ${retryTokens} tokens 内输出完整且合法的 JSON：压缩字段内容，条目过多时减少条目数量，宁短勿缺，绝不要输出未闭合的 JSON。${keyHint}`.trim(),
      `${prompt}\n\n请只输出 JSON 对象本身，务必完整闭合，控制在 ${retryTokens} tokens 以内。`,
      retryTokens,
      // 恢复轮关闭思考：思考 tokens 计入输出预算，正是截断的主因之一，此刻优先保 JSON 完整
      { keepThinking: false }
    ));
    if (shapeOk(parsed)) return parsed;
  }

  const raw = content || '';
  console.error(`[ai] JSON 解析失败（${opts?.max_tokens ? `max_tokens=${opts.max_tokens}` : '未限长'}${expectedKeys.length ? `，期望键 ${expectedKeys.join('/')}` : ''}，finish_reason=${finishReason || 'unknown'}）原始返回：\n${raw.slice(0, 2000)}`);
  if (isTruncated(raw, finishReason)) {
    // 携带原始输出：调用方可从截断文本里抢救已闭合的数组元素，而不是整段结果作废
    throw new AiError(`AI 输出被截断（max_tokens=${opts?.max_tokens ?? '未设置'}），请拆小批次重试`, { raw, code: 'truncated' });
  }
  // 合法 JSON 但顶层键不对：必须明确指出结构问题，不能笼统报“不是合法 JSON”，否则排查会被误导。
  if (isRecord(parsed)) {
    const actualKeys = Object.keys(parsed).slice(0, 10);
    throw new AiError(
      `AI 返回的 JSON 结构不符合约定（需要顶层键 ${expectedKeys.map((key) => `"${key}"`).join(' 或 ') || '任意对象'}，实际为 ${actualKeys.length ? actualKeys.map((key) => `"${key}"`).join('/') : '空对象'}），请重试`,
      { raw, code: 'schema' }
    );
  }
  throw new AiError(`AI 返回内容不是合法 JSON，请重试或降低输入复杂度（原始返回前 200 字：${raw.trim().slice(0, 200)}）`, { raw });
}

/** 带图 JSON 输出调用：图片以 data URL 内联（画板图等服务端本地资源，不经 ai_attachments 水合）。
 *  与 jsonCompletion 的差异只在消息形态；仅当调用方已确认 visionEnabled 且图片非空时使用，
 *  模型不支持视觉时由 400 + VISION_HINT 给出明确提示，不做纯文本静默降级。 */
export async function jsonCompletionVision(
  prompt: string,
  opts?: { system?: string; imageDataUrls?: string[]; max_tokens?: number; signal?: AbortSignal; timeoutMs?: number }
): Promise<JsonObject> {
  const parts: WireContentPart[] = [{ type: 'text', text: prompt }];
  for (const url of opts?.imageDataUrls || []) {
    if (/^data:image\/(png|jpe?g|webp);base64,/.test(url)) parts.push({ type: 'image_url', image_url: { url } });
  }
  if (parts.length < 2) throw new AiError('没有可用的图片输入（画板图缺失或读取失败）', { code: 'unknown' });
  // content 直接用 wire 分片数组：normalizeMessagesForAPI 对无 images 引用的消息原样透传
  const messages = [
    { role: 'system', content: opts?.system ?? '你是专业的测试工程师助手，只输出合法的 JSON，不要输出任何其他内容。' },
    { role: 'user', content: parts },
  ] as unknown as ChatMessage[];
  const res = await requestJsonCompletion(messages, opts?.max_tokens, { signal: opts?.signal, timeoutMs: opts?.timeoutMs });
  const content = contentToText(res.choices?.[0]?.message?.content);
  const parsed = extractJsonFromText(content);
  if (isRecord(parsed)) return parsed as JsonObject;
  const finishReason = res.choices?.[0]?.finish_reason ?? '';
  if (finishReason === 'length' || looksTruncatedJson(content)) {
    throw new AiError(`AI 输出被截断（max_tokens=${opts?.max_tokens ?? '未设置'}），请拆小批次重试`, { raw: content, code: 'truncated' });
  }
  throw new AiError(`AI 返回内容不是合法 JSON（原始返回前 200 字：${content.trim().slice(0, 200)}）`, { raw: content });
}

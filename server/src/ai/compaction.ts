/**
 * 对话上下文压缩：把较早的消息压缩成一段摘要，保留最近若干条原文。
 *
 * 与「按条数截断」的区别：
 * - 触发依据是 token 估算，而不是固定 40 条；
 * - 摘要保留用户目标、已确认事实、已完成动作与待办，长任务不会在中途「失忆」；
 * - 压缩只在跨越阈值时做一次，之后历史前缀保持不变，避免打碎供应商前缀缓存；
 * - 摘要调用失败有熔断：连续 3 次失败后 10 分钟内退回原有的条数窗口，不阻塞对话。
 */
import { createHash } from 'node:crypto';
import { asyncDb } from '../db.js';
import type { AsyncQueryable } from '../db/async.js';


import type { ChatMessage } from './types.js';
import { findSettingValue, findAiWorkTaskContextState, updateAiWorkTaskContextState } from '../modules/ai/index.js';

const DEFAULT_CONTEXT_WINDOW = 128_000;
const DEFAULT_OUTPUT_RESERVE = 8_192;
const DEFAULT_THRESHOLD_RATIO = 0.72;
const DEFAULT_KEEP_RECENT = 12;
const DEFAULT_MIN_HISTORY = 8;
const SUMMARY_MAX_TOKENS = 1_200;
const SUMMARY_TIMEOUT_MS = 90_000;
const SUMMARY_INPUT_CHARS = 50_000;
const MAX_CONSECUTIVE_FAILURES = 3;
const BREAKER_COOLDOWN_MS = 10 * 60_000;
/** 可压缩前缀的最小 token 量：低于这个量摘要省不下多少，不值得多付一次模型调用。 */
const MIN_SUMMARY_INPUT_TOKENS = 1_500;
/** 单次压缩的最小收益：低于它说明瓶颈在保留段（例如单条超长消息），冷却一段时间再试。 */
const MIN_TOKEN_SAVINGS = 1_000;
const INEFFECTIVE_COOLDOWN_MS = 5 * 60_000;
const MEMORY_STATE_LIMIT = 50;
const BREAKER_LIMIT = 200;

export interface CompactionState {
  version: 1;
  summary: string;
  /** 已压缩的原始历史消息条数（history[0..upto) 被 summary 替代）。 */
  upto: number;
  prefix_hash: string;
  before_tokens: number;
  created_at: string;
}

export interface CompactionPolicy {
  enabled: boolean;
  contextWindow: number;
  outputReserve: number;
  thresholdRatio: number;
  keepRecent: number;
  minHistory: number;
}

export interface PreparedConversation {
  messages: ChatMessage[];
  compacted: boolean;
  state?: CompactionState;
}

export interface CompactionEventInfo {
  before_tokens: number;
  after_tokens: number;
  dropped_messages: number;
}

interface BreakerEntry {
  failures: number;
  until: number;
}

const memoryStates = new Map<string, CompactionState>();
const breakers = new Map<string, BreakerEntry>();

const CJK_RE = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/;

export type SettingsReader = (key: string) => string | null;

/** 从调用方传入的数据库读取设置（不依赖全局连接，便于隔离测试）。 */
function databaseSettings(): SettingsReader {
  return (key) => findSettingValue(key);
}

/** 粗粒度 token 估算：CJK 按 1 token/字，其余按 3.5 字符/token；只用于阈值判断，不追求精确。 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  for (const char of text) {
    if (CJK_RE.test(char)) cjk += 1;
  }
  const rest = text.length - cjk;
  return Math.ceil(cjk + rest / 3.5);
}

/** 图片按固定成本估算（一张截图约 800-1200 token），避免带图长会话在阈值判断上失真。 */
export function estimateMessagesTokens(messages: ChatMessage[]): number {
  let total = 0;
  for (const message of messages) {
    total += estimateTokens(String(message.content || ''));
    total += message.images?.length ? message.images.length * 1_000 : 0;
    if (message.tool_calls?.length) total += estimateTokens(JSON.stringify(message.tool_calls));
  }
  return total;
}

export function resolveCompactionPolicy(readSetting: SettingsReader = () => null): CompactionPolicy {
  const contextWindow = positiveInt(readSetting('ai.context_window')) ?? DEFAULT_CONTEXT_WINDOW;
  const outputReserve = positiveInt(readSetting('ai.output_reserve_tokens')) ?? DEFAULT_OUTPUT_RESERVE;
  const ratio = numericSetting(readSetting('ai.compact_threshold_ratio'));
  const keepRecent = positiveInt(readSetting('ai.compact_keep_recent')) ?? DEFAULT_KEEP_RECENT;
  return {
    // 默认开启；显式设置 ai.compact_enabled=0 可关闭（用于排查上下文相关问题时对照）
    enabled: readSetting('ai.compact_enabled') !== '0',
    contextWindow,
    outputReserve: Math.min(outputReserve, Math.max(0, contextWindow - 2_000)),
    thresholdRatio: ratio === undefined ? DEFAULT_THRESHOLD_RATIO : Math.min(0.95, Math.max(0.3, ratio)),
    keepRecent: Math.min(40, Math.max(2, keepRecent)),
    minHistory: DEFAULT_MIN_HISTORY,
  };
}

export function compactThreshold(policy: CompactionPolicy): number {
  return Math.max(4_000, Math.floor((policy.contextWindow - policy.outputReserve) * policy.thresholdRatio));
}

/** 摘要切分点：至少压缩 2 条，且切分后剩余消息不少于 keepRecent；优先落在 user 消息上。 */
export function selectSummaryBoundary(messages: ChatMessage[], keepRecent: number): number {
  if (messages.length < 4) return 0;
  const keep = Math.max(1, Math.min(keepRecent, messages.length - 2));
  let boundary = messages.length - keep;
  while (boundary > 2 && messages[boundary]?.role !== 'user') boundary -= 1;
  return boundary >= 2 && boundary < messages.length ? boundary : 0;
}

/** 前缀指纹：只覆盖 role/content/图片 ID，客户端展示层字段变化不会误判失效。 */
export function hashPrefix(messages: ChatMessage[]): string {
  const payload = messages.map((message) => ({
    role: message.role,
    content: String(message.content || ''),
    images: message.images?.map((image) => image.id) || undefined,
  }));
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export function isCompactionStateValid(state: CompactionState | undefined | null, history: ChatMessage[]): state is CompactionState {
  if (!state || state.version !== 1 || typeof state.summary !== 'string' || !state.summary.trim()) return false;
  if (!Number.isInteger(state.upto) || state.upto < 2 || state.upto >= history.length) return false;
  return hashPrefix(history.slice(0, state.upto)) === state.prefix_hash;
}

function positiveInt(value: string | null): number | undefined {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : undefined;
}

/** 空值/空白必须视为未配置：Number(null) === 0 会让阈值比例被静默钳到下限。 */
function numericSetting(value: string | null): number | undefined {
  if (value == null || value.trim() === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function summaryMessage(summary: string): ChatMessage {
  return {
    role: 'user',
    isMeta: true,
    content: [
      '【较早对话摘要（系统自动压缩，非用户新消息）】',
      summary.trim(),
      '【摘要结束：以上是较早对话的压缩记录；请结合摘要与随后的最近消息继续处理当前任务】',
    ].join('\n'),
  };
}

function clipForSummary(messages: ChatMessage[]): string {
  const lines = messages.map((message) => {
    const role = message.role === 'user' ? '用户' : message.role === 'assistant' ? '助手' : '工具';
    return `${role}：${String(message.content || '').trim()}`;
  }).filter((line) => line.length > 3);
  const text = lines.join('\n\n');
  if (text.length <= SUMMARY_INPUT_CHARS) return text;
  const head = text.slice(0, 8_000);
  const tail = text.slice(-(SUMMARY_INPUT_CHARS - 8_000));
  return `${head}\n\n…（中间内容过长已省略，保留最近部分）…\n\n${tail}`;
}

async function summarize(messages: ChatMessage[], previousSummary: string | undefined, signal?: AbortSignal): Promise<string | null> {
  const system = [
    '你是对话压缩器。把给定对话压缩成一段可供后续继续工作的摘要，只输出摘要正文。',
    '必须保留：用户目标与约束、已确认的事实与数据结论（数字/ID/名称原样保留）、已完成的操作与结果、未完成事项与下一步、用户明确否决的方案。',
    '不要编造对话中未出现的信息，不要输出客套话或标题修辞。',
    previousSummary ? '如果已存在上一版摘要，把它视为更早对话的可靠记录，与新对话合并成一份新的摘要。' : '',
  ].filter(Boolean).join('\n');
  const input = [
    previousSummary ? `【上一版摘要】\n${previousSummary.trim()}\n` : '',
    '【待压缩对话】',
    clipForSummary(messages),
  ].filter(Boolean).join('\n');
  try {
    // 延迟加载模型客户端：压缩模块本身不依赖全局数据库连接，便于隔离测试
    const { chatComplete } = await import('./client.js');
    const response = await chatComplete({
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: input },
      ],
      max_tokens: SUMMARY_MAX_TOKENS,
      temperature: 0.2,
      disableThinking: true,
      timeoutMs: SUMMARY_TIMEOUT_MS,
      signal,
      // 摘要属于用户当前对话链路：不能被后台批量任务排在其前面
      lane: 'interactive',
    });
    const text = String(response.choices?.[0]?.message?.content || '').trim();
    return text || null;
  } catch (error) {
    console.log(`[ai-compact] summary failed: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

function circuitOpen(key: string): boolean {
  const entry = breakers.get(key);
  if (!entry) return false;
  if (Date.now() < entry.until) return true;
  breakers.delete(key);
  return false;
}

function rememberBreaker(key: string, entry: BreakerEntry): void {
  breakers.delete(key);
  breakers.set(key, entry);
  while (breakers.size > BREAKER_LIMIT) {
    const oldest = breakers.keys().next().value;
    if (oldest === undefined) break;
    breakers.delete(oldest);
  }
}

function recordFailure(key: string): void {
  const entry = breakers.get(key) || { failures: 0, until: 0 };
  entry.failures += 1;
  if (entry.failures >= MAX_CONSECUTIVE_FAILURES) {
    entry.until = Date.now() + BREAKER_COOLDOWN_MS;
    entry.failures = 0;
    console.log(`[ai-compact] circuit opened for ${BREAKER_COOLDOWN_MS / 60_000} minutes`);
  }
  rememberBreaker(key, entry);
}

function recordSuccess(key: string): void {
  breakers.delete(key);
}

/** 压缩收益不足时短暂冷却：瓶颈在保留段（单条超长消息）时，重复压缩只会白烧一次摘要调用。 */
function openCooldown(key: string, ms: number): void {
  rememberBreaker(key, { failures: 0, until: Date.now() + ms });
}

function rememberState(key: string, state: CompactionState): void {
  memoryStates.delete(key);
  memoryStates.set(key, state);
  while (memoryStates.size > MEMORY_STATE_LIMIT) {
    const oldest = memoryStates.keys().next().value;
    if (oldest === undefined) break;
    memoryStates.delete(oldest);
  }
}

async function readStoredState(taskId: number | undefined, userKey: number | undefined, database: AsyncQueryable): Promise<CompactionState | null> {
  if (!taskId || !userKey) return null;
  const raw = await findAiWorkTaskContextState(taskId, userKey, database);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as CompactionState;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

async function writeStoredState(taskId: number | undefined, userKey: number | undefined, state: CompactionState | null, database: AsyncQueryable): Promise<void> {
  if (!taskId || !userKey) return;
  await updateAiWorkTaskContextState(taskId, userKey, state ? JSON.stringify(state) : null, database);
}

/**
 * 准备发给模型的对话历史：
 * - 已有有效压缩状态且仍在阈值内 → 直接使用「摘要 + 最近消息」；
 * - 超出阈值 → 生成新摘要并落库（有 taskId 时）或进程内缓存（无 taskId 的通道）；
 * - 摘要失败 → 返回未压缩历史，由调用方的条数窗口兜底。
 */
export async function prepareConversation(opts: {
  projectId: number;
  history: ChatMessage[];
  /** 系统提示 + 工具定义的固定 token 成本，参与阈值判断。 */
  fixedTokens: number;
  taskId?: number;
  userKey?: number;
  conversationKey: string;
  signal?: AbortSignal;
  /** 数据库连接（必须由调用方传入，模块不持有全局连接）。 */
  database?: AsyncQueryable;
  /** 策略覆盖（调用方显式调参或测试使用），未提供的字段沿用设置值。 */
  policy?: Partial<CompactionPolicy>;
  onCompacted?: (info: CompactionEventInfo) => void;
}): Promise<PreparedConversation> {
  const database = opts.database ?? asyncDb;
  const history = opts.history;
  const policy = { ...resolveCompactionPolicy(databaseSettings()), ...opts.policy };
  if (!policy.enabled || history.length < policy.minHistory) return { messages: history, compacted: false };

  let stored = (await readStoredState(opts.taskId, opts.userKey, database)) || memoryStates.get(opts.conversationKey) || null;
  if (stored && !isCompactionStateValid(stored, history)) {
    stored = null;
    await writeStoredState(opts.taskId, opts.userKey, null, database);
    memoryStates.delete(opts.conversationKey);
  }

  let candidate = stored ? [summaryMessage(stored.summary), ...history.slice(stored.upto)] : history;
  const threshold = compactThreshold(policy);
  const candidateTokens = estimateMessagesTokens(candidate) + opts.fixedTokens;
  if (candidateTokens <= threshold) {
    return { messages: candidate, compacted: Boolean(stored), state: stored || undefined };
  }
  if (circuitOpen(opts.conversationKey)) {
    return { messages: candidate, compacted: Boolean(stored), state: stored || undefined };
  }

  const boundary = selectSummaryBoundary(candidate, policy.keepRecent);
  if (!boundary) return { messages: candidate, compacted: Boolean(stored), state: stored || undefined };
  // 前缀太短时摘要省不下 token，直接跳过（避免每轮白付一次模型调用）
  if (estimateMessagesTokens(candidate.slice(0, boundary)) < MIN_SUMMARY_INPUT_TOKENS) {
    return { messages: candidate, compacted: Boolean(stored), state: stored || undefined };
  }

  const summary = await summarize(candidate.slice(0, boundary), stored?.summary, opts.signal);
  if (!summary) {
    recordFailure(opts.conversationKey);
    return { messages: candidate, compacted: Boolean(stored), state: stored || undefined };
  }
  recordSuccess(opts.conversationKey);

  const upto = stored ? stored.upto + boundary - 1 : boundary;
  const state: CompactionState = {
    version: 1,
    summary,
    upto,
    prefix_hash: hashPrefix(history.slice(0, upto)),
    before_tokens: candidateTokens,
    created_at: new Date().toLocaleString('sv-SE'),
  };
  await writeStoredState(opts.taskId, opts.userKey, state, database);
  rememberState(opts.conversationKey, state);

  const messages = [summaryMessage(summary), ...candidate.slice(boundary)];
  const afterTokens = estimateMessagesTokens(messages) + opts.fixedTokens;
  if (afterTokens > threshold && candidateTokens - afterTokens < MIN_TOKEN_SAVINGS) {
    openCooldown(opts.conversationKey, INEFFECTIVE_COOLDOWN_MS);
  }
  opts.onCompacted?.({
    before_tokens: candidateTokens,
    after_tokens: afterTokens,
    dropped_messages: candidate.length - messages.length,
  });
  console.log(`[ai-compact] compacted ${candidate.length - messages.length} messages: ${candidateTokens} → ${afterTokens} tokens`);
  return { messages, compacted: true, state };
}

/** 仅供测试重置进程内状态。 */
export function resetCompactionRuntimeForTest(): void {
  memoryStates.clear();
  breakers.clear();
}

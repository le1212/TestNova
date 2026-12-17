/**
 * 全局 AI 调用闸门：按车道限制并发，并用滑动窗口限制 RPM/TPM。
 *
 * 单任务内部的 mapWithConcurrency 只能约束“一个任务自己”的并发；多个用户/多个后台任务
 * 同时运行时会成倍放大请求数，直接把供应商配额打爆并触发 429 退避。这里把“全进程能同时
 * 发多少请求、每分钟能发多少请求/token”收敛到一个闸门，超出的调用排队等待。
 *
 * 车道隔离：交互式对话与后台批处理使用独立并发池，批量任务不能把聊天挤死。
 * 设置项为热读取，管理员在设置页修改后下一次 acquire 即生效；0 表示不限制。
 */
import { getSetting } from '../db.js';

export type AiLane = 'interactive' | 'batch';

export interface AiGateLease {
  release: () => void;
}

export interface AiGateAcquireOptions {
  lane: AiLane;
  /** 本次请求的估算 token 数（提示词 + 输出预留），仅用于 TPM 限流 */
  estimatedTokens?: number;
  signal?: AbortSignal;
}

export type AiGateErrorReason = 'aborted' | 'timeout';

/** 闸门自身的排队失败：由客户端转成用户可理解的 AiError，不直接冒到路由层。 */
export class AiGateError extends Error {
  reason: AiGateErrorReason;

  constructor(reason: AiGateErrorReason, message: string) {
    super(message);
    this.name = 'AiGateError';
    this.reason = reason;
  }
}

interface GateWaiter {
  lane: AiLane;
  tokens: number;
  resolve: (lease: AiGateLease) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  signal?: AbortSignal;
  onAbort?: () => void;
  settled: boolean;
}

interface QuotaEvent {
  at: number;
  tokens: number;
}

const DEFAULT_INTERACTIVE_CONCURRENCY = 4;
const DEFAULT_BATCH_CONCURRENCY = 3;
const DEFAULT_QUEUE_TIMEOUT_MS = 300_000;
const DEFAULT_QUOTA_WINDOW_MS = 60_000;
const LANES = ['interactive', 'batch'] as const;

/** 粗略 token 估算：CJK 按 1 token/字，其余按 3.5 字符/token；只用于 TPM 闸门，不追求精确。 */
const CJK_RE = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/;

export function estimateGateTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  for (const char of text) {
    if (CJK_RE.test(char)) cjk += 1;
  }
  return Math.ceil(cjk + (text.length - cjk) / 3.5);
}

function positiveInt(value: string | null, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : fallback;
}

function nonNegativeInt(value: string | null): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed) : 0;
}

export class AiGate {
  private readonly readSetting: (key: string) => string | null;
  private readonly windowMs: number;
  private readonly now: () => number;
  private readonly active: Record<AiLane, number> = { interactive: 0, batch: 0 };
  private readonly queues: Record<AiLane, GateWaiter[]> = { interactive: [], batch: [] };
  private readonly rpmEvents: number[] = [];
  private readonly tpmEvents: QuotaEvent[] = [];
  private pumpTimer: ReturnType<typeof setTimeout> | null = null;
  private pumpDueAt = 0;

  constructor(
    readSetting: (key: string) => string | null = getSetting,
    options: { windowMs?: number; now?: () => number } = {},
  ) {
    this.readSetting = readSetting;
    this.windowMs = options.windowMs ?? DEFAULT_QUOTA_WINDOW_MS;
    this.now = options.now ?? Date.now;
  }

  acquire(options: AiGateAcquireOptions): Promise<AiGateLease> {
    if (options.signal?.aborted) {
      return Promise.reject(new AiGateError('aborted', 'AI 调用已取消'));
    }
    return new Promise<AiGateLease>((resolve, reject) => {
      const waiter: GateWaiter = {
        lane: options.lane,
        tokens: Math.max(0, Math.round(options.estimatedTokens ?? 0)),
        resolve,
        reject,
        signal: options.signal,
        settled: false,
        timer: setTimeout(() => {
          this.removeWaiter(waiter, new AiGateError('timeout', this.queueTimeoutMessage(options.lane)));
        }, this.queueTimeoutMs()),
      };
      waiter.timer.unref?.();
      if (options.signal) {
        waiter.onAbort = () => this.removeWaiter(waiter, new AiGateError('aborted', 'AI 调用已取消'));
        options.signal.addEventListener('abort', waiter.onAbort, { once: true });
      }
      this.queues[options.lane].push(waiter);
      this.pumpSoon();
    });
  }

  /** 仅测试用：清空队列与配额窗口，避免用例之间互相污染。 */
  resetForTests(): void {
    if (this.pumpTimer) clearTimeout(this.pumpTimer);
    this.pumpTimer = null;
    this.pumpDueAt = 0;
    for (const lane of LANES) {
      for (const waiter of this.queues[lane]) {
        this.clearWaiter(waiter);
        waiter.settled = true;
        waiter.reject(new AiGateError('aborted', 'AI 调用已取消'));
      }
      this.queues[lane] = [];
      this.active[lane] = 0;
    }
    this.rpmEvents.length = 0;
    this.tpmEvents.length = 0;
  }

  private concurrencyOf(lane: AiLane): number {
    return lane === 'interactive'
      ? positiveInt(this.readSetting('ai.interactive_concurrency'), DEFAULT_INTERACTIVE_CONCURRENCY)
      : positiveInt(this.readSetting('ai.batch_concurrency'), DEFAULT_BATCH_CONCURRENCY);
  }

  private rpmLimit(): number {
    return nonNegativeInt(this.readSetting('ai.rpm_limit'));
  }

  private tpmLimit(): number {
    return nonNegativeInt(this.readSetting('ai.tpm_limit'));
  }

  private queueTimeoutMs(): number {
    return positiveInt(this.readSetting('ai.gate_queue_timeout_ms'), DEFAULT_QUEUE_TIMEOUT_MS);
  }

  private queueTimeoutMessage(lane: AiLane): string {
    const seconds = Math.max(1, Math.round(this.queueTimeoutMs() / 1000));
    return `${lane === 'interactive' ? '对话' : '后台'} AI 请求排队超过 ${seconds} 秒，请稍后重试或降低并发任务数`;
  }

  private pumpSoon(): void {
    this.schedulePump(0);
  }

  private schedulePump(delayMs: number): void {
    const due = this.now() + Math.max(0, delayMs);
    if (this.pumpTimer && this.pumpDueAt <= due) return;
    if (this.pumpTimer) clearTimeout(this.pumpTimer);
    this.pumpDueAt = due;
    this.pumpTimer = setTimeout(() => {
      this.pumpTimer = null;
      this.pumpDueAt = 0;
      this.pump();
    }, Math.max(0, due - this.now()));
    this.pumpTimer.unref?.();
  }

  private pump(): void {
    const now = this.now();
    this.pruneQuota(now);
    for (const lane of LANES) {
      const limit = this.concurrencyOf(lane);
      while (this.queues[lane].length && this.active[lane] < limit) {
        const waiter = this.queues[lane][0];
        const wait = this.quotaWaitMs(waiter.tokens, now);
        if (wait > 0) {
          // 配额是全局的：任一车道被配额挡住，另一车道同样无法放行
          this.schedulePump(wait);
          return;
        }
        this.queues[lane].shift();
        this.clearWaiter(waiter);
        waiter.settled = true;
        this.active[lane] += 1;
        this.consumeQuota(waiter.tokens, now);
        let released = false;
        waiter.resolve({
          release: () => {
            if (released) return;
            released = true;
            this.active[lane] = Math.max(0, this.active[lane] - 1);
            this.pumpSoon();
          },
        });
      }
    }
  }

  private pruneQuota(now: number): void {
    const cutoff = now - this.windowMs;
    while (this.rpmEvents.length && this.rpmEvents[0] <= cutoff) this.rpmEvents.shift();
    while (this.tpmEvents.length && this.tpmEvents[0].at <= cutoff) this.tpmEvents.shift();
  }

  private quotaWaitMs(tokens: number, now: number): number {
    const rpmLimit = this.rpmLimit();
    if (rpmLimit > 0 && this.rpmEvents.length >= rpmLimit) {
      return Math.max(1, this.rpmEvents[0] + this.windowMs - now);
    }
    const tpmLimit = this.tpmLimit();
    if (tpmLimit > 0) {
      // 单请求本身超过整分钟配额时不能永久排队：按配额上限计费放行，由供应商侧最终裁决。
      const cost = Math.min(tokens, tpmLimit);
      let used = this.tpmEvents.reduce((sum, event) => sum + event.tokens, 0);
      if (used + cost > tpmLimit) {
        for (const event of this.tpmEvents) {
          used -= event.tokens;
          if (used + cost <= tpmLimit) return Math.max(1, event.at + this.windowMs - now);
        }
        return Math.max(1, this.windowMs);
      }
    }
    return 0;
  }

  private consumeQuota(tokens: number, now: number): void {
    if (this.rpmLimit() > 0) this.rpmEvents.push(now);
    const tpmLimit = this.tpmLimit();
    if (tpmLimit > 0) this.tpmEvents.push({ at: now, tokens: Math.min(tokens, tpmLimit) });
  }

  private removeWaiter(waiter: GateWaiter, error: AiGateError): void {
    if (waiter.settled) return;
    waiter.settled = true;
    this.clearWaiter(waiter);
    const queue = this.queues[waiter.lane];
    const index = queue.indexOf(waiter);
    if (index >= 0) queue.splice(index, 1);
    waiter.reject(error);
    this.pumpSoon();
  }

  private clearWaiter(waiter: GateWaiter): void {
    clearTimeout(waiter.timer);
    if (waiter.signal && waiter.onAbort) {
      waiter.signal.removeEventListener('abort', waiter.onAbort);
    }
  }
}

/** 进程级单例：所有模型调用共享同一套并发与配额。 */
export const aiGate = new AiGate();

export function acquireAiSlot(options: AiGateAcquireOptions): Promise<AiGateLease> {
  return aiGate.acquire(options);
}

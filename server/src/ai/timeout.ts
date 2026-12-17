/**
 * 截止时间原语（参考 deepseek-harness packages/util/timeout + guard/timeout-policy 的简化版）
 * - withDeadline 给任意异步操作加可融合外部取消信号的截止时间
 * - 超时不抛弃底层 promise：它继续运行至静息（drain），仅其结果不再被采用；
 *   晚到的 rejection 被记录并吞掉，避免 unhandledRejection 打崩进程
 */

/** 单个工具调用的默认截止时间：外部服务无响应时循环不能被无限挂起 */
export const TOOL_TIMEOUT_MS = 120_000;

export type DeadlineOutcome<T> = { ok: true; value: T } | { ok: false; reason: 'timeout' | 'aborted' };

export interface DeadlineOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export function withDeadline<R>(op: () => R | Promise<R>, opts: DeadlineOptions = {}): Promise<DeadlineOutcome<R>> {
  const timeoutMs = opts.timeoutMs ?? TOOL_TIMEOUT_MS;
  return new Promise<DeadlineOutcome<R>>((resolve, reject) => {
    if (opts.signal?.aborted) {
      resolve({ ok: false, reason: 'aborted' });
      return;
    }
    let settled = false;
    const finish = (outcome: DeadlineOutcome<R>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      resolve(outcome);
    };
    const onAbort = () => finish({ ok: false, reason: 'aborted' });
    const timer = setTimeout(() => finish({ ok: false, reason: 'timeout' }), timeoutMs);
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    (async () => op())().then(
      (value) => finish({ ok: true, value }),
      (e: unknown) => {
        if (settled) {
          // 截止时间已到、结果早已不采用：晚到的失败只记录，避免 unhandledRejection
          console.error('[ai] 截止后的操作最终失败（结果已不采用）:', e instanceof Error ? e.message : e);
          return;
        }
        clearTimeout(timer);
        opts.signal?.removeEventListener('abort', onAbort);
        reject(e);
      }
    );
  });
}

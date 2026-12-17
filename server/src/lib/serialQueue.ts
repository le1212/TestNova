/**
 * 串行任务队列：同一时刻只执行一个任务，待处理数量有上限，任务异常不会让队列停摆。
 *
 * 抽出来的原因是自动化运行队列原先直接把 `draining` 标志写在 drain() 里且没有 try/finally：
 * 任何一次 DB 异常或浏览器关闭失败都会让标志永久停在 true，之后入队的运行只堆积不执行
 * （并泄漏 Chromium 进程），只能靠重启服务恢复。这里把并发控制独立成可单测的单元，
 * 调用方只保留任务的业务语义与留痕。
 */

export type EnqueueResult = 'queued' | 'duplicate' | 'rejected';

export interface SerialQueue<T> {
  /** 入队并立即尝试消费；返回入队结果供调用方留痕。 */
  enqueue(task: T): EnqueueResult;
}

export interface SerialQueueOptions<T> {
  /** 单个任务的执行体；抛出的异常交给 onTaskError，队列继续消费后续任务。 */
  run: (task: T) => Promise<void>;
  /** 单任务失败后的留痕/补偿；本回调自身抛错也不会影响队列。 */
  onTaskError?: (task: T, error: unknown) => void;
  /** 待处理上限（不含正在执行的任务）；达到上限后新任务被拒绝。 */
  maxPending?: number;
  /** 被拒绝的任务：调用方应把它落为终态，避免前端一直等待。 */
  onOverflow?: (task: T) => void;
}

export function createSerialQueue<T>(options: SerialQueueOptions<T>): SerialQueue<T> {
  const pending: T[] = [];
  const maxPending = options.maxPending ?? Number.POSITIVE_INFINITY;
  let current: T | null = null;
  let running = false;

  // run 与两个回调的异常都在内部消化，drain 不会 reject，因此入队处无需再接 catch。
  async function drain(): Promise<void> {
    if (running) return;
    running = true;
    try {
      while (pending.length) {
        const task = pending.shift() as T;
        current = task;
        try {
          await options.run(task);
        } catch (error) {
          try {
            options.onTaskError?.(task, error);
          } catch (reportError) {
            console.error('[serialQueue] 任务失败回调自身抛错', reportError);
          }
        } finally {
          current = null;
        }
      }
    } finally {
      // 复位必须发生在 finally：漏掉任何一条退出路径都会让队列永久停摆。
      running = false;
    }
  }

  return {
    enqueue(task) {
      // 任务标识需为原始值或同一引用；正在执行与排队中的任务都不重复入队。
      if (running && current === task) return 'duplicate';
      if (pending.includes(task)) return 'duplicate';
      if (pending.length >= maxPending) {
        try {
          options.onOverflow?.(task);
        } catch (error) {
          console.error('[serialQueue] 溢出回调自身抛错', error);
        }
        return 'rejected';
      }
      pending.push(task);
      void drain();
      return 'queued';
    },
  };
}

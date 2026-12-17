import assert from 'node:assert/strict';
import test from 'node:test';
import { createSerialQueue } from '../src/lib/serialQueue.js';

/** 手动可控的 promise：用于精确制造「任务执行中」的时刻。 */
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
}

// 全量测试并行执行时机器负载高，1s 会偶发超时；放宽到 5s 不改变断言语义。
const waitFor = async (predicate: () => boolean, timeoutMs = 5000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('等待条件超时');
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
};

test('串行队列：同一时刻只执行一个任务，按入队顺序执行', async () => {
  const order: string[] = [];
  const queue = createSerialQueue<string>({
    run: async (task) => {
      order.push(`start:${task}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
      order.push(`end:${task}`);
    },
  });
  queue.enqueue('a');
  queue.enqueue('b');
  await waitFor(() => order.length === 4);
  assert.deepEqual(order, ['start:a', 'end:a', 'start:b', 'end:b']);
});

test('串行队列：任务抛错不卡死队列，后续任务照常执行', async () => {
  const executed: number[] = [];
  const failures: Array<[number, string]> = [];
  const queue = createSerialQueue<number>({
    run: async (task) => {
      executed.push(task);
      if (task === 1) throw new Error('数据库异常');
    },
    onTaskError: (task, error) => failures.push([task, String((error as Error).message)]),
  });
  queue.enqueue(1);
  queue.enqueue(2);
  queue.enqueue(3);
  await waitFor(() => executed.length === 3);
  assert.deepEqual(executed, [1, 2, 3], '一次异常后队列必须继续消费');
  assert.deepEqual(failures, [[1, '数据库异常']]);
});

test('串行队列：失败回调自身抛错也不影响后续任务', async () => {
  const executed: number[] = [];
  const queue = createSerialQueue<number>({
    run: async (task) => {
      executed.push(task);
      if (task === 1) throw new Error('boom');
    },
    onTaskError: () => { throw new Error('回调也炸了'); },
  });
  queue.enqueue(1);
  queue.enqueue(2);
  await waitFor(() => executed.length === 2);
  assert.deepEqual(executed, [1, 2]);
});

test('串行队列：重复入队同一任务只保留一份', async () => {
  const executed: number[] = [];
  const gate = deferred();
  const queue = createSerialQueue<number>({
    run: async (task) => {
      executed.push(task);
      if (task === 1) await gate.promise;
    },
  });
  assert.equal(queue.enqueue(1), 'queued');
  assert.equal(queue.enqueue(1), 'duplicate', '已在队列中的任务不重复排队');
  assert.equal(queue.enqueue(2), 'queued');
  gate.resolve();
  await waitFor(() => executed.length === 2);
  assert.deepEqual(executed, [1, 2], '重复入队的任务只执行一次');
});

test('串行队列：待处理数量达到上限时拒绝新任务并回调', async () => {
  const executed: number[] = [];
  const rejected: number[] = [];
  const gate = deferred();
  const queue = createSerialQueue<number>({
    run: async (task) => {
      executed.push(task);
      if (task === 1) await gate.promise;
    },
    maxPending: 1,
    onOverflow: (task) => rejected.push(task),
  });
  assert.equal(queue.enqueue(1), 'queued');
  await waitFor(() => executed.length === 1);
  assert.equal(queue.enqueue(2), 'queued');
  assert.equal(queue.enqueue(3), 'rejected');
  assert.deepEqual(rejected, [3]);
  gate.resolve();
  await waitFor(() => executed.length === 2);
  assert.deepEqual(executed, [1, 2]);
});

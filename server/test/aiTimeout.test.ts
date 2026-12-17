import test from 'node:test';
import assert from 'node:assert/strict';
import { withDeadline } from '../src/ai/timeout.js';

test('withDeadline resolves the value when the operation finishes in time', async () => {
  const outcome = await withDeadline(async () => 'ok', { timeoutMs: 500 });
  assert.deepEqual(outcome, { ok: true, value: 'ok' });
});

test('withDeadline reports a timeout when the operation hangs, and the caller can continue', async () => {
  const outcome = await withDeadline(() => new Promise<string>(() => {}), { timeoutMs: 30 });
  assert.deepEqual(outcome, { ok: false, reason: 'timeout' });
});

test('withDeadline reports abort for an already-cancelled signal', async () => {
  const ctrl = new AbortController();
  ctrl.abort();
  const outcome = await withDeadline(() => new Promise<string>(() => {}), { signal: ctrl.signal, timeoutMs: 5_000 });
  assert.deepEqual(outcome, { ok: false, reason: 'aborted' });
});

test('withDeadline aborts a running operation once the signal fires', async () => {
  const ctrl = new AbortController();
  const pending = withDeadline(() => new Promise<string>(() => {}), { signal: ctrl.signal, timeoutMs: 5_000 });
  ctrl.abort();
  const outcome = await pending;
  assert.deepEqual(outcome, { ok: false, reason: 'aborted' });
});

test('withDeadline rethrows a failure that happens before the deadline', async () => {
  await assert.rejects(
    withDeadline(async () => {
      throw new Error('boom');
    }, { timeoutMs: 500 }),
    /boom/
  );
});

test('withDeadline swallows a rejection arriving after the deadline (no unhandled rejection)', async () => {
  let rejectFn: (e: Error) => void = () => {};
  const outcome = await withDeadline(
    () => new Promise<string>((_resolve, reject) => { rejectFn = reject; }),
    { timeoutMs: 30 }
  );
  assert.deepEqual(outcome, { ok: false, reason: 'timeout' });
  rejectFn(new Error('late failure'));
  // 给微任务/定时器队列留出时间：若晚到 rejection 未被吞掉，node:test 进程级 unhandledRejection 会让测试失败
  await new Promise((resolve) => setTimeout(resolve, 50));
});

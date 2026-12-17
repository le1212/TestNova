/**
 * 全局 AI 闸门：并发上限、车道隔离、取消与排队超时。
 * 闸门只做进程内调度，不依赖真实模型；用假设置驱动，避免测试环境配额差异。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'tcm-ai-gate-'));
process.chdir(workDir);

const { AiGate } = await import('../src/ai/gate.js');

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function gateWith(settings: Record<string, string>, windowMs = 60_000) {
  return new AiGate((key) => settings[key] ?? null, { windowMs });
}

test('后台车道：并发不超过配置上限', async () => {
  const gate = gateWith({ 'ai.batch_concurrency': '2', 'ai.gate_queue_timeout_ms': '5000' });
  let active = 0;
  let maxActive = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    const lease = await gate.acquire({ lane: 'batch' });
    active += 1;
    maxActive = Math.max(maxActive, active);
    await delay(15);
    active -= 1;
    lease.release();
  }));
  assert.equal(maxActive, 2);
  gate.resetForTests();
});

test('车道隔离：后台占满时对话仍可立即开始', async () => {
  const gate = gateWith({ 'ai.batch_concurrency': '1', 'ai.interactive_concurrency': '1' });
  const batchLease = await gate.acquire({ lane: 'batch' });
  const interactiveLease = await Promise.race([
    gate.acquire({ lane: 'interactive' }),
    delay(200).then(() => null),
  ]);
  assert.ok(interactiveLease, '后台车道占满不应阻塞对话车道');
  interactiveLease?.release();
  batchLease.release();
  gate.resetForTests();
});

test('排队取消：AbortSignal 触发后立即拒绝且不占用并发位', async () => {
  const gate = gateWith({ 'ai.batch_concurrency': '1' });
  const first = await gate.acquire({ lane: 'batch' });
  const controller = new AbortController();
  const pending = gate.acquire({ lane: 'batch', signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, (error: any) => error?.reason === 'aborted');
  first.release();
  // 取消后并发位已释放：下一次请求应立即拿到
  const next = await Promise.race([gate.acquire({ lane: 'batch' }), delay(200).then(() => null)]);
  assert.ok(next);
  next?.release();
  gate.resetForTests();
});

test('排队超时：超过配置等待时间给出可识别的 timeout', async () => {
  const gate = gateWith({ 'ai.batch_concurrency': '1', 'ai.gate_queue_timeout_ms': '30' });
  const first = await gate.acquire({ lane: 'batch' });
  await assert.rejects(
    gate.acquire({ lane: 'batch' }),
    (error: any) => error?.reason === 'timeout',
  );
  first.release();
  gate.resetForTests();
});

test('RPM 窗口：达到上限后排队，窗口滑过后继续', async () => {
  // 窗口 1000ms、断言点 100ms：给事件循环抖动留 10 倍余量，避免高负载机器上
  // 断言定时器被推迟到窗口结束后才触发（曾出现的偶发失败）。
  const gate = gateWith({ 'ai.batch_concurrency': '2', 'ai.rpm_limit': '1' }, 1000);
  const first = await gate.acquire({ lane: 'batch' });
  let secondAcquired = false;
  const second = gate.acquire({ lane: 'batch' }).then((lease) => {
    secondAcquired = true;
    return lease;
  });
  await delay(100);
  assert.equal(secondAcquired, false, 'RPM 窗口未过时不应放行第二个请求');
  const secondLease = await Promise.race([second, delay(3000).then(() => null)]);
  assert.ok(secondLease, '窗口滑过后第二个请求应放行');
  secondLease?.release();
  first.release();
  gate.resetForTests();
});

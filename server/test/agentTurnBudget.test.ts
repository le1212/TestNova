import test from 'node:test';
import assert from 'node:assert/strict';
import { decideTurnContinuation } from '../src/ai/agent.js';

const base = { hardTurnCap: 24, stalledTurnBudget: 8 };

test('productive turns continue until the hard turn cap', () => {
  // 20 轮全部有进展：续跑，不受无产出配额约束
  const r = decideTurnContinuation({ ...base, totalTurns: 20, stalledTurns: 0, consecutiveAllFailedTurns: 0 });
  assert.deepEqual(r, { continueTurn: true, tooMany: false });
});

test('total turns hitting the hard cap wraps up with the budget hint', () => {
  const r = decideTurnContinuation({ ...base, totalTurns: 24, stalledTurns: 0, consecutiveAllFailedTurns: 0 });
  assert.deepEqual(r, { continueTurn: false, tooMany: true });
});

test('stalled (all-failed) turns burn the budget cumulatively', () => {
  // 8 个分散在成功轮之间的无产出轮：配额耗尽，优雅收尾
  const r = decideTurnContinuation({ ...base, totalTurns: 20, stalledTurns: 8, consecutiveAllFailedTurns: 0 });
  assert.deepEqual(r, { continueTurn: false, tooMany: true });
  // 第 7 个无产出轮：还有额度，续跑
  const ok = decideTurnContinuation({ ...base, totalTurns: 20, stalledTurns: 7, consecutiveAllFailedTurns: 1 });
  assert.deepEqual(ok, { continueTurn: true, tooMany: false });
});

test('two consecutive all-failed turns bail out fast as a failure, not a budget stop', () => {
  const r = decideTurnContinuation({ ...base, totalTurns: 5, stalledTurns: 2, consecutiveAllFailedTurns: 2 });
  assert.deepEqual(r, { continueTurn: false, tooMany: false });
});

test('budget exhaustion takes precedence over the consecutive-failure hint', () => {
  // 第 8 个无产出轮同时也是连续第 2 个失败轮：按预算耗尽（tooMany）口径收尾
  const r = decideTurnContinuation({ ...base, totalTurns: 10, stalledTurns: 8, consecutiveAllFailedTurns: 2 });
  assert.deepEqual(r, { continueTurn: false, tooMany: true });
});

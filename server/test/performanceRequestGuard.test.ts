/**
 * 性能列表请求竞态守卫回归（追加审计 finding：慢响应交错与切项目旧结果不覆盖）。
 *
 * 守卫语义（web/src/features/performance/lib/requestGuard.ts，scenarios/runs/detail 三 hook 共用）：
 * - 响应按「发起时的令牌 == 当前令牌」判定落地；项目切换/新请求立即递增令牌并清空旧数据；
 * - AbortSignal 取消是流量优化，正确性不依赖它——取消失败的兼容场景下旧响应仍被序号丢弃；
 * - CanceledError 不进 error 态（取消不是业务失败）。
 * 时间线用显式步骤模拟，不依赖真实定时器。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { isAbortError, shouldApplyResponse } from '../../web/src/features/performance/lib/requestGuard.ts';

/** 一条响应时间线步骤：seq 发起 →（延迟）→ 响应返回。 */
interface TimelineStep {
  /** 发起顺序（即该请求拿到的令牌） */
  seq: number;
  /** 响应返回前发生了多少次「令牌递增事件」（新请求/切项目/关详情） */
  invalidationsBeforeResponse: number;
}

/** 模拟时间线：返回每个响应的落地判定。 */
function replayTimeline(steps: TimelineStep[]): Array<{ seq: number; applied: boolean }> {
  let currentSeq = 0;
  return steps.map((step) => {
    // 发起：令牌 = 当前值 + 1（模拟 hook start()）
    currentSeq += 1;
    assert.equal(currentSeq, step.seq, '时间线构造错误：seq 应与发起顺序一致');
    // 响应返回前的作废事件
    currentSeq += step.invalidationsBeforeResponse;
    return { seq: step.seq, applied: shouldApplyResponse(step.seq, currentSeq) };
  });
}

test('慢响应交错：新项目请求先发后至，旧项目慢响应不得覆盖', () => {
  // 场景：项目 A 请求（seq 1，慢）→ 切项目 B（作废 1）→ 项目 B 请求（seq 2，快）先返回
  const timeline = replayTimeline([
    { seq: 1, invalidationsBeforeResponse: 0 },
    { seq: 2, invalidationsBeforeResponse: 0 },
  ]);
  // 项目 B 的响应（seq 2 == 当前 2）落地
  assert.equal(timeline[1].applied, true);
  // 项目 A 的慢响应后到：期间有 1 次作废（切项目）+ 1 次 B 请求发起，当前令牌已是 3 → 丢弃
  const staleArrival = shouldApplyResponse(1, 3);
  assert.equal(staleArrival, false, '旧项目慢响应不得覆盖新项目数据');
});

test('连续搜索防抖：旧关键词慢响应不得覆盖新关键词结果', () => {
  // 用户连打两个关键词：seq 1 慢、seq 2 快；seq 2 先返回落地，seq 1 后到被丢弃
  assert.equal(shouldApplyResponse(2, 2), true);
  assert.equal(shouldApplyResponse(1, 2), false);
});

test('切项目后旧项目响应与错误都不得写状态（含取消失败兼容场景）', () => {
  // 项目 A 请求 seq 1 在途 → 切项目 B（令牌递增到 2 且 abort）
  // 兼容场景 A：abort 成功 → CanceledError → isAbortError 丢弃，不进 error 态
  assert.equal(isAbortError({ code: 'ERR_CANCELED' }), true);
  // 兼容场景 B：abort 被吞、响应仍回来 → 序号判定丢弃（1 !== 2）
  assert.equal(shouldApplyResponse(1, 2), false);
  // 兼容场景 C：abort 被吞、请求失败抛普通错误 → 序号判定丢弃，error 态不被旧项目污染
  assert.equal(shouldApplyResponse(1, 2), false);
  assert.equal(isAbortError(new Error('network down')), false, '业务错误仍要走 error 态');
});

test('详情抽屉开关交错：关闭后返回的旧详情不得重新打开数据', () => {
  // 打开 run 5（seq 1）→ 关闭（作废 → 令牌 2）→ 响应迟到
  assert.equal(shouldApplyResponse(1, 2), false, '关闭后迟到响应不得写 run 状态');
  // 重新打开 run 7（seq 2）→ run 5 的响应更晚到（令牌已 3）
  assert.equal(shouldApplyResponse(1, 3), false);
});

test('正常路径：无作废时响应按令牌落地（守卫不误伤）', () => {
  assert.equal(shouldApplyResponse(3, 3), true);
  assert.equal(shouldApplyResponse(0, 0), true);
});

/**
 * 性能指标纯函数回归（web/src/features/performance/lib/metrics.ts）：
 * - buildChartPoints 按时间戳对齐：不同指标时间错位、采样数不同、缺桶时按邻近采样插值，
 *   不再按数组下标错配、不伪造 0（0 会在趋势图画出贴底假谷）。
 * - rateToPercent / formatRatePercent：0..1 rate 的唯一百分比出处，测 0 / 0.05 / 1 与缺值。
 * 通过 tsx 直接加载 TS 源码（与 server 测试同款运行时），无需前端构建。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildChartPoints, formatRatePercent, rateToPercent, summaryStat } from '../../web/src/features/performance/lib/metrics.ts';

test('buildChartPoints：按时间戳对齐，时间错位的两条序列各取本时刻值', () => {
  const series = [
    { metric: 'http_reqs', points: [{ t: 1000, v: 10 }, { t: 2000, v: 20 }, { t: 3000, v: 30 }] },
    { metric: 'http_req_duration', points: [{ t: 1000, v: 100 }, { t: 2000, v: 200 }] },
  ];
  const { points, hasRps, hasDuration } = buildChartPoints(series);
  assert.equal(hasRps, true);
  assert.equal(hasDuration, true);
  // 时间轴 = 两个指标时间戳并集（3 个桶），下标错配的老实现只会产出 3 行且第 3 行 p95=0
  assert.equal(points.length, 3);
  assert.deepEqual(points.map((p) => p.rps), [10, 20, 30]);
  assert.deepEqual(points.map((p) => p.p95), [100, 200, 200], '第 3 桶无响应采样：外沿取最近值 200（老实现伪 0）');
});

test('buildChartPoints：中段缺桶线性插值，首尾外沿取最近值', () => {
  const series = [
    { metric: 'http_reqs', points: [{ t: 0, v: 0 }, { t: 1000, v: 10 }, { t: 3000, v: 30 }, { t: 4000, v: 40 }] },
    { metric: 'http_req_duration', points: [{ t: 0, v: 50 }, { t: 4000, v: 90 }] },
  ];
  const { points } = buildChartPoints(series);
  // t=1000/3000 无响应采样：介于 50..90 线性内插 = 60 / 80（老实现按数组下标 = 10 / 90 错配）
  assert.equal(points[1].p95, 60);
  assert.equal(points[2].p95, 80);
});

test('buildChartPoints：错误率通过 rateToPercent 换算，单指标序列也成立', () => {
  const series = [{ metric: 'http_req_failed', points: [{ t: 1000, v: 0.05 }] }];
  const { points, hasRps, hasDuration } = buildChartPoints(series);
  assert.equal(points.length, 1);
  assert.equal(points[0].errors, 5);
  assert.equal(hasRps, false);
  assert.equal(hasDuration, false);
});

test('rateToPercent：0/0.05/1 与缺值边界', () => {
  assert.equal(rateToPercent(0), 0);
  assert.equal(rateToPercent(0.05), 5);
  assert.equal(rateToPercent(1), 100);
  assert.equal(rateToPercent(null), null);
  assert.equal(rateToPercent(undefined), null);
  assert.equal(rateToPercent(Number.NaN), null);
});

test('formatRatePercent：固定两位小数 + %，缺值显示占位符', () => {
  assert.equal(formatRatePercent(0), '0.00%');
  assert.equal(formatRatePercent(0.05), '5.00%');
  assert.equal(formatRatePercent(1), '100.00%');
  assert.equal(formatRatePercent(null), '—');
});

test('summaryStat：rate 缺字段时回落 value（k6 Rate 输出形态）', () => {
  assert.equal(summaryStat({ metrics: { http_req_failed: { value: 0.07 } } }, 'http_req_failed', 'rate'), 0.07);
  assert.equal(summaryStat(null, 'http_reqs', 'rate'), null);
});

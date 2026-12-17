import assert from 'node:assert/strict';
import test from 'node:test';
import { CASE_BATCH_POINTS, MAX_CASES_PER_CALL, MAX_CASES_PER_POINT, planCaseBatches } from '../src/ai/caseBatchPlan.js';

const points = (count: number) => Array.from({ length: count }, (_, index) => ({
  point: `测试点 ${index + 1}`,
  category: '功能',
  detail: `细节 ${index + 1}`,
}));

test('每个测试点独立成批：60 个点按每点 2 条规划', () => {
  const { totalTarget, batches } = planCaseBatches(points(60));
  assert.equal(totalTarget, 120);
  assert.equal(batches.length, 60);
  assert.equal(CASE_BATCH_POINTS, 1);
  assert.ok(batches.every((batch) => batch.points.length === 1));
  assert.deepEqual(batches.map((batch) => batch.target), Array.from({ length: 60 }, () => 2));
});

test('单批不超过实测安全线，每点不超过 6 条', () => {
  const { totalTarget, batches } = planCaseBatches(points(500), 10_000);
  assert.equal(totalTarget, 500 * MAX_CASES_PER_POINT);
  assert.equal(batches.length, 500);
  for (const batch of batches) {
    assert.ok(batch.target <= MAX_CASES_PER_CALL, `单批 ${batch.target} 超过安全线`);
    assert.ok(batch.target <= batch.points.length * MAX_CASES_PER_POINT, '单点条数超过上限');
  }
  assert.equal(planCaseBatches(points(500)).totalTarget, 1000);
});

test('小清单允许用满单次 50 条，超出请求按容量收敛', () => {
  assert.equal(planCaseBatches(points(5), 100).totalTarget, MAX_CASES_PER_CALL);
  assert.equal(planCaseBatches(points(1), 100).totalTarget, MAX_CASES_PER_CALL);
  assert.equal(planCaseBatches(points(10), 100).totalTarget, 10 * MAX_CASES_PER_POINT);
});

test('显式条数在容量内按比例分摊，且总量精确', () => {
  const { totalTarget, batches } = planCaseBatches(points(20), 60);
  assert.equal(totalTarget, 60);
  assert.deepEqual(batches.map((batch) => batch.target), Array.from({ length: 20 }, () => 3));
  const tiny = planCaseBatches(points(30), 1);
  assert.equal(tiny.totalTarget, 1);
  assert.equal(tiny.batches.reduce((sum, batch) => sum + batch.target, 0), 1);
  assert.equal(tiny.batches[0].target, 1);
  assert.ok(tiny.batches.slice(1).every((batch) => batch.target === 0));
});

test('显式小数条数各批之和恒等于总量，且单批不越界', () => {
  const matrix: Array<[number, number]> = [[13, 1], [59, 12], [60, 13], [50, 60], [1000, 1], [1000, 10_000]];
  for (const [pointCount, requested] of matrix) {
    const plan = planCaseBatches(points(pointCount), requested);
    assert.equal(plan.batches.reduce((sum, batch) => sum + batch.target, 0), plan.totalTarget, `${pointCount}/${requested}`);
    assert.ok(plan.batches.every((batch) => batch.target <= MAX_CASES_PER_CALL), `${pointCount}/${requested} 单批越界`);
  }
});

test('空输入返回空计划，偏移量与原清单一致', () => {
  assert.deepEqual(planCaseBatches([]), { totalTarget: 0, batches: [] });
  const { batches } = planCaseBatches(points(15));
  assert.deepEqual(batches.map((batch) => batch.offset), Array.from({ length: 15 }, (_, index) => index));
  assert.equal(batches[1].points[0].point, '测试点 2');
});

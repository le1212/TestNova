/** 批次断点覆盖选择：父批拆成子批后仍能按点集合判断已完成，且不重复计入用例。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { caseBatchKey, selectCaseBatchCoverage, type CaseBatchCheckpointEntry } from '../src/modules/tasks/index.js';

const entry = (pointIndexes: number[], cases: string[], overrides: Partial<CaseBatchCheckpointEntry<string>> = {}): CaseBatchCheckpointEntry<string> => ({
  mode: 'main',
  docKey: 1,
  pointIndexes,
  target: pointIndexes.length,
  cases,
  ...overrides,
});

test('完整覆盖：两个子批合并后父批可直接复用', () => {
  const entries = [entry([0, 1], ['a1', 'a2']), entry([2, 3], ['b1', 'b2'])];
  const coverage = selectCaseBatchCoverage(entries, { mode: 'main', docKey: 1, pointIndexes: [0, 1, 2, 3] });
  assert.deepEqual([...coverage.covered].sort((a, b) => a - b), [0, 1, 2, 3]);
  assert.equal(coverage.coveredTarget, 4);
  assert.deepEqual(coverage.cases, ['a1', 'a2', 'b1', 'b2']);
});

test('部分覆盖：只返回已完成的点，缺失点由调用方继续补', () => {
  const entries = [entry([0, 1], ['a1', 'a2'])];
  const coverage = selectCaseBatchCoverage(entries, { mode: 'main', docKey: 1, pointIndexes: [0, 1, 2, 3] });
  assert.deepEqual([...coverage.covered].sort((a, b) => a - b), [0, 1]);
  assert.equal(coverage.coveredTarget, 2);
  assert.equal(coverage.cases.length, 2);
});

test('模式与文档隔离：补生成批次不会被主批次复用', () => {
  const entries = [
    entry([0, 1], ['main'], { mode: 'main' }),
    entry([0, 1], ['refill'], { mode: 'refill' }),
    entry([0, 1], ['other-doc'], { docKey: 2 }),
  ];
  const main = selectCaseBatchCoverage(entries, { mode: 'main', docKey: 1, pointIndexes: [0, 1] });
  const refill = selectCaseBatchCoverage(entries, { mode: 'refill', docKey: 1, pointIndexes: [0, 1] });
  assert.deepEqual(main.cases, ['main']);
  assert.deepEqual(refill.cases, ['refill']);
});

test('交叉条目：重叠点不重复计入，避免同一测试点生成两套用例', () => {
  const entries = [
    entry([0, 1], ['a1', 'a2'], { target: 2 }),
    entry([1, 2], ['b1', 'b2'], { target: 2 }),
  ];
  const coverage = selectCaseBatchCoverage(entries, { mode: 'main', docKey: 1, pointIndexes: [0, 1, 2] });
  assert.deepEqual([...coverage.covered].sort((a, b) => a - b), [0, 1]);
  assert.equal(coverage.cases.length, 2);
});

test('批次键：同一组点与目标生成稳定键，不同模式区分', () => {
  assert.equal(
    caseBatchKey({ mode: 'main', docKey: 1, pointIndexes: [0, 1], target: 2 }),
    'main|1|0,1|2',
  );
  assert.notEqual(
    caseBatchKey({ mode: 'main', docKey: 1, pointIndexes: [0, 1], target: 2 }),
    caseBatchKey({ mode: 'refill', docKey: 1, pointIndexes: [0, 1], target: 2 }),
  );
});

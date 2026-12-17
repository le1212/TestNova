import assert from 'node:assert/strict';
import test from 'node:test';
import { looksTruncatedJson, salvageJsonArrayByKeys } from '../src/ai/client.js';
import { normalizeTestPointCollection, pickTestPointArray } from '../src/ai/caseDesign.js';

test('结构截断识别：未闭合的 JSON 不依赖 finish_reason=length 也能识别', () => {
  assert.equal(looksTruncatedJson('{"points":[{"point":"已闭合"},{"point":"未闭合'), true);
  assert.equal(looksTruncatedJson('{"points":[{"point":"已闭合"}'), true);
  assert.equal(looksTruncatedJson('{"points":[{"point":"a"}]}'), false);
  assert.equal(looksTruncatedJson('不是 JSON'), false);
});

test('截断抢救：兼容 testPoints 外层键并保留已闭合条目', () => {
  const raw = '{"requirementId":3869,"testPoints":[{"title":"第一条","steps":["进入分类页"],"expected":["显示正常"]},{"title":"第二条","steps":';
  const values = salvageJsonArrayByKeys(raw, ['points', 'test_points', 'testPoints']);
  assert.equal(values.length, 1);
  assert.deepEqual(pickTestPointArray({ testPoints: values }), values);
});

test('测试点归一化：兼容测试点 API 形状，steps/expected 数组不丢内容', () => {
  const points = normalizeTestPointCollection([
    {
      id: 'TP-01',
      title: '会员菜品展示',
      dimension: '会员展示',
      priority: 'P1',
      preconditions: ['已登录会员账号', '标题超过 2 行'],
      steps: ['进入分类页', '查看目标菜品行'],
      expected: ['显示会员价', '标题最多 2 行'],
      note: '会员价差异规则待产品确认',
    },
  ]);
  assert.equal(points.length, 1);
  assert.equal(points[0].point, '会员菜品展示');
  assert.equal(points[0].category, '功能');
  assert.equal(points[0].priority, 'P1');
  assert.equal(points[0].precondition, '1. 已登录会员账号\n2. 标题超过 2 行');
  assert.equal(points[0].method, '1. 进入分类页\n2. 查看目标菜品行');
  assert.match(points[0].expected || '', /^1\. 显示会员价\n2\. 标题最多 2 行$/);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  expectedStructureIssue,
  formatExpectedBySteps,
  normalizeExpectedBySteps,
  normalizeExpectedForImport,
  repairFlattenedExpectedGroups,
} from '../src/ai/caseExpectation.js';

test('flat numbered expected lines are grouped by step when counts match', () => {
  const result = normalizeExpectedBySteps('1. 进入首页\n2. 点击登录\n3. 登录成功', ['进入首页', '点击登录', '登录成功']);
  assert.equal(result.issue, null);
  assert.equal(result.expected, formatExpectedBySteps(['进入首页', '点击登录', '登录成功']));
  assert.match(result.expected, /^步骤1预期：/);
  assert.match(result.expected, /步骤3预期：/);
});

test('inline numbered expected is grouped by step when counts match', () => {
  const result = normalizeExpectedBySteps('1. 显示首页；2. 弹出登录弹窗；3. 登录成功', ['进入首页', '点击登录', '完成登录']);
  assert.equal(result.issue, null);
  assert.equal((result.expected.match(/^步骤\d+预期：/gm) || []).length, 3);
});

test('already grouped expected with matching step numbers is preserved', () => {
  const expected = '步骤1预期：\n- 进入首页\n步骤2预期：\n- 登录成功';
  const result = normalizeExpectedBySteps(expected, ['进入首页', '登录']);
  assert.equal(result.issue, null);
  assert.equal(result.expected, expected);
});

test('mismatched expected count keeps original text and reports an issue', () => {
  const result = normalizeExpectedBySteps('1. 进入首页\n2. 点击登录\n3. 登录成功\n4. 进入个人中心', ['进入首页', '点击登录', '登录成功']);
  assert.equal(result.expected, '1. 进入首页\n2. 点击登录\n3. 登录成功\n4. 进入个人中心');
  assert.match(result.issue || '', /预期结果条数与步骤数不一致/);
  assert.match(expectedStructureIssue(result.expected, 3) || '', /预期结果条数与步骤数不一致/);
});

test('single-step single paragraph expected is grouped', () => {
  const result = normalizeExpectedBySteps('页面展示成功提示', ['提交表单']);
  assert.equal(result.issue, null);
  assert.equal(result.expected, '步骤1预期：\n- 页面展示成功提示');
});

test('import keeps grouped expected as-is even when group count mismatches steps', () => {
  const grouped = '步骤1预期：\n- 进入首页\n步骤2预期：\n- 登录成功';
  assert.equal(normalizeExpectedForImport(grouped, ['进入首页']), grouped);
});

test('import converts flat numbered expected to groups when counts match steps', () => {
  const result = normalizeExpectedForImport('1. 进入首页\n2. 点击登录', ['进入首页', '点击登录']);
  assert.equal(result, formatExpectedBySteps(['进入首页', '点击登录']));
});

test('import falls back to numbered list when flat count mismatches steps', () => {
  const result = normalizeExpectedForImport('1. 进入首页\n2. 点击登录\n3. 登录成功', ['进入首页']);
  assert.equal(result, '1. 进入首页\n2. 点击登录\n3. 登录成功');
});

test('import falls back to numbered list for non-grouped free text', () => {
  assert.equal(normalizeExpectedForImport('登录成功；跳转首页', []), '1. 登录成功\n2. 跳转首页');
  assert.equal(normalizeExpectedForImport('', []), '');
});

test('repair restores flattened grouped expected with exact fingerprint', () => {
  const flattened = '1. 步骤1预期：\n2. 页面从默认入口正常进入历史对话记录列表页\n3. 不出现登录失效或权限拦截\n4. 步骤2预期：\n5. 历史记录列表区域未渲染任何记录条目';
  const restored = repairFlattenedExpectedGroups(flattened);
  assert.equal(
    restored,
    '步骤1预期：\n- 页面从默认入口正常进入历史对话记录列表页\n- 不出现登录失效或权限拦截\n步骤2预期：\n- 历史记录列表区域未渲染任何记录条目'
  );
});

test('repair leaves normal flat numbered expected untouched', () => {
  assert.equal(repairFlattenedExpectedGroups('1. 登录成功\n2. 跳转首页'), null);
});

test('repair leaves plain grouped expected untouched (idempotent)', () => {
  const grouped = '步骤1预期：\n- 登录成功\n步骤2预期：\n- 跳转首页';
  assert.equal(repairFlattenedExpectedGroups(grouped), null);
});

test('repair rejects items before the first group head or empty groups', () => {
  assert.equal(repairFlattenedExpectedGroups('1. 前置说明\n2. 步骤1预期：\n3. 登录成功'), null);
  assert.equal(repairFlattenedExpectedGroups('1. 步骤1预期：\n2. 步骤2预期：\n3. 登录成功'), null);
  assert.equal(repairFlattenedExpectedGroups('1. 步骤1预期：'), null);
});

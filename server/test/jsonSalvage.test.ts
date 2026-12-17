/**
 * 截断抢救：模型输出撞到 max_tokens 时，已闭合的数组元素仍是合法 JSON，
 * 必须能从截断文本里救回来；半截元素与字符串里的括号不能误判。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.chdir(mkdtempSync(join(tmpdir(), 'tcm-json-salvage-')));

const { salvageJsonArray } = await import('../src/ai/client.js');

test('截断抢救：保留完整对象，丢弃未闭合的尾部', () => {
  const truncated = '{"points":[{"point":"A","category":"功能"},{"point":"B","category":"边界"},{"point":"C","category":"功';
  assert.deepEqual(salvageJsonArray(truncated, 'points'), [
    { point: 'A', category: '功能' },
    { point: 'B', category: '边界' },
  ]);
});

test('截断抢救：字符串内的括号与转义引号不破坏元素边界', () => {
  const truncated = '{"points":[{"point":"含 } 和 ] 的文本 \\"引号\\"","ok":true},{"point":"半';
  assert.deepEqual(salvageJsonArray(truncated, 'points'), [{ point: '含 } 和 ] 的文本 "引号"', ok: true }]);
});

test('截断抢救：兼容 markdown 代码块与数组已正常闭合的响应', () => {
  const fenced = '```json\n{"points":[{"point":"A"},{"point":"B"}]}\n```';
  assert.deepEqual(salvageJsonArray(fenced, 'points'), [{ point: 'A' }, { point: 'B' }]);
});

test('截断抢救：缺键或没有数组时返回空数组', () => {
  assert.deepEqual(salvageJsonArray('{"other":[{"a":1}]}', 'points'), []);
  assert.deepEqual(salvageJsonArray('{"points":"not-an-array"}', 'points'), []);
  assert.deepEqual(salvageJsonArray('', 'points'), []);
});

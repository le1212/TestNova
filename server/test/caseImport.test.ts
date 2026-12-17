import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFile, splitSteps } from '../src/modules/cases/index.js';

test('splitSteps strips leading numbering from array steps to avoid duplicate list indices', () => {
  assert.deepEqual(
    splitSteps(['1. 填写姓名、手机号', '2、性别保持不选', '（3）点击「保存」', '  4) 提交  ']),
    ['填写姓名、手机号', '性别保持不选', '点击「保存」', '提交'],
  );
});

test('splitSteps keeps step content that is not a leading index', () => {
  assert.deepEqual(
    splitSteps(['验证 1.5 倍速播放', '手机号 13800000001 可登录']),
    ['验证 1.5 倍速播放', '手机号 13800000001 可登录'],
  );
});

test('splitSteps splits multi-line text and strips numbering like the array path', () => {
  assert.deepEqual(
    splitSteps('1. 打开页面\n2. 点击保存\n- 校验结果'),
    ['打开页面', '点击保存', '校验结果'],
  );
});

test('splitSteps drops empty entries', () => {
  assert.deepEqual(splitSteps(['1. 打开页面', '', '   ']), ['打开页面']);
  assert.deepEqual(splitSteps(''), []);
  assert.deepEqual(splitSteps(null), []);
});

test('parseFile 同步入口对 .xmind 给出明确指引（防御契约：正常链路由路由层异步分派）', () => {
  const parsed = parseFile('用例.xmind', Buffer.from(''));
  assert.equal(parsed.rawRows.length, 0);
  assert.ok(parsed.errors[0].message.includes('xmind 文件请通过解析接口上传'), parsed.errors[0].message);
});

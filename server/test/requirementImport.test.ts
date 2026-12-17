import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMarkdownRequirements, parseRequirementCsv } from '../src/modules/requirements/index.js';

test('requirement CSV parser normalizes supported column aliases', () => {
  const result = parseRequirementCsv(Buffer.from([
    'feature name,desc,priority,module',
    'Login,Users can sign in,P1,Account',
  ].join('\n')));

  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.points, [{
    title: 'Login',
    description: 'Users can sign in',
    priority: 'P1',
    category: 'Account',
    code: '',
  }]);
});

test('requirement Markdown parser keeps lower-level rules with their feature', () => {
  const points = parseMarkdownRequirements([
    '## Account',
    '### Login',
    'Users can sign in with a password.',
    '#### Validation',
    'Passwords are required.',
  ].join('\n'));

  assert.equal(points.length, 1);
  assert.equal(points[0].title, 'Login');
  assert.equal(points[0].category, 'Account');
  assert.match(points[0].description, /Passwords are required/);
});

test('requirement Markdown 解析跳过文档说明类章节（版本与冲突裁决/标记含义等）', () => {
  const points = parseMarkdownRequirements([
    '# 男性健康商城小程序 V1.0 需求文档',
    '## 0. 使用说明',
    '本文档由两份源文件整理合并而成。',
    '## 0.2 版本与冲突裁决',
    '1. PRD 是正式基准。',
    '## 0.3 标记含义',
    '【P0】表示最高优先级。',
    '## 附录 C 待确认事项与需求缺口',
    '待确认内容。',
    '## 二、登录',
    '支持手机号验证码登录。',
  ].join('\n'));

  assert.equal(points.length, 1);
  assert.equal(points[0].title, '二、登录');
  assert.match(points[0].description, /支持手机号验证码登录/);
});

test('requirement Markdown 表格块转成「字段：值」可读文本，不再残留竖线源码', () => {
  const points = parseMarkdownRequirements([
    '## 二、页面元素',
    '### 3.1 登录页面初始状态',
    '| 编号 | 测试需求 | 预期结果 |',
    '|------|----------|----------|',
    '| TC01 | 页面展示欢迎标题 | 标题文案为「欢迎使用」 |',
    '| TC02 | 账号输入框默认获取焦点 | 输入框边框高亮 |',
    '',
    '- 页面加载完成后请求验证码倒计时',
  ].join('\r\n'));

  assert.equal(points.length, 1);
  const description = points[0].description;
  assert.equal(description.includes('|'), false);
  assert.match(description, /编号：TC01；测试需求：页面展示欢迎标题；预期结果：标题文案为「欢迎使用」/);
  assert.match(description, /编号：TC02；测试需求：账号输入框默认获取焦点；预期结果：输入框边框高亮/);
  assert.match(description, /页面加载完成后请求验证码倒计时/);
});

test('表格转写兼容加粗表头与转义竖线', () => {
  // GFM 语义：单元格里的 \| 渲染为普通竖线字符；反斜杠按规范去掉，且不切开单元格
  const points = parseMarkdownRequirements([
    '### 字段说明',
    '| **字段** | 说明 |',
    '|------|------|',
    `| 账号 | 支持${String.fromCharCode(92)}|分隔的多值输入 |`,
  ].join('\n'));

  const description = points[0].description;
  assert.equal(description.includes('|------'), false);
  const dataLine = description.split('\n').find((line) => line.includes('账号'));
  assert.equal(dataLine, '字段：账号；说明：支持|分隔的多值输入');
});

test('没有分隔行的竖线内容不按表格改写', () => {
  const points = parseMarkdownRequirements([
    '### 备注行',
    '| 这只是一段含竖线的文本 | 不是表格 |',
  ].join('\n'));

  assert.match(points[0].description, /这只是一段含竖线的文本/);
});

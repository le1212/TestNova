import test from 'node:test';
import assert from 'node:assert/strict';
import { applyRequirementOutline } from '../src/modules/requirements/index.js';

/** 与阅读器（web/src/features/requirements/sections.ts）一致的标题判定：只认 # 开头的行 */
const HEADING_RE = /^(#{1,6})\s+\S/;

/** 加性校验：整理只允许在行首插入标题标记，其余内容逐字节保留、行数不变 */
function assertAdditive(input: string, text: string) {
  const before = input.split('\n');
  const after = text.split('\n');
  assert.equal(after.length, before.length, '行数不能变化');
  after.forEach((line, index) => {
    const original = before[index];
    if (line === original) return;
    const marker = line.slice(0, line.length - original.length);
    assert.ok(line.endsWith(original), `第 ${index + 1} 行内容被改写`);
    assert.match(marker, /^#{1,6} $/, `第 ${index + 1} 行只允许插入标题标记`);
  });
}

test('按中文序号与多级编号自动整理出章节层级，且幂等', () => {
  const input = [
    '一、登录',
    '1.1 手机号登录',
    '支持手机号 + 验证码登录，验证码 5 分钟有效。',
    '1.2 账号密码登录',
    '支持账号密码登录。',
    '二、订单',
    '2.1 下单',
    '支持下单与取消。',
  ].join('\n');

  const outline = applyRequirementOutline(input);

  assertAdditive(input, outline.text);
  assert.equal(outline.inserted, 5);
  assert.equal(outline.section_count, 5);
  assert.deepEqual(outline.rules, ['cn-chapter', 'numbered']);
  assert.deepEqual(outline.text.split('\n'), [
    '## 一、登录',
    '### 1.1 手机号登录',
    '支持手机号 + 验证码登录，验证码 5 分钟有效。',
    '### 1.2 账号密码登录',
    '支持账号密码登录。',
    '## 二、订单',
    '### 2.1 下单',
    '支持下单与取消。',
  ]);
  // 章节清单供保存前核对：层级 + 标题 + 是否本次新增
  assert.deepEqual(outline.headings[0], { level: 2, title: '一、登录', created: true });
  assert.deepEqual(outline.headings[4], { level: 3, title: '2.1 下单', created: true });

  // 幂等：整理过的原文再整理一次逐字节不变（否则每次保存都会被判定为原文变更）
  const again = applyRequirementOutline(outline.text);
  assert.equal(again.inserted, 0);
  assert.equal(again.text, outline.text);
  assert.equal(again.section_count, 5);
});

test('已含 Markdown 标题的原文不做二次整理', () => {
  const input = ['# 需求基线', '## 登录', '支持手机号登录。'].join('\n');
  const outline = applyRequirementOutline(input);

  assert.equal(outline.inserted, 0);
  assert.equal(outline.text, input);
  assert.equal(outline.section_count, 2);
  assert.deepEqual(outline.rules, []);
  assert.deepEqual(outline.headings.map((item) => item.created), [false, false]);
});

test('括号序号按子章节整理', () => {
  const input = ['## 登录', '（一）手机号登录', '支持验证码登录。', '（二）账号密码登录', '支持密码登录。'].join('\n');
  const outline = applyRequirementOutline(input);

  assertAdditive(input, outline.text);
  assert.equal(outline.inserted, 2);
  assert.equal(outline.text.split('\n')[1], '### （一）手机号登录');
  assert.equal(outline.text.split('\n')[3], '### （二）账号密码登录');
});

test('编号项带正文时成为章节，同一编号块内层级一致', () => {
  const input = ['一、登录', '1. 手机号登录', '支持验证码登录。', '2. 账号密码登录', '支持密码登录。'].join('\n');
  const outline = applyRequirementOutline(input);

  assertAdditive(input, outline.text);
  assert.equal(outline.inserted, 3);
  assert.deepEqual(outline.text.split('\n'), [
    '## 一、登录',
    '### 1. 手机号登录',
    '支持验证码登录。',
    '### 2. 账号密码登录',
    '支持密码登录。',
  ]);
});

test('没有正文的编号清单不被当成章节（步骤清单一类）', () => {
  const input = ['操作流程如下：', '1. 打开登录页', '2. 输入手机号', '3. 点击登录'].join('\n');
  const outline = applyRequirementOutline(input);

  assert.equal(outline.inserted, 0);
  assert.equal(outline.text, input);
});

test('独立成行的短标题成为章节，正文长句不参与', () => {
  const input = ['登录模块', '', '支持手机号验证码登录，验证码 5 分钟有效。', '', '订单模块', '', '支持下单与取消。'].join('\n');
  const outline = applyRequirementOutline(input);

  assertAdditive(input, outline.text);
  assert.equal(outline.inserted, 2);
  assert.deepEqual(outline.rules, ['standalone']);
  assert.equal(outline.text.split('\n')[0], '## 登录模块');
  assert.equal(outline.text.split('\n')[4], '## 订单模块');
});

test('表格与代码块内容不参与标题判定', () => {
  const input = [
    '## 字段说明',
    '| 1. 编号 | 说明 |',
    '|------|------|',
    '| 一、账号 | 手机号 |',
    '',
    '```',
    '1.1 这不是标题',
    '```',
    '- 1. 列表项不是标题',
  ].join('\n');
  const outline = applyRequirementOutline(input);

  assert.equal(outline.inserted, 0);
  assert.equal(outline.text, input);
});

test('无编号无短标题的散文保持原样', () => {
  const input = '登录模块支持手机号验证码登录，验证码 5 分钟有效。\n订单模块支持下单与取消。';
  const outline = applyRequirementOutline(input);

  assert.equal(outline.inserted, 0);
  assert.equal(outline.text, input);
  assert.equal(outline.section_count, 0);
});

test('保留原文换行风格与逐字内容', () => {
  const input = '一、登录\r\n支持手机号登录。\r\n';
  const outline = applyRequirementOutline(input);

  assert.equal(outline.text, '## 一、登录\r\n支持手机号登录。\r\n');
  assert.equal(outline.inserted, 1);
});

test('异常文本命中新增上限后停止整理并如实上报', () => {
  const lines: string[] = [];
  for (let index = 1; index <= 500; index++) lines.push(`${index}. 支持能力 ${index}`, `第 ${index} 项说明。`);
  const input = lines.join('\n');

  const outline = applyRequirementOutline(input);

  assert.equal(outline.truncated, true);
  assert.equal(outline.inserted, 400);
  assert.equal(outline.text.split('\n').length, lines.length);
  assertAdditive(input, outline.text);
  // 清单上报另有上限：截断的是清单，章节数与原文不受影响
  assert.equal(outline.headings.length, 100);
  assert.equal(outline.headings_truncated, true);

  // 截断不得破坏幂等：整理过的原文再整理一次必须零新增、逐字节不变，
  // 否则第二次保存会被判定为「原文变更」而反复触发重新索引与批注漂移
  const again = applyRequirementOutline(outline.text);
  assert.equal(again.inserted, 0);
  assert.equal(again.text, outline.text);
  assert.equal(again.truncated, true);
});

/** 随机组合的片段池：覆盖各种编号、层级、正文句子与必须被忽略的行（表格/围栏/引用/列表/分隔线） */
const FUZZ_FRAGMENTS = [
  '一、登录', '二．订单', '第 3 章 支付', '第2步 账号验证', '（一）手机号登录', '(1) 账号密码',
  '1.1 手机号登录', '1.2 账号密码登录', '10.1 报表', '2024.10 发布说明', '3.5 秒后自动登录', '7 天无理由退货',
  '1. 支持手机号登录', '2. 支持密码登录', '3. 点击登录', '100、备注行',
  '登录模块', '订单模块', '操作流程如下：', '注意：验证码 5 分钟有效', '支持手机号验证码登录。',
  '# 需求基线', '## 登录', '### 手机号登录', '#### 验证码校验', '#标题', '##登录',
  '| 1. 编号 | 说明 |', '|------|------|', '| 一、账号 | 手机号 |',
  '```', '```ts', '1.1 这不是标题', '- 1. 列表项', '* 强调', '***', '---', '> 一、引用', '', '',
];

/**
 * 不变量：整理只插入标题标记（加性）、重复整理逐字节不变（幂等）、
 * 上报的章节数等于阅读器会切出的标题行数（预览与阅读器一致）。
 */
test('随机组合下加性、幂等与章节计数一致', () => {
  let seed = 20260917;
  const random = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  for (let round = 0; round < 2000; round++) {
    const count = 1 + Math.floor(random() * 40);
    const lines: string[] = [];
    for (let index = 0; index < count; index++) lines.push(FUZZ_FRAGMENTS[Math.floor(random() * FUZZ_FRAGMENTS.length)]);
    const input = lines.join(random() < 0.3 ? '\r\n' : '\n');

    const once = applyRequirementOutline(input);
    assertAdditive(input, once.text);
    assert.equal(
      once.section_count,
      once.text.split('\n').filter((line) => HEADING_RE.test(line)).length,
      `第 ${round} 轮：章节数与输出里的标题行数不一致`
    );

    const twice = applyRequirementOutline(once.text);
    assert.equal(twice.inserted, 0, `第 ${round} 轮：二次整理又插入了 ${twice.inserted} 个标题`);
    assert.equal(twice.text, once.text, `第 ${round} 轮：二次整理改动了文本`);
    assert.equal(twice.section_count, once.section_count, `第 ${round} 轮：章节数漂移`);
  }
});

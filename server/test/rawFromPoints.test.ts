import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRawFromPoints } from '../src/modules/requirements/index.js';

test('每个需求点一节：标题成章节、描述为正文、概述作导语', () => {
  const { text, section_count } = buildRawFromPoints(
    { description: '员工端登录模块的需求基线。' },
    [
      { title: '手机号登录', description: '支持手机号 + 验证码登录，验证码 5 分钟有效。' },
      { title: '第三方登录', description: '支持微信扫码登录。' },
    ]
  );
  assert.equal(text, [
    '员工端登录模块的需求基线。',
    '## 手机号登录',
    '支持手机号 + 验证码登录，验证码 5 分钟有效。',
    '## 第三方登录',
    '支持微信扫码登录。',
  ].join('\n\n'));
  assert.equal(section_count, 2);
});

test('空描述只保留标题行，空概述不产生导语', () => {
  const { text, section_count } = buildRawFromPoints(
    { description: '  ' },
    [
      { title: '订单导出', description: null },
      { title: '订单导入', description: '  ' },
    ]
  );
  assert.equal(text, '## 订单导出\n\n## 订单导入');
  assert.equal(section_count, 2);
});

test('标题与描述各自去首尾空白，标题为空的点跳过且不计入章节数', () => {
  const { text, section_count } = buildRawFromPoints(
    {},
    [
      { title: '  权限管理  ', description: ' 仅管理员可配置角色。 ' },
      { title: '   ', description: '描述再长也不生成章节' },
    ]
  );
  assert.equal(text, '## 权限管理\n\n仅管理员可配置角色。');
  assert.equal(section_count, 1);
});

test('没有可用需求点时返回空串，调用方据此拒绝生成', () => {
  assert.deepEqual(buildRawFromPoints({ description: '概述' }, []), { text: '', section_count: 0 });
  assert.deepEqual(buildRawFromPoints({}, [{ title: '', description: 'x' }]), { text: '', section_count: 0 });
});

test('确定性：同一份输入重复生成结果逐字节相同', () => {
  const points = [
    { title: '登录', description: '账密登录' },
    { title: '登出', description: '清除会话' },
  ];
  assert.equal(buildRawFromPoints({ description: 'd' }, points).text, buildRawFromPoints({ description: 'd' }, points).text);
});

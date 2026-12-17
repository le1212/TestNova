/**
 * 生成用例事实校验：数值截断、断言方向冲突、归属存疑、判定不唯一。
 * 事实问题默认不勾选导入，必须人工确认；这里锁定四类判定的最小契约。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.chdir(mkdtempSync(join(tmpdir(), 'tcm-case-assess-')));

const { assessGeneratedCase } = await import('../src/ai/caseDesign.js');

const baseCase = {
  title: '订单管理已取消订单详情-选中已取消订单后展示三块信息',
  precondition: '1. 已登录运营管理端\n2. 已进入订单管理页',
  steps: ['在列表中选中已取消订单', '查看右侧商品、订单、顾客三块信息', '核对各字段取值'],
  expected: '1. 该行呈选中态\n2. 右侧展示商品信息、订单信息、顾客信息\n3. 字段取值与订单一致',
};

test('入口缺失：前置与首步都没有登录/进入类动作要提示', () => {
  const missing = assessGeneratedCase(
    {
      title: '分类页加购-数量达库存上限后不可继续增加',
      precondition: '菜品默认加号状态，库存为3',
      steps: ['点击加号至数量3', '再次点击加号', '观察数量与购物袋'],
      expected: '1. 数量保持3\n2. 购物袋数量为3\n3. 不出现超过库存的值',
    },
    '详细',
    null,
  );
  assert.ok(missing.issues.some((issue) => issue.includes('前置缺少入口路径')));

  const ok = assessGeneratedCase(
    {
      ...baseCase,
      precondition: '菜品默认加号状态，库存为3',
      steps: ['进入分类页找到目标菜品', '点击加号至数量3', '观察数量与购物袋'],
    },
    '详细',
    null,
  );
  assert.ok(!ok.issues.some((issue) => issue.includes('前置缺少入口路径')));
});

test('数值截断：原文时间在用例里丢了末两位要标记', () => {
  const result = assessGeneratedCase(
    { ...baseCase, expected: '1. 选中订单\n2. 订单信息列显示下单时间 2026-09-13 00:44:' },
    '详细',
    { point: '订单信息列展示下单时间', expected: '下单时间 2026-09-13 00:44:55' },
  );
  assert.ok(result.blocking.some((issue) => issue.startsWith('数值截断')));
});

test('数值截断：金额格式化差异（88.90 vs 88.99/88.00）不算截断', () => {
  const result = assessGeneratedCase(
    {
      ...baseCase,
      title: '分类页价格去尾零规则异常边界',
      expected: '1. 88.00元显示88元\n2. 88.99元显示88.99元\n3. 不显示多余0',
    },
    '详细',
    { point: '分类页价格去尾零规则', expected: '88.90元显示88.9元' },
  );
  assert.deepEqual(result.blocking.filter((issue) => issue.startsWith('数值截断')), []);
});

test('数值截断：同一天另一个时间点（00:45 而非 00:44）不算截断', () => {
  const result = assessGeneratedCase(
    { ...baseCase, expected: '1. 订单信息列显示下单时间 2026-09-13 00:45:00' },
    '详细',
    { point: '订单信息列展示下单时间', expected: '下单时间 2026-09-13 00:44:55' },
  );
  assert.deepEqual(result.blocking.filter((issue) => issue.startsWith('数值截断')), []);
});

test('断言方向冲突：原文默认「预定」高亮，用例写成「堂食」高亮要标记', () => {
  const result = assessGeneratedCase(
    { ...baseCase, expected: '1. 右上角「堂食」「预定」两个入口按钮，默认高亮为「堂食」\n2. 选中订单后详情区展示三块信息' },
    '详细',
    { point: '选中已取消订单后展示详情' },
    { sourceText: '右上角提供「堂食」「预定」两个入口按钮，其中「预定」为当前高亮状态。' },
  );
  assert.ok(result.blocking.some((issue) => issue.startsWith('事实冲突')));
});

test('归属存疑：用例内容与所引用测试点完全无关要标记', () => {
  const result = assessGeneratedCase(
    { ...baseCase, title: '重置按钮清空当前未保存的上传内容', steps: ['点击重置按钮', '查看上传区'], expected: '1. 上传内容被清空\n2. 页面回到初始态' },
    '详细',
    { point: '消费规则上传合法格式图片-占位框填充图片', expected: '上传 png 后占位框被填充' },
  );
  assert.ok(result.blocking.some((issue) => issue.startsWith('归属存疑')));
});

test('判定不唯一：二选一或按实际表述要标记', () => {
  const result = assessGeneratedCase(
    { ...baseCase, expected: '1. 列表不返回订单，为空或不含该手机号订单项\n2. 详情区不展示其他订单' },
    '详细',
    { point: '手机号搜索失败时列表不返回订单' },
  );
  assert.ok(result.blocking.some((issue) => issue.startsWith('判定不唯一')));
});

test('正常用例：事实校验不产生 blocking', () => {
  const result = assessGeneratedCase(
    baseCase,
    '详细',
    { point: '选中已取消订单后展示商品、订单、顾客三块信息', expected: '右侧展示三块信息且字段与订单一致' },
    { sourceText: '右侧详情区展示该订单的商品信息、订单信息与顾客信息。' },
  );
  assert.deepEqual(result.blocking, []);
});

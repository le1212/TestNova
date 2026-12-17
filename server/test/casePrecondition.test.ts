import assert from 'node:assert/strict';
import test from 'node:test';
import { ensureCasePrecondition } from '../src/ai/caseDesign.js';

test('explicit precondition is kept and numbered', () => {
  const value = ensureCasePrecondition('已登录系统\n已进入订单列表', { type: '功能' });
  assert.equal(value, '1. 已登录系统\n2. 已进入订单列表');
});

test('empty precondition falls back to the test point precondition', () => {
  const value = ensureCasePrecondition('', { pointPrecondition: '账号已登录，库存充足', type: '功能' });
  assert.match(value, /账号已登录/);
});

test('empty precondition without a point produces a type-aware entry path', () => {
  const functional = ensureCasePrecondition('', { type: '功能', target: '订单列表' });
  assert.match(functional, /从系统入口进入「订单列表」/);
  const api = ensureCasePrecondition('', { type: '接口' });
  assert.match(api, /鉴权凭据/);
  assert.doesNotMatch(api, /从系统入口/);
  const performance = ensureCasePrecondition('', { type: '性能' });
  assert.match(performance, /压测数据/);
});

test('前置只有数据/状态没写入口：按端自动补「已登录 + 进入被测页面」到第一条', () => {
  const value = ensureCasePrecondition('菜品默认加号状态，库存为3', {
    type: '功能',
    endpointName: '小程序端',
    feature: '分类页加购物袋',
  });
  assert.equal(value, '1. 已登录小程序并进入「分类页加购物袋」\n2. 菜品默认加号状态，库存为3');
});

test('前置已含入口语义（登录/进入/打开）时不重复注入', () => {
  const value = ensureCasePrecondition('已登录会员账号进入分类页，购物袋为空', { type: '功能', endpointName: '小程序端' });
  assert.equal(value, '已登录会员账号进入分类页，购物袋为空');
});

test('测试点前置缺入口时同样补注入；接口用例不注入入口', () => {
  const fromPoint = ensureCasePrecondition('', {
    pointPrecondition: '库存充足，购物袋为空',
    type: '功能',
    endpointName: '管理端',
    feature: '商品管理',
  });
  assert.match(fromPoint, /^1\. 已登录管理后台并进入「商品管理」/);
  const api = ensureCasePrecondition('已准备商品 id 1001 的库存数据', { type: '接口' });
  assert.doesNotMatch(api, /已登录/);
  assert.match(api, /已准备商品 id 1001/);
});

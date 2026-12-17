import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assessTestPointDesign, composeTestPointDetail, normalizeTestPointDesign, testPointDesignPromptText,
} from '../src/ai/testPointDesign.js';

test('结构化测试点：中文字段别名归一化并确定性拼装 detail', () => {
  const design = normalizeTestPointDesign({
    point: '手机号登录-11 位合法号码-登录成功',
    category: '边界值',
    technique: '边界值',
    priority: 'P1',
    前置条件: '1. 已注册手机号 13800138000\n2. 账号状态正常',
    方法: '输入手机号与正确密码，点击登录',
    测试数据: '11 位手机号 13800138000 / 密码 Abc12345',
    预期: '登录成功；跳转首页',
    原文依据: '支持手机号验证码/密码登录，手机号为 11 位',
    来源: '需求点#12',
  });
  assert.ok(design);
  assert.equal(design?.title, '手机号登录-11 位合法号码-登录成功');
  assert.equal(design?.priority, 'P1');
  assert.equal(design?.technique, '边界值');
  assert.match(design?.detail || '', /^方法：输入手机号与正确密码/);
  assert.match(design?.detail || '', /数据\/条件：11 位手机号/);
  assert.match(design?.detail || '', /预期：1\. 登录成功\n2\. 跳转首页/);
  assert.equal(assessTestPointDesign(design!).status, 'complete');
});

test('结构化测试点：兼容测试点 API 形状（title/steps/expected[]/preconditions/dimension/coverage）', () => {
  const design = normalizeTestPointDesign({
    title: '会员菜品展示与标题截断',
    dimension: '会员菜品展示',
    priority: 'P1',
    preconditions: ['已登录会员账号', '菜品标题超过 2 行'],
    steps: ['进入分类页', '查看目标菜品行'],
    expected: ['显示会员价与非会员价', '标题最多 2 行且超出显示省略号'],
    coverage: '会员/非会员字段展示',
  });
  assert.ok(design);
  assert.equal(design?.title, '会员菜品展示与标题截断');
  assert.equal(design?.priority, 'P1');
  assert.equal(design?.category, '会员菜品展示');
  assert.equal(design?.precondition, '1. 已登录会员账号\n2. 菜品标题超过 2 行');
  assert.equal(design?.method, '1. 进入分类页\n2. 查看目标菜品行');
  assert.match(design?.expected || '', /^1\. 显示会员价与非会员价\n2\. 标题最多 2 行且超出显示省略号$/);
});

test('结构化测试点：无结构化字段时保留历史 detail，不丢存量内容', () => {
  const design = normalizeTestPointDesign({
    point: '存量测试点',
    category: '功能',
    detail: '方法：打开页面；数据/条件：默认数据；预期：页面正常',
  });
  assert.equal(design?.detail, '方法：打开页面；数据/条件：默认数据；预期：页面正常');
});

test('详细度评估：含未确认占位或缺少原文依据时标记 incomplete', () => {
  const placeholder = assessTestPointDesign({
    title: '重置语义',
    category: '功能',
    method: '点击重置',
    test_data: '存在未保存内容',
    expected: '按产品语义清空或恢复已保存配置（语义待确认）',
    source_excerpt: '点击重置按钮',
  });
  assert.equal(placeholder.status, 'incomplete');
  assert.ok(placeholder.issues.includes('含未确认占位'));

  const noEvidence = assessTestPointDesign({
    title: '登录成功',
    category: '功能',
    method: '输入正确账号密码登录',
    test_data: '13800138000 / Abc12345',
    expected: '登录成功并跳转首页',
  });
  assert.equal(noEvidence.status, 'incomplete');
  assert.ok(noEvidence.issues.includes('缺少需求原文依据'));
  // 人工录入不强制原文依据：只有明确要求“AI 提取必须有据”时才计入缺口
  assert.equal(assessTestPointDesign({
    title: '登录成功',
    category: '功能',
    method: '输入正确账号密码登录',
    test_data: '13800138000 / Abc12345',
    expected: '登录成功并跳转首页',
  }, { requireEvidence: false }).status, 'complete');
});

test('详细度评估：结构化字段存在时，拼装 detail 不能掩盖缺失的预期/方法', () => {
  const design = normalizeTestPointDesign({
    point: '登录-缺少预期',
    category: '功能',
    method: '输入账号密码登录',
    source_excerpt: '支持账号密码登录',
  });
  assert.ok(design);
  const quality = assessTestPointDesign(design!);
  assert.equal(quality.status, 'incomplete');
  assert.ok(quality.issues.includes('缺少预期结果'));
});

test('生成 prompt 文本：只携带设计字段，不重复空字段', () => {
  const design = normalizeTestPointDesign({
    point: '订单确认页-库存不足-提交拦截',
    category: '异常',
    priority: 'P0',
    precondition: '购物车存在库存不足商品',
    method: '进入订单确认页点击提交',
    test_data: '库存 0 的商品',
    expected: '提交被拦截并提示库存不足',
    source_excerpt: '库存不足时禁止提交订单',
  });
  const text = testPointDesignPromptText(design!);
  assert.match(text, /^\[异常\/P0\] 订单确认页-库存不足-提交拦截/);
  assert.match(text, /前置条件：购物车存在库存不足商品/);
  assert.match(text, /方法：进入订单确认页点击提交/);
  assert.match(text, /数据\/条件：库存 0 的商品/);
  assert.match(text, /预期：提交被拦截并提示库存不足/);
  assert.match(text, /需求依据：库存不足时禁止提交订单/);
});

test('detail 拼装：有结构化字段时不采用模型自带的 detail，避免两套事实矛盾', () => {
  const design = normalizeTestPointDesign({
    point: '登录',
    category: '功能',
    method: '输入手机号登录',
    测试数据: '未注册手机号',
    预期: '提示账号不存在',
    detail: '方法：其他内容；数据/条件：其他；预期：其他',
  });
  assert.match(design?.detail || '', /数据\/条件：未注册手机号/);
  assert.doesNotMatch(design?.detail || '', /其他内容/);
});

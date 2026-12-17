import assert from 'node:assert/strict';
import test from 'node:test';
import { auditRequirementPoints } from '../src/modules/requirements/index.js';

function point(overrides: Partial<{ id: number; title: string; description: string; priority: string; category: string }> = {}) {
  return { id: 1, title: '支持手机号登录', description: '输入已注册手机号并获取验证码，验证码 5 分钟内有效，错误三次后锁定十分钟。', priority: 'P1', category: '登录', ...overrides };
}

function types(report: ReturnType<typeof auditRequirementPoints>) {
  return report.issues.map((issue) => `${issue.type}:${issue.severity}:${issue.point_id}`);
}

test('章节标题被识别为伪需求点（## 无子节点的解析特征）', () => {
  const report = auditRequirementPoints([
    point({ id: 1, title: '二、整体信息架构', description: '五业态页面树详见附录A。', category: '' }),
    point({ id: 2, title: '3.1 工作台-茶楼', description: '茶楼工作台提供查餐台、点餐台与订单入口，按门店过滤数据。', category: '三、功能需求' }),
  ]);
  // 伪需求点优先命中并短路，不再叠加引用/短描述等规则
  assert.deepEqual(types(report), ['pseudo_point:high:1']);
  assert.equal(report.by_severity.high, 1);
});

test('纯数字编号不是章节伪需求点', () => {
  const report = auditRequirementPoints([point({ id: 7, title: '3.2 点单', category: '' })]);
  assert.ok(!report.issues.some((issue) => issue.type === 'pseudo_point'));
  // category 为空仍会给出未分类提醒
  assert.ok(report.issues.some((issue) => issue.type === 'category_missing'));
});

test('描述只有「详见附录」时判为高严重度内容缺失', () => {
  const report = auditRequirementPoints([point({ id: 3, title: '会员等级规则', description: '详见附录A', category: '会员' })]);
  assert.deepEqual(types(report), ['dangling_reference:high:3']);
});

test('长描述中的引用降级为中严重度，且不再叠加短描述规则', () => {
  const long = `页面采用五业态页面树，核心模块包括工作台、动态、订单与会员。${'规则说明。'.repeat(20)}详见附录A。`;
  const report = auditRequirementPoints([point({ id: 4, description: long })]);
  assert.deepEqual(types(report), ['dangling_reference:medium:4']);
});

test('一条需求点塞多条规则时建议拆分', () => {
  const description = '手机号必填；验证码 6 位数字；错误三次锁定十分钟；锁定期间不允许重发；解锁后计数清零；管理员可手动解锁。';
  const report = auditRequirementPoints([point({ id: 5, description })]);
  assert.deepEqual(types(report), ['multi_rule:medium:5']);
});

test('同文档内去编号后同名判为疑似重复', () => {
  const report = auditRequirementPoints([
    point({ id: 10, title: '3.2 点单' }),
    point({ id: 11, title: '点单' }),
  ]);
  assert.equal(report.issues.filter((issue) => issue.type === 'duplicate_title').length, 2);
});

test('优先级几乎全是默认 P2 时给出文档级提醒', () => {
  const points = Array.from({ length: 12 }, (_, index) => point({ id: index + 1, priority: 'P2' }));
  const report = auditRequirementPoints(points);
  const docIssue = report.issues.find((issue) => issue.type === 'priority_default');
  assert.ok(docIssue);
  assert.equal(docIssue?.point_id, null);
  assert.equal(docIssue?.severity, 'low');
});

test('健康的需求点不产生误报', () => {
  const report = auditRequirementPoints([
    point({ id: 1, title: '支持手机号登录', description: '输入已注册手机号获取验证码，验证码 5 分钟内有效，连续错误三次锁定十分钟，锁定期间不可重发。' }),
    point({ id: 2, title: '3.1 工作台-茶楼', description: '茶楼工作台提供查餐台、点餐台与订单入口，按门店过滤数据。' }),
  ]);
  assert.deepEqual(report.issues, []);
  assert.equal(report.score, 100);
  assert.equal(report.flagged_points, 0);
});

test('汇总口径：严重度计数与得分单调下降', () => {
  const report = auditRequirementPoints([
    point({ id: 1, title: '二、整体信息架构', description: '详见附录A', category: '' }),
    point({ id: 2, title: '会员规则', description: '见附录', category: '会员' }),
    point({ id: 3, title: '短描述', description: '见下文', category: '' }),
  ]);
  assert.equal(report.by_severity.high + report.by_severity.medium + report.by_severity.low, report.issue_count);
  assert.ok(report.score < 100);
  assert.equal(report.total, 3);
});

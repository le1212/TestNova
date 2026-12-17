/**
 * 原型草稿分类归一化：业务模块名规则（去编号/引号、短模块允许与标题同名、页面名禁止当分类）。
 * 落库与存量回填共用同一口径，避免「首页」这类模块名被误判成页面名而留下未分类缺口。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.chdir(mkdtempSync(join(tmpdir(), 'tcm-proto-category-')));

const { fallbackProtoCategory, sanitizeProtoCategory, sanitizeProtoPriority } = await import('../src/ai/protoDoc.js');

test('分类归一化：去章节编号与引号', () => {
  assert.equal(sanitizeProtoCategory('一、订单', '订单列表'), '订单');
  assert.equal(sanitizeProtoCategory('「会员」', '会员列表'), '会员');
  assert.equal(sanitizeProtoCategory('（1）设置', '设置页'), '设置');
});

test('分类归一化：与标题同名的短模块名保留，页面名置空', () => {
  assert.equal(sanitizeProtoCategory('首页', '首页'), '首页');
  assert.equal(sanitizeProtoCategory('设置', '设置'), '设置');
  assert.equal(sanitizeProtoCategory('订单管理', '订单管理'), '');
  assert.equal(sanitizeProtoCategory('选择预定时间', '选择预定时间'), '');
});

test('分类归一化：空值与超长输入', () => {
  assert.equal(sanitizeProtoCategory('', '首页'), '');
  assert.equal(sanitizeProtoCategory(null, '首页'), '');
  assert.equal(sanitizeProtoCategory('业务模块名称超过二十个字符需要被截断处理', '首页').length, 20);
});

test('分类兜底：标题本身是短模块名时直接作为分类', () => {
  assert.equal(fallbackProtoCategory('首页'), '首页');
  assert.equal(fallbackProtoCategory('订单'), '订单');
  assert.equal(fallbackProtoCategory('选择预定时间'), '');
  assert.equal(fallbackProtoCategory('会员管理'), '');
  assert.equal(fallbackProtoCategory(''), '');
});

test('优先级归一化：只认 P0-P3，其余默认 P2', () => {
  assert.equal(sanitizeProtoPriority('p0'), 'P0');
  assert.equal(sanitizeProtoPriority(' P3 '), 'P3');
  assert.equal(sanitizeProtoPriority('P1'), 'P1');
  assert.equal(sanitizeProtoPriority('紧急'), 'P2');
  assert.equal(sanitizeProtoPriority(''), 'P2');
  assert.equal(sanitizeProtoPriority(null), 'P2');
});

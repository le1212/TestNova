import assert from 'node:assert/strict';
import test from 'node:test';
import { readPage, readPageSize } from '../src/http/pagination.js';

test('readPage：非法与非正数一律回退默认页，保证 OFFSET 是合法整数', () => {
  // SQLite 里 LIMIT -1 等于无上限、OFFSET NaN 直接抛 datatype mismatch，两者都必须挡在入库之前
  assert.equal(readPage(-1), 1);
  assert.equal(readPage(0), 1);
  assert.equal(readPage('abc'), 1);
  assert.equal(readPage(''), 1);
  assert.equal(readPage(Number.NaN), 1);
  assert.equal(readPage(Number.POSITIVE_INFINITY), 1);
  assert.equal(readPage(undefined), 1);
  assert.equal(readPage(null), 1);
  assert.equal(readPage(['1', '2']), 1);
  assert.equal(readPage(true), 1);
  assert.equal(readPage({}), 1);
});

test('readPage：合法页码保留，小数向下取整，自定义回退值生效', () => {
  assert.equal(readPage(3), 3);
  assert.equal(readPage('7'), 7);
  assert.equal(readPage(' 12 '), 12);
  assert.equal(readPage(2.9), 2);
  assert.equal(readPage(-1, 5), 5);
  assert.equal(readPage(1.5), 1);
});

test('readPageSize：负数不再变成 SQLite 的无上限查询', () => {
  const options = { fallback: 50, max: 100000 };
  assert.equal(readPageSize(-1, options), 50);
  assert.equal(readPageSize(-100000, options), 50);
  assert.equal(readPageSize(0, options), 50);
});

test('readPageSize：小数、NaN、非数字串回退默认值，超上限夹紧', () => {
  const options = { fallback: 50, max: 200 };
  assert.equal(readPageSize(50, options), 50);
  assert.equal(readPageSize('20', options), 20);
  assert.equal(readPageSize(2.5, options), 2);
  assert.equal(readPageSize(Number.NaN, options), 50);
  assert.equal(readPageSize('abc', options), 50);
  assert.equal(readPageSize('', options), 50);
  assert.equal(readPageSize(undefined, options), 50);
  assert.equal(readPageSize(1000, options), 200);
  assert.equal(readPageSize(1e9, options), 200);
});

test('readPageSize：1 是合法下限，回退值本身也受上限约束', () => {
  assert.equal(readPageSize(1, { fallback: 50, max: 200 }), 1);
  assert.equal(readPageSize(50, { fallback: 500, max: 200 }), 50, '显式传入的合法值只受上限夹紧');
  assert.equal(readPageSize('abc', { fallback: 500, max: 200 }), 200, '回退值也要落在上限内');
  assert.equal(readPageSize(0, { fallback: 0, max: 200 }), 1);
});

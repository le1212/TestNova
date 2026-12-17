import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { createAsyncDatabase } from '../src/db/async.js';
import { applyTestPointCaseLinks, previewTestPointCaseLinks } from '../src/services/testPointCaseLinking.js';

function createDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE requirements (id INTEGER PRIMARY KEY, project_id INTEGER, name TEXT);
    CREATE TABLE requirement_points (id INTEGER PRIMARY KEY, requirement_id INTEGER, title TEXT, sort INTEGER);
    CREATE TABLE test_points (id INTEGER PRIMARY KEY, requirement_id INTEGER, requirement_point_id INTEGER,
      title TEXT, expected TEXT, source_excerpt TEXT, detail TEXT);
    CREATE TABLE cases (id INTEGER PRIMARY KEY, project_id INTEGER, requirement_point_id INTEGER, scenario_id INTEGER,
      deleted_at TEXT, title TEXT, precondition TEXT, steps TEXT, expected TEXT);
    CREATE TABLE case_test_points (case_id INTEGER, test_point_id INTEGER, project_id INTEGER, source TEXT,
      PRIMARY KEY (case_id, test_point_id));
    INSERT INTO requirement_points (id, requirement_id, title, sort) VALUES
      (101, 25, '验证码登录', 1),
      (102, 25, '订单确认', 2);
    INSERT INTO test_points (id, requirement_id, requirement_point_id, title, expected, source_excerpt, detail) VALUES
      (201, 25, 101, '手机号验证码登录-6 位验证码校验成功', NULL, NULL, NULL),
      (202, 25, 102, '订单确认页店铺信息展示', NULL, NULL, NULL);
    INSERT INTO cases (id, project_id, requirement_point_id, scenario_id, deleted_at, title, precondition, steps, expected) VALUES
      (301, 18, 101, NULL, NULL, '手机号验证码登录-6 位验证码校验成功', '', '[]', '登录成功'),
      (302, 18, 102, NULL, NULL, '订单确认页店铺信息展示', '', '[]', '店铺信息正确');
  `);
  db.prepare('INSERT INTO requirements (id, project_id, name) VALUES (25, 18, ?)').run('私厨点单小程序 需求');
  return db;
}

test('测试点关联用例：预览只出同需求点候选，应用幂等且拒绝跨点关联', async () => {
  const db = createDb();
  const adb = createAsyncDatabase(db);
  const preview = await previewTestPointCaseLinks(adb, 18, 25, {});
  assert.equal(preview.scanned_test_points, 2);
  assert.equal(preview.scanned_cases, 2);
  assert.equal(preview.suggestions.length, 2);
  assert.ok(preview.suggestions.every((suggestion) => suggestion.similarity >= 0.45));

  const applied = await applyTestPointCaseLinks(adb, 18, 25, preview.suggestions);
  assert.equal(applied.linked, 2);
  assert.equal(applied.invalid.length, 0);
  const second = await applyTestPointCaseLinks(adb, 18, 25, preview.suggestions);
  assert.equal(second.linked, 0);

  const crossPoint = await applyTestPointCaseLinks(adb, 18, 25, [{ test_point_id: 201, case_id: 302 }]);
  assert.equal(crossPoint.linked, 0);
  assert.equal(crossPoint.invalid[0]?.reason, '用例与测试点不属于同一需求点');
});

test('测试点关联用例：已删除用例不作为候选，软删除后关联失效', async () => {
  const db = createDb();
  const adb = createAsyncDatabase(db);
  db.prepare(`UPDATE cases SET deleted_at = '2026-10-30 12:00:00' WHERE id = 301`).run();
  const preview = await previewTestPointCaseLinks(adb, 18, 25, { requirementPointId: 101 });
  assert.equal(preview.suggestions.length, 0);
});

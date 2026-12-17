/**
 * 质量摘要测试：指标计算口径、配置校验、投递范围（成员/项目）与「手动推送不占用定时当天额度」。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { createAsyncDatabase } from '../src/db/async.js';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import { seedRbac } from '../src/rbac.js';
import { buildProjectDigest, deliverQualityDigest, saveDigestSettings, getDigestSettings } from '../src/modules/settings/services/qualityDigest.js';

function createDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  runMigrations(db);
  db.prepare(`INSERT INTO users (id, username, password_hash, display_name, role, status) VALUES
    (1, 'admin', 'x', '管理员', 'admin', 'active'),
    (2, 'tester', 'x', '测试员', 'member', 'active')`).run();
  seedRbac(db);
  db.prepare(`INSERT INTO projects (id, name, code) VALUES (1, '演示项目', 'DEMO')`).run();
  const adminRoleId = (db.prepare(`SELECT id FROM roles WHERE code = 'project_admin'`).get() as any).id;
  db.prepare(`INSERT INTO project_members (project_id, user_id, role_id) VALUES (1, 1, ?), (1, 2, ?)`).run(adminRoleId, adminRoleId);
  db.prepare(`INSERT INTO requirements (id, project_id, name, version) VALUES (10, 1, '登录需求', 'v1')`).run();
  db.prepare(`INSERT INTO requirement_points (id, requirement_id, title, priority, status, sort) VALUES
    (100, 10, '账号密码登录', 'P0', 'open', 0),
    (101, 10, '短信登录', 'P1', 'open', 1)`).run();
  db.prepare(`INSERT INTO cases (id, project_id, title, priority, status, steps, expected, author) VALUES
    (1000, 1, '验证账号登录', 'P0', 'active', '[]', '', '管理员'),
    (1001, 1, '验证短信登录', 'P1', 'active', '[]', '', '管理员')`).run();
  db.prepare(`INSERT INTO versions (id, project_id, name, code) VALUES (5, 1, 'V1.0', 'V1')`).run();
  db.prepare(`INSERT INTO rounds (id, version_id, name) VALUES (50, 5, '冒烟轮')`).run();
  db.prepare(`INSERT INTO round_cases (round_id, case_id) VALUES (50, 1000), (50, 1001)`).run();
  db.prepare(`INSERT INTO exec_records (case_id, version_id, round_id, result, executor, executed_at) VALUES
    (1000, 5, 50, 'passed', '管理员', datetime('now','localtime')),
    (1001, 5, 50, 'failed', '管理员', datetime('now','localtime'))`).run();
  db.prepare(`INSERT INTO defects (id, project_id, defect_no, title, description, status, severity, priority, reporter_user_id) VALUES
    (70, 1, 'BUG-70', '登录白屏', '白屏', 'new', 'high', 'P0', 1),
    (71, 1, 'BUG-71', '短信收不到', '收不到', 'in_progress', 'medium', 'P1', 1),
    (72, 1, 'BUG-72', '样式错位', '错位', 'closed', 'low', 'P3', 1)`).run();
  // 用例覆盖：1000 覆盖需求点 100
  db.prepare(`UPDATE cases SET requirement_point_id = 100 WHERE id = 1000`).run();
  return db;
}

test('摘要指标：轮次进度/近24小时失败/未闭环缺陷分级/需求点覆盖', async () => {
  const db = createDatabase();
  const adb = createAsyncDatabase(db);
  const digest = await buildProjectDigest(adb, 1, new Date('2026-11-16T09:00:00'));
  assert.ok(digest);
  assert.equal(digest!.title, '质量摘要 · 演示项目');
  const text = digest!.content;
  assert.match(text, /冒烟轮 100%（2\/2）/);
  assert.match(text, /近 24 小时：失败 1 · 阻塞 0/);
  assert.match(text, /P0 1 · P1 1/);
  assert.match(text, /共 2/);
  // 只覆盖 1/2 需求点
  assert.match(text, /需求点覆盖：50%（1\/2）/);
  db.close();
});

test('投递：按项目成员落站内通知，手动推送不写定时日期', async () => {
  const db = createDatabase();
  const adb = createAsyncDatabase(db);
  const result = await deliverQualityDigest({ manual: true }, adb);
  assert.equal(result.projects, 1);
  assert.equal(result.recipients, 2);
  const rows = db.prepare(`SELECT user_id, project_id, type, title FROM notifications ORDER BY user_id`).all() as any[];
  assert.equal(rows.length, 2);
  assert.equal(rows[0].type, 'quality_digest');
  assert.equal(rows[0].project_id, 1);
  assert.match(rows[0].title, /质量摘要/);
  assert.equal(db.prepare(`SELECT value FROM settings WHERE key = 'digest.last_run_date'`).get(), undefined);
  db.close();
});

test('配置校验：时间格式非法拒绝，项目去重排序', async () => {
  const db = createDatabase();
  const adb = createAsyncDatabase(db);
  await assert.rejects(() => saveDigestSettings({ enabled: true, time: '25:00', project_ids: [] }, adb), /HH:mm/);
  const saved = await saveDigestSettings({ enabled: true, time: '09:30', project_ids: [1, 1, 1] }, adb);
  assert.equal(saved.time, '09:30');
  assert.deepEqual(saved.project_ids, [1]);
  const read = await getDigestSettings(adb);
  assert.equal(read.enabled, true);
  db.close();
});

test('项目范围：显式选择时只投递所选项目', async () => {
  const db = createDatabase();
  const adb = createAsyncDatabase(db);
  db.prepare(`INSERT INTO projects (id, name, code) VALUES (2, '其他项目', 'OTHER')`).run();
  await saveDigestSettings({ enabled: true, time: '09:00', project_ids: [2] }, adb);
  const result = await deliverQualityDigest({ manual: true }, adb);
  assert.equal(result.projects, 0, '项目 2 无成员，不投递');
  await saveDigestSettings({ enabled: true, time: '09:00', project_ids: [1] }, adb);
  assert.equal((await deliverQualityDigest({ manual: true }, adb)).projects, 1);
  db.close();
});

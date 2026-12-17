/**
 * 用例更新服务测试：部分更新（MCP）与全量更新（REST PUT）共用同一套 diff/留痕/编号口径。
 * 覆盖：部分更新保留未传入字段、非成员 404 同形、非负责人 403、涉及端归属校验、编号自动维护、操作留痕。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { createAsyncDatabase } from '../src/db/async.js';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import { seedRbac } from '../src/rbac.js';
import { bulkUpdateCases, updateCase, CaseUpdateError } from '../src/modules/cases/index.js';
import type { AuthedUser } from '../src/auth.js';

function createDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  runMigrations(db);
  db.prepare(`INSERT INTO users (id, username, password_hash, display_name, role, status) VALUES
    (1, 'admin', 'x', '管理员', 'admin', 'active'),
    (2, 'owner', 'x', '李四', 'member', 'active'),
    (3, 'tester', 'x', '王五', 'member', 'active'),
    (4, 'outsider', 'x', '赵六', 'member', 'active')`).run();
  seedRbac(db);
  db.prepare(`INSERT INTO projects (id, name, code) VALUES (1, '演示项目', 'DEMO')`).run();
  const adminRoleId = (db.prepare(`SELECT id FROM roles WHERE code = 'project_admin'`).get() as any).id;
  const testerRoleId = (db.prepare(`SELECT id FROM roles WHERE code = 'tester'`).get() as any).id;
  db.prepare(`INSERT INTO project_members (project_id, user_id, role_id) VALUES (1, 1, ?)`).run(adminRoleId);
  db.prepare(`INSERT INTO project_members (project_id, user_id, role_id) VALUES (1, 2, ?)`).run(adminRoleId);
  db.prepare(`INSERT INTO project_members (project_id, user_id, role_id) VALUES (1, 3, ?)`).run(testerRoleId);
  db.prepare(`INSERT INTO project_endpoints (id, project_id, endpoint_key, name, sort) VALUES (1, 1, 'web', 'Web 端', 0)`).run();
  db.prepare(`INSERT INTO modules (id, project_id, name) VALUES (10, 1, '登录模块')`).run();
  db.prepare(`INSERT INTO cases (id, project_id, module_id, title, priority, status, steps, expected, author, author_user_id)
     VALUES (1000, 1, 10, '验证账号登录', 'P1', 'active', '["打开登录页"]', '登录成功', '李四', 2)`).run();
  db.prepare(`INSERT INTO cases (id, project_id, module_id, title, priority, status, author, author_user_id, custom)
     VALUES (1001, 1, 10, '验证登出', 'P2', 'active', '李四', 2, '{"test_data":"旧数据","remark":"旧备注"}')`).run();
  return db;
}

const DISPLAY_NAMES: Record<number, string> = { 1: '管理员', 2: '李四', 3: '王五', 4: '赵六' };

function actor(id: number): AuthedUser {
  return { id, username: `u${id}`, display_name: DISPLAY_NAMES[id], role: 'member', session_version: 1 } as AuthedUser;
}

const ADMIN = { id: 1, username: 'admin', display_name: '管理员', role: 'admin', session_version: 1 } as AuthedUser;

test('部分更新：只改传入字段，其余保留', async () => {
const db = createDatabase();
  const adb = createAsyncDatabase(db);
  const result = await updateCase(adb, 1000, { priority: 'P0', steps: '打开首页\n输入账号' }, ADMIN, { partial: true });
  assert.equal(result.changes, 2);
  const row = db.prepare(`SELECT title, priority, status, steps, expected, author FROM cases WHERE id = 1000`).get() as any;
  assert.equal(row.title, '验证账号登录');
  assert.equal(row.priority, 'P0');
  assert.equal(row.status, 'active');
  assert.deepEqual(JSON.parse(row.steps), ['打开首页', '输入账号']);
  assert.equal(row.expected, '登录成功');
  db.close();
});

test('非成员按不存在同形拒绝，非负责人按 owner 拒绝', async () => {
const db = createDatabase();
  const adb = createAsyncDatabase(db);
  // 用户 4 不在项目里：与不存在同形 404
  await assert.rejects(
    () => updateCase(adb, 1000, { priority: 'P2' }, actor(4), { partial: true }),
    (error: unknown) => error instanceof CaseUpdateError && error.code === 'not_found',
  );
  // 用户 3 是测试工程师（有 case.write）但不是负责人：owner 拒绝
  await assert.rejects(
    () => updateCase(adb, 1000, { priority: 'P2' }, actor(3), { partial: true }),
    (error: unknown) => error instanceof CaseUpdateError && error.code === 'owner',
  );
  db.close();
});

test('涉及端归属校验与正常替换', async () => {
const db = createDatabase();
  const adb = createAsyncDatabase(db);
  await assert.rejects(
    () => updateCase(adb, 1000, { endpoint_ids: [999] }, ADMIN, { partial: true }),
    (error: unknown) => error instanceof CaseUpdateError && error.code === 'invalid',
  );
  await updateCase(adb, 1000, { endpoint_ids: [1] }, ADMIN, { partial: true });
  const endpoints = db.prepare(`SELECT endpoint_id FROM case_endpoints WHERE case_id = 1000`).all();
  assert.equal(endpoints.length, 1);
  db.close();
});

test('编号自动维护与操作留痕', async () => {
const db = createDatabase();
  const adb = createAsyncDatabase(db);
  await updateCase(adb, 1000, { priority: 'P0' }, ADMIN, { partial: true });
  const row = db.prepare(`SELECT external_id FROM cases WHERE id = 1000`).get() as any;
  // 编号基于注入测试库的项目编码 DEMO 与模块名「登录模块」，不再依赖全局库兜底
  assert.equal(row.external_id, 'DEMO-LOGIN-MOD-001000');
  const log = db.prepare(`SELECT summary FROM case_action_logs WHERE case_id = 1000 ORDER BY id DESC LIMIT 1`).get() as any;
  assert.match(log.summary, /优先级/);
  db.close();
});

test('全量更新：未传涉及端时保持原值，字段整体覆盖', async () => {
const db = createDatabase();
  const adb = createAsyncDatabase(db);
  db.prepare(`INSERT INTO case_endpoints (case_id, endpoint_id) VALUES (1000, 1)`).run();
  await updateCase(adb, 1000, {
    title: '全量覆盖后的标题',
    module_id: 10,
    priority: 'P2',
    type: '功能',
    status: 'active',
    precondition: '前置',
    steps: ['步骤一'],
    expected: '预期',
    tags: [],
    author: '李四',
  }, { id: 2, username: 'owner', display_name: '李四', role: 'member', session_version: 1 } as AuthedUser, { partial: false });
  const row = db.prepare(`SELECT title, steps, expected FROM cases WHERE id = 1000`).get() as any;
  assert.equal(row.title, '全量覆盖后的标题');
  assert.deepEqual(JSON.parse(row.steps), ['步骤一']);
  // 未传 endpoint_ids：原涉及端保持
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM case_endpoints WHERE case_id = 1000`).get().n, 1);
  db.close();
});

test('批量更新：同补丁应用到多条，未传字段保留', async () => {
const db = createDatabase();
  const adb = createAsyncDatabase(db);
  const result = await bulkUpdateCases(adb, [1000, 1001], { priority: 'P0', remark: '统一备注' }, ADMIN);
  assert.deepEqual(result.updated.sort(), [1000, 1001]);
  assert.deepEqual(result.unchanged, []);
  // 每条各 2 处变更（优先级 + 备注）；1000 的备注原为空也计入
  assert.equal(result.changes, 4);
  for (const id of [1000, 1001]) {
    const row = db.prepare(`SELECT priority, status, custom FROM cases WHERE id = ?`).get(id) as any;
    assert.equal(row.priority, 'P0');
    assert.equal(row.status, 'active');
    assert.equal(JSON.parse(row.custom).remark, '统一备注');
    const log = db.prepare(`SELECT summary FROM case_action_logs WHERE case_id = ? ORDER BY id DESC LIMIT 1`).get(id) as any;
    assert.match(log.summary, /优先级/);
  }
  db.close();
});

test('批量更新：重复 ID 去重，补丁为空或字段非法拒绝', async () => {
const db = createDatabase();
  const adb = createAsyncDatabase(db);
  await assert.rejects(
    () => bulkUpdateCases(adb, [], { priority: 'P0' }, ADMIN),
    (error: unknown) => error instanceof CaseUpdateError && error.code === 'invalid',
  );
  await assert.rejects(
    () => bulkUpdateCases(adb, [1000, 1000], {}, ADMIN),
    (error: unknown) => error instanceof CaseUpdateError && error.code === 'invalid',
  );
  await assert.rejects(
    () => bulkUpdateCases(adb, [1000], { priority: 'P9' }, ADMIN),
    (error: unknown) => error instanceof CaseUpdateError && error.code === 'invalid',
  );
  await assert.rejects(
    () => bulkUpdateCases(adb, [1000], { module_id: 0 }, ADMIN),
    (error: unknown) => error instanceof CaseUpdateError && error.code === 'invalid',
  );
  db.close();
});

test('批量更新：任一目标不存在/跨项目/非负责人整批拒绝且不写入', async () => {
const db = createDatabase();
  const adb = createAsyncDatabase(db);
  await assert.rejects(
    () => bulkUpdateCases(adb, [1000, 2000], { priority: 'P0' }, ADMIN),
    (error: unknown) => error instanceof CaseUpdateError && error.code === 'not_found',
  );
  // 非负责人：用户 3 有 case.write 但不是负责人 → owner 拒绝，整批不写入
  await assert.rejects(
    () => bulkUpdateCases(adb, [1000, 1001], { priority: 'P0' }, actor(3)),
    (error: unknown) => error instanceof CaseUpdateError && error.code === 'owner',
  );
  const row = db.prepare(`SELECT priority FROM cases WHERE id = 1000`).get() as any;
  assert.equal(row.priority, 'P1');
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM case_action_logs`).get().n, 0);
  db.close();
});

test('批量更新：无变化字段跳过，涉及端变更按条留痕', async () => {
const db = createDatabase();
  const adb = createAsyncDatabase(db);
  db.prepare(`INSERT INTO case_endpoints (case_id, endpoint_id) VALUES (1000, 1)`).run();
  // 1000 状态已是 active 且涉及端已是 [1] → 无变化；1001 涉及端从空 → [1] → 有变化
  const result = await bulkUpdateCases(adb, [1000, 1001], { status: 'active', endpoint_ids: [1] }, ADMIN);
  assert.deepEqual(result.updated, [1001]);
  assert.deepEqual(result.unchanged, [1000]);
  const endpoints = db.prepare(`SELECT endpoint_id FROM case_endpoints WHERE case_id = 1001 ORDER BY endpoint_id`).all();
  assert.deepEqual(endpoints.map((row: any) => row.endpoint_id), [1]);
  const log = db.prepare(`SELECT summary FROM case_action_logs WHERE case_id = 1001 ORDER BY id DESC LIMIT 1`).get() as any;
  assert.match(log.summary, /涉及端/);
  // 1000 无任何字段变化 → 不产生留痕
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM case_action_logs WHERE case_id = 1000`).get().n, 0);
  db.close();
});

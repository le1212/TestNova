/**
 * AI 执行回填草稿服务测试：提议（创建/更新）→ 人工应用/拒绝 → 与手动提交同源落库。
 * 覆盖：唯一待审核草稿、人工确认前不写执行数据、应用后状态机同步、版本冲突回退、权限门禁。
 */
import assert from 'node:assert/strict';
import { createAsyncDatabase } from '../src/db/async.js';
import test from 'node:test';
import Database from 'better-sqlite3';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import { seedRbac } from '../src/rbac.js';
import {
  createBackfillDraft,
  applyBackfillDraft,
  applyPendingBackfillDrafts,
  rejectBackfillDraft,
  rejectPendingBackfillDrafts,
  listBackfillDrafts,
  recordExecution,
  resolveExecutionSource,
  BackfillDraftError,
} from '../src/modules/execution/index.js';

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
  db.prepare(`INSERT INTO project_members (project_id, user_id, role_id) VALUES (1, 1, ?)`).run(adminRoleId);
  db.prepare(`INSERT INTO project_endpoints (id, project_id, endpoint_key, name, sort) VALUES (1, 1, 'web', 'Web 端', 0)`).run();
  db.prepare(`INSERT INTO modules (id, project_id, name) VALUES (10, 1, '登录模块')`).run();
  db.prepare(
    `INSERT INTO cases (id, project_id, module_id, title, priority, status, steps, expected, author, author_user_id)
     VALUES (1000, 1, 10, '验证账号登录', 'P1', 'active', '["打开登录页"]', '登录成功', '管理员', 1)`,
  ).run();
  db.prepare(`INSERT INTO case_endpoints (case_id, endpoint_id) VALUES (1000, 1)`).run();
  db.prepare(`INSERT INTO versions (id, project_id, name, code) VALUES (5, 1, 'V1.0', 'V1')`).run();
  db.prepare(`INSERT INTO version_cases (version_id, case_id) VALUES (5, 1000)`).run();
  db.prepare(`INSERT INTO rounds (id, version_id, name) VALUES (50, 5, '冒烟轮')`).run();
  db.prepare(`INSERT INTO round_cases (round_id, case_id) VALUES (50, 1000)`).run();
  return db;
}

const ADMIN = { id: 1, username: 'admin', display_name: '管理员' };

const DRAFT_INPUT = {
  round_id: 50,
  case_id: 1000,
  endpoint_id: 1,
  result: 'failed',
  reason: '历史执行记录与需求原文均指向该路径未覆盖',
  evidence: [{ type: 'history_record', content: '引用执行记录 #41' }],
};

/** 实测证据：真实跑过用例拿到的产物，草稿必须拒绝并要求直写。 */
const MEASURED_EVIDENCE = [{ type: 'command_output', content: 'GET /api/login -> 500' }];

/** 只读成员（仅 project.read）：用于验证写权限门禁。 */
function addReadonlyMember(db: Database.Database) {
  const customRoleId = Number(db.prepare(`INSERT INTO roles (name, code, description, scope, is_builtin, enabled) VALUES ('最小角色', 'custom_minimal', '测试', 'project', 0, 1)`).run().lastInsertRowid);
  const permissionId = (db.prepare(`SELECT id FROM permissions WHERE code = 'project.read'`).get() as any).id;
  db.prepare(`INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)`).run(customRoleId, permissionId);
  db.prepare(`INSERT INTO project_members (project_id, user_id, role_id) VALUES (1, 2, ?)`).run(customRoleId);
  return { id: 2, username: 'tester', display_name: '测试员' };
}

test('提议→应用：人工确认后才写执行记录，状态机与草稿同步', async () => {
  const db = createDatabase();
  const created = await createBackfillDraft(createAsyncDatabase(db), DRAFT_INPUT, ADMIN);
  assert.equal(created.updated, false);
  // 草稿阶段不写执行数据
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM exec_records`).get().n, 0);
  const outcome = await applyBackfillDraft(created.id, ADMIN, {}, createAsyncDatabase(db));
  assert.ok(outcome.recordId > 0);
  const record = db.prepare(`SELECT result, note, executor FROM exec_records WHERE id = ?`).get(outcome.recordId) as any;
  assert.equal(record.result, 'failed');
  assert.equal(record.note, DRAFT_INPUT.reason);
  const state = db.prepare(`SELECT result FROM round_case_execution WHERE round_id = 50 AND case_id = 1000 AND endpoint_id = 1`).get() as any;
  assert.equal(state.result, 'failed');
  const draft = db.prepare(`SELECT status, applied_record_id FROM execution_backfill_drafts WHERE id = ?`).get(created.id) as any;
  assert.equal(draft.status, 'applied');
  assert.equal(draft.applied_record_id, outcome.recordId);
  // 已处理草稿不可重复应用
  await assert.rejects(() => applyBackfillDraft(created.id, ADMIN, {}, createAsyncDatabase(db)), (error: unknown) =>
    error instanceof BackfillDraftError && error.code === 'draft_decided');
  db.close();
});

test('重复提议：同轮次同实例更新同一条待审核草稿', async () => {
  const db = createDatabase();
  const first = await createBackfillDraft(createAsyncDatabase(db), DRAFT_INPUT, ADMIN);
  const second = await createBackfillDraft(createAsyncDatabase(db), { ...DRAFT_INPUT, result: 'blocked', reason: '环境不可用' }, ADMIN);
  assert.equal(second.id, first.id);
  assert.equal(second.updated, true);
  const rows = db.prepare(`SELECT * FROM execution_backfill_drafts`).all() as any[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0].proposed_result, 'blocked');
  assert.equal(rows[0].reason, '环境不可用');
  db.close();
});

test('拒绝：只置状态留痕，不写执行数据', async () => {
  const db = createDatabase();
  const created = await createBackfillDraft(createAsyncDatabase(db), DRAFT_INPUT, ADMIN);
  await rejectBackfillDraft(created.id, ADMIN, '备注不足以支撑判定', createAsyncDatabase(db));
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM exec_records`).get().n, 0);
  const draft = db.prepare(`SELECT status, reject_reason FROM execution_backfill_drafts WHERE id = ?`).get(created.id) as any;
  assert.equal(draft.status, 'rejected');
  assert.equal(draft.reject_reason, '备注不足以支撑判定');
  db.close();
});

test('版本冲突：应用被拒且草稿回退待审核，可修正后重试', async () => {
  const db = createDatabase();
  const created = await createBackfillDraft(createAsyncDatabase(db), DRAFT_INPUT, ADMIN);
  await assert.rejects(
    () => applyBackfillDraft(created.id, ADMIN, { expected_version_no: 99 }, createAsyncDatabase(db)),
    (error: unknown) => error instanceof BackfillDraftError && error.code === 'record_rejected',
  );
  const draft = db.prepare(`SELECT status FROM execution_backfill_drafts WHERE id = ?`).get(created.id) as any;
  assert.equal(draft.status, 'pending');
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM exec_records`).get().n, 0);
  db.close();
});

test('权限门禁：缺 execution.write 的成员被拒', async () => {
  const db = createDatabase();
  // 自定义最小角色（仅 project.read）挂到用户 2，模拟只读成员
  const member = addReadonlyMember(db);
  await assert.rejects(
    () => createBackfillDraft(createAsyncDatabase(db), DRAFT_INPUT, member),
    (error: unknown) => error instanceof BackfillDraftError && error.status === 403,
  );
  db.close();
});

test('批量审核：逐条应用/拒绝全部待审核草稿', async () => {
  const db = createDatabase();
  await createBackfillDraft(createAsyncDatabase(db), DRAFT_INPUT, ADMIN);
  const applied = await applyPendingBackfillDrafts(50, ADMIN, createAsyncDatabase(db));
  assert.equal(applied.total, 1);
  assert.equal(applied.applied, 1);
  assert.equal(applied.failed.length, 0);
  const record = db.prepare(`SELECT result, note FROM exec_records`).get() as any;
  assert.equal(record.result, 'failed');
  assert.equal(record.note, DRAFT_INPUT.reason);
  // 已无待审核草稿：再次批量应用是空操作
  const again = await applyPendingBackfillDrafts(50, ADMIN, createAsyncDatabase(db));
  assert.equal(again.total, 0);
  // 批量拒绝只留痕
  const created = await createBackfillDraft(createAsyncDatabase(db), { ...DRAFT_INPUT, result: 'blocked', reason: '环境不可用' }, ADMIN);
  const rejected = await rejectPendingBackfillDrafts(50, ADMIN, '批量拒绝', createAsyncDatabase(db));
  assert.equal(rejected.rejected, 1);
  const draft = db.prepare(`SELECT status, reject_reason FROM execution_backfill_drafts WHERE id = ?`).get(created.id) as any;
  assert.equal(draft.status, 'rejected');
  assert.equal(draft.reject_reason, '批量拒绝');
  db.close();
});

test('批量审核权限门禁：只读成员逐条失败且草稿保持待审核', async () => {
  const db = createDatabase();
  const created = await createBackfillDraft(createAsyncDatabase(db), DRAFT_INPUT, ADMIN);
  const member = addReadonlyMember(db);
  // 批量动作逐条兜底：无权限不抛出，而是记入 failed，草稿状态不变
  const applied = await applyPendingBackfillDrafts(50, member, createAsyncDatabase(db));
  assert.equal(applied.total, 1);
  assert.equal(applied.applied, 0);
  assert.equal(applied.failed.length, 1);
  const rejected = await rejectPendingBackfillDrafts(50, member, '越权尝试', createAsyncDatabase(db));
  assert.equal(rejected.rejected, 0);
  assert.equal(rejected.failed.length, 1);
  const draft = db.prepare(`SELECT status FROM execution_backfill_drafts WHERE id = ?`).get(created.id) as any;
  assert.equal(draft.status, 'pending');
  db.close();
});

test('列表：按状态筛选回填草稿并带当前执行状态', async () => {
  const db = createDatabase();
  const database = createAsyncDatabase(db);
  const appliedDraft = await createBackfillDraft(database, DRAFT_INPUT, ADMIN);
  await applyBackfillDraft(appliedDraft.id, ADMIN, {}, database);
  const rejectedDraft = await createBackfillDraft(database, DRAFT_INPUT, ADMIN);
  await rejectBackfillDraft(rejectedDraft.id, ADMIN, '不予采纳', database);
  const pendingDraft = await createBackfillDraft(database, DRAFT_INPUT, ADMIN);

  const pending = await listBackfillDrafts(50, { status: 'pending' }, database);
  assert.deepEqual(pending.map((draft) => draft.id), [pendingDraft.id]);
  assert.equal(pending[0].status, 'pending');
  assert.equal(pending[0].case_title, '验证账号登录');
  assert.equal(pending[0].endpoint_name, 'Web 端');
  assert.equal(pending[0].current_result, 'failed');

  const applied = await listBackfillDrafts(50, { status: 'applied' }, database);
  assert.deepEqual(applied.map((draft) => draft.id), [appliedDraft.id]);
  const rejected = await listBackfillDrafts(50, { status: 'rejected' }, database);
  assert.deepEqual(rejected.map((draft) => draft.id), [rejectedDraft.id]);
  const all = await listBackfillDrafts(50, {}, database);
  assert.deepEqual(new Set(all.map((draft) => draft.status)), new Set(['pending', 'applied', 'rejected']));
  assert.equal(all.length, 3);
  db.close();
});

test('分流：带实测证据的判定被拒，要求改用 record_execution 直写', async () => {
  const db = createDatabase();
  for (const type of ['command_output', 'api_response', 'screenshot', 'log_excerpt']) {
    await assert.rejects(
      () => createBackfillDraft(createAsyncDatabase(db), { ...DRAFT_INPUT, evidence: [{ type, content: '实测产物' }] }, ADMIN),
      (error: unknown) => error instanceof BackfillDraftError && error.code === 'measured_result_must_record',
      `实测类型 ${type} 应被拒绝`,
    );
  }
  // 拒绝发生在任何写入之前：不产生草稿也不写执行数据
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM execution_backfill_drafts`).get().n, 0);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM exec_records`).get().n, 0);
  db.close();
});

test('分流：实测类型但内容为空不算实测证据，可继续走审核', async () => {
  const db = createDatabase();
  const created = await createBackfillDraft(
    createAsyncDatabase(db),
    { ...DRAFT_INPUT, evidence: [{ type: 'command_output', content: '   ' }, { type: 'history_record', content: '引用记录 #41' }] },
    ADMIN,
  );
  assert.ok(created.id > 0);
  db.close();
});

test('分流：未提供 evidence 的纯推断仍可提议', async () => {
  const db = createDatabase();
  const created = await createBackfillDraft(createAsyncDatabase(db), { ...DRAFT_INPUT, evidence: undefined }, ADMIN);
  assert.ok(created.id > 0);
  db.close();
});

test('来源标记：仅调用方 options 能写 mcp，请求体伪造无效', async () => {
  const db = createDatabase();
  const database = createAsyncDatabase(db);
  // MCP 实测直写：经 options 标记来源
  const outcome = await recordExecution(database, {
    round_id: 50, case_id: 1000, endpoint_id: 1, result: 'passed', note: '实测通过',
  }, ADMIN, { execution_mode: 'mcp' });
  const record = db.prepare(`SELECT execution_mode FROM exec_records WHERE id = ?`).get(outcome.recordId) as any;
  assert.equal(record.execution_mode, 'mcp');
  assert.equal((outcome.state as any).source, 'mcp');

  // REST 提交路径把请求体原样当 input：即便带 execution_mode 字段也必须落 manual
  const forged = await recordExecution(database, {
    round_id: 50, case_id: 1000, endpoint_id: 1, result: 'failed', note: '人工提交',
    ...({ execution_mode: 'mcp' } as any),
  }, ADMIN);
  const forgedRecord = db.prepare(`SELECT execution_mode FROM exec_records WHERE id = ?`).get(forged.recordId) as any;
  assert.equal(forgedRecord.execution_mode, 'manual');
  assert.equal((forged.state as any).source, 'manual');
  db.close();
});

test('来源归一：已知来源原样保留，未知与空值回落 manual', () => {
  assert.equal(resolveExecutionSource('automation'), 'automation');
  assert.equal(resolveExecutionSource('mcp'), 'mcp');
  assert.equal(resolveExecutionSource('agent'), 'agent');
  assert.equal(resolveExecutionSource('manual'), 'manual');
  assert.equal(resolveExecutionSource(null), 'manual');
  assert.equal(resolveExecutionSource(''), 'manual');
  assert.equal(resolveExecutionSource('未知杂值'), 'manual');
});

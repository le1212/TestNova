import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import test from 'node:test';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import { createAsyncDatabase } from '../src/db/async.js';
import {
  ExecutionCaseMaintenanceError,
  getMaintenanceStatus,
  maintainExecutionCase,
  undoExecutionCaseMaintenance,
} from '../src/modules/execution/index.js';

function createDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  runMigrations(db);
  return db;
}

const SNAPSHOT = JSON.stringify({
  external_id: 'TC-1',
  title: '旧标题',
  module_id: null,
  priority: 'P1',
  type: '功能',
  tags: ['订单'],
  precondition: '旧前置',
  steps: ['旧步骤1', '旧步骤2'],
  expected: '旧预期',
  custom: { source: 'snapshot' },
  author: 'admin',
});

function seed(db: Database.Database): void {
  db.exec(`
    INSERT INTO users (id, username, password_hash, role, display_name) VALUES (1, 'admin', 'x', 'admin', 'admin');
    INSERT INTO projects (id, name) VALUES (1, 'P1');
    INSERT INTO versions (id, project_id, name) VALUES (1, 1, 'V1');
    INSERT INTO rounds (id, version_id, name, status) VALUES (10, 1, '第一轮', 'running');
    INSERT INTO cases (id, project_id, title, precondition, steps, expected, author) VALUES
      (100, 1, '旧标题', '旧前置', '["旧步骤1","旧步骤2"]', '旧预期', 'admin');
    INSERT INTO round_cases (round_id, case_id, snapshot) VALUES (10, 100, '${SNAPSHOT.replace(/'/g, "''")}');
    INSERT INTO round_case_execution (round_id, case_id, result) VALUES (10, 100, 'unexecuted');
  `);
}

function markExecuted(db: Database.Database): void {
  db.exec(`
    UPDATE round_case_execution SET result = 'passed' WHERE round_id = 10 AND case_id = 100;
    INSERT INTO exec_records (id, case_id, version_id, round_id, result) VALUES (1000, 100, 1, 10, 'passed');
  `);
}

function fields(overrides: Partial<Parameters<typeof maintainExecutionCase>[1]> = {}) {
  return {
    roundId: 10,
    caseId: 100,
    title: '新标题',
    precondition: '新前置',
    steps: ['新步骤1', '新步骤2'],
    expected: '新预期',
    syncRoundSnapshot: true,
    ...overrides,
  };
}

test('同步本轮快照：更新用例库并保留快照里的模块、优先级、标签与自定义字段', async () => {
  const db = createDatabase();
  seed(db);
  const database = createAsyncDatabase(db);

  const result = await maintainExecutionCase(database, fields());

  assert.equal(result.snapshot_synced, true);
  assert.equal(result.snapshot_written, true);
  assert.equal(result.changes.length, 4);
  const caseRow = db.prepare(`SELECT title, precondition, steps, expected FROM cases WHERE id = 100`).get() as any;
  assert.equal(caseRow.title, '新标题');
  assert.equal(caseRow.precondition, '新前置');
  assert.deepEqual(JSON.parse(caseRow.steps), ['新步骤1', '新步骤2']);
  assert.equal(caseRow.expected, '新预期');
  const snapshot = JSON.parse((db.prepare(`SELECT snapshot FROM round_cases WHERE round_id = 10 AND case_id = 100`).get() as any).snapshot);
  assert.equal(snapshot.title, '新标题');
  assert.equal(snapshot.priority, 'P1');
  assert.deepEqual(snapshot.tags, ['订单']);
  assert.deepEqual(snapshot.custom, { source: 'snapshot' });
});

test('本轮已有执行记录时禁止同步快照，用例与快照都保持不变', async () => {
  const db = createDatabase();
  seed(db);
  const database = createAsyncDatabase(db);
  markExecuted(db);

  await assert.rejects(
    () => maintainExecutionCase(database, fields()),
    (error: unknown) => error instanceof ExecutionCaseMaintenanceError
      && error.code === 'sync_not_allowed'
      && error.details.executed_instances === 1
  );
  assert.equal((db.prepare(`SELECT title FROM cases WHERE id = 100`).get() as any).title, '旧标题');
  const snapshot = JSON.parse((db.prepare(`SELECT snapshot FROM round_cases WHERE round_id = 10 AND case_id = 100`).get() as any).snapshot);
  assert.equal(snapshot.title, '旧标题');
});

test('本轮已有执行记录时仍可仅更新用例库，轮次快照保持冻结', async () => {
  const db = createDatabase();
  seed(db);
  const database = createAsyncDatabase(db);
  markExecuted(db);

  const result = await maintainExecutionCase(database, fields({ syncRoundSnapshot: false }));

  assert.equal(result.snapshot_synced, false);
  assert.equal(result.snapshot_written, false);
  assert.equal((db.prepare(`SELECT title FROM cases WHERE id = 100`).get() as any).title, '新标题');
  const snapshot = JSON.parse((db.prepare(`SELECT snapshot FROM round_cases WHERE round_id = 10 AND case_id = 100`).get() as any).snapshot);
  assert.equal(snapshot.title, '旧标题');
});

test('并发修改：expected_updated_at 不一致时拒绝写入', async () => {
  const db = createDatabase();
  seed(db);
  const database = createAsyncDatabase(db);

  await assert.rejects(
    () => maintainExecutionCase(database, fields({ expectedUpdatedAt: '2000-01-01 00:00:00' })),
    (error: unknown) => error instanceof ExecutionCaseMaintenanceError
      && error.code === 'stale'
      && typeof error.details.current_updated_at === 'string'
  );
  assert.equal((db.prepare(`SELECT title FROM cases WHERE id = 100`).get() as any).title, '旧标题');
});

test('内容没有变化且无需同步快照时拒绝保存', async () => {
  const db = createDatabase();
  seed(db);
  const database = createAsyncDatabase(db);

  await assert.rejects(
    () => maintainExecutionCase(database, fields({
      title: '旧标题',
      precondition: '旧前置',
      steps: ['旧步骤1', '旧步骤2'],
      expected: '旧预期',
      syncRoundSnapshot: false,
    })),
    (error: unknown) => error instanceof ExecutionCaseMaintenanceError && error.code === 'no_changes'
  );
});

test('用例库已是新内容、快照仍是旧内容时，允许只同步快照', async () => {
  const db = createDatabase();
  seed(db);
  const database = createAsyncDatabase(db);
  db.prepare(`UPDATE cases SET title = '新标题', precondition = '新前置', steps = '["新步骤1","新步骤2"]', expected = '新预期' WHERE id = 100`).run();

  const result = await maintainExecutionCase(database, fields());

  assert.equal(result.changes.length, 0);
  assert.equal(result.snapshot_written, true);
  assert.equal(result.snapshot_synced, true);
  const snapshot = JSON.parse((db.prepare(`SELECT snapshot FROM round_cases WHERE round_id = 10 AND case_id = 100`).get() as any).snapshot);
  assert.equal(snapshot.title, '新标题');
});

test('已关闭轮次与不在轮次内的用例拒绝维护', async () => {
  const db = createDatabase();
  seed(db);
  const database = createAsyncDatabase(db);
  db.prepare(`UPDATE rounds SET status = 'closed' WHERE id = 10`).run();
  await assert.rejects(
    () => maintainExecutionCase(database, fields({ syncRoundSnapshot: false })),
    (error: unknown) => error instanceof ExecutionCaseMaintenanceError && error.code === 'round_closed'
  );

  db.prepare(`UPDATE rounds SET status = 'running' WHERE id = 10`).run();
  db.prepare(`INSERT INTO cases (id, project_id, title, author) VALUES (101, 1, '轮外用例', 'admin')`).run();
  await assert.rejects(
    () => maintainExecutionCase(database, fields({ caseId: 101, syncRoundSnapshot: false })),
    (error: unknown) => error instanceof ExecutionCaseMaintenanceError && error.code === 'case_not_in_round'
  );
});

test('保存时消费 AI 一键维护草稿并标记已应用', async () => {
  const db = createDatabase();
  seed(db);
  const database = createAsyncDatabase(db);
  db.exec(`
    INSERT INTO case_ai_suggestions (id, case_id, project_id, input_snapshot, output_json, status, source)
    VALUES (500, 100, 1, '{}', '{}', 'draft', 'execution_instruction');
  `);

  const result = await maintainExecutionCase(database, fields({ suggestionId: 500, appliedByUserId: 1 }));

  assert.equal(result.suggestion_applied, true);
  const suggestion = db.prepare(`SELECT status, applied_by_user_id FROM case_ai_suggestions WHERE id = 500`).get() as any;
  assert.equal(suggestion.status, 'applied');
  assert.equal(suggestion.applied_by_user_id, 1);
});

test('草稿不属于当前用例时拒绝保存，用例内容不落库', async () => {
  const db = createDatabase();
  seed(db);
  const database = createAsyncDatabase(db);
  db.exec(`
    INSERT INTO cases (id, project_id, title, author) VALUES (101, 1, '其他用例', 'admin');
    INSERT INTO case_ai_suggestions (id, case_id, project_id, input_snapshot, output_json, status, source)
    VALUES (501, 101, 1, '{}', '{}', 'draft', 'execution_instruction');
  `);

  await assert.rejects(
    () => maintainExecutionCase(database, fields({ suggestionId: 501, appliedByUserId: 1 })),
    (error: unknown) => error instanceof ExecutionCaseMaintenanceError && error.code === 'suggestion_not_found'
  );
  assert.equal((db.prepare(`SELECT title FROM cases WHERE id = 100`).get() as any).title, '旧标题');
});

test('撤销上次维护：恢复用例内容与轮次快照', async () => {
  const db = createDatabase();
  seed(db);
  const database = createAsyncDatabase(db);
  await maintainExecutionCase(database, fields());

  const status = await getMaintenanceStatus(database, 10, 100);
  assert.equal(status.can_undo, true);
  assert.equal(status.last?.snapshot_synced, true);

  const result = await undoExecutionCaseMaintenance(database, { roundId: 10, caseId: 100, userId: 1, userName: 'admin' });
  assert.equal(result.snapshot_restored, true);
  assert.equal(result.restored.title, '旧标题');
  const caseRow = db.prepare(`SELECT title, steps FROM cases WHERE id = 100`).get() as any;
  assert.equal(caseRow.title, '旧标题');
  assert.deepEqual(JSON.parse(caseRow.steps), ['旧步骤1', '旧步骤2']);
  const snapshot = JSON.parse((db.prepare(`SELECT snapshot FROM round_cases WHERE round_id = 10 AND case_id = 100`).get() as any).snapshot);
  assert.equal(snapshot.title, '旧标题');
  assert.equal((await getMaintenanceStatus(database, 10, 100)).can_undo, false);
});

test('撤销守卫：维护后用例被他人修改时拒绝自动撤销', async () => {
  const db = createDatabase();
  seed(db);
  const database = createAsyncDatabase(db);
  await maintainExecutionCase(database, fields());
  db.prepare(`UPDATE cases SET title = '维护后又被改' WHERE id = 100`).run();

  const status = await getMaintenanceStatus(database, 10, 100);
  assert.equal(status.can_undo, false);
  assert.match(status.conflict || '', /已被修改/);
  await assert.rejects(
    () => undoExecutionCaseMaintenance(database, { roundId: 10, caseId: 100, userId: 1, userName: 'admin' }),
    (error: unknown) => error instanceof ExecutionCaseMaintenanceError && error.code === 'conflict'
  );
  assert.equal((db.prepare(`SELECT title FROM cases WHERE id = 100`).get() as any).title, '维护后又被改');
});

test('撤销守卫：轮次快照被其他操作修改时拒绝自动撤销', async () => {
  const db = createDatabase();
  seed(db);
  const database = createAsyncDatabase(db);
  await maintainExecutionCase(database, fields());
  const snapshot = JSON.parse((db.prepare(`SELECT snapshot FROM round_cases WHERE round_id = 10 AND case_id = 100`).get() as any).snapshot);
  snapshot.title = '快照被其他操作改了';
  db.prepare(`UPDATE round_cases SET snapshot = ? WHERE round_id = 10 AND case_id = 100`).run(JSON.stringify(snapshot));

  const status = await getMaintenanceStatus(database, 10, 100);
  assert.equal(status.can_undo, false);
  assert.match(status.conflict || '', /快照已被其他操作修改/);
});

test('没有维护记录时状态不可撤销，撤销请求返回 no_maintenance', async () => {
  const db = createDatabase();
  seed(db);
  const database = createAsyncDatabase(db);
  assert.deepEqual(await getMaintenanceStatus(database, 10, 100), { can_undo: false, last: null, conflict: null });
  await assert.rejects(
    () => undoExecutionCaseMaintenance(database, { roundId: 10, caseId: 100, userId: 1, userName: 'admin' }),
    (error: unknown) => error instanceof ExecutionCaseMaintenanceError && error.code === 'no_maintenance'
  );
});

test('标题为空或步骤带序号时的规范化', async () => {
  const db = createDatabase();
  seed(db);
  const database = createAsyncDatabase(db);
  await assert.rejects(
    () => maintainExecutionCase(database, fields({ title: '  ' })),
    (error: unknown) => error instanceof ExecutionCaseMaintenanceError && error.code === 'invalid'
  );
  await maintainExecutionCase(database, fields({ steps: ['原始步骤', '1. 带序号步骤'], syncRoundSnapshot: false }));
  assert.deepEqual(
    JSON.parse((db.prepare(`SELECT steps FROM cases WHERE id = 100`).get() as any).steps),
    ['原始步骤', '带序号步骤']
  );
});

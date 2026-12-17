import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createAsyncDatabase } from '../src/db/async.js';
import test from 'node:test';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import { migrateUnsplitInstanceResult } from '../src/modules/execution/public.js';

function createDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  runMigrations(db);
  return db;
}

function seedRoundWithExecutedUnsplitCase(db: Database.Database): number {
  db.exec(`
    INSERT INTO projects (id, name) VALUES (1, 'P');
    INSERT INTO project_endpoints (id, project_id, endpoint_key, name) VALUES
      (9, 1, 'store_web', '门店 Web 端'), (10, 1, 'user_app', '用户端');
    INSERT INTO versions (id, project_id, name) VALUES (1, 1, 'V1');
    INSERT INTO cases (id, project_id, title) VALUES (100, 1, '用例A');
    INSERT INTO rounds (id, version_id, name) VALUES (1, 1, '第一轮');
    INSERT INTO round_cases (round_id, case_id, sort) VALUES (1, 100, 0);
  `);
  const recordId = Number(db.prepare(`INSERT INTO exec_records (case_id, round_id, result, endpoint_id) VALUES (100, 1, 'passed', NULL)`).run().lastInsertRowid);
  db.prepare(`INSERT INTO round_case_execution (round_id, case_id, endpoint_id, result, source, latest_record_id)
    VALUES (1, 100, NULL, 'passed', 'manual', ?)`).run(recordId);
  return recordId;
}

test('适用端变更后把「不分端」实例结果迁移到当前端实例', async () => {
  const db = createDatabase();
  const recordId = seedRoundWithExecutedUnsplitCase(db);
  db.prepare(`INSERT INTO case_endpoints (case_id, endpoint_id) VALUES (100, 9)`).run();

  await migrateUnsplitInstanceResult(createAsyncDatabase(db), 1, 100, [9]);

  const state = db.prepare(`SELECT endpoint_id, result, version_no, latest_record_id FROM round_case_execution WHERE round_id = 1 AND case_id = 100`).all();
  assert.deepEqual(state, [{ endpoint_id: 9, result: 'passed', version_no: 1, latest_record_id: recordId }]);
  assert.equal(db.prepare(`SELECT endpoint_id FROM exec_records WHERE id = ?`).get(recordId).endpoint_id, 9);
});

test('目标端已有执行结果时保留现状仅移除孤儿行', async () => {
  const db = createDatabase();
  const recordId = seedRoundWithExecutedUnsplitCase(db);
  db.prepare(`INSERT INTO case_endpoints (case_id, endpoint_id) VALUES (100, 9)`).run();
  db.prepare(`INSERT INTO round_case_execution (round_id, case_id, endpoint_id, result, source) VALUES (1, 100, 9, 'failed', 'manual')`).run();

  await migrateUnsplitInstanceResult(createAsyncDatabase(db), 1, 100, [9]);

  const states = db.prepare(`SELECT endpoint_id, result FROM round_case_execution WHERE round_id = 1 AND case_id = 100 ORDER BY endpoint_id`).all();
  assert.deepEqual(states, [{ endpoint_id: 9, result: 'failed' }]);
  assert.equal(db.prepare(`SELECT endpoint_id FROM exec_records WHERE id = ?`).get(recordId).endpoint_id, null);
});

test('多端用例迁移到最小端 id', async () => {
  const db = createDatabase();
  seedRoundWithExecutedUnsplitCase(db);
  db.prepare(`INSERT INTO case_endpoints (case_id, endpoint_id) VALUES (100, 10), (100, 9)`).run();

  await migrateUnsplitInstanceResult(createAsyncDatabase(db), 1, 100, [10, 9]);

  const executed = db.prepare(`SELECT endpoint_id, result FROM round_case_execution WHERE round_id = 1 AND case_id = 100 AND result <> 'unexecuted'`).all();
  assert.deepEqual(executed, [{ endpoint_id: 9, result: 'passed' }]);
});

test('「不分端」仍是有效实例或无已执行结果时不做任何事', async () => {
  const db = createDatabase();
  const recordId = seedRoundWithExecutedUnsplitCase(db);

  await migrateUnsplitInstanceResult(createAsyncDatabase(db), 1, 100, [null]);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM round_case_execution WHERE round_id = 1 AND endpoint_id IS NULL AND result = 'passed'`).get().n, 1);

  db.prepare(`INSERT INTO case_endpoints (case_id, endpoint_id) VALUES (100, 9)`).run();
  db.prepare(`UPDATE round_case_execution SET result = 'unexecuted', latest_record_id = NULL WHERE round_id = 1 AND case_id = 100`).run();
  db.prepare(`DELETE FROM exec_records WHERE id = ?`).run(recordId);

  await migrateUnsplitInstanceResult(createAsyncDatabase(db), 1, 100, [9]);

  const state = db.prepare(`SELECT endpoint_id, result FROM round_case_execution WHERE round_id = 1 AND case_id = 100`).get();
  assert.deepEqual(state, { endpoint_id: null, result: 'unexecuted' });
});

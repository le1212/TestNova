import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import test from 'node:test';
import { initializeSchema } from '../src/db/schema.js';
import { createAsyncDatabase } from '../src/db/async.js';
import { runMigrations } from '../src/db/migrations.js';
import { queryCaseIds, queryCases, type CaseFilter } from '../src/modules/cases/services/filter.js';

function createDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  runMigrations(db);
  return db;
}

function seed(db: Database.Database): void {
  db.exec(`
    INSERT INTO projects (id, name) VALUES (1, 'P1'), (2, 'P2');
    INSERT INTO modules (id, project_id, name, parent_id) VALUES
      (1, 1, '父模块', NULL),
      (2, 1, '子模块', 1);
    INSERT INTO cases (id, project_id, module_id, title, priority, status) VALUES
      (100, 1, 1, '父模块通过用例', 'P1', 'active'),
      (101, 1, 2, '子模块失败用例', 'P2', 'active'),
      (102, 1, NULL, '未分类跳过用例', 'P1', 'draft'),
      (103, 1, 1, '已删除用例', 'P1', 'active'),
      (200, 2, NULL, '其他项目用例', 'P1', 'active');
    UPDATE cases SET deleted_at = '2026-01-01 00:00:00' WHERE id = 103;
    INSERT INTO exec_records (case_id, result) VALUES
      (100, 'passed'),
      (101, 'failed'),
      (102, 'skipped');
  `);
}

/** 测试统一在内存库上跑，避免 queryCaseIds 默认连生产库。 */
function filteredIds(db: Database.Database, filter: CaseFilter = {}) {
  return queryCaseIds(filter, 1, createAsyncDatabase(db));
}

test('无筛选：排除软删除与其他项目，按 id 倒序返回全部 id', async () => {
  const db = createDatabase();
  seed(db);
  const result = await filteredIds(db);
  assert.deepEqual(result.ids, [102, 101, 100]);
  assert.equal(result.total, 3);
});

test('模块筛选包含子树，未分类筛选可与模块取并集', async () => {
  const db = createDatabase();
  seed(db);
  assert.deepEqual((await filteredIds(db, { module_ids: [1] })).ids, [101, 100]);
  assert.deepEqual((await filteredIds(db, { no_module: true })).ids, [102]);
  assert.deepEqual((await filteredIds(db, { module_ids: [1], no_module: true })).ids, [102, 101, 100]);
});

test('优先级、状态、关键字与执行状态筛选与列表口径一致', async () => {
  const db = createDatabase();
  seed(db);
  assert.deepEqual((await filteredIds(db, { priorities: ['P1'] })).ids, [102, 100]);
  assert.deepEqual((await filteredIds(db, { statuses: ['draft'] })).ids, [102]);
  assert.deepEqual((await filteredIds(db, { keyword: '子模块' })).ids, [101]);
  assert.deepEqual((await filteredIds(db, { exec_status: 'failed' })).ids, [101]);
  assert.deepEqual((await filteredIds(db, { exec_status: 'skipped' })).ids, [102]);
  assert.deepEqual((await filteredIds(db, { exec_status: 'unexecuted' })).ids, []);
});

test('需求关联筛选与列表口径一致', async () => {
  const db = createDatabase();
  seed(db);
  assert.deepEqual((await filteredIds(db, { has_requirement: 'no' })).ids, [102, 101, 100]);
  assert.deepEqual((await filteredIds(db, { has_requirement: 'yes' })).ids, []);
});

test('id 序列与列表的 total 和顺序完全一致（含模块与执行状态组合）', async () => {
  const db = createDatabase();
  seed(db);
  const filter: CaseFilter = { module_ids: [1], exec_status: 'failed', page: 1, page_size: 200 };
  const ids = await filteredIds(db, filter);
  const list = await queryCases(filter, 1, createAsyncDatabase(db));
  assert.equal(ids.total, list.total);
  assert.deepEqual(ids.ids, list.rows.map((row) => Number(row.id)));
  assert.deepEqual(ids.ids, [101]);
});

test('默认排序与列表一致：id 倒序', async () => {
  const db = createDatabase();
  seed(db);
  assert.deepEqual((await filteredIds(db, { page: 1, page_size: 2 })).ids, [102, 101, 100]);
});

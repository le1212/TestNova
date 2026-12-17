import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import test from 'node:test';
import { createAsyncDatabase } from '../src/db/async.js';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import {
  deleteRequirementDocument,
  requirementDeleteImpact,
} from '../src/modules/requirements/index.js';

function createDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  runMigrations(db);
  return db;
}

/** 一份文档 + 2 个需求点 + 2 个测试点 + 3 条关联用例（其中 1 条已软删）+ 1 条未关联用例 */
function seed(db: Database.Database): void {
  db.exec(`
    INSERT INTO projects (id, name) VALUES (1, 'P1');
    INSERT INTO requirements (id, project_id, name, raw_content) VALUES (1, 1, '需求文档', '# 原文');
    INSERT INTO requirement_points (id, requirement_id, title) VALUES (10, 1, '需求点A'), (11, 1, '需求点B');
    INSERT INTO test_points (id, project_id, requirement_id, title) VALUES
      (20, 1, 1, '测试点A'),
      (21, 1, 1, '测试点B');
    INSERT INTO req_comments (id, point_id, content) VALUES (30, 10, '留言');
    INSERT INTO cases (id, project_id, title, requirement_point_id) VALUES
      (100, 1, '关联需求点A', 10),
      (101, 1, '关联需求点B', 11),
      (102, 1, '已软删用例', 10),
      (103, 1, '未关联用例', NULL);
    UPDATE cases SET deleted_at = '2026-01-01 00:00:00' WHERE id = 102;
  `);
}

test('删除影响只统计仍生效的关联用例', async () => {
  const db = createDatabase();
  seed(db);

  assert.deepEqual(await requirementDeleteImpact(createAsyncDatabase(db), 1), {
    point_count: 2,
    test_point_count: 2,
    case_count: 2,
  });
  assert.equal(await requirementDeleteImpact(createAsyncDatabase(db), 999), null);
});

test('默认删除：级联删需求点/测试点/留言/原文，用例保留并解除关联', async () => {
  const db = createDatabase();
  seed(db);

  const result = await deleteRequirementDocument(createAsyncDatabase(db), 1);

  assert.deepEqual(result, {
    point_count: 2,
    test_point_count: 2,
    case_count: 2,
    deleted_cases: 0,
  });
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM requirements`).get().n, 0);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM requirement_points`).get().n, 0);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM test_points`).get().n, 0);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM req_comments`).get().n, 0);

  const activeCases = db
    .prepare(`SELECT id, requirement_point_id AS point_id, deleted_at FROM cases WHERE id IN (100, 101) ORDER BY id`)
    .all() as Array<{ id: number; point_id: number | null; deleted_at: string | null }>;
  assert.deepEqual(activeCases, [
    { id: 100, point_id: null, deleted_at: null },
    { id: 101, point_id: null, deleted_at: null },
  ]);
  const softDeleted = db.prepare(`SELECT requirement_point_id AS point_id, deleted_at FROM cases WHERE id = 102`).get() as {
    point_id: number | null;
    deleted_at: string | null;
  };
  assert.equal(softDeleted.point_id, null);
  assert.equal(softDeleted.deleted_at, '2026-01-01 00:00:00');
  assert.equal(db.prepare(`SELECT requirement_point_id AS point_id FROM cases WHERE id = 103`).get().point_id, null);
});

test('显式同时删除：只软删仍生效的关联用例，已软删用例保持原状态', async () => {
  const db = createDatabase();
  seed(db);

  const result = await deleteRequirementDocument(createAsyncDatabase(db), 1, { deleteCases: true });

  assert.deepEqual(result, {
    point_count: 2,
    test_point_count: 2,
    case_count: 2,
    deleted_cases: 2,
  });
  const rows = db.prepare(`SELECT id, deleted_at FROM cases WHERE id IN (100, 101, 102, 103) ORDER BY id`).all() as Array<{
    id: number;
    deleted_at: string | null;
  }>;
  assert.ok(rows[0].deleted_at);
  assert.ok(rows[1].deleted_at);
  assert.equal(rows[2].deleted_at, '2026-01-01 00:00:00');
  assert.equal(rows[3].deleted_at, null);
});

test('文档不存在时返回 null，不产生任何写入', async () => {
  const db = createDatabase();
  seed(db);

  assert.equal(await deleteRequirementDocument(createAsyncDatabase(db), 999), null);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM requirements`).get().n, 1);
});

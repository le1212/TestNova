import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import test from 'node:test';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import { createAsyncDatabase } from '../src/db/async.js';
import { linkCasesToRequirementPoint, MAX_LINK_CASES } from '../src/modules/requirements/index.js';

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
    INSERT INTO requirements (id, project_id, name) VALUES (1, 1, '需求文档');
    INSERT INTO requirement_points (id, requirement_id, title) VALUES (10, 1, '需求点A'), (11, 1, '需求点B');
    INSERT INTO cases (id, project_id, title, requirement_point_id) VALUES
      (100, 1, '未关联用例', NULL),
      (101, 1, '已关联需求点A', 10),
      (102, 1, '已关联需求点B', 11),
      (103, 1, '已删除用例', NULL),
      (200, 2, '其他项目用例', NULL);
    UPDATE cases SET deleted_at = '2026-01-01 00:00:00' WHERE id = 103;
  `);
}

test('默认只挂接未关联用例，已关联其他需求点的用例跳过', async () => {
  const raw = createDatabase();
  seed(raw);
  const db = createAsyncDatabase(raw);

  const result = await linkCasesToRequirementPoint(db, 1, 10, [100, 102, 103, 200, 999]);

  assert.deepEqual(result, { linked: 1, relinked: 0, skipped: 1, unchanged: 0, invalid: 3 });
  assert.equal(raw.prepare(`SELECT requirement_point_id AS p FROM cases WHERE id = 100`).get().p, 10);
  assert.equal(raw.prepare(`SELECT requirement_point_id AS p FROM cases WHERE id = 102`).get().p, 11);
  assert.equal(raw.prepare(`SELECT requirement_point_id AS p FROM cases WHERE id = 200`).get().p, null);
});

test('显式 relink 才允许从其他需求点改挂，已在本点的用例计入 unchanged', async () => {
  const raw = createDatabase();
  seed(raw);
  const db = createAsyncDatabase(raw);

  const result = await linkCasesToRequirementPoint(db, 1, 10, [101, 102], { relink: true });

  assert.deepEqual(result, { linked: 0, relinked: 1, skipped: 0, unchanged: 1, invalid: 0 });
  assert.equal(raw.prepare(`SELECT requirement_point_id AS p FROM cases WHERE id = 101`).get().p, 10);
  assert.equal(raw.prepare(`SELECT requirement_point_id AS p FROM cases WHERE id = 102`).get().p, 10);
});

test('重复提交幂等', async () => {
  const raw = createDatabase();
  seed(raw);
  const db = createAsyncDatabase(raw);

  assert.deepEqual(await linkCasesToRequirementPoint(db, 1, 10, [100]), { linked: 1, relinked: 0, skipped: 0, unchanged: 0, invalid: 0 });
  assert.deepEqual(await linkCasesToRequirementPoint(db, 1, 10, [100]), { linked: 0, relinked: 0, skipped: 0, unchanged: 1, invalid: 0 });
});

test('超过单次上限直接拒绝，不落半批数据', async () => {
  const raw = createDatabase();
  seed(raw);
  const db = createAsyncDatabase(raw);
  const ids = Array.from({ length: MAX_LINK_CASES + 1 }, (_, index) => index + 100);

  await assert.rejects(() => linkCasesToRequirementPoint(db, 1, 10, ids), /单次最多关联/);
  assert.equal(raw.prepare(`SELECT requirement_point_id AS p FROM cases WHERE id = 100`).get().p, null);
});

test('超过单批 id 数量时按批查询并全部挂接', async () => {
  const raw = createDatabase();
  seed(raw);
  const db = createAsyncDatabase(raw);
  const insert = raw.prepare(`INSERT INTO cases (id, project_id, title) VALUES (?, 1, ?)`);
  const ids: number[] = [];
  raw.transaction(() => {
    for (let id = 1000; id < 1600; id += 1) {
      insert.run(id, `批量用例 ${id}`);
      ids.push(id);
    }
  })();

  const result = await linkCasesToRequirementPoint(db, 1, 10, ids);

  assert.deepEqual(result, { linked: 600, relinked: 0, skipped: 0, unchanged: 0, invalid: 0 });
  assert.equal(
    raw.prepare(`SELECT COUNT(*) AS n FROM cases WHERE project_id = 1 AND requirement_point_id = 10 AND deleted_at IS NULL`).get().n,
    601
  );
});

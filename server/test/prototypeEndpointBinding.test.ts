import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import test from 'node:test';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import { createAsyncDatabase } from '../src/db/async.js';
import { prototypeEndpointBinding } from '../src/db/migrations/096-prototype-endpoint-binding.js';
import { prototypeEndpointDocBackfill } from '../src/db/migrations/097-prototype-endpoint-doc-backfill.js';
import { autoBindPrototypeEndpoint, resolvePrototypeEndpoint, setPrototypeEndpoint } from '../src/modules/prototypes/services/endpointBinding.js';

function createDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  runMigrations(db);
  return db;
}

function seed(db: Database.Database): void {
  db.exec(`
    INSERT INTO projects (id, name) VALUES (1, 'P1');
    INSERT INTO project_endpoints (id, project_id, endpoint_key, name, sort, enabled) VALUES
      (10, 1, 'mini_app', '小程序端', 0, 1),
      (11, 1, 'ops_admin', '运营管理端', 1, 1);
    INSERT INTO prototypes (id, project_id, name, source_type) VALUES
      (100, 1, '灵犀百货-后台商家系统', 'xdpacks'),
      (101, 1, '灵犀百货-小程序', 'xdpacks');
    INSERT INTO requirements (id, project_id, name, endpoint_id) VALUES
      (1, 1, '后台需求', NULL),
      (2, 1, '混装需求', NULL);
    INSERT INTO requirement_board_links (requirement_id, prototype_id, board_id, board_name, section_id, section_title) VALUES
      (1, 100, NULL, '商品管理', 's-1', '商品管理'),
      (2, 100, NULL, '订单管理', 's-1', '订单管理'),
      (2, 101, NULL, '订单', 's-2', '订单');
    INSERT INTO requirement_points (id, requirement_id, title, endpoint_id) VALUES
      (10, 1, '商品管理', NULL),
      (20, 2, '订单管理', NULL),
      (21, 2, '订单', NULL);
  `);
}

function endpointOf(db: Database.Database, table: 'prototypes' | 'requirements' | 'requirement_points', id: number): number | null {
  return (db.prepare(`SELECT endpoint_id AS e FROM ${table} WHERE id = ?`).get(id) as { e: number | null }).e;
}

test('迁移按原型名回填端，单原型文档与需求点跟随，混装文档不推断', () => {
  const db = createDatabase();
  seed(db);

  prototypeEndpointBinding.up(db);

  assert.equal(endpointOf(db, 'prototypes', 101), 10);
  assert.equal(endpointOf(db, 'prototypes', 100), null);
  // 后台原型名称对不上「运营管理端」，单原型文档也没有可推断的端
  assert.equal(endpointOf(db, 'requirements', 1), null);
  assert.equal(endpointOf(db, 'requirement_points', 10), null);
});

test('设置原型端会传播到单原型文档与需求点，混装文档只计数不修改', async () => {
  const db = createDatabase();
  seed(db);
  const database = createAsyncDatabase(db);

  const result = await setPrototypeEndpoint(1, 100, 11, database);

  assert.equal(result.changed, true);
  assert.equal(result.endpoint?.name, '运营管理端');
  assert.equal(result.documents_updated, 1);
  assert.equal(result.points_updated, 1);
  assert.equal(result.mixed_documents, 1);
  assert.equal(endpointOf(db, 'prototypes', 100), 11);
  assert.equal(endpointOf(db, 'requirements', 1), 11);
  assert.equal(endpointOf(db, 'requirement_points', 10), 11);
  assert.equal(endpointOf(db, 'requirements', 2), null);
  assert.equal(endpointOf(db, 'requirement_points', 20), null);
  assert.deepEqual((await resolvePrototypeEndpoint(1, 100, database))?.endpoint, { id: 11, name: '运营管理端' });
});

test('原型名匹配不到时继承独占文档的端，自动绑定可落库', async () => {
  const db = createDatabase();
  seed(db);
  db.prepare(`UPDATE requirements SET endpoint_id = 11 WHERE id = 1`).run();
  const database = createAsyncDatabase(db);

  const resolution = await resolvePrototypeEndpoint(1, 100, database);
  assert.equal(resolution?.source, 'document');
  assert.deepEqual(resolution?.endpoint, { id: 11, name: '运营管理端' });

  await autoBindPrototypeEndpoint(1, 100, database);
  assert.equal(endpointOf(db, 'prototypes', 100), 11);
});

test('097 只从「独占原型且端唯一」的文档回填原型端', () => {
  const db = createDatabase();
  seed(db);
  db.prepare(`UPDATE requirements SET endpoint_id = 11 WHERE id = 1`).run();

  prototypeEndpointDocBackfill.up(db);

  assert.equal(endpointOf(db, 'prototypes', 100), 11);
  // 101 的文档绑定了两个原型（混装），不推断
  assert.equal(endpointOf(db, 'prototypes', 101), null);
});

test('跨项目端被拒绝，不产生半截写入', async () => {
  const db = createDatabase();
  seed(db);
  db.prepare(`INSERT INTO projects (id, name) VALUES (2, 'P2')`).run();
  db.prepare(`INSERT INTO project_endpoints (id, project_id, endpoint_key, name, sort, enabled) VALUES (99, 2, 'other', '外部端', 0, 1)`).run();

  await assert.rejects(() => setPrototypeEndpoint(1, 100, 99, createAsyncDatabase(db)), /适用端不存在/);
  assert.equal(endpointOf(db, 'prototypes', 100), null);
});

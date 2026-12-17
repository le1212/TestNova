/**
 * 需求点 / 原型仓储聚焦回归：迁移批次新增 SQL 的行映射与事务组合行为。
 * 使用内存库 + 全量迁移，直接调用 repository，不经过路由。
 */
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import test from 'node:test';
import { createAsyncDatabase } from '../src/db/async.js';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import {
  countRequirementDeleteImpact,
  findPointOwnerAsync,
  listRequirementPointsForScopeAsync,
} from '../src/modules/requirements/index.js';
import { fillMissingPointEndpointsByRequirement } from '../src/modules/requirements/repositories/points.js';
import {
  deleteOtherFixPlanCaches,
  findRequirementRowAsync,
  readFixPlanCache,
  updateRequirementDocument as updateRequirementDocumentRow,
  upsertFixPlanCache,
} from '../src/modules/requirements/public.js';
import {
  countAnnotationsForSections,
  deletePrototypeBoards,
  findPrototypeEndpointState,
  findPrototypeWorkRow,
  insertPrototypeBoard,
  listAutoSyncPrototypes,
  listPrototypeBoardIdsByName,
  listPrototypeDocuments,
  listPrototypeRefsOfBoards,
  listPrototypeRefsOfDocument,
  remapSectionReferences,
  updatePrototypeBoardLink,
  updatePrototypeEndpointId,
  updatePrototypeVersionAndSync,
} from '../src/modules/prototypes/repositories/prototypes.js';

function createDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  runMigrations(db);
  return db;
}

function seedRequirement(db: Database.Database): void {
  db.exec(`
    INSERT INTO projects (id, name) VALUES (1, 'P1');
    INSERT INTO project_endpoints (id, project_id, endpoint_key, name, sort, enabled) VALUES
      (10, 1, 'mini_app', '小程序端', 0, 1),
      (11, 1, 'ops_admin', '运营管理端', 1, 1);
    INSERT INTO requirements (id, project_id, name, endpoint_id, raw_content) VALUES
      (1, 1, '需求文档', 10, '# 原文');
    INSERT INTO requirement_points (id, requirement_id, title, category, endpoint_id, sort) VALUES
      (100, 1, '需求点A', '订单', NULL, 1),
      (101, 1, '需求点B', '会员', 11, 2);
    INSERT INTO test_points (id, project_id, requirement_id, requirement_point_id, title) VALUES
      (200, 1, 1, 100, '测试点A');
    INSERT INTO cases (id, project_id, title, requirement_point_id) VALUES
      (300, 1, '关联A', 100),
      (301, 1, '已软删', 101);
    UPDATE cases SET deleted_at = '2026-01-01 00:00:00' WHERE id = 301;
  `);
}

test('需求点仓储：提取范围补齐有效端，删除影响只统计生效用例', async () => {
  const db = createDatabase();
  const adb = createAsyncDatabase(db);
  seedRequirement(db);

  const scope = await listRequirementPointsForScopeAsync(1, adb);
  assert.equal(scope.length, 2);
  assert.equal(scope[0].id, 100);
  assert.equal(scope[0].document_endpoint_id, 10);
  assert.equal(scope[0].effective_endpoint_id, 10);
  assert.equal(scope[0].effective_endpoint_name, '小程序端');
  assert.equal(scope[0].test_point_count, 1);
  assert.equal(scope[1].effective_endpoint_id, 11);

  assert.deepEqual((await findPointOwnerAsync(100, adb))?.project_id, 1);
  assert.equal((await findRequirementRowAsync(1, adb))?.endpoint_id, 10);
  assert.deepEqual(await countRequirementDeleteImpact(1, adb), {
    point_count: 2,
    test_point_count: 1,
    case_count: 1,
  });

  // 只补 NULL：点 100 跟随文档端，点 101 已有人工端不被覆盖
  assert.equal(await fillMissingPointEndpointsByRequirement(1, 10, adb), 1);
  const endpoints = db.prepare(`SELECT id, endpoint_id FROM requirement_points ORDER BY id`).all() as Array<{ id: number; endpoint_id: number | null }>;
  assert.deepEqual(endpoints, [{ id: 100, endpoint_id: 10 }, { id: 101, endpoint_id: 11 }]);
});

test('原型仓储：草稿画板归属、文档绑定与同步状态查询', async () => {
  const db = createDatabase();
  db.exec(`
    INSERT INTO projects (id, name) VALUES (1, 'P1');
    INSERT INTO project_endpoints (id, project_id, endpoint_key, name, sort, enabled) VALUES
      (10, 1, 'mini_app', '小程序端', 0, 1),
      (11, 1, 'ops_admin', '运营管理端', 1, 1);
    INSERT INTO prototypes (id, project_id, name, source_type, sync_parent_path, sync_keyword) VALUES
      (100, 1, '商品原型', 'xdpacks', '\\\\share\\\\proto', '商品');
    INSERT INTO prototype_boards (id, prototype_id, name, image_path) VALUES
      (1000, 100, '商品列表', 'boards/a.png'),
      (1001, 100, '商品详情', 'boards/b.png');
    INSERT INTO requirements (id, project_id, name, endpoint_id, raw_content) VALUES
      (1, 1, '需求文档', NULL, '# 原文');
    INSERT INTO requirement_board_links (requirement_id, prototype_id, board_id, board_name, section_id, section_title) VALUES
      (1, 100, 1000, '商品列表', 's-1', '商品列表'),
      (1, 100, 1001, '商品详情', 's-2', '商品详情');
    INSERT INTO requirement_annotations (requirement_id, section_id, section_title, quote, note) VALUES
      (1, 's-1', '商品列表', '引用1', '批注1'),
      (1, 's-1', '商品列表', '引用2', '批注2');
  `);

  const database = createAsyncDatabase(db);
  assert.deepEqual(await listPrototypeRefsOfBoards(1, [1000], database), [{ id: 100, name: '商品原型' }]);
  assert.deepEqual(await listPrototypeRefsOfDocument(1, database), [{ id: 100, name: '商品原型' }]);
  assert.equal((await findPrototypeEndpointState(100, 1, database))?.endpoint_id, null);
  await updatePrototypeEndpointId(100, 11, database);
  assert.equal((await findPrototypeEndpointState(100, 1, database))?.endpoint_id, 11);

  const documents = await listPrototypeDocuments(1, 100, database);
  assert.deepEqual(documents.map((row) => ({ id: row.id, prototype_count: row.prototype_count })), [{ id: 1, prototype_count: 1 }]);
  assert.equal((await listAutoSyncPrototypes(database)).length, 1);
  assert.equal(await countAnnotationsForSections(1, ['s-1'], database), 2);

  // 章节 s-1 → s-2 前先由调用方删除冲突绑定；这里验证两阶段重映射不产生悬挂引用
  db.prepare(`DELETE FROM requirement_board_links WHERE section_id = 's-2'`).run();
  await remapSectionReferences(1, [{ from: 's-1', to: 's-2' }], 'test-', database);
  const sections = db.prepare(`SELECT section_id FROM requirement_annotations ORDER BY id`).all() as Array<{ section_id: string }>;
  assert.deepEqual(sections.map((row) => row.section_id), ['s-2', 's-2']);
});

test('需求文档仓储：纠偏缓存按文档指纹覆写并清理旧行', async () => {
  const db = createDatabase();
  const adb = createAsyncDatabase(db);
  seedRequirement(db);

  const doc = await findRequirementRowAsync(1, adb);
  assert.equal(doc?.name, '需求文档');
  await updateRequirementDocumentRow({
    id: 1,
    name: '需求文档（更新）',
    version: 'v2',
    description: '说明',
    endpointId: 11,
    rawContent: '# 新原文',
    updatedAt: '2026-01-02 00:00:00',
  }, adb);
  assert.equal((await findRequirementRowAsync(1, adb))?.name, '需求文档（更新）');

  await upsertFixPlanCache({
    requirementId: 1,
    contentHash: 'content-a',
    pointsHash: 'points-a',
    planVersion: 1,
    ops: '[]',
    summary: '{"existing":1}',
  }, adb);
  assert.equal((await readFixPlanCache(1, 'content-a', 'points-a', 1, adb))?.summary, '{"existing":1}');

  await upsertFixPlanCache({
    requirementId: 1,
    contentHash: 'content-a',
    pointsHash: 'points-b',
    planVersion: 1,
    ops: '[{"op":"create"}]',
    summary: '{"existing":2}',
  }, adb);
  await deleteOtherFixPlanCaches(1, 'content-a', 'points-b', 1, adb);
  assert.equal(await readFixPlanCache(1, 'content-a', 'points-a', 1, adb), undefined);
  assert.equal((await readFixPlanCache(1, 'content-a', 'points-b', 1, adb))?.ops, '[{"op":"create"}]');
});

test('原型仓储：版本更替的画板替换、绑定迁移与同步字段写入可组合在同一事务', async () => {
  const db = createDatabase();
  db.exec(`
    INSERT INTO projects (id, name) VALUES (1, 'P1');
    INSERT INTO prototypes (id, project_id, name, source_type, storage_path, version_label) VALUES
      (100, 1, '商品原型', 'xdpacks', 'p-old', 'v1');
    INSERT INTO prototype_boards (id, prototype_id, name, image_path) VALUES
      (1000, 100, '旧画板', 'boards/old.png');
    INSERT INTO requirements (id, project_id, name) VALUES (1, 1, '需求文档');
    INSERT INTO requirement_board_links (requirement_id, prototype_id, board_id, board_name, section_id, section_title) VALUES
      (1, 100, 1000, '旧画板', 's-1', '旧画板');
  `);
  const adb = createAsyncDatabase(db);

  await adb.tx(async (tx) => {
    await deletePrototypeBoards(100, tx);
    await insertPrototypeBoard({
      prototypeId: 100,
      name: '新画板',
      externalGuid: '',
      width: 100,
      height: 200,
      imagePath: 'boards/new.png',
      thumbPath: '',
      sortOrder: 0,
    }, tx);
    const boards = await listPrototypeBoardIdsByName(100, tx);
    assert.deepEqual(boards.map((row) => row.name), ['新画板']);
    await updatePrototypeBoardLink(1, boards[0].id, false, tx);
    await updatePrototypeVersionAndSync({
      prototypeId: 100,
      versionLabel: 'v2',
      updatedAt: '2026-01-02 00:00:00',
      syncSourcePath: '/new/source',
    }, tx);
  });

  const prototype = await findPrototypeWorkRow(100, adb);
  assert.equal(prototype?.version_label, 'v2');
  assert.equal(prototype?.sync_source_path, '/new/source');
  const link = db.prepare(`SELECT board_id, drifted FROM requirement_board_links WHERE id = 1`).get() as { board_id: number; drifted: number };
  assert.equal(link.drifted, 0);
  assert.ok(link.board_id > 0);
});

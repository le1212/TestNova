import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import test from 'node:test';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import { createAsyncDatabase } from '../src/db/async.js';
import { applyMixedDocRepair, auditRequirementPrototypes, planMixedDocRepair } from '../src/modules/requirements/services/mixedDocs.js';

const RAW = [
  '## 订单详情-待支付',
  '',
  '小程序待支付详情：立即兑换、拨号盘。',
  '',
  '## 小程序首页',
  '',
  '小程序首页内容。',
  '',
  '## 商品管理',
  '',
  '后台商品管理。',
  '',
].join('\n');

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
      (100, 1, '后台商家系统', 'xdpacks'),
      (101, 1, '小程序', 'xdpacks');
    UPDATE prototypes SET endpoint_id = 11 WHERE id = 100;
    UPDATE prototypes SET endpoint_id = 10 WHERE id = 101;
    INSERT INTO requirements (id, project_id, name, raw_content, endpoint_id) VALUES (1, 1, '混装需求', '${RAW.replace(/'/g, "''")}', NULL);
    INSERT INTO requirement_board_links (requirement_id, prototype_id, board_id, board_name, section_id, section_title) VALUES
      (1, 100, NULL, '订单详情-待支付', 's-1', '订单详情-待支付'),
      (1, 101, NULL, '订单-待支付', 's-1', '订单详情-待支付'),
      (1, 101, NULL, '首页', 's-2', '小程序首页'),
      (1, 100, NULL, '商品管理', 's-3', '商品管理');
    INSERT INTO requirement_points (id, requirement_id, title, endpoint_id) VALUES
      (20, 1, '订单详情-待支付', NULL),
      (21, 1, '商品管理', NULL);
  `);
}

test('混装审计识别多原型文档与共享章节', async () => {
  const db = createDatabase();
  seed(db);

  const audit = await auditRequirementPrototypes(1, createAsyncDatabase(db));
  const doc = audit.find((item) => item.requirement_id === 1)!;

  assert.equal(doc.mixed, true);
  assert.equal(doc.prototypes.length, 2);
  assert.deepEqual(doc.shared_sections.map((item) => item.section_id), ['s-1']);
});

test('清理只删除外来章节，共享章节转待重生成，章节序号重映射后绑定不悬挂', async () => {
  const db = createDatabase();
  seed(db);
  const database = createAsyncDatabase(db);

  const plan = await planMixedDocRepair(1, 1, 100, database);
  assert.equal(plan.can_apply, true);
  assert.deepEqual(plan.remove_sections.map((item) => item.title), ['小程序首页']);
  assert.deepEqual(plan.needs_regeneration.map((item) => item.title), ['订单详情-待支付']);
  assert.equal(plan.remove_links, 2);
  assert.equal(plan.endpoint?.name, '运营管理端');

  const result = await applyMixedDocRepair(1, 1, 100, database);
  assert.equal(result.removed_sections, 1);
  assert.equal(result.removed_links, 2);
  assert.equal(result.points_filled, 2);
  assert.equal(result.endpoint?.name, '运营管理端');

  const raw = (db.prepare(`SELECT raw_content AS raw FROM requirements WHERE id = 1`).get() as { raw: string }).raw;
  assert.equal(raw.includes('小程序首页'), false);
  assert.equal(raw.includes('订单详情-待支付'), true);
  assert.equal((db.prepare(`SELECT endpoint_id AS e FROM requirements WHERE id = 1`).get() as { e: number }).e, 11);
  assert.equal((db.prepare(`SELECT endpoint_id AS e FROM requirement_points WHERE id = 20`).get() as { e: number }).e, 11);
  // 只保留后台原型的绑定：共享章节 s-1 + 商品管理（删除 s-2 后由 s-3 重映射为 s-2）
  const links = db.prepare(`SELECT section_id, prototype_id FROM requirement_board_links WHERE requirement_id = 1 ORDER BY prototype_id, section_id`).all() as Array<{ section_id: string; prototype_id: number }>;
  assert.deepEqual(links, [
    { section_id: 's-1', prototype_id: 100 },
    { section_id: 's-2', prototype_id: 100 },
  ]);
});

test('外来章节存在同名需求点时拒绝自动删除', async () => {
  const db = createDatabase();
  seed(db);
  db.prepare(`INSERT INTO requirement_points (id, requirement_id, title) VALUES (30, 1, '小程序首页')`).run();
  const database = createAsyncDatabase(db);

  const plan = await planMixedDocRepair(1, 1, 100, database);
  assert.equal(plan.can_apply, false);
  assert.equal(plan.blocked_points.length, 1);
  await assert.rejects(() => applyMixedDocRepair(1, 1, 100, database), /同名需求点/);
});

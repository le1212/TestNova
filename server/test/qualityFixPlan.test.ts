import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { createAsyncDatabase } from '../src/db/async.js';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import { applyFixPlan, type FixOp } from '../src/modules/requirements/index.js';
import { buildQualityFixPlan, type QualityFixResolution } from '../src/modules/requirements/index.js';

function createDatabase(): Database.Database {
  const database = new Database(':memory:');
  database.pragma('foreign_keys = ON');
  initializeSchema(database);
  runMigrations(database);
  return database;
}

function seedRequirement(database: Database.Database): void {
  database.prepare('INSERT INTO projects(id, name) VALUES(1, ?)').run('Project');
  database.prepare('INSERT INTO requirements(id, project_id, name) VALUES(10, 1, ?)').run('Doc');
}

function insertPoint(database: Database.Database, id: number, title: string, description: string, category = '', priority = 'P2'): void {
  database.prepare(
    `INSERT INTO requirement_points(id, requirement_id, title, description, priority, category, status, sort) VALUES (?, 10, ?, ?, ?, ?, 'open', ?)`
  ).run(id, title, description, priority, category, id);
}

test('applyFixPlan：拆分回写原点并新建剩余部分，重复应用幂等', async () => {
  const database = createDatabase();
  seedRequirement(database);
  insertPoint(database, 201, '登录规则', '初始读取当前筛选；加载时标签和卡片显示骨架；空态显示暂无数据；失败不显示伪装成功');

  const ops: FixOp[] = [{
    op: 'split',
    point_id: 201,
    point_title: '登录规则',
    points: [
      { title: '登录骨架加载', description: '初始读取当前筛选；加载时标签和卡片显示骨架', priority: 'P2', category: '登录', code: '' },
      { title: '登录空态提示', description: '空态显示暂无数据', priority: 'P2', category: '登录', code: '' },
    ],
    old: { description: '初始读取当前筛选；加载时标签和卡片显示骨架；空态显示暂无数据；失败不显示伪装成功' },
    reason: '体检拆分',
  }] as unknown as FixOp[];

  const first = await applyFixPlan(10, ops, 'tester', { database: createAsyncDatabase(database) });
  assert.equal(first.updated, 1);
  assert.equal(first.created, 1);
  assert.equal(first.splits, 1);
  const rows = database.prepare(`SELECT title, description, sort FROM requirement_points WHERE requirement_id = 10 ORDER BY sort, id`).all() as any[];
  assert.equal(rows.length, 2);
  assert.equal(rows[0].title, '登录骨架加载');
  assert.equal(rows[1].title, '登录空态提示');

  // 重复应用：原点已变成第一条内容，快照比对失败会跳过而不是再次拆分
  const second = await applyFixPlan(10, ops, 'tester', { database: createAsyncDatabase(database) });
  assert.equal(second.created + second.splits, 0);
  assert.equal(second.skipped.length >= 1, true);
});

test('applyFixPlan：拆分前点被人工修改时跳过以防覆盖', async () => {
  const database = createDatabase();
  seedRequirement(database);
  insertPoint(database, 202, '退货规则', '原始描述');
  database.prepare(`UPDATE requirement_points SET description = '人工改过的描述' WHERE id = 202`).run();
  const ops: FixOp[] = [{
    op: 'split',
    point_id: 202,
    point_title: '退货规则',
    points: [
      { title: 'A', description: 'p1', priority: 'P2', category: '', code: '' },
      { title: 'B', description: 'p2', priority: 'P2', category: '', code: '' },
    ],
    old: { description: '原始描述' },
    reason: 'r',
  }] as unknown as FixOp[];
  const result = await applyFixPlan(10, ops, 'tester', { database: createAsyncDatabase(database) });
  assert.equal(result.splits, 0);
  assert.equal(result.skipped.length, 1);
  assert.match(result.skipped[0], /人工修改/);
  const row = database.prepare(`SELECT title, description FROM requirement_points WHERE id = 202`).get() as any;
  assert.equal(row.title, '退货规则');
  assert.equal(row.description, '人工改过的描述');
});

test('buildQualityFixPlan：伪点删除、AI 拆分/归类/合并形成操作，命中缓存不再调模型', async () => {
  const database = createDatabase();
  seedRequirement(database);
  insertPoint(database, 101, '一、系统概述', '本章介绍系统整体结构与各业态页面树，内容详见后续章节');
  insertPoint(database, 102, '登录规则', '初始读取当前筛选；加载时标签和卡片显示骨架；空态显示暂无数据；失败提示错误', '登录');
  insertPoint(database, 103, '导出报表', '支持将当前列表导出为 Excel 文件并提供下载');
  insertPoint(database, 104, '优惠券使用', '订单金额满 100 元时可使用 10 元优惠券，每单限用一张', '营销');
  insertPoint(database, 105, '优惠券使用', '优惠券使用成功后订单状态更新为已支付并推送通知', '营销');
  insertPoint(database, 106, '签收', '点击签收');

  let resolveCalls = 0;
  const resolve = async (): Promise<QualityFixResolution[]> => {
    resolveCalls += 1;
    return [
      { key: 'multi:102', action: 'split', points: [
        { title: '登录骨架加载', description: '初始读取当前筛选；加载时标签和卡片显示骨架' },
        { title: '登录空态提示', description: '空态显示暂无数据' },
      ] },
      { key: 'cat:103', action: 'classify', category: '报表' },
      { key: 'dup:104-105', action: 'merge', survivor_id: 104 },
    ];
  };

  const first = await buildQualityFixPlan(10, { database: createAsyncDatabase(database), resolve });
  assert.equal(resolveCalls, 1);
  const ops = first.plan.ops;
  assert.equal(ops.filter((op) => op.op === 'delete' && op.point_id === 101).length, 1);
  const split = ops.find((op) => op.op === 'split');
  assert.equal(split?.point_id, 102);
  assert.equal((split?.points as unknown[]).length, 2);
  assert.equal(ops.some((op) => op.op === 'update' && op.point_id === 103 && (op.fields as any)?.category === '报表'), true);
  const merge = ops.find((op) => op.op === 'merge');
  assert.equal(merge?.point_id, 104);
  assert.deepEqual(merge?.absorb_ids, [105]);
  assert.equal(first.plan.summary.splits, 1);
  assert.equal(first.plan.summary.merges, 1);
  assert.equal(first.plan.summary.deletes, 1);
  assert.equal(first.plan.summary.updates, 1);
  // too_short 需要原文依据，提示走对齐模式而不是编造
  assert.equal(first.plan.summary.warnings.some((line) => line.includes('对齐原文')), true);
  assert.equal(first.report.issue_count > 0, true);

  // 点未变时命中计划缓存，模型不再被调用
  const second = await buildQualityFixPlan(10, { database: createAsyncDatabase(database), resolve });
  assert.equal(resolveCalls, 1);
  assert.equal(second.plan.summary.cached, true);
  // 缓存经 JSON 序列化，显式的 on_confirmed: undefined 键会被丢弃，比对前归一化
  assert.deepEqual(JSON.parse(JSON.stringify(second.plan.ops)), JSON.parse(JSON.stringify(first.plan.ops)));
});

test('buildQualityFixPlan：AI 返回缺失或 skip 的问题计入告警而不是静默丢失', async () => {
  const database = createDatabase();
  seedRequirement(database);
  insertPoint(database, 111, '点单规则', '支持堂食点单；支持外带点单；支持预约自提点单；支持店内扫码点单', '订单');
  const result = await buildQualityFixPlan(10, { database: createAsyncDatabase(database), resolve: async () => [] });
  assert.equal(result.plan.ops.length, 0);
  assert.equal(result.plan.summary.warnings.some((line) => line.includes('未形成修复操作')), true);
});

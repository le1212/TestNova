import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { createAsyncDatabase } from '../src/db/async.js';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import { shardByChapter, normalizeStructuredPoints } from '../src/modules/requirements/services/structure.js';
import { applyFixPlan, buildFixPlan, validateFixPlanOp, type ExistingPoint, type FixOp } from '../src/modules/requirements/index.js';
import { auditRequirementPoints, isMetaPointTitle } from '../src/modules/requirements/index.js';

/** 缓存相关用例的独立内存库：schema + 全量迁移，与真实库隔离。 */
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

test('shardByChapter 按 ## 分片，前导内容独立成片', () => {
  const shards = shardByChapter([
    '# 星测商城员工端 需求文档',
    '',
    '## 一、项目概述',
    '茶楼、康养等五业态。',
    '',
    '## 二、登录',
    '支持手机号登录。',
  ].join('\n'));
  assert.equal(shards.length, 3);
  assert.match(shards[0], /^#/);
  assert.match(shards[1], /^## 一、项目概述/);
  assert.match(shards[2], /^## 二、登录/);
});

test('shardByChapter 无二级标题时整篇成单片，空文档为空', () => {
  assert.equal(shardByChapter('只有一段没有标题的内容').length, 1);
  assert.equal(shardByChapter('   \n\n').length, 0);
});

test('normalizeStructuredPoints 过滤空标题、去重、兜底优先级与分类', () => {
  const points = normalizeStructuredPoints({
    points: [
      { title: '  支持手机号登录 ', description: '验证码 5 分钟有效', priority: 'p1', category: '' },
      { title: '支持手机号登录', description: '重复项应被丢弃' },
      { title: '', description: '无标题丢弃' },
      { title: '会员规则', description: 'x', priority: 'X9' },
    ],
  }, '二、登录');
  assert.equal(points.length, 2);
  assert.deepEqual(points[0], { title: '支持手机号登录', description: '验证码 5 分钟有效', priority: 'P1', category: '二、登录', code: '' });
  assert.equal(points[1].priority, 'P2');
});

test('isMetaPointTitle：说明类章节全词命中，真实功能不误伤', () => {
  assert.equal(isMetaPointTitle('0. 使用说明'), true);
  assert.equal(isMetaPointTitle('0.1 文档结构与来源'), true);
  assert.equal(isMetaPointTitle('0.2 版本与冲突裁决'), true);
  assert.equal(isMetaPointTitle('0.3 标记含义'), true);
  assert.equal(isMetaPointTitle('0.4 完整目录'), true);
  assert.equal(isMetaPointTitle('附录 B 需求来源与相关文档'), true);
  assert.equal(isMetaPointTitle('附录 C 待确认事项与需求缺口'), true);
  assert.equal(isMetaPointTitle('修订历史'), true);
  assert.equal(isMetaPointTitle('支持查看版本记录'), false);
  assert.equal(isMetaPointTitle('报表图例配置'), false);
  assert.equal(isMetaPointTitle('支持手机号验证码登录'), false);
});

test('auditRequirementPoints：说明类章节标为伪点，供体检修复循环删除', () => {
  const report = auditRequirementPoints([
    { id: 1, title: '0.3 标记含义', description: '标记说明详见前文', priority: 'P2', category: '' },
    { id: 2, title: '支持手机号验证码登录', description: '验证码 5 分钟有效，连续错误三次账户锁定 30 分钟', priority: 'P1', category: '登录' },
  ]);
  const meta = report.issues.find((issue) => issue.point_id === 1);
  assert.equal(meta?.type, 'pseudo_point');
  assert.equal(meta?.message.includes('文档说明'), true);
  assert.equal(report.issues.some((issue) => issue.point_id === 2), false);
});

test('normalizeStructuredPoints：模型输出的说明类章节条目被确定性过滤', () => {
  const points = normalizeStructuredPoints({
    points: [
      { title: '0.4 完整目录', description: '全文目录', priority: 'P2', category: '' },
      { title: '附录 C 待确认事项与需求缺口', description: '待确认内容', priority: 'P2', category: '' },
      { title: '支持手机号验证码登录', description: '验证码 5 分钟有效', priority: 'P1', category: '登录' },
    ],
  }, '前言');
  assert.equal(points.length, 1);
  assert.equal(points[0].title, '支持手机号验证码登录');
});

/** 纠偏测试统一关闭语义匹配：Embedding 走注入，避免测试依赖真实向量服务。 */
const embedOff = async (texts: string[]) => texts.map(() => null);

test('buildFixPlan：字段差异产出 update，新点产出 create，伪章节未匹配产出 delete', async () => {
  const existing: ExistingPoint[] = [
    { id: -1, title: '3.1 登录页面初始状态', description: '页面展示欢迎标题', priority: 'P2', category: '登录', status: 'open' },
    { id: -2, title: '二、整体信息架构', description: '五业态页面树详见附录A', priority: 'P2', category: '', status: 'open' },
    { id: -3, title: '人工维护的规则', description: '模型没再输出，但不应被删除', priority: 'P1', category: '登录', status: 'open' },
  ];
  const plan = await buildFixPlan(existing, 'raw', {
    structure: async () => ({
      points: [
        { title: '登录页面初始状态', description: '页面展示欢迎标题，未登录时跳转登录页', priority: 'P1', category: '登录' },
        { title: '验证码登录', description: '验证码 5 分钟有效', priority: 'P2', category: '登录' },
      ],
      warnings: [],
    }),
    embed: embedOff,
  });

  const updates = plan.ops.filter((op) => op.op === 'update');
  const creates = plan.ops.filter((op) => op.op === 'create');
  const deletes = plan.ops.filter((op) => op.op === 'delete');
  assert.equal(updates.length, 1);
  assert.equal(updates[0].point_id, -1);
  assert.equal((updates[0].fields as any).description.includes('跳转登录页'), true);
  // 归一化标题等价（仅编号差异）时不应触发改名，避免标题反复横跳
  assert.equal((updates[0].fields as any).title, undefined);
  assert.equal(creates.length, 1);
  assert.equal(creates[0].point?.title, '验证码登录');
  // 只有章节伪需求点才被建议删除；模型遗漏的点保持不动
  assert.deepEqual(deletes.map((op) => op.point_id), [-2]);
  assert.equal(plan.summary.untouched, 1);
});

test('buildFixPlan：内容无差异的匹配点不产生操作', async () => {
  const existing: ExistingPoint[] = [
    { id: -31, title: '点单', description: '支持堂食与外带', priority: 'P2', category: '订单', status: 'open' },
  ];
  const plan = await buildFixPlan(existing, 'raw', {
    structure: async () => ({
      points: [{ title: '点单', description: '支持堂食与外带', priority: 'P2', category: '订单' }],
      warnings: [],
    }),
    embed: embedOff,
  });
  assert.deepEqual(plan.ops, []);
  assert.equal(plan.summary.untouched, 1);
});

function existingMap(rows: ExistingPoint[]) {
  return new Map(rows.map((row) => [Number(row.id), row]));
}

test('validateFixPlanOp：归属、已确认守卫与字段白名单', () => {
  const rows: ExistingPoint[] = [
    { id: 1, title: '点单', description: 'x', priority: 'P2', category: '订单', status: 'confirmed' },
    { id: 2, title: '退货', description: 'x', priority: 'P2', category: '订单', status: 'open' },
  ];
  const map = existingMap(rows);
  assert.equal(validateFixPlanOp({ op: 'delete', point_id: 1 }, map).ok, false);
  assert.equal(validateFixPlanOp({ op: 'delete', point_id: 1, on_confirmed: true }, map).ok, true);
  assert.equal(validateFixPlanOp({ op: 'update', point_id: 2, fields: { description: 'new' } }, map).ok, true);
  assert.equal(validateFixPlanOp({ op: 'update', point_id: 2, fields: { hack: 1 } }, map).ok, false);
  assert.equal(validateFixPlanOp({ op: 'update', point_id: 2, fields: { title: '  ' } }, map).ok, false);
  assert.equal(validateFixPlanOp({ op: 'update', point_id: 99, fields: { title: 'x' } }, map).ok, false);
  assert.equal(validateFixPlanOp({ op: 'create', point: { title: '新点', description: '', priority: 'P1', category: 'x' } }, map).ok, true);
  assert.equal(validateFixPlanOp({ op: 'create', point: { title: '', description: '', priority: 'P1', category: '' } }, map).ok, false);
});

test('validateFixPlanOp：merge 校验并入目标、自身与已确认守卫', () => {
  const rows: ExistingPoint[] = [
    { id: 1, title: '主点', description: 'x', priority: 'P2', category: '', status: 'open' },
    { id: 2, title: '重复点', description: 'x', priority: 'P2', category: '', status: 'confirmed' },
    { id: 3, title: '其他点', description: 'x', priority: 'P2', category: '', status: 'open' },
  ];
  const map = existingMap(rows);
  assert.equal(validateFixPlanOp({ op: 'merge', point_id: 1, absorb_ids: [3], fields: {} }, map).ok, true);
  // 含已确认点：必须显式 on_confirmed
  assert.equal(validateFixPlanOp({ op: 'merge', point_id: 1, absorb_ids: [2], fields: {} }, map).ok, false);
  assert.equal(validateFixPlanOp({ op: 'merge', point_id: 1, absorb_ids: [2], fields: {}, on_confirmed: true }, map).ok, true);
  assert.equal(validateFixPlanOp({ op: 'merge', point_id: 1, absorb_ids: [1], fields: {} }, map).ok, false);
  assert.equal(validateFixPlanOp({ op: 'merge', point_id: 1, absorb_ids: [], fields: {} }, map).ok, false);
  assert.equal(validateFixPlanOp({ op: 'merge', point_id: 1, absorb_ids: [99], fields: {} }, map).ok, false);
  assert.equal(validateFixPlanOp({ op: 'merge', point_id: 1, absorb_ids: [3], fields: { hack: 1 } }, map).ok, false);
});

test('FixOp 类型契约：计划操作只包含四种类型', () => {
  const ops: FixOp[] = [
    { op: 'update', point_id: 1, point_title: 'a', fields: { description: 'x' }, reason: 'r' },
    { op: 'merge', point_id: 2, point_title: 'b', absorb_ids: [3], absorb_titles: ['c'], reason: 'r' },
    { op: 'delete', point_id: 4, point_title: 'd', reason: 'r' },
    { op: 'create', point: { title: 'e', description: '', priority: 'P2', category: '' }, reason: 'r' },
  ];
  assert.equal(new Set(ops.map((op) => op.op)).size, 4);
});

test('normalizePointTitle 兼容「第X步：」前缀，供纠偏计划匹配既有导入格式', async () => {
  const { normalizePointTitle } = await import('../src/modules/requirements/index.js');
  assert.equal(normalizePointTitle('第一步：账号密码验证'), '账号密码验证');
  assert.equal(normalizePointTitle('3.2 点单'), '点单');
  const existing: ExistingPoint[] = [
    { id: -21, title: '第一步：账号密码验证', description: '输入账号与密码后点击登录', priority: 'P2', category: '登录', status: 'open' },
  ];
  const plan = await buildFixPlan(existing, 'raw', {
    structure: async () => ({
      points: [{ title: '账号密码验证', description: '输入账号与密码后点击登录', priority: 'P2', category: '登录' }],
      warnings: [],
    }),
    embed: embedOff,
  });
  assert.deepEqual(plan.ops, []);
});

test('buildFixPlan：语义匹配让改写标题归位，重复点合并，净变化为负', async () => {
  const existing: ExistingPoint[] = [
    { id: -11, title: '1. 用户登录', description: '支持手机号验证码登录', priority: 'P2', category: '登录', status: 'open' },
    { id: -12, title: '2. 用户登录', description: '支持手机号验证码登录', priority: 'P2', category: '登录', status: 'open' },
    { id: -13, title: '一、系统概述', description: '本章介绍系统整体结构', priority: 'P2', category: '概述', status: 'open' },
  ];
  // 三维向量：AI 登录点与现有登录点同向；导出报表、伪章节各自独立
  const vectors = [
    [1, 0, 0],      // AI 支持手机号验证码登录
    [0, 1, 0],      // AI 导出报表
    [0.9, 0.1, 0],  // 现有 -11
    [0.95, 0.05, 0], // 现有 -12（与 -11 近重复）
    [0, 0, 1],      // 现有 -13 伪章节
  ];
  const plan = await buildFixPlan(existing, 'raw', {
    structure: async () => ({
      points: [
        { title: '支持手机号验证码登录', description: '支持手机号验证码登录', priority: 'P1', category: '登录' },
        { title: '导出报表', description: '支持导出 Excel 报表', priority: 'P2', category: '报表' },
      ],
      warnings: [],
    }),
    embed: async () => vectors,
  });
  const updates = plan.ops.filter((op) => op.op === 'update');
  const merges = plan.ops.filter((op) => op.op === 'merge');
  assert.equal(plan.summary.matched, 1);
  // 改写标题通过语义匹配归位，而不是「旧点保留 + 新点 create」；
  // AI 点与 -12 相似度更高，配对 -12、近重复的 -11 并入。
  // 主点的字段更新（含改名）由 merge 一并携带，不再对主点单发 update
  assert.equal(updates.length, 0);
  assert.equal(merges.length, 1);
  assert.equal(merges[0].point_id, -12);
  assert.deepEqual(merges[0].absorb_ids, [-11]);
  assert.equal((merges[0].fields as any).title, '支持手机号验证码登录');
  assert.equal((merges[0].fields as any).priority, 'P1');
  assert.equal(plan.summary.creates, 1);
  assert.equal(plan.summary.deletes, 1);
  assert.equal(plan.summary.absorbed, 1);
  assert.equal(plan.summary.net, -1);
});

test('buildFixPlan：Embedding 不可用时退回标题匹配并在 warnings 说明', async () => {
  const existing: ExistingPoint[] = [
    { id: -41, title: '用户登录', description: '支持手机号验证码登录', priority: 'P2', category: '登录', status: 'open' },
    { id: -42, title: '一、系统概述', description: 'x', priority: 'P2', category: '', status: 'open' },
  ];
  const plan = await buildFixPlan(existing, 'raw', {
    structure: async () => ({
      points: [{ title: '支持手机号验证码登录', description: '支持手机号验证码登录', priority: 'P2', category: '登录' }],
      warnings: [],
    }),
    embed: embedOff,
  });
  assert.equal(plan.summary.matched, 0);
  assert.equal(plan.summary.creates, 1);
  assert.equal(plan.summary.deletes, 1);
  assert.equal(plan.summary.warnings.some((line) => line.includes('Embedding 服务不可用')), true);
});

test('buildFixPlan：结构化有失败分片时不给任何删除建议', async () => {
  const existing: ExistingPoint[] = [
    { id: -51, title: '一、系统概述', description: 'x', priority: 'P2', category: '', status: 'open' },
  ];
  const plan = await buildFixPlan(existing, 'raw', {
    structure: async () => ({ points: [], warnings: ['第 1/3 片结构化失败，该片保留规则解析结果'] }),
    embed: embedOff,
  });
  assert.deepEqual(plan.ops, []);
  assert.equal(plan.summary.untouched, 1);
});

test('buildFixPlan：AI 跨章输出的语义重复点合并为一条并告警', async () => {
  const plan = await buildFixPlan(
    [{ id: -61, title: '订单', description: 'x', priority: 'P2', category: '', status: 'open' }],
    'raw',
    {
      structure: async () => ({
        points: [
          { title: '下单流程', description: 'a', priority: 'P2', category: '' },
          { title: '提交订单', description: 'a', priority: 'P2', category: '' },
        ],
        warnings: [],
      }),
      embed: async () => [[1, 0], [1, 0], [0, 1]],
    }
  );
  assert.equal(plan.summary.ai_points, 1);
  assert.equal(plan.summary.warnings.some((line) => line.includes('语义重复')), true);
});

test('buildFixPlan：原文与需求点未变时命中计划缓存，需求点变化后失效重建', async () => {
  const database = createDatabase();
  const asyncDatabase = createAsyncDatabase(database);
  seedRequirement(database);
  const existing: ExistingPoint[] = [
    { id: -71, title: '点单', description: '支持堂食与外带', priority: 'P2', category: '订单', status: 'open' },
  ];
  let structureCalls = 0;
  let embedCalls = 0;
  const structure = async () => {
    structureCalls += 1;
    return { points: [{ title: '点单', description: '支持堂食与外带', priority: 'P2', category: '订单' }], warnings: [] };
  };
  const embed = async () => {
    embedCalls += 1;
    return [[1, 0], [1, 0]];
  };
  const build = (points: ExistingPoint[], force = false) => buildFixPlan(points, 'raw', { requirementId: 10, structure, embed, database: asyncDatabase, force });

  const first = await build(existing);
  assert.equal(first.summary.cached, false);
  assert.equal(structureCalls, 1);
  assert.equal(embedCalls, 1);

  // 原文与需求点都未变：整份计划直接复用，模型与向量全部跳过
  const second = await build(existing);
  assert.equal(second.summary.cached, true);
  assert.equal(structureCalls, 1);
  assert.equal(embedCalls, 1);
  assert.deepEqual(second.ops, first.ops);

  // 需求点被修改：指纹变化计划缓存失效重建；结构化仍命中所以不再调模型
  const changed: ExistingPoint[] = [{ ...existing[0], description: '支持堂食、外带与预约自提' }];
  const third = await build(changed);
  assert.equal(structureCalls, 1);
  assert.equal(embedCalls, 2);

  // force 强制重建：计划与结构化缓存都绕过
  await build(existing, true);
  assert.equal(structureCalls, 2);
  assert.equal(embedCalls, 3);

  // 每文档只保留最新指纹行
  const count = database.prepare(`SELECT COUNT(*) AS n FROM requirement_fixplan_cache WHERE requirement_id = 10`).get() as any;
  assert.equal(count.n, 1);
});

test('applyFixPlan：计划生成后点被人工修改时跳过以防覆盖', async () => {
  const database = createDatabase();
  const asyncDatabase = createAsyncDatabase(database);
  seedRequirement(database);
  const insert = database.prepare(
    `INSERT INTO requirement_points(id, requirement_id, title, description, priority, category, status, sort) VALUES (?, 10, ?, ?, 'P2', '订单', 'open', ?)`
  );
  insert.run(101, '点A', '原始描述', 1);
  insert.run(102, '点B', '原始描述', 2);
  // 计划构建后 102 被人工编辑，计划携带的旧值快照已过期
  database.prepare(`UPDATE requirement_points SET description = '人工改过的描述' WHERE id = 102`).run();

  const ops: FixOp[] = [
    { op: 'update', point_id: 101, point_title: '点A', fields: { description: 'AI 新描述' }, old: { description: '原始描述' }, reason: 'r' },
    { op: 'update', point_id: 102, point_title: '点B', fields: { description: 'AI 基于旧快照的描述' }, old: { description: '原始描述' }, reason: 'r' },
  ];
  const result = await applyFixPlan(10, ops, 'tester', { database: asyncDatabase });
  assert.equal(result.updated, 1);
  assert.equal(result.skipped.length, 1);
  assert.match(result.skipped[0], /人工修改/);
  const rows = database.prepare(`SELECT id, description FROM requirement_points ORDER BY id`).all() as any[];
  assert.equal(rows[0].description, 'AI 新描述');
  assert.equal(rows[1].description, '人工改过的描述');
});

test('build+apply 全链路：合并主点同批应用不再误报「人工修改」', async () => {
  const database = createDatabase();
  const asyncDatabase = createAsyncDatabase(database);
  seedRequirement(database);
  const insert = database.prepare(
    `INSERT INTO requirement_points(id, requirement_id, title, description, priority, category, status, sort) VALUES (?, 10, ?, ?, ?, '登录', 'open', ?)`
  );
  insert.run(201, '1. 用户登录', '支持手机号验证码登录', 'P2', 1);
  insert.run(202, '2. 用户登录', '支持手机号验证码登录', 'P2', 2);
  const existing = database
    .prepare(`SELECT id, title, description, priority, category, status FROM requirement_points WHERE requirement_id = 10 ORDER BY id`)
    .all() as any[];
  const plan = await buildFixPlan(existing, 'raw', {
    structure: async () => ({
      points: [{ title: '支持手机号验证码登录', description: '支持手机号验证码登录', priority: 'P1', category: '登录' }],
      warnings: [],
    }),
    // AI 点与 202 更相近：配对 202 为主点（含改名/提级），201 为近重复并入
    embed: async () => [[1, 0, 0], [0.9, 0.1, 0], [0.95, 0.05, 0]],
  });
  assert.equal(plan.ops.filter((op) => op.op === 'update').length, 0);
  const result = await applyFixPlan(10, plan.ops, 'tester', { database: asyncDatabase });
  assert.deepEqual(result.skipped, []);
  assert.equal(result.merged, 1);
  assert.equal(result.absorbed, 1);
  const remaining = database.prepare(`SELECT id, title, priority FROM requirement_points WHERE requirement_id = 10`).all() as any[];
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].id, 202);
  assert.equal(remaining[0].title, '支持手机号验证码登录');
  assert.equal(remaining[0].priority, 'P1');
});

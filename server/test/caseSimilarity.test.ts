import { createAsyncDatabase } from '../src/db/async.js';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import test from 'node:test';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import { buildCaseSimilarityIndex, findSimilarCases, findSimilarCaseGroups } from '../src/modules/cases/public.js';
import { runPipeline, type PipelineContext } from '../src/modules/cases/index.js';

/**
 * 内容相似度查重：核心目标场景是「标题改写、测试方向与内容大致一样」，
 * 标题精确 / 归一化查重（caseReuse）对这类重复无能为力。
 */
function createDatabase(): Database.Database {
  const database = new Database(':memory:');
  database.pragma('foreign_keys = ON');
  initializeSchema(database);
  runMigrations(database);
  return database;
}

function seedCases(database: Database.Database): void {
  database.prepare(`INSERT INTO projects(id, name) VALUES(1, '项目')`).run();
  database.prepare(`INSERT INTO modules(id, project_id, name, sort) VALUES(7, 1, '订单', 1)`).run();
  database.prepare(`INSERT INTO modules(id, project_id, name, parent_id, sort) VALUES(8, 1, '查询', 7, 1)`).run();
  // 标题 A：登录密码错误提示；正文有前置 + 步骤 + 预期
  database
    .prepare(`INSERT INTO cases(id, project_id, module_id, title, precondition, steps, expected) VALUES(50, 1, 8, ?, ?, ?, ?)`)
    .run('登录页密码错误提示校验', '已注册账号', JSON.stringify(['打开登录页', '输入错误密码', '点击登录']), '提示密码错误');
  // 标题 B：订单查询，与 A 无关
  database
    .prepare(`INSERT INTO cases(id, project_id, module_id, title, steps, expected) VALUES(51, 1, 7, ?, ?, ?)`)
    .run('查询订单列表', JSON.stringify(['进入订单页面', '点击查询按钮']), '显示订单列表');
}

test('相似度：标题改写、正文一致 → 命中且相似度满分（核心场景）', async () => {
  const database = createDatabase();
  seedCases(database);
  const index = await buildCaseSimilarityIndex(createAsyncDatabase(database), 1);
  const hit = index.findSimilar({
    title: '密码输错时的报错验证',
    precondition: '已注册账号',
    steps: ['打开登录页', '输入错误密码', '点击登录'],
    expected: '提示密码错误',
  });
  assert.ok(hit);
  assert.equal(hit.case_id, 50);
  assert.equal(hit.similarity, 1);
  assert.equal(hit.module, '订单 / 查询');
});

test('相似度：全角 / 标点 / 空白差异归一化后仍命中', async () => {
  const database = createDatabase();
  seedCases(database);
  const index = await buildCaseSimilarityIndex(createAsyncDatabase(database), 1);
  const hit = index.findSimilar({
    title: '登录页 密码错误提示校验！',
    precondition: '已注册账号。',
    steps: ['１．打开登录页', '２．输入错误密码', '３．点击登录'],
    expected: '提示「密码错误」',
  });
  assert.ok(hit);
  assert.equal(hit.case_id, 50);
  assert.ok(hit.similarity >= 0.75);
});

test('相似度：仅主题相近、内容不同 → 不命中', async () => {
  const database = createDatabase();
  seedCases(database);
  const index = await buildCaseSimilarityIndex(createAsyncDatabase(database), 1);
  const hit = index.findSimilar({
    title: '订单导出功能校验',
    precondition: '存在已完成订单',
    steps: ['进入订单页面', '点击导出按钮', '确认文件下载'],
    expected: '导出包含全部订单的表格文件',
  });
  assert.equal(hit, null);
});

test('相似度：steps 数组与换行文本两种形态等价', async () => {
  const database = createDatabase();
  seedCases(database);
  const index = await buildCaseSimilarityIndex(createAsyncDatabase(database), 1);
  const fromArray = index.findSimilar({ title: '密码错误提示验证', steps: ['打开登录页', '输入错误密码', '点击登录'], expected: '提示密码错误' });
  const fromText = index.findSimilar({ title: '密码错误提示验证', steps: '打开登录页\n输入错误密码\n点击登录', expected: '提示密码错误' });
  assert.ok(fromArray && fromText);
  assert.equal(fromArray.case_id, fromText.case_id);
  assert.equal(fromArray.similarity, fromText.similarity);
});

test('相似度：正文缺失或过短退化为标题比对，改写标题不误报', async () => {
  const database = createDatabase();
  seedCases(database);
  const index = await buildCaseSimilarityIndex(createAsyncDatabase(database), 1);
  // 与 A 同标题、无正文：标题精确比对命中
  const sameTitle = index.findSimilar({ title: '登录页密码错误提示校验' });
  assert.ok(sameTitle);
  assert.equal(sameTitle.case_id, 50);
  assert.equal(sameTitle.similarity, 1);
  // 改写标题、无正文：标题 Dice 不足以过阈值
  assert.equal(index.findSimilar({ title: '密码输错时的报错验证' }), null);
  // 通用话术正文过短（< 12 归一化字符）：退化为标题比对，不因「打开页面、检查显示」这类模板步骤误报
  assert.equal(index.findSimilar({ title: '首页轮播图展示校验', steps: '打开页面\n检查显示' }), null);
});

test('相似度：空输入与超短输入不命中', async () => {
  const database = createDatabase();
  seedCases(database);
  const index = await buildCaseSimilarityIndex(createAsyncDatabase(database), 1);
  assert.equal(index.findSimilar({ title: '' }), null);
  assert.equal(index.findSimilar({ title: '查' }), null);
  assert.equal(index.findSimilar({ title: '登录', precondition: '已', steps: '', expected: '' }), null);
});

test('相似度：软删除用例不参与查重', async () => {
  const database = createDatabase();
  seedCases(database);
  // 标题更接近查询、正文与 A 一致的用例进入回收站后不应被命中
  database
    .prepare(`UPDATE cases SET deleted_at = datetime('now','localtime') WHERE id = 50`)
    .run();
  const index = await buildCaseSimilarityIndex(createAsyncDatabase(database), 1);
  const hit = index.findSimilar({
    title: '登录页面密码错误提示检查',
    precondition: '已注册账号',
    steps: ['打开登录页', '输入错误密码', '点击登录'],
    expected: '提示密码错误',
  });
  assert.equal(hit, null);
});

test('相似度：excludeIds 供编辑排除自身，不挡其他命中', async () => {
  const database = createDatabase();
  seedCases(database);
  // 排除 50 后同一查询不再命中
  const [excluded] = await findSimilarCases(createAsyncDatabase(database), 1, [{ title: '密码输错时的报错验证', precondition: '已注册账号', steps: ['打开登录页', '输入错误密码', '点击登录'], expected: '提示密码错误' }], { excludeIds: [50] });
  assert.equal(excluded, null);
  // 排除不相关的 51 不影响命中 50
  const [kept] = await findSimilarCases(createAsyncDatabase(database), 1, [{ title: '密码输错时的报错验证', precondition: '已注册账号', steps: ['打开登录页', '输入错误密码', '点击登录'], expected: '提示密码错误' }], { excludeIds: [51] });
  assert.ok(kept);
  assert.equal(kept.case_id, 50);
});

test('相似度：批量查询与入参顺序对齐', async () => {
  const database = createDatabase();
  seedCases(database);
  const hits = await findSimilarCases(createAsyncDatabase(database), 1, [
    { title: '密码输错时的报错验证', precondition: '已注册账号', steps: ['打开登录页', '输入错误密码', '点击登录'], expected: '提示密码错误' },
    { title: '订单金额统计报表校验', precondition: '存在历史订单', steps: ['进入报表页面', '选择统计周期'], expected: '展示订单金额汇总' },
    { title: '' },
  ]);
  assert.equal(hits.length, 3);
  assert.ok(hits[0]);
  assert.equal(hits[0]!.case_id, 50);
  assert.equal(hits[1], null);
  assert.equal(hits[2], null);
});

test('分组：全同文组 min_similarity=1，含差异组小于 1', async () => {
  const database = createDatabase();
  seedCases(database);
  const insert = database.prepare(`INSERT INTO cases(id, project_id, title, precondition, steps, expected) VALUES(?, 1, ?, ?, ?, ?)`);
  // 与 A（50）正文完全一致、标题不同 → 组内全配对 100%
  insert.run(52, '登录密码报错验证', '已注册账号', JSON.stringify(['打开登录页', '输入错误密码', '点击登录']), '提示密码错误');
  // 与 B（51）正文高度相似但有增补 → 相似度落在 [0.75, 1)
  insert.run(53, '订单列表高亮当前页检查', null, JSON.stringify(['进入订单页面', '点击查询按钮']), '显示订单列表并高亮当前页');
  const result = await findSimilarCaseGroups(createAsyncDatabase(database), 1);
  assert.equal(result.groups.length, 2);
  const identical = result.groups.find((group) => group.cases.some((item) => item.id === 50));
  assert.ok(identical);
  assert.equal(identical.min_similarity, 1);
  const drifted = result.groups.find((group) => group.cases.some((item) => item.id === 51));
  assert.ok(drifted);
  assert.ok(drifted.min_similarity >= 0.75 && drifted.min_similarity < 1, `实际 ${drifted.min_similarity}`);
});

function pipelineContext(mapping: Record<string, string>, extra: Partial<PipelineContext> = {}): PipelineContext {
  return { projectId: 1, conflict: 'add', mapping, ...extra };
}

test('分组：内容一致、标题改写的用例聚成一个相似分组', async () => {
  const database = createDatabase();
  seedCases(database);
  database
    .prepare(`INSERT INTO cases(id, project_id, title, precondition, steps, expected) VALUES(52, 1, ?, ?, ?, ?)`)
    .run('登录密码报错验证', '已注册账号', JSON.stringify(['打开登录页', '输入错误密码', '点击登录']), '提示密码错误');
  const result = await findSimilarCaseGroups(createAsyncDatabase(database), 1);
  assert.equal(result.groups.length, 1);
  assert.equal(result.groups[0].count, 2);
  assert.equal(result.groups[0].similarity, 1);
  // 组内按 updated_at 降序、同秒按 id 降序：52 为代表（保留对象），50 带与代表的直接相似度
  assert.equal(result.groups[0].cases[0].id, 52);
  assert.equal(result.groups[0].cases[0].similarity, null);
  assert.equal(result.groups[0].cases[1].id, 50);
  assert.equal(result.groups[0].cases[1].similarity, 1);
  assert.equal(result.total_redundant, 1);
});

test('分组：三条两两相似聚成一组，冗余按「每组保留一条」口径统计', async () => {
  const database = createDatabase();
  seedCases(database);
  const insertSimilar = database.prepare(`INSERT INTO cases(id, project_id, title, precondition, steps, expected) VALUES(?, 1, ?, ?, ?, ?)`);
  insertSimilar.run(52, '登录密码报错验证', '已注册账号', JSON.stringify(['打开登录页', '输入错误密码', '点击登录']), '提示密码错误');
  insertSimilar.run(53, '密码错误场景提示检查', '已注册账号', JSON.stringify(['打开登录页', '输入错误密码', '点击登录']), '提示密码错误');
  const result = await findSimilarCaseGroups(createAsyncDatabase(database), 1);
  assert.equal(result.groups.length, 1);
  assert.equal(result.groups[0].count, 3);
  assert.equal(result.total_redundant, 2);
});

test('分组：标题去首尾空格一致的同名对不进相似清单', async () => {
  const database = createDatabase();
  seedCases(database);
  database
    .prepare(`INSERT INTO cases(id, project_id, title, precondition, steps, expected) VALUES(52, 1, ?, ?, ?, ?)`)
    .run('登录页密码错误提示校验 ', '已注册账号', JSON.stringify(['打开登录页', '输入错误密码', '点击登录']), '提示密码错误');
  const result = await findSimilarCaseGroups(createAsyncDatabase(database), 1);
  assert.equal(result.groups.length, 0);
  assert.equal(result.total_redundant, 0);
});

test('分组：软删除用例不参与分组', async () => {
  const database = createDatabase();
  seedCases(database);
  database
    .prepare(`INSERT INTO cases(id, project_id, title, precondition, steps, expected) VALUES(52, 1, ?, ?, ?, ?)`)
    .run('登录密码报错验证', '已注册账号', JSON.stringify(['打开登录页', '输入错误密码', '点击登录']), '提示密码错误');
  database.prepare(`UPDATE cases SET deleted_at = datetime('now','localtime') WHERE id = 52`).run();
  const result = await findSimilarCaseGroups(createAsyncDatabase(database), 1);
  assert.equal(result.groups.length, 0);
});

test('管线：内容相似的插入行标记 SIMILAR_IN_DB 并计入统计', async () => {
  const database = createDatabase();
  seedCases(database);
  const similarIndex = await buildCaseSimilarityIndex(createAsyncDatabase(database), 1);
  const context = { caseByExternal: new Map(), caseByTitleModule: new Map(), moduleByKey: new Map(), endpointIds: new Map(), requirementPoints: [], similarIndex };
  const result = await runPipeline([{ 标题: '密码输错时的报错验证', 前置条件: '已注册账号', 测试步骤: '打开登录页\n输入错误密码\n点击登录', 预期结果: '提示密码错误' }], pipelineContext({ 标题: 'title', 前置条件: 'precondition', 测试步骤: 'steps', 预期结果: 'expected' }), context as any);
  const row = result.rows[0];
  assert.equal(row.action, 'insert');
  const issue = row.issues.find((item) => item.code === 'SIMILAR_IN_DB');
  assert.ok(issue);
  assert.equal(issue.severity, 'warning');
  assert.match(issue.message, /登录页密码错误提示校验/);
  assert.match(issue.message, /相似度 100%/);
  assert.equal(result.stats.similar_in_db, 1);
});

test('管线：上下文未携带相似度索引时跳过标记（不写库路径保持原行为）', async () => {
  const database = createDatabase();
  seedCases(database);
  const context = { caseByExternal: new Map(), caseByTitleModule: new Map(), moduleByKey: new Map(), endpointIds: new Map(), requirementPoints: [] };
  const result = await runPipeline([{ 标题: '密码输错时的报错验证', 测试步骤: '打开登录页\n输入错误密码\n点击登录', 预期结果: '提示密码错误' }], pipelineContext({ 标题: 'title', 测试步骤: 'steps', 预期结果: 'expected' }), context as any);
  assert.equal(result.rows[0].issues.some((issue) => issue.code === 'SIMILAR_IN_DB'), false);
  assert.equal(result.stats.similar_in_db, 0);
});

test('管线：同名命中走标题查重，不再叠加相似度标记', async () => {
  const database = createDatabase();
  seedCases(database);
  const similarIndex = await buildCaseSimilarityIndex(createAsyncDatabase(database), 1);
  const context = { caseByExternal: new Map(), caseByTitleModule: new Map([[`登录页密码错误提示校验\u0000`, 50]]), moduleByKey: new Map(), endpointIds: new Map(), requirementPoints: [], similarIndex };
  const result = await runPipeline([{ 标题: '登录页密码错误提示校验', 测试步骤: '打开登录页\n输入错误密码\n点击登录', 预期结果: '提示密码错误' }], pipelineContext({ 标题: 'title', 测试步骤: 'steps', 预期结果: 'expected' }), context as any);
  assert.equal(result.rows[0].action, 'insert');
  assert.equal(result.rows[0].issues.some((issue) => issue.code === 'DUPLICATE_IN_DB'), true);
  assert.equal(result.rows[0].issues.some((issue) => issue.code === 'SIMILAR_IN_DB'), false);
  assert.equal(result.stats.duplicate_in_db, 1);
});

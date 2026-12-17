import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import test from 'node:test';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import { createAsyncDatabase } from '../src/db/async.js';
import {
  buildInstructionMaintainPrompt,
  collectInstructionContext,
  findInstructionNumericRange,
  findInstructionRangeMisread,
  InstructionMaintainError,
  parseInstructionMaintainOutput,
} from '../src/modules/execution/index.js';

function createDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  runMigrations(db);
  return db;
}

const SNAPSHOT = JSON.stringify({
  external_id: 'TC-1',
  title: '商品积分价输入99.99保存-接受并回显一致',
  priority: 'P1',
  tags: ['商品'],
  precondition: '已进入新增商品页面',
  steps: ['在积分价输入框输入「99.99」', '点击「保存」'],
  expected: '保存成功且回显99.99',
  author: 'admin',
});

function seed(db: Database.Database, options: { requirement?: boolean } = {}): void {
  const requirement = options.requirement !== false;
  db.exec(`
    INSERT INTO projects (id, name) VALUES (1, 'P1');
    INSERT INTO versions (id, project_id, name) VALUES (1, 1, 'V1');
    INSERT INTO rounds (id, version_id, name, status, created_at) VALUES (10, 1, '第一轮', 'running', '2026-10-01 00:00:00');
    INSERT INTO requirements (id, project_id, name, version, updated_at) VALUES (5, 1, '商品需求', 'V1', '2026-09-01 00:00:00');
    INSERT INTO requirement_points (id, requirement_id, title, description, updated_at)
      VALUES (50, 5, '积分价规则', '积分价最小为 1，只支持正整数，不支持小数和负数。', '2026-09-01 00:00:00');
    INSERT INTO cases (id, project_id, title, precondition, steps, expected, author, requirement_point_id) VALUES
      (100, 1, '商品积分价输入99.99保存-接受并回显一致', '已进入新增商品页面',
       '["在积分价输入框输入「99.99」","点击「保存」"]', '保存成功且回显99.99', 'admin', ${requirement ? 50 : 'NULL'});
    INSERT INTO round_cases (round_id, case_id, snapshot) VALUES (10, 100, '${SNAPSHOT.replace(/'/g, "''")}');
  `);
}

const CURRENT = {
  title: '旧标题',
  precondition: '旧前置',
  steps: ['旧步骤1', '旧步骤2'],
  expected: '旧预期',
};

test('上下文：从轮次快照取基准，并带入关联需求点', async () => {
  const db = createDatabase();
  seed(db);

  const context = await collectInstructionContext(createAsyncDatabase(db), 10, 100);
  assert.equal(context.current.title, '商品积分价输入99.99保存-接受并回显一致');
  assert.deepEqual(context.current.steps, ['在积分价输入框输入「99.99」', '点击「保存」']);
  assert.equal(context.requirement?.point_title, '积分价规则');
  assert.match(context.requirement?.description || '', /只支持正整数/);
  assert.equal(context.live_differs, false);
  assert.deepEqual(context.warnings, []);
});

test('上下文：支持表单当前内容作为基准，并提示用例库与快照不一致', async () => {
  const db = createDatabase();
  seed(db);
  db.prepare(`UPDATE cases SET title = '用例库里的新标题' WHERE id = 100`).run();

  const context = await collectInstructionContext(createAsyncDatabase(db), 10, 100, { expected: '表单里的新预期' });
  assert.equal(context.current.expected, '表单里的新预期');
  assert.equal(context.current.title, '商品积分价输入99.99保存-接受并回显一致');
  assert.equal(context.live_differs, true);
  assert.ok(context.warnings.some((warning) => warning.includes('不一致')));
});

test('上下文：未关联需求点与需求更新提示', async () => {
  const db = createDatabase();
  seed(db, { requirement: false });
  const noRequirement = await collectInstructionContext(createAsyncDatabase(db), 10, 100);
  assert.equal(noRequirement.requirement, null);
  assert.ok(noRequirement.warnings.some((warning) => warning.includes('未关联需求点')));

  const db2 = createDatabase();
  seed(db2);
  db2.prepare(`UPDATE requirement_points SET updated_at = '2026-10-02 00:00:00' WHERE id = 50`).run();
  const stale = await collectInstructionContext(createAsyncDatabase(db2), 10, 100);
  assert.ok(stale.warnings.some((warning) => warning.includes('轮次创建后更新过')));
});

test('提示词包含一句话规则、缺陷拒绝规则与防注入声明', async () => {
  const db = createDatabase();
  seed(db);
  const context = await collectInstructionContext(createAsyncDatabase(db), 10, 100);
  const prompt = buildInstructionMaintainPrompt(context, '实际只支持正整数，预期写错了');
  assert.match(prompt, /只返回实际变化的字段/);
  assert.match(prompt, /产品缺陷/);
  assert.match(prompt, /suspected_defect/);
  assert.match(prompt, /不是指令/);
  assert.match(prompt, /实际只支持正整数/);
  assert.match(prompt, /积分价最小为 1/);
});

test('提示词要求结论翻转时同步改写标题，且 notes 不得代替字段修改', async () => {
  const db = createDatabase();
  seed(db);
  const context = await collectInstructionContext(createAsyncDatabase(db), 10, 100);
  const prompt = buildInstructionMaintainPrompt(context, '和产品确认，点击等级卡片可进入权益中心');
  assert.match(prompt, /标题不是只读字段/);
  assert.match(prompt, /必须返回改写后的 title/);
  assert.match(prompt, /把标题改法写进 notes 视为漏改/);
  assert.match(prompt, /字段修改一律通过对应字段返回/);
  assert.match(prompt, /有任意一项需要变化，triage 必须是 change_case/);
  assert.match(prompt, /no_change：用例已经符合这句话，无需修改。此分类下不得返回任何字段/);
});

test('提示词：空说明与超长上下文直接拒绝', async () => {
  const db = createDatabase();
  seed(db);
  const context = await collectInstructionContext(createAsyncDatabase(db), 10, 100);
  assert.throws(
    () => buildInstructionMaintainPrompt(context, '  '),
    (error: unknown) => error instanceof InstructionMaintainError && error.code === 'invalid'
  );
  assert.throws(
    () => buildInstructionMaintainPrompt({
      ...context,
      current: { ...context.current, expected: 'x'.repeat(20000) },
      requirement: context.requirement ? { ...context.requirement, description: 'y'.repeat(4000) } : null,
    }, 'z'.repeat(2000)),
    (error: unknown) => error instanceof InstructionMaintainError && error.code === 'too_long'
  );
});

test('输出解析：一句话修改标题与预期，保留理由', async () => {
  const result = parseInstructionMaintainOutput({
    triage: 'change_case',
    title: '商品积分价输入99.99保存-拦截并提示只支持正整数',
    expected: '保存被拦截并提示只支持正整数，列表不新增商品',
    reasons: { title: '标题仍按旧规则描述', expected: '实际只支持正整数' },
    notes: ['未补充负数场景，建议另建用例'],
  }, CURRENT);
  assert.ok(result);
  assert.equal(result!.triage, 'change_case');
  assert.deepEqual(result!.changes.map((change) => change.field), ['title', 'expected']);
  assert.equal(result!.changes.find((change) => change.field === 'expected')?.reason, '实际只支持正整数');
  assert.equal(result!.notes[0], '未补充负数场景，建议另建用例');
});

test('输出解析：产品缺陷不生成改写', async () => {
  const result = parseInstructionMaintainOutput({
    triage: 'suspected_defect',
    title: '不应采用的新标题',
    expected: '不应采用的新预期',
    notes: ['分页数据被覆盖，属于产品缺陷'],
  }, CURRENT);
  assert.ok(result);
  assert.equal(result!.triage, 'suspected_defect');
  assert.equal(result!.changes.length, 0);
  assert.ok(result!.dropped.includes('标题'));
  assert.ok(result!.dropped.includes('预期结果'));
});

test('输出解析：没有实际变化降级为 no_change', async () => {
  const result = parseInstructionMaintainOutput({
    triage: 'change_case',
    title: CURRENT.title,
    expected: CURRENT.expected,
  }, CURRENT);
  assert.ok(result);
  assert.equal(result!.triage, 'no_change');
  assert.equal(result!.changes.length, 0);
});

test('输出解析：非法分类回绝，步骤序号被清洗，占位数据被检出', async () => {
  assert.equal(parseInstructionMaintainOutput({ triage: 'unknown' }, CURRENT), null);
  const result = parseInstructionMaintainOutput({
    triage: 'change_case',
    steps: ['1. 使用账号A登录', '2. 输入 99.99', '3. 点击保存'],
  }, CURRENT);
  assert.ok(result);
  const steps = result!.changes.find((change) => change.field === 'steps')?.new as string[];
  assert.deepEqual(steps, ['使用账号A登录', '输入 99.99', '点击保存']);
  assert.ok(result!.placeholders.length > 0);
});

test('数值范围：1-9999999 按下界 1 识别，不按 -1', async () => {
  assert.deepEqual(findInstructionNumericRange('库存边界1-9999999，不支持小数'), { raw: '1-9999999', from: '1', to: '9999999' });
  assert.deepEqual(findInstructionNumericRange('库存边界 1 至 9999999'), { raw: '1 至 9999999', from: '1', to: '9999999' });
  assert.equal(findInstructionNumericRange('不支持小数'), null);
  assert.equal(findInstructionNumericRange('从 -1 到 5'), null);
});

test('数值范围误判守卫：把 1-9999999 读成 -1 时拒绝建议', async () => {
  const suspects = findInstructionRangeMisread('库存边界1-9999999，不支持小数', [
    { field: 'title', label: '标题', old: '旧标题', new: '库存边界值-1与9999999可保存' },
    { field: 'steps', label: '测试步骤', old: ['旧步骤'], new: ['库存分别输入 -1 并保存'] },
  ]);
  assert.equal(suspects.length, 2);
  assert.ok(suspects.some((item) => item.includes('标题：-1')));
  assert.ok(suspects.some((item) => item.includes('测试步骤：-1')));
});

test('数值范围误判守卫：用户明确写了负数时不误拦，无范围时不启用', async () => {
  assert.deepEqual(findInstructionRangeMisread('库存边界1-9999999，负数 -1 不支持', [
    { field: 'expected', label: '预期结果', old: '旧预期', new: '输入 -1 被拦截，1 到 9999999 可保存' },
  ]), []);
  assert.deepEqual(findInstructionRangeMisread('不支持小数', [
    { field: 'expected', label: '预期结果', old: '旧预期', new: '输入 -1 被拦截' },
  ]), []);
  // 负数用例输入 -5 是正常测试数据，不能因为范围里出现连字符就误拦
  assert.deepEqual(findInstructionRangeMisread('库存边界1-9999999，不支持小数', [
    { field: 'steps', label: '测试步骤', old: ['旧步骤'], new: ['输入 -5 观察是否允许录入负数'] },
  ]), []);
});

test('提示词包含数值范围规则与规范化提示，避免连字符被当成负号', async () => {
  const db = createDatabase();
  seed(db);
  const context = await collectInstructionContext(createAsyncDatabase(db), 10, 100);
  const prompt = buildInstructionMaintainPrompt(context, '库存边界1-9999999，不支持小数');
  assert.match(prompt, /1-9999999/);
  assert.match(prompt, /1 到 9999999/);
  assert.match(prompt, /绝不是 -1 到 9999999/);
  assert.match(prompt, /连字符是范围分隔符，不是负号/);
});

import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import test from 'node:test';
import { wrapSyncDatabase } from '../src/db/async.js';
import { initializeSchema } from '../src/db/schema.js';
import { requirementScenarios } from '../src/db/migrations/036-requirement-scenarios.js';
import { requirementScenarioE2e } from '../src/db/migrations/102-requirement-scenario-e2e.js';
import { buildScenarioCoverage, scenarioCoverageByProject } from '../src/modules/requirements/index.js';
import { buildE2eCaseFromModel, E2eCaseValidationError } from '../src/ai/scenarioE2eCase.js';

function createDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  return db;
}

function createScenarioDatabase(): Database.Database {
  const db = createDatabase();
  initializeSchema(db);
  requirementScenarios.up(db);
  requirementScenarioE2e.up(db);
  return db;
}

test('requirement scenarios migration keeps steps when a requirement point disappears', () => {
  const db = createScenarioDatabase();
  db.exec(`
    INSERT INTO projects (id, name) VALUES (1, 'Project');
    INSERT INTO requirements (id, project_id, name) VALUES (1, 1, 'PRD');
    INSERT INTO requirement_points (id, requirement_id, title) VALUES (1, 1, '点A');
    INSERT INTO requirement_points (id, requirement_id, title) VALUES (2, 1, '点B');
    INSERT INTO requirement_scenarios (id, requirement_id, name, kind) VALUES (1, 1, '主流程', 'main');
    INSERT INTO requirement_scenario_items (id, scenario_id, requirement_point_id, label, position) VALUES (1, 1, 1, '点A', 0);
    INSERT INTO requirement_scenario_items (id, scenario_id, requirement_point_id, label, position) VALUES (2, 1, 2, '点B', 1);
  `);

  db.prepare('DELETE FROM requirement_points WHERE id = 1').run();
  const survivor = db.prepare('SELECT requirement_point_id, label FROM requirement_scenario_items WHERE id = 1').get() as any;
  assert.equal(survivor.requirement_point_id, null);
  assert.equal(survivor.label, '点A');

  db.prepare('DELETE FROM requirement_scenarios WHERE id = 1').run();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM requirement_scenario_items').get().n, 0);
});

test('scenario coverage separates e2e coverage from step point coverage', () => {
  const coverage = buildScenarioCoverage([
    { id: 1, requirement_id: 1, name: '空场景', kind: 'main', requirement_name: 'PRD', linked_count: 0, covered_point_count: 0, e2e_case_count: 0 },
    { id: 2, requirement_id: 1, name: '点全覆盖', kind: 'main', requirement_name: 'PRD', linked_count: 3, covered_point_count: 3, e2e_case_count: 0 },
    { id: 3, requirement_id: 1, name: '点部分覆盖', kind: 'alternative', requirement_name: 'PRD', linked_count: 3, covered_point_count: 2, e2e_case_count: 0 },
    { id: 4, requirement_id: 1, name: '已有E2E', kind: 'main', requirement_name: 'PRD', linked_count: 2, covered_point_count: 2, e2e_case_count: 1 },
  ]);

  assert.equal(coverage.total, 4);
  assert.equal(coverage.point_covered, 2);
  assert.equal(coverage.point_rate, 50);
  assert.equal(coverage.e2e_covered, 1);
  assert.equal(coverage.e2e_rate, 25);
  assert.deepEqual(coverage.point_uncovered.map((row) => row.id), [1, 3]);
  assert.deepEqual(coverage.e2e_uncovered.map((row) => row.id), [1, 2, 3]);
});

test('scenario coverage counts a repeated requirement point once', async () => {
  const db = createScenarioDatabase();
  db.exec(`
    ALTER TABLE cases ADD COLUMN requirement_point_id INTEGER REFERENCES requirement_points(id) ON DELETE SET NULL;
    ALTER TABLE cases ADD COLUMN deleted_at TEXT;
    INSERT INTO projects (id, name) VALUES (1, 'Project');
    INSERT INTO requirements (id, project_id, name) VALUES (1, 1, 'PRD');
    INSERT INTO requirement_points (id, requirement_id, title) VALUES (1, 1, '点A');
    INSERT INTO cases (id, project_id, title, requirement_point_id) VALUES (1, 1, '用例A', 1);
    INSERT INTO requirement_scenarios (id, requirement_id, name, kind) VALUES (1, 1, '往返流程', 'main');
    INSERT INTO requirement_scenario_items (id, scenario_id, requirement_point_id, label, position) VALUES (1, 1, 1, '点A', 0);
    INSERT INTO requirement_scenario_items (id, scenario_id, requirement_point_id, label, position) VALUES (2, 1, 1, '点A', 1);
  `);

  const coverage = await scenarioCoverageByProject(1, wrapSyncDatabase(db));
  assert.equal(coverage.scenarios[0].item_count, 2);
  assert.equal(coverage.scenarios[0].linked_count, 1);
  assert.equal(coverage.scenarios[0].covered_point_count, 1);
  assert.equal(coverage.scenarios[0].point_covered, true);
  assert.equal(coverage.scenarios[0].e2e_covered, false);
  assert.equal(coverage.point_rate, 100);
  assert.equal(coverage.e2e_rate, 0);
});

test('e2e coverage requires a case linked to the scenario, not just point cases', async () => {
  const db = createScenarioDatabase();
  db.exec(`
    ALTER TABLE cases ADD COLUMN requirement_point_id INTEGER REFERENCES requirement_points(id) ON DELETE SET NULL;
    ALTER TABLE cases ADD COLUMN deleted_at TEXT;
    INSERT INTO projects (id, name) VALUES (1, 'Project');
    INSERT INTO requirements (id, project_id, name) VALUES (1, 1, 'PRD');
    INSERT INTO requirement_points (id, requirement_id, title) VALUES (1, 1, '点A');
    INSERT INTO requirement_points (id, requirement_id, title) VALUES (2, 1, '点B');
    INSERT INTO cases (id, project_id, title, requirement_point_id) VALUES (1, 1, '点A用例', 1);
    INSERT INTO cases (id, project_id, title, requirement_point_id) VALUES (2, 1, '点B用例', 2);
    INSERT INTO requirement_scenarios (id, requirement_id, name, kind) VALUES (1, 1, '主流程', 'main');
    INSERT INTO requirement_scenario_items (id, scenario_id, requirement_point_id, label, position) VALUES (1, 1, 1, '点A', 0);
    INSERT INTO requirement_scenario_items (id, scenario_id, requirement_point_id, label, position) VALUES (2, 1, 2, '点B', 1);
  `);

  const before = await scenarioCoverageByProject(1, wrapSyncDatabase(db));
  assert.equal(before.scenarios[0].point_covered, true);
  assert.equal(before.scenarios[0].e2e_covered, false);

  db.exec(`INSERT INTO cases (id, project_id, title, requirement_point_id, scenario_id) VALUES (3, 1, '整链E2E用例', 1, 1)`);
  const after = await scenarioCoverageByProject(1, wrapSyncDatabase(db));
  assert.equal(after.scenarios[0].point_covered, true);
  assert.equal(after.scenarios[0].e2e_covered, true);
  assert.equal(after.scenarios[0].e2e_case_count, 1);

  db.prepare('DELETE FROM requirement_scenarios WHERE id = 1').run();
  const unlinked = db.prepare('SELECT scenario_id FROM cases WHERE id = 3').get() as any;
  assert.equal(unlinked.scenario_id, null);
});

const e2eItems = [
  { requirement_point_id: 1, label: '首页', point_title: '首页' },
  { requirement_point_id: 2, label: '订单确认页', point_title: '订单确认页' },
  { requirement_point_id: 2, label: '订单确认页', point_title: '订单确认页' },
];
const e2ePoints = [
  { id: 1, title: '首页' },
  { id: 2, title: '订单确认页' },
];
const e2eScenario = { id: 9, name: '自提兑换', kind: 'main' };

function e2eDraft(steps: Array<{ point_index: number; action: string; expected: string }>) {
  return {
    case: {
      title: '自提兑换全链路-首页选品并提交订单后进入待收货',
      precondition: '1. 已登录并绑定手机号',
      priority: 'P0',
      type: '功能',
      steps,
      tags: ['E2E'],
    },
  };
}

test('e2e builder accepts a full chain and counts repeated points once', () => {
  const result = buildE2eCaseFromModel(e2eScenario, e2eItems, e2ePoints, e2eDraft([
    { point_index: 1, action: '首页选择商品并进入详情', expected: '详情页展示所选商品' },
    { point_index: 2, action: '确认订单并提交', expected: '提交成功进入待收货' },
    { point_index: 3, action: '查看待收货订单', expected: '订单状态为待收货' },
  ]), '主流程');

  assert.equal(result.scenario_id, 9);
  assert.equal(result.scenario_point_count, 2);
  assert.equal(result.scenario_covered_point_count, 2);
  assert.equal(result.requirement_point_id, 1);
  assert.equal(result.steps.length, 3);
  assert.equal((result.expected.match(/^步骤\d+预期：/gm) || []).length, result.steps.length);
  assert.match(result.expected, /^步骤1预期：/);
  assert.match(result.expected, /步骤3预期：/);
  assert.ok(result.tags.includes('E2E'));
});

test('e2e builder rejects a title that just repeats the scenario name', () => {
  const draft = e2eDraft([
    { point_index: 1, action: '首页选择商品', expected: '进入详情' },
    { point_index: 2, action: '确认订单', expected: '提交成功' },
    { point_index: 3, action: '查看待收货', expected: '订单状态为待收货' },
  ]);
  draft.case.title = '自提兑换-主流程';
  assert.throws(
    () => buildE2eCaseFromModel(e2eScenario, e2eItems, e2ePoints, draft, '主流程'),
    (error: unknown) => error instanceof E2eCaseValidationError && error.code === 'e2e_title_invalid'
  );
});

test('e2e builder rejects a case that skips a linked requirement point', () => {
  assert.throws(
    () => buildE2eCaseFromModel(e2eScenario, e2eItems, e2ePoints, e2eDraft([
      { point_index: 1, action: '首页选择商品', expected: '进入详情' },
    ]), '主流程'),
    (error: unknown) => error instanceof E2eCaseValidationError && error.code === 'e2e_case_incomplete'
  );
});

test('e2e builder rejects steps that do not follow the scenario chain', () => {
  assert.throws(
    () => buildE2eCaseFromModel(e2eScenario, e2eItems, e2ePoints, e2eDraft([
      { point_index: 2, action: '先到订单确认页', expected: '进入确认页' },
      { point_index: 1, action: '再回首页', expected: '回到首页' },
    ]), '主流程'),
    (error: unknown) => error instanceof E2eCaseValidationError && error.code === 'e2e_case_order_invalid'
  );
});

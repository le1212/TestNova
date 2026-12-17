import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createAsyncDatabase } from '../src/db/async.js';
import test from 'node:test';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import { buildVersionPlanDocx } from '../src/services/planDocx.js';

function createDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  runMigrations(db);
  return db;
}

/** 种子：版本 + 两轮（一关一开，各有执行实例）+ 两条风险。 */
function seedPlanData(db: Database.Database): void {
  db.exec(`
    INSERT INTO projects (id, name) VALUES (1, '星测商城');
    INSERT INTO requirements (id, project_id, name) VALUES (1, 1, '登录需求');
    INSERT INTO requirement_points (id, requirement_id, title) VALUES (11, 1, '密码登录');
    INSERT INTO versions (id, project_id, name, code, owner, plan_start, plan_end) VALUES (1, 1, 'V2.1', 'v2.1.0', '张三', '2026-01-01', '2026-01-31');
    INSERT INTO cases (id, project_id, title, requirement_point_id) VALUES (100, 1, '用例A', 11), (101, 1, '用例B', NULL);
    INSERT INTO rounds (id, version_id, name, status, phase_type, goal, start_at, end_at, close_reason) VALUES
      (1, 1, '冒烟轮', 'closed', 'smoke', '核心链路可用', '2026-01-02', '2026-01-05', '环境不可用，遗留 2 条'),
      (2, 1, '回归轮', 'running', 'regression', NULL, '2026-01-06', NULL, NULL);
    INSERT INTO round_cases (round_id, case_id, sort) VALUES (1, 100, 0), (1, 101, 1), (2, 100, 0), (2, 101, 1);
    INSERT INTO round_case_execution (round_id, case_id, endpoint_id, result, source) VALUES
      (1, 100, NULL, 'passed', 'manual'), (1, 101, NULL, 'failed', 'manual'),
      (2, 100, NULL, 'passed', 'manual');
    INSERT INTO version_risks (id, version_id, title, level, status, mitigation, owner) VALUES
      (1, 1, '联调环境不稳定', 'high', 'open', '准备 mock 环境', '李四'),
      (2, 1, '历史缺陷回归', 'low', 'closed', NULL, NULL);
  `);
}

test('buildVersionPlanDocx：多轮聚合 + 准出标签 + 风险表生成合法 docx（zip）', async () => {
  const db = createDatabase();
  seedPlanData(db);
  const buffer = await buildVersionPlanDocx(createAsyncDatabase(db), 1, { operator: '测试员' });
  // docx 本质是 zip：魔数 PK
  assert.equal(buffer.subarray(0, 2).toString('ascii'), 'PK');
  assert.ok(buffer.length > 2000);
});

test('buildVersionPlanDocx：版本不存在时抛错', async () => {
  const db = createDatabase();
  await assert.rejects(() => buildVersionPlanDocx(createAsyncDatabase(db), 999), /版本不存在/);
});

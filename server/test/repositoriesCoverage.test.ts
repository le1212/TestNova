/**
 * 覆盖域仓储聚焦测试：点级覆盖统计 SQL 与归属应用写入。
 * 直接使用内存 SQLite，不经过 HTTP/服务编排，锁定 repositories/coverage.ts 的口径。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';

// 隔离库配方：TCM_DATA_DIR + chdir 必须先于任何 src import（仓储默认 asyncDb 会初始化全局库）。
const workDir = mkdtempSync(join(tmpdir(), 'tcm-coverage-repo-'));
process.env.TCM_DATA_DIR = workDir;
process.chdir(workDir);

const {
  countUnlinkedCasesAsync,
  findCasesForPointLinkingAsync,
  findCoverageSummaryCountsAsync,
  findValidRequirementPointIdsAsync,
  listUncoveredPointsAsync,
  listUnlinkedCasesForPreviewAsync,
  updateCaseRequirementPointAsync,
} = await import('../src/modules/requirements/repositories/coverage.js');
const { createAsyncDatabase } = await import('../src/db/async.js');

function createDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE requirements (id INTEGER PRIMARY KEY, project_id INTEGER, name TEXT);
    CREATE TABLE requirement_points (id INTEGER PRIMARY KEY, requirement_id INTEGER, title TEXT, description TEXT, priority TEXT);
    CREATE TABLE modules (id INTEGER PRIMARY KEY, name TEXT, parent_id INTEGER);
    CREATE TABLE cases (
      id INTEGER PRIMARY KEY, project_id INTEGER, requirement_point_id INTEGER, scenario_id INTEGER,
      deleted_at TEXT, updated_at TEXT, title TEXT, external_id TEXT, precondition TEXT, steps TEXT, expected TEXT, module_id INTEGER
    );
    CREATE TABLE requirement_scenarios (id INTEGER PRIMARY KEY);
    CREATE TABLE requirement_scenario_items (scenario_id INTEGER, requirement_point_id INTEGER);

    INSERT INTO requirements (id, project_id, name) VALUES (1, 7, '登录需求');
    INSERT INTO requirement_points (id, requirement_id, title, description, priority) VALUES
      (101, 1, '账号登录', '账号密码登录', 'P0'),
      (102, 1, '短信登录', '短信验证码登录', 'P1'),
      (103, 1, '找回密码', '邮箱找回密码', 'P2');
    INSERT INTO modules (id, name, parent_id) VALUES (1, '账号模块', NULL);
    INSERT INTO cases (id, project_id, requirement_point_id, scenario_id, deleted_at, title, module_id) VALUES
      (301, 7, 101, NULL, NULL, '账号登录成功', 1),
      (302, 7, 101, NULL, NULL, '短信登录成功', NULL),
      (303, 7, NULL, 5, NULL, 'E2E 下单流程', NULL),
      (304, 7, NULL, NULL, NULL, '未挂接登录用例', 1);
    INSERT INTO requirement_scenarios (id) VALUES (5);
    INSERT INTO requirement_scenario_items (scenario_id, requirement_point_id) VALUES (5, 102);
  `);
  return db;
}

test('点级覆盖：直接用例计数、E2E 链路覆盖与零覆盖清单口径', async () => {
  const raw = createDb();
  const db = createAsyncDatabase(raw);
  const uncovered = await listUncoveredPointsAsync(7, 500, db);
  assert.deepEqual(uncovered.map((row) => row.point_id), [102, 103]);
  assert.equal(uncovered[0].case_count, 0);
  assert.equal(uncovered[0].link_covered, 1);
  assert.equal(uncovered[1].link_covered, 0);

  const summary = await findCoverageSummaryCountsAsync(7, db);
  assert.equal(Number(summary?.total_points), 3);
  assert.equal(Number(summary?.covered_points), 1);
  assert.equal(Number(summary?.link_covered_points), 1);
  // 未挂接用例：303 是 E2E 但 requirement_point_id 为空，原口径同样计入
  assert.equal(await countUnlinkedCasesAsync(7, db), 2);
  raw.close();
});

test('归属预览候选与批量应用：只允许同项目用例与需求点', async () => {
  const raw = createDb();
  const db = createAsyncDatabase(raw);
  const candidates = await listUnlinkedCasesForPreviewAsync(7, 100, db);
  assert.deepEqual(candidates.map((row) => row.id), [304]);
  assert.equal(candidates[0].module_name, '账号模块');

  const caseRows = await findCasesForPointLinkingAsync(7, [301, 304], db);
  assert.deepEqual(caseRows.map((row) => row.id), [301, 304]);
  const points = await findValidRequirementPointIdsAsync(7, [101, 999], db);
  assert.deepEqual(points.map((row) => row.id), [101]);

  await updateCaseRequirementPointAsync(304, 101, db);
  const updated = raw.prepare(`SELECT requirement_point_id FROM cases WHERE id = 304`).get() as { requirement_point_id: number };
  assert.equal(updated.requirement_point_id, 101);
  raw.close();
});

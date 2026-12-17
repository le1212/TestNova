/** 项目概览/列表性能与响应契约：隔离内存库 + 查询计数 + 最大并发断言。 */
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import test from 'node:test';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import { wrapSyncDatabase, type AsyncQueryable, type SqlParam } from '../src/db/async.js';
import { getProjectOverviewWithDatabase } from '../src/services/projectOverview.js';
import { listProjectSummaries } from '../src/modules/projects/index.js';
import { listRiskCases, listUnexecutedCases, getLatestRoundStats, listModuleExecutionStats } from '../src/modules/projects/index.js';

const ADMIN = { id: 1, username: 'admin', display_name: '管理员' };

function createDatabase(): Database.Database {
  const raw = new Database(':memory:');
  raw.pragma('foreign_keys = ON');
  initializeSchema(raw);
  runMigrations(raw);
  return raw;
}

function seed(raw: Database.Database): void {
  raw.exec(`
    INSERT INTO users (id, username, password_hash, role, display_name) VALUES
      (1, 'admin', 'x', 'admin', '管理员'),
      (2, 'member', 'x', 'member', '成员'),
      (3, 'outsider', 'x', 'member', '外部');
    INSERT INTO roles (id, code, name, scope, enabled) VALUES
      (1, 'system_admin', '系统管理员', 'system', 1),
      (2, 'member', '普通成员', 'project', 1);
    INSERT INTO projects (id, name, status, created_at) VALUES
      (1, '项目一', 'active', '2026-01-01 00:00:00'),
      (2, '项目二', 'active', '2026-01-02 00:00:00'),
      (3, '隐藏项目', 'archived', '2026-01-03 00:00:00');
    INSERT INTO versions (id, project_id, name, created_at) VALUES
      (1, 1, 'V1', '2026-01-01 00:00:00'),
      (2, 1, 'V2', '2026-01-02 00:00:00');
    INSERT INTO rounds (id, version_id, name, status, created_at, phase_type, goal) VALUES
      (1, 2, '第一轮', 'closed', '2026-01-02 00:00:00', 'smoke', '旧轮次'),
      (2, 2, '第二轮', 'running', '2026-01-03 00:00:00', 'functional', '当前轮次');
    INSERT INTO modules (id, project_id, name, sort) VALUES (1, 1, '登录模块', 1), (2, 1, '支付模块', 2);
    INSERT INTO cases (id, project_id, title, priority, module_id, steps, tags, custom) VALUES
      (101, 1, '已通过用例', 'P0', 1, '[]', '[]', '{}'),
      (102, 1, '失败用例', 'P1', 1, '[]', '[]', '{}'),
      (103, 1, '未执行用例', 'P1', NULL, '[]', '[]', '{}'),
      (104, 2, '他项目用例', 'P2', NULL, '[]', '[]', '{}'),
      (105, 3, '隐藏项目用例', 'P0', NULL, '[]', '[]', '{}');
    INSERT INTO round_cases (round_id, case_id) VALUES (2, 101), (2, 102), (2, 103);
    INSERT INTO version_cases (version_id, case_id) VALUES (2, 101), (2, 102), (2, 103);
    INSERT INTO exec_records (id, case_id, version_id, round_id, result, executed_at) VALUES
      (1, 101, 2, 2, 'failed', '2026-01-03 01:00:00'),
      (2, 101, 2, 2, 'passed', '2026-01-03 02:00:00'),
      (3, 102, 2, 2, 'blocked', '2026-01-03 03:00:00'),
      (4, 102, 2, 2, 'failed', '2026-01-03 04:00:00'),
      (5, 104, NULL, NULL, 'passed', '2026-01-03 05:00:00'),
      (6, 105, NULL, NULL, 'passed', '2026-01-03 06:00:00');
    INSERT INTO project_members (project_id, user_id, role_id) VALUES (1, 2, 2), (2, 2, 2), (3, 3, 2);
    INSERT INTO permissions (id, code, resource, action, description, scope) VALUES
      (1, 'project.read', 'project', 'read', '查看项目', 'project');
    INSERT INTO role_permissions (role_id, permission_id) VALUES (1, 1), (2, 1);
    INSERT INTO user_role_assignments (user_id, role_id, scope_type) VALUES (1, 1, 'system');
    INSERT INTO requirements (id, project_id, name) VALUES (1, 1, '需求一');
    INSERT INTO requirement_points (id, requirement_id, title, priority, status, updated_at) VALUES
      (1, 1, '待确认需求点', 'P1', 'open', '2026-01-03 00:00:00'),
      (2, 1, '未覆盖需求点', 'P2', 'confirmed', '2026-01-02 00:00:00');
  `);
}

interface QueryCountDatabase extends AsyncQueryable {
  queries: string[];
}

function counted(database: AsyncQueryable): QueryCountDatabase {
  const queries: string[] = [];
  return {
    queries,
    get: <T>(sql: string, params?: readonly SqlParam[]) => {
      queries.push(sql);
      return database.get<T>(sql, params);
    },
    all: <T>(sql: string, params?: readonly SqlParam[]) => {
      queries.push(sql);
      return database.all<T>(sql, params);
    },
    run: database.run.bind(database),
  };
}

function latestRecordQueries(queries: string[]): string[] {
  return queries.filter((sql) => sql.includes('latest_records'));
}

test('概览：15 次查询、并发不超过 3、latest_records 只计算一次且响应口径不变', async () => {
  const raw = createDatabase();
  seed(raw);
  const database = counted(wrapSyncDatabase(raw));
  let overview: Record<string, unknown>;
  try {
    overview = await getProjectOverviewWithDatabase(ADMIN, 1, database);
  } catch (error) {
    for (const sql of database.queries) console.error(sql);
    console.error(String(error));
    throw error;
  }
  assert.equal(database.queries.length, 17);
  assert.equal(latestRecordQueries(database.queries).length, 1);
  assert.deepEqual(Object.keys(overview).sort(), [
    'burndown', 'case_count', 'defect_quality', 'defect_trend', 'exec_stats', 'execution',
    'latest_round', 'latest_version', 'module_stats', 'pending_requirements', 'project',
    'project_scope', 'recent_activity', 'recent_versions', 'risk_cases', 'round_scope',
    'uncovered_requirements', 'unexecuted_cases', 'version_count', 'version_scope', 'work_items',
  ].sort());
  assert.equal(overview.case_count, 3);
  assert.equal(overview.version_count, 2);
  assert.deepEqual(overview.project_scope, { case_count: 3, version_count: 2, module_count: 2 });
  assert.deepEqual(overview.execution, { total: 3, executed: 2, passed: 1, failed: 1, blocked: 0, skipped: 0, pass_rate: 50, unexecuted: 1 });
  assert.deepEqual(overview.latest_version, {
    id: 2, project_id: 1, name: 'V2', code: null, owner: null, description: null,
    plan_start: null, plan_end: null, status: 'active', created_by_user_id: null,
    created_at: '2026-01-02 00:00:00', case_count: 3,
    latest_round_id: 2, latest_round_name: '第二轮',
  });
  const latestRound = overview.latest_round as any;
  assert.equal(latestRound.id, 2);
  assert.equal(latestRound.goal, '当前轮次');
  assert.deepEqual(latestRound.stats, { total: 3, executed: 2, passed: 1, failed: 1, blocked: 0, skipped: 0, pass_rate: 50 });
  assert.deepEqual(overview.risk_cases, [{
    id: 102, external_id: null, title: '失败用例', priority: 'P1', result: 'failed',
    executed_at: '2026-01-03 04:00:00', version_name: 'V2', round_name: '第二轮',
  }]);
  assert.deepEqual((overview.unexecuted_cases as any[]).map((row) => row.id), [103]);
  assert.deepEqual((overview.module_stats as any[]).map((row) => [row.module_id, row.total, row.executed, row.passed, row.failed, row.target.path]), [
    [1, 2, 2, 1, 1, '/cases?module_id=1'],
    [null, 1, 0, 0, 0, '/cases'],
  ]);
  assert.deepEqual(overview.burndown, [
    { round_name: '第一轮', total: 0, executed: 0, unexecuted: 0 },
    { round_name: '第二轮', total: 3, executed: 2, unexecuted: 1 },
  ]);
  assert.equal((overview.defect_trend as unknown[]).length, 14);
  assert.deepEqual(overview.defect_quality, { by_severity: [], top_modules: [], avg_resolution_hours: 0 });
  assert.deepEqual((overview.work_items as any[]).map((item) => item.id), [
    'risk-case-102', 'unexecuted-case-103', 'requirement-1', 'uncovered-1', 'uncovered-2',
  ]);
  raw.close();
});

test('概览：阶段有界并发，峰值不超过 3 且没有一次启动全部查询', async () => {
  const raw = createDatabase();
  seed(raw);
  const base = wrapSyncDatabase(raw);
  let active = 0;
  let peak = 0;
  let maxStartedAtOnce = 0;
  let startedSinceResolve = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
    // 兜底放行：断言只看已观测峰值，不因为调度偏差让测试永久等待。
    setTimeout(resolve, 50);
  });
  const database: AsyncQueryable = {
    get: async <T>(sql: string, params?: readonly SqlParam[]) => {
      peak = Math.max(peak, ++active);
      maxStartedAtOnce = Math.max(maxStartedAtOnce, ++startedSinceResolve);
      try {
        if (active === 3) release();
        await gate;
        return await base.get<T>(sql, params);
      } finally {
        active--;
        startedSinceResolve--;
      }
    },
    all: async <T>(sql: string, params?: readonly SqlParam[]) => {
      peak = Math.max(peak, ++active);
      maxStartedAtOnce = Math.max(maxStartedAtOnce, ++startedSinceResolve);
      try {
        if (active === 3) release();
        await gate;
        return await base.all<T>(sql, params);
      } finally {
        active--;
        startedSinceResolve--;
      }
    },
    run: base.run.bind(base),
  };
  await getProjectOverviewWithDatabase(ADMIN, 1, database);
  assert.equal(peak, 3);
  assert.equal(maxStartedAtOnce, 3);
  raw.close();
});

test('项目列表：管理员全量、普通成员仅所属项目，聚合只扫描可见项目', async () => {
  const raw = createDatabase();
  seed(raw);
  const database = counted(wrapSyncDatabase(raw));
  const adminRows = await listProjectSummaries(ADMIN.id, true, database);
  assert.deepEqual(adminRows.map((row) => row.id), [2, 1, 3]);
  assert.deepEqual(adminRows.map((row) => [row.id, row.case_count]), [[2, 1], [1, 3], [3, 1]]);
  assert.equal(adminRows[0].last_executed_at, '2026-01-03 05:00:00');
  assert.equal(database.queries.length, 1);

  database.queries.length = 0;
  const memberRows = await listProjectSummaries(2, false, database);
  assert.deepEqual(memberRows.map((row) => row.id), [2, 1]);
  assert.deepEqual(memberRows.map((row) => [row.id, row.case_count, row.my_role_codes, row.my_permissions]), [
    [2, 1, 'member', 'project.read'],
    [1, 3, 'member', 'project.read'],
  ]);
  assert.equal(database.queries.length, 1);
  assert.ok(database.queries[0].includes('WITH visible_projects'));
  assert.ok(database.queries[0].includes('JOIN visible_projects'));
  assert.deepEqual((await listProjectSummaries(3, false, database)).map((row) => row.id), [3]);
  assert.deepEqual(await listProjectSummaries(999, false, database), []);
  raw.close();
});

test('空项目概览保持零值和空数组，不查询轮次面板', async () => {
  const raw = createDatabase();
  seed(raw);
  const emptyId = Number(raw.prepare(`INSERT INTO projects (name) VALUES ('空项目')`).run().lastInsertRowid);
  const database = counted(wrapSyncDatabase(raw));
  const overview = await getProjectOverviewWithDatabase(ADMIN, emptyId, database);
  assert.equal(database.queries.length, 15);
  assert.equal(latestRecordQueries(database.queries).length, 0);
  assert.equal(overview.latest_version, null);
  assert.equal(overview.latest_round, null);
  assert.equal(overview.round_scope, null);
  assert.deepEqual(overview.execution, { total: 0, executed: 0, passed: 0, failed: 0, blocked: 0, skipped: 0, pass_rate: 0, unexecuted: 0 });
  assert.deepEqual(overview.risk_cases, []);
  assert.deepEqual(overview.module_stats, []);
  assert.deepEqual(overview.burndown, []);
  raw.close();
});

test('合并轮次面板与旧公开仓储函数的统计口径一致', async () => {
  const raw = createDatabase();
  seed(raw);
  raw.exec(`
    INSERT INTO cases (id, project_id, title, priority, module_id, steps, tags, custom) VALUES
      (106, 1, 'P0 失败', 'P0', 1, '[]', '[]', '{}'),
      (107, 1, 'P2 未执行', 'P2', 2, '[]', '[]', '{}');
    INSERT INTO round_cases (round_id, case_id) VALUES (2, 106), (2, 107);
    INSERT INTO exec_records (id, case_id, version_id, round_id, result, executed_at) VALUES
      (7, 106, 2, 2, 'failed', '2026-01-03 07:00:00');
  `);
  const database = wrapSyncDatabase(raw);
  assert.deepEqual(await getLatestRoundStats(2, database), {
    total: 5, executed: 3, passed: 1, failed: 2, blocked: 0, skipped: 0,
  });
  assert.deepEqual((await listRiskCases(1, 2, 8, database)).map((row) => row.id), [106, 102]);
  assert.deepEqual((await listUnexecutedCases(2, 8, database)).map((row) => row.id), [103, 107]);
  assert.deepEqual((await listModuleExecutionStats(2, 8, database)).map((row) => [row.module_id, row.total, row.executed, row.passed, row.failed]), [
    [1, 3, 3, 1, 2], [2, 1, 0, 0, 0], [null, 1, 0, 0, 0],
  ]);
  raw.close();
});

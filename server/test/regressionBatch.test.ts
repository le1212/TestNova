import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createAsyncDatabase } from '../src/db/async.js';
import test from 'node:test';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import { aggregateCandidatesByPushes, createRegressionBatch } from '../src/services/regression/batches.js';
import { batchScenarioSummary, launchBatchScenarioRun } from '../src/services/regression/automation.js';
import { syncRunningRoundsWithVersionCases } from '../src/modules/execution/public.js';

function createDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  runMigrations(db);
  return db;
}

function seed(db: Database.Database): void {
  db.exec(`
    INSERT INTO users (id, username, password_hash, display_name, role) VALUES (1, 'tester', 'x', '测试同学', 'member');
    INSERT INTO projects (id, name, code) VALUES (1, '星测商城', 'XCSB');
    INSERT INTO modules (id, project_id, name, code, sort, parent_id) VALUES
      (10, 1, '订单', 'ORDER', 1, NULL),
      (11, 1, '支付', 'PAY', 2, 10);
    INSERT INTO cases (id, external_id, project_id, module_id, title, priority, type, tags, steps, expected, status) VALUES
      (1, 'XCSB-ORDER-000001', 1, 11, '支付回调成功', 'P1', '功能', '[]', '[]', '', 'active'),
      (2, 'XCSB-ORDER-000002', 1, 10, '订单创建', 'P0', '功能', '[]', '[]', '', 'active'),
      (3, 'XCSB-ORDER-000003', 1, 10, '草稿用例', 'P2', '功能', '[]', '[]', '', 'draft');
    INSERT INTO versions (id, project_id, name, created_by_user_id) VALUES (1, 1, 'V1', 1);

    INSERT INTO gitlab_connections (id, name, base_url, token_encrypted, enabled) VALUES
      (1, '本地 GitLab', 'https://gitlab.example.com', 'unused', 1);
    INSERT INTO gitlab_repositories
      (id, project_id, connection_id, gitlab_project_id, path_with_namespace, name, default_branch, branch_patterns, sync_enabled)
    VALUES (1, 1, 1, 100, 'team/order-service', 'order-service', 'main', '[]', 1);
    INSERT INTO gitlab_pushes
      (id, repository_id, event_key, ref, before_sha, after_sha, action, author_name, title, pushed_at, commit_count, files_complete, analysis_status)
    VALUES (1, 1, 'evt:1', 'main', '1111111111111111111111111111111111111111', '2222222222222222222222222222222222222222', 'updated', '张三', 'fix(order)', '2026-10-19T02:00:00.000Z', 1, 1, 'complete');
  `);
}

test('迁移 088：新增 GitLab/回归表和 rounds.scope_source', () => {
  const db = createDatabase();
  const columns = (db.prepare(`PRAGMA table_info(rounds)`).all() as Array<{ name: string }>).map((row) => row.name);
  assert.ok(columns.includes('scope_source'));
  const tables = new Set((db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>).map((row) => row.name));
  for (const table of ['gitlab_connections', 'gitlab_repositories', 'gitlab_pushes', 'gitlab_commits', 'gitlab_push_files', 'regression_rules', 'regression_candidates', 'regression_batches', 'gitlab_sync_runs']) {
    assert.ok(tables.has(table), `缺少表 ${table}`);
  }
});

test('createRegressionBatch：同事务创建回归轮次、批次与冻结用例，不污染版本用例集', async () => {
  const db = createDatabase();
  seed(db);
  const result = await createRegressionBatch({
    projectId: 1,
    versionId: 1,
    name: '回归 2026-10-19',
    caseIds: [1, 2],
    pushIds: [1],
    scopeEndpoints: [],
    exitCriteria: null,
    createdByUserId: 1,
    createdByName: '测试同学',
  }, createAsyncDatabase(db));

  assert.equal(result.case_count, 2);
  assert.equal(result.push_count, 1);
  const round = db.prepare(`SELECT * FROM rounds WHERE id = ?`).get(result.round_id) as any;
  assert.equal(round.scope_source, 'regression');
  assert.equal(round.phase_type, 'regression');
  assert.match(round.goal, /代码变更回归/);

  const roundCaseIds = (db.prepare(`SELECT case_id FROM round_cases WHERE round_id = ? ORDER BY case_id`).all(result.round_id) as any[]).map((row) => Number(row.case_id));
  assert.deepEqual(roundCaseIds, [1, 2]);
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM round_case_execution WHERE round_id = ?`).get(result.round_id) as any).n, 2);

  const batch = db.prepare(`SELECT * FROM regression_batches WHERE id = ?`).get(result.batch_id) as any;
  assert.equal(batch.round_id, result.round_id);
  assert.equal(batch.case_count, 2);
  assert.equal(batch.push_count, 1);
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM regression_batch_pushes WHERE batch_id = ?`).get(result.batch_id) as any).n, 1);
  const batchCases = db.prepare(`SELECT reason_type FROM regression_batch_cases WHERE batch_id = ? ORDER BY case_id`).all(result.batch_id) as any[];
  assert.deepEqual(batchCases.map((row) => row.reason_type), ['manual', 'manual']);
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM version_cases WHERE version_id = 1`).get() as any).n, 0);
});

test('syncRunningRoundsWithVersionCases：回归轮次不随版本用例集增删', async () => {
  const db = createDatabase();
  seed(db);
  const result = await createRegressionBatch({
    projectId: 1,
    versionId: 1,
    name: '回归批次',
    caseIds: [1, 2],
    pushIds: [1],
    scopeEndpoints: [],
    createdByUserId: 1,
    createdByName: '测试同学',
  }, createAsyncDatabase(db));
  db.prepare(`INSERT INTO rounds (version_id, name, status, scope_source) VALUES (1, '功能轮', 'running', 'version')`).run();
  const normalRoundId = Number((db.prepare(`SELECT MAX(id) AS id FROM rounds`).get() as any).id);
  db.prepare(`INSERT INTO version_cases (version_id, case_id) VALUES (1, 2)`).run();

  const sync = await syncRunningRoundsWithVersionCases(1, createAsyncDatabase(db));
  assert.equal(sync.rounds, 1);
  assert.equal(sync.added, 1);
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM round_cases WHERE round_id = ?`).get(result.round_id) as any).n, 2);
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM round_cases WHERE round_id = ?`).get(normalRoundId) as any).n, 1);

  db.prepare(`DELETE FROM version_cases WHERE version_id = 1 AND case_id = 2`).run();
  const removed = await syncRunningRoundsWithVersionCases(1, createAsyncDatabase(db));
  assert.equal(removed.removed, 1);
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM round_cases WHERE round_id = ?`).get(result.round_id) as any).n, 2);
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM round_cases WHERE round_id = ?`).get(normalRoundId) as any).n, 0);
});

test('createRegressionBatch：拒绝草稿用例、跨项目版本与跨项目推送', async () => {
  const db = createDatabase();
  seed(db);
  await assert.rejects(() => createRegressionBatch({
    projectId: 1, versionId: 1, caseIds: [3], createdByUserId: 1, createdByName: '测试同学',
  }, createAsyncDatabase(db)), /非生效/);

  db.prepare(`INSERT INTO projects (id, name, code) VALUES (2, '另一个项目', 'OTHER')`).run();
  db.prepare(`INSERT INTO versions (id, project_id, name) VALUES (2, 2, 'V2')`).run();
  await assert.rejects(() => createRegressionBatch({
    projectId: 1, versionId: 2, caseIds: [1], createdByUserId: 1, createdByName: '测试同学',
  }, createAsyncDatabase(db)), /版本不属于当前项目/);

  db.prepare(`INSERT INTO gitlab_repositories (id, project_id, connection_id, gitlab_project_id, path_with_namespace, name) VALUES (2, 2, 1, 200, 'team/other', 'other')`).run();
  db.prepare(`INSERT INTO gitlab_pushes (id, repository_id, event_key, ref, before_sha, after_sha, action, pushed_at, files_complete) VALUES (2, 2, 'evt:2', 'main', '1', '2', 'updated', '2026-10-19T03:00:00.000Z', 1)`).run();
  await assert.rejects(() => createRegressionBatch({
    projectId: 1, versionId: 1, caseIds: [1], pushIds: [2], createdByUserId: 1, createdByName: '测试同学',
  }, createAsyncDatabase(db)), /推送不属于当前项目/);
});

test('aggregateCandidatesByPushes：跨推送去重合并理由，排除草稿用例与已拒绝候选', async () => {
  const db = createDatabase();
  seed(db);
  db.prepare(`INSERT INTO gitlab_pushes (id, repository_id, event_key, ref, before_sha, after_sha, action, pushed_at, files_complete) VALUES (2, 1, 'evt:99', 'master', '3', '4', 'updated', '2026-10-19T03:00:00.000Z', 1)`).run();
  const insertCandidate = db.prepare(`
    INSERT INTO regression_candidates (project_id, repository_id, push_id, case_id, reason_type, reasons_json, score, tier, status)
    VALUES (1, 1, ?, ?, ?, ?, ?, ?, ?)
  `);
  // 用例 1：两条推送都命中（每推送一行，多条理由在 reasons_json 内），汇总时跨推送合并去重
  insertCandidate.run(1, 1, 'ai_impact', JSON.stringify([
    { type: 'ai_impact', reason: '变更「积分记账」→ 需求点「积分」→ 用例验证「余额增加」', score: 1 },
    { type: 'requirement_chain', reason: '关联需求点「会员积分」', score: 0.8 },
  ]), 1, 'must', 'pending');
  insertCandidate.run(2, 1, 'requirement_chain', JSON.stringify([{ type: 'requirement_chain', reason: '关联需求点「会员积分」', score: 0.8 }]), 0.8, 'optional', 'pending');
  // 用例 2：仅第二条推送，且已确认
  insertCandidate.run(2, 2, 'core_baseline', JSON.stringify([{ type: 'core_baseline', reason: '核心回归基线（P0）', score: 0.35 }]), 0.35, 'optional', 'accepted');
  // 草稿用例 3：有候选也不应出现；已拒绝候选不应出现
  insertCandidate.run(2, 3, 'requirement_chain', '[]', 0.8, 'optional', 'pending');

  const result = await aggregateCandidatesByPushes(createAsyncDatabase(db), 1, [1, 2]);
  assert.equal(result.total, 2);
  const case1 = result.candidates.find((item) => item.case_id === 1)!;
  assert.equal(case1.push_count, 2);
  assert.equal(case1.score, 1);
  assert.equal(case1.status, 'pending');
  assert.equal(case1.tier, 'must', '任一条推送标为必测，汇总后仍为必测');
  assert.equal(case1.reasons.length, 2);
  const case2 = result.candidates.find((item) => item.case_id === 2)!;
  assert.equal(case2.status, 'accepted');
  assert.ok(!result.candidates.some((item) => item.case_id === 3), '草稿用例不应出现在汇总里');

  db.prepare(`UPDATE regression_candidates SET status = 'rejected' WHERE push_id = 2 AND case_id = 2`).run();
  const afterReject = await aggregateCandidatesByPushes(createAsyncDatabase(db), 1, [2]);
  assert.ok(!afterReject.candidates.some((item) => item.case_id === 2), '已拒绝候选不应出现在汇总里');
});

test('createRegressionBatch：纳入批次的待评审候选自动置为已确认', async () => {
  const db = createDatabase();
  seed(db);
  db.prepare(`
    INSERT INTO regression_candidates (project_id, repository_id, push_id, case_id, reason_type, reasons_json, score, status)
    VALUES (1, 1, 1, 1, 'requirement_chain', '[]', 0.8, 'pending')
  `).run();
  await createRegressionBatch({
    projectId: 1, versionId: 1, name: '回归批次', caseIds: [1, 2], pushIds: [1],
    createdByUserId: 1, createdByName: '测试同学',
  }, createAsyncDatabase(db));
  assert.equal(db.prepare(`SELECT status FROM regression_candidates WHERE push_id = 1 AND case_id = 1`).get().status, 'accepted');
});

test('createRegressionBatch：核心回归批次无推送来源时按 core_baseline 归因', async () => {
  const db = createDatabase();
  seed(db);
  const result = await createRegressionBatch({
    projectId: 1,
    versionId: 1,
    name: '核心回归 2026-10-20',
    caseIds: [1, 2],
    pushIds: [],
    createdByUserId: 1,
    createdByName: '测试同学',
    defaultReasonType: 'core_baseline',
    defaultReasonText: '核心回归基线',
  }, createAsyncDatabase(db));
  assert.equal(result.push_count, 0);
  const reasons = db.prepare(`SELECT reason_type, reason FROM regression_batch_cases WHERE batch_id = ? ORDER BY case_id`).all(result.batch_id) as any[];
  assert.deepEqual(reasons.map((row) => row.reason_type), ['core_baseline', 'core_baseline']);
  assert.equal(reasons[0].reason, '核心回归基线');
});

test('批次自动化：汇总可执行场景并在同一事务内落运行与运行项', async () => {
  const db = createDatabase();
  seed(db);
  const batch = await createRegressionBatch({
    projectId: 1,
    versionId: 1,
    name: '自动化回归批次',
    caseIds: [1, 2],
    pushIds: [1],
    createdByUserId: 1,
    createdByName: '测试同学',
  }, createAsyncDatabase(db));
  db.exec(`
    INSERT INTO automation_environments (id, project_id, name, base_url) VALUES (1, 1, '本地环境', 'http://127.0.0.1:3001');
    INSERT INTO automation_scenarios (id, project_id, name, format, status) VALUES (1, 1, '支付冒烟', 'steps', 'active');
    INSERT INTO automation_scenario_revisions (id, scenario_id, version_no, source, checksum) VALUES (1, 1, 1, '{"steps":[]}', 'checksum-1');
    INSERT INTO automation_case_links (case_id, scenario_id) VALUES (1, 1);
  `);

  const database = createAsyncDatabase(db);
  const summary = await batchScenarioSummary(batch.batch_id, database);
  assert.equal(summary.case_count, 2);
  assert.equal(summary.scenario_count, 1);
  assert.equal(summary.executable, true);
  assert.equal(summary.missing_environment, false);

  const launched = await launchBatchScenarioRun(batch.batch_id, 1, {}, database);
  assert.equal(launched.queued, true);
  assert.equal(launched.scenario_count, 1);
  const run = db.prepare(`SELECT * FROM automation_scenario_runs WHERE id = ?`).get(launched.run_id) as any;
  assert.equal(run.trigger_type, 'batch');
  assert.equal(run.environment_name, '本地环境');
  assert.equal(run.total_count, 1);
  const items = db.prepare(`SELECT scenario_id, revision_id, source_snapshot FROM automation_scenario_run_items WHERE run_id = ?`).all(launched.run_id) as any[];
  assert.deepEqual(items, [{ scenario_id: 1, revision_id: 1, source_snapshot: '{"steps":[]}' }]);
});

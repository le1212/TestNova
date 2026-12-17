/**
 * 轮次/报告仓储聚焦回归：校验 rounds 与 reports 新下沉 SQL 的读回形状与事务可组合性。
 * 夹具沿用内存库 + initializeSchema/runMigrations + wrapSyncDatabase。
 */
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import test from 'node:test';
import { initializeSchema } from '../src/db/schema.js';
import { runMigrations } from '../src/db/migrations.js';
import { wrapSyncDatabase } from '../src/db/async.js';
import {
  closeRound,
  countExecutedRoundCaseInstances,
  countRoundsByVersion,
  findMaxRoundCaseSort,
  findRoundScopeRow,
  hasRoundReminderNotification,
  insertRound,
  insertRoundCaseExecutionIgnore,
  insertRoundCaseIgnore,
  listRoundCaseIds,
  listRunningRoundSchedules,
  updateRoundPlanFields,
  updateRoundStatus,
} from '../src/modules/execution/repositories/rounds.js';
import { findRoundById } from '../src/modules/execution/index.js';
import {
  countActiveVersionCases,
  countDistinctExecutedCasesByRounds,
  findReportByVersionRound,
  insertReport,
  listExecEndpointStatsByRound,
  listLatestAcceptanceRecords,
  updateReport,
} from '../src/repositories/reports.js';

function createDatabase(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initializeSchema(db);
  runMigrations(db);
  return db;
}

function seed(db: Database.Database): void {
  db.exec(`
    INSERT INTO users (id, username, password_hash, role, display_name) VALUES (1, 'admin', 'x', 'admin', '管理员');
    INSERT INTO projects (id, name) VALUES (1, '仓储项目');
    INSERT INTO versions (id, project_id, name, created_by_user_id) VALUES (1, 1, 'V1', 1);
    INSERT INTO project_endpoints (id, project_id, endpoint_key, name, enabled) VALUES (10, 1, 'web', '端A', 1);
    INSERT INTO cases (id, project_id, title, steps, tags, custom) VALUES
      (100, 1, '用例一', '["步骤"]', '[]', '{}');
    INSERT INTO version_cases (version_id, case_id) VALUES (1, 100);
    INSERT INTO case_endpoints (case_id, endpoint_id) VALUES (100, 10);
  `);
}

test('rounds 仓储：轮次创建、计划更新、轮内用例与提醒查询', async () => {
  const db = createDatabase();
  seed(db);
  const database = wrapSyncDatabase(db);

  const roundId = await insertRound({
    versionId: 1,
    name: '第一轮',
    createdBy: '管理员',
    scopeEndpoints: [10],
    phaseType: 'smoke',
    goal: null,
    startAt: '2026-01-01',
    endAt: '2026-01-02',
    exitCriteria: null,
    scopeSource: 'version',
  }, database);
  assert.ok(roundId > 0);
  assert.equal(await countRoundsByVersion(1, database), 1);

  const round = await findRoundById(roundId, database);
  assert.equal(round?.phase_type, 'smoke');
  assert.deepEqual(JSON.parse((await findRoundScopeRow(roundId, database))!.scope_endpoints!), [10]);

  await updateRoundPlanFields(roundId, { goal: '验证核心链路', phase_type: 'functional' }, database);
  assert.equal((await findRoundById(roundId, database))?.goal, '验证核心链路');

  await insertRoundCaseIgnore(roundId, 100, await findMaxRoundCaseSort(roundId, database) + 1, '{}', database);
  await insertRoundCaseExecutionIgnore(roundId, 100, 10, '2026-01-01 10:00:00', database);
  assert.deepEqual(await listRoundCaseIds(roundId, database), [{ case_id: 100 }]);
  assert.equal(await countExecutedRoundCaseInstances(roundId, 100, database), 0);

  const schedules = await listRunningRoundSchedules(database);
  assert.equal(schedules.length, 1);
  assert.equal(schedules[0].round_id, roundId);
  assert.equal(schedules[0].end_at, '2026-01-02');
  assert.equal(await hasRoundReminderNotification(1, 'round_due_soon', '标题', '2000-01-01', database), false);

  assert.equal(await updateRoundStatus(roundId, 'closed', database), 1);
  await closeRound(roundId, 'closed', '豁免', '2026-01-03 10:00:00', database);
  const closed = await findRoundById(roundId, database);
  assert.equal(closed?.status, 'closed');
  assert.equal(closed?.close_reason, '豁免');
  assert.deepEqual(await listRunningRoundSchedules(database), []);
});

test('reports 仓储：用例口径、验收最新结果与报告读写', async () => {
  const db = createDatabase();
  seed(db);
  db.exec(`
    INSERT INTO rounds (id, version_id, name) VALUES (1, 1, '第一轮');
    INSERT INTO exec_records (id, case_id, version_id, round_id, endpoint_id, result, executor, executed_at)
    VALUES (1, 100, 1, 1, 10, 'failed', '甲', '2026-01-01 10:00:00');
    INSERT INTO defects (id, project_id, defect_no, title) VALUES (1, 1, 'BUG-1', '缺陷一');
    INSERT INTO exec_records (id, case_id, version_id, round_id, endpoint_id, result, executor, executed_at, defect_id)
    VALUES (2, 100, 1, 1, 10, 'passed', '甲', '2026-01-02 10:00:00', 1);
  `);
  const database = wrapSyncDatabase(db);

  assert.equal(await countActiveVersionCases(1, database), 1);
  assert.equal(await countDistinctExecutedCasesByRounds([1], database), 1);

  const endpointStats = await listExecEndpointStatsByRound(1, database);
  assert.deepEqual(endpointStats.map((row) => ({ endpoint: row.endpoint, passed: row.passed, failed: row.failed })), [
    { endpoint: '端A', passed: 1, failed: 1 },
  ]);

  const latest = await listLatestAcceptanceRecords(1, ['passed', 'failed', 'blocked', 'skipped'], database);
  assert.equal(latest.length, 1);
  assert.equal(latest[0].result, 'passed');
  assert.equal(latest[0].defect_no, 'BUG-1');

  const reportId = await insertReport({
    projectId: 1,
    versionId: 1,
    roundId: null,
    name: '版本测试报告',
    summary: '摘要',
    content: '正文',
    createdBy: '管理员',
    updatedAt: '2026-01-02 10:00:00',
  }, database);
  const found = await findReportByVersionRound(1, 1, null, database);
  assert.equal(found?.id, reportId);
  await updateReport({
    id: reportId,
    name: '版本测试报告',
    summary: '新摘要',
    versionId: 1,
    roundId: null,
    content: '新正文',
    updatedAt: '2026-01-03 10:00:00',
  }, database);
  const detail = await database.get<{ summary: string; content: string }>(`SELECT summary, content FROM reports WHERE id = ?`, [reportId]);
  assert.equal(detail?.summary, '新摘要');
  assert.equal(detail?.content, '新正文');
});
